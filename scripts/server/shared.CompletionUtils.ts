import { Position, Range } from 'vscode-languageserver';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { Token, tokenize, normalizeNewlines } from './shared.Tokenizer.js';
import { isWordChar, normalizedDocument } from './shared.TextUtils.js';
import { findCodeBlockAt, parseCodeBlocks } from './shared.CodeBlock.js';
import { getSymbolCache } from './shared.SymbolCache.js';

/**
 * 补全辅助：成员访问识别与变量类型推断
 *
 * 全部基于 token / 字符扫描，不使用正则。
 */

/** 声明前的修饰符关键字 */
const declarationModifiers = new Set([
    'in', 'out', 'inout', 'uniform', 'const', 'static', 'row_major', 'column_major',
]);

/** 变量名之后允许出现的 token（表明这是一条声明） */
const declarationFollowers = new Set(['=', ';', ',', ')', ':', '[']);

/** 类型名之前允许出现的 token（语句起始） */
const statementStartFollowers = new Set([';', '{', '}', '(', ',', ':']);

/** 判断是否为空白字符 */
const isWhitespace = (ch: string): boolean => ch === ' ' || ch === '\t';

/**
 * 从 from 开始向左跳过空白，返回第一个非空白字符的下标（越界返回 -1）
 */
const skipWhitespaceBackward = (text: string, from: number): number => {
    let cursor = from;
    while (cursor >= 0 && isWhitespace(text[cursor]))
        cursor--;
    return cursor;
};

/**
 * 从 end 开始向左读取连续标识符字符，返回其起始下标
 */
const readWordStartBackward = (text: string, end: number): number => {
    let start = end;
    while (start > 0 && isWordChar(text[start - 1]))
        start--;
    return start;
};

type MemberAccess = { variableName: string; indices: number }[];

/** 从光标前读取完整的成员链，允许方括号内跨行。 */
const readMemberAccess = (document: TextDocument, position: Position): MemberAccess | null => {
    const source = normalizedDocument(document);
    const prefix = source.getText().slice(0, source.offsetAt(position));
    const end = prefix.trimEnd().length;
    const cursor = skipWhitespaceBackward(prefix, readWordStartBackward(prefix, end) - 1);
    if (cursor < 0 || prefix[cursor] !== '.')
        return null;

    const tokens = tokenize(prefix.slice(0, cursor)).filter(t => t.kind !== 'eof' && t.kind !== 'comment');
    const chain: MemberAccess = [];
    let tail = tokens.length - 1;
    while (tail >= 0) {
        const { index, dimensions } = readTrailingSubscripts(tokens, tail);
        const receiver = tokens[index];
        if (receiver?.kind !== 'identifier')
            return null;
        chain.push({ variableName: receiver.text, indices: dimensions });
        // 换行后的标识符可以开始新的编辑语句，方括号内的换行不受影响。
        if (receiver.newlineBefore || tokens[index - 1]?.text !== '.')
            return chain.reverse();
        tail = index - 2;
    }
    return null;
};

/**
 * 判断某位置的 token 是否构成一次变量声明
 * @param tokens 全量 token
 * @param nameIndex 变量名 token 的下标
 */
const isDeclarationAt = (tokens: readonly Token[], nameIndex: number): boolean => {
    const nameToken = tokens[nameIndex];
    if (nameToken.kind !== 'identifier')
        return false;

    // 变量名之后允许的 token
    const after = tokens[nameIndex + 1];
    if (after && !declarationFollowers.has(after.text))
        return false;

    const before = tokens[nameIndex - 1];
    if (!before)
        return false;

    // 多变量声明：`float4 a, b` 中的 b，其前一个是逗号
    if (before.text === ',')
        return true;

    if (before.kind !== 'identifier')
        return false;

    // 类型名之前应是语句起始（排除 `a.b` 成员访问）
    const beforeType = nameIndex >= 2 ? tokens[nameIndex - 2] : null;
    if (beforeType && beforeType.text === '.')
        return false;
    if (beforeType && beforeType.kind === 'punct' && !statementStartFollowers.has(beforeType.text))
        return false;

    return true;
};
const closingDelimiters: Readonly<Record<string, string>> = { ')': '(', ']': '[', '}': '{' };

/** 找到同一声明列表里的前一个声明项，跳过初始化表达式中的逗号。 */
const findPreviousDeclarator = (tokens: readonly Token[], commaIndex: number): number => {
    const nested: string[] = [];
    let candidate = commaIndex - 1;
    for (let index = candidate; index >= 0; index--) {
        const text = tokens[index].text;
        if (closingDelimiters[text]) {
            nested.push(closingDelimiters[text]);
            continue;
        }
        if (nested.length > 0) {
            if (text === nested[nested.length - 1])
                nested.pop();
            continue;
        }
        if (text === '=') {
            candidate = index - 1;
            continue;
        }
        if (text === ',' || text === ';' || text === '(' || text === '{')
            break;
    }
    return readTrailingSubscripts(tokens, candidate).index;
};

/** 从右向左数出连续的下标，支持下标表达式中的嵌套方括号。 */
const readTrailingSubscripts = (tokens: readonly Token[], from: number): { index: number; dimensions: number } => {
    let index = from;
    let dimensions = 0;
    while (tokens[index]?.text === ']') {
        dimensions++;
        let depth = 1;
        for (index--; index >= 0 && depth > 0; index--) {
            if (tokens[index].text === ']')
                depth++;
            else if (tokens[index].text === '[')
                depth--;
        }
    }
    return { index, dimensions };
};

const nonTypeKeywords = new Set(['return', 'case', 'else', 'discard', 'break', 'continue']);

/** 从声明项回溯类型，包含带初始化表达式的多声明项。 */
const resolveDeclaredType = (tokens: readonly Token[], nameIndex: number): string | null => {
    while (tokens[nameIndex - 1]?.text === ',') {
        nameIndex = findPreviousDeclarator(tokens, nameIndex - 1);
        if (nameIndex < 1 || !isDeclarationAt(tokens, nameIndex))
            return null;
    }

    const typeToken = tokens[nameIndex - 1];
    if (typeToken?.kind !== 'identifier' || nonTypeKeywords.has(typeToken.text))
        return null;

    return declarationModifiers.has(typeToken.text) ? null : typeToken.text;
};

type ScopedDeclaration = { type: string; token: Token; arrayRank: number | null };

/** 只数声明中的维度，宏或表达式作为长度时也能识别为数组。 */
const countArrayRank = (tokens: readonly Token[], start: number): number | null => {
    let index = start;
    let rank = 0;
    while (tokens[index]?.text === '[') {
        index = findBalancedEnd(tokens, index);
        if (!Number.isFinite(index))
            return null;
        rank++;
    }
    return rank;
};
type VariableScope = {
    boundary: '{' | '(' | 'statement' | null;
    declaration: ScopedDeclaration | null;
    bodyKind?: 'function' | 'for';
    endIndex?: number;
};

const controlStatements = new Set(['if', 'for', 'while', 'switch']);

/** 返回语句后的 token 下标。编辑中的未完成语句保持作用域打开。 */
const findStatementEnd = (tokens: readonly Token[], start: number, depth = 0): number => {
    if (depth >= 64 || !tokens[start])
        return Infinity;
    const head = tokens[start].text;
    if (controlStatements.has(head)) {
        const body = findBalancedEnd(tokens, start + 1);
        const end = findStatementEnd(tokens, body, depth + 1);
        return head === 'if' && tokens[end]?.text === 'else'
            ? findStatementEnd(tokens, end + 1, depth + 1)
            : end;
    }
    if (head === 'do') {
        const condition = findStatementEnd(tokens, start + 1, depth + 1);
        return tokens[condition]?.text === 'while' ? findStatementEnd(tokens, condition, depth + 1) : Infinity;
    }
    if (head === '{')
        return findBalancedEnd(tokens, start);

    for (let index = start; index < tokens.length;) {
        const text = tokens[index].text;
        if (text === ';')
            return index + 1;
        if (text === '}')
            return index;
        index = openingDelimiters[text] ? findBalancedEnd(tokens, index) : index + 1;
    }
    return Infinity;
};

const openingDelimiters: Readonly<Record<string, string>> = { '(': ')', '[': ']', '{': '}' };

const findBalancedEnd = (tokens: readonly Token[], start: number): number => {
    const firstClose = openingDelimiters[tokens[start]?.text];
    if (!firstClose)
        return Infinity;
    const expected = [firstClose];
    for (let index = start + 1; index < tokens.length; index++) {
        const text = tokens[index].text;
        if (openingDelimiters[text]) {
            expected.push(openingDelimiters[text]);
        }
        else if (text === expected[expected.length - 1]) {
            expected.pop();
            if (expected.length === 0)
                return index + 1;
        }
    }
    return Infinity;
};

const expireStatementScopes = (scopes: VariableScope[], index: number): void => {
    while ((scopes[scopes.length - 1].endIndex ?? Infinity) <= index)
        scopes.pop();
};
/** 参数和循环初始化变量只传入其对应语句体。 */
const findFunctionBody = (tokens: readonly Token[], close: number): number => {
    const next = close + 1;
    if (tokens[next]?.text === ':')
        return tokens[next + 2]?.text === '{' ? next + 2 : -1;
    return tokens[next]?.text === '{' ? next : -1;
};

/** 按作用域顺序查找当前段及同语言共享段，保留原文行列坐标。 */
const getDeclarationRanges = (document: TextDocument, position: Position): Range[] => {
    if (document.languageId !== 'shaderlab')
        return [{ start: { line: 0, character: 0 }, end: position }];

    const blocks = parseCodeBlocks(document, document.languageId, true);
    const current = findCodeBlockAt(blocks, position);
    if (!current)
        return [];

    const ranges: Range[] = [{ start: current.bodyRange.start, end: position }];
    const visible = getSymbolCache()?.getCachedDocument(document).getVisibleCodeBlocks(position) ?? [];
    const blocksByStart = new Map(blocks.map(block => [block.startKeywordOffset, block]));
    const source = normalizedDocument(document);
    for (const symbol of visible) {
        const block = blocksByStart.get(source.offsetAt(symbol.selectionRange.start));
        if (block && block !== current)
            ranges.push(block.bodyRange);
    }
    return ranges;
};

const findVariableDeclaration = (document: TextDocument, variableName: string, position: Position): ScopedDeclaration | null => {
    const source = normalizedDocument(document);
    for (const range of getDeclarationRanges(document, position)) {
        const declaration = scanVariableDeclaration(source.getText(range), variableName);
        if (declaration) {
            const offset = source.offsetAt(range.start);
            const { token } = declaration;
            return { ...declaration, token: { ...token, start: token.start + offset, end: token.end + offset } };
        }
    }
    return null;
};

/** 只使用扫描区域末尾仍然可见的声明。 */
const scanVariableDeclaration = (text: string, variableName: string): ScopedDeclaration | null => {
    const tokens = tokenize(text).filter(t => t.kind !== 'eof' && t.kind !== 'comment');
    const scopes: VariableScope[] = [{ boundary: null, declaration: null }];
    const bodyDeclarations = new Map<number, ScopedDeclaration>();

    for (const [index, current] of tokens.entries()) {
        expireStatementScopes(scopes, index);
        const scope = scopes[scopes.length - 1];
        if (current.kind === 'punct') {
            updateVariableScopes(tokens, scopes, bodyDeclarations, index);
            continue;
        }
        if (current.text === variableName && isDeclarationAt(tokens, index)) {
            const type = resolveDeclaredType(tokens, index);
            if (type)
                scope.declaration = { type, token: current, arrayRank: countArrayRank(tokens, index + 1) };
        }
    }

    expireStatementScopes(scopes, tokens.length);
    return scopes.reverse().find(scope => scope.declaration !== null)?.declaration ?? null;
};

const updateVariableScopes = (
    tokens: readonly Token[], scopes: VariableScope[], bodyDeclarations: Map<number, ScopedDeclaration>, index: number
): void => {
    const scope = scopes[scopes.length - 1];
    switch (tokens[index].text) {
        case '{':
            scopes.push({ boundary: '{', declaration: bodyDeclarations.get(index) ?? null });
            return;
        case '(':
            scopes.push({ boundary: '(', declaration: null, bodyKind: getBodyKind(tokens, index) });
            return;
        case '}':
            if (scope.boundary === '{')
                scopes.pop();
            return;
        case ')': {
            if (scope.boundary !== '(')
                return;
            scopes.pop();
            if (scope.bodyKind && scope.declaration) {
                const body = findFunctionBody(tokens, index);
                if (body >= 0) {
                    bodyDeclarations.set(body, scope.declaration);
                }
                else if (scope.bodyKind === 'for') {
                    const endIndex = findStatementEnd(tokens, index + 1);
                    scopes.push({ boundary: 'statement', declaration: scope.declaration, endIndex });
                }
            }
        }
    }
};

const getBodyKind = (tokens: readonly Token[], index: number): VariableScope['bodyKind'] => {
    const before = tokens[index - 1];
    if (before?.text === 'for')
        return 'for';
    if (before?.kind === 'identifier' && tokens[index - 2]?.kind === 'identifier')
        return 'function';
    return undefined;
};

/** 沿结构体字段解析类型，每一级下标必须覆盖对应的数组维度。 */
const findMemberAccessType = (
    document: TextDocument,
    access: MemberAccess,
    position: Position,
    findFieldType: (type: string, field: string) => string | undefined
): string | null => {
    const [root, ...fields] = access;
    const declaration = findVariableDeclaration(document, root.variableName, position);
    if (!declaration || declaration.arrayRank !== root.indices)
        return null;

    let type = declaration.type;
    for (const field of fields) {
        const detail = findFieldType(type, field.variableName);
        if (!detail)
            return null;
        const tokens = tokenize(detail);
        const dimensions = tokens.findIndex(token => token.text === '[');
        const rank = dimensions < 0 ? 0 : countArrayRank(tokens, dimensions);
        if (rank !== field.indices)
            return null;
        type = dimensions < 0 ? detail : detail.slice(0, tokens[dimensions].start).trim();
    }
    return type;
};

/** 仅用确定的整数维度匹配重载，其他维度交给候选列表。 */
const readArrayDimensions = (tokens: readonly Token[], start: number): { suffix: string; end: number } | null => {
    let end = start;
    let suffix = '';
    while (tokens[end]?.text === '[') {
        const size = tokens[end + 1];
        if (size?.kind !== 'number' || !/^\d+$/.test(size.text) || tokens[end + 2]?.text !== ']')
            return null;
        suffix += `[${size.text}]`;
        end += 3;
    }
    return { suffix, end };
};

/** 悬浮签名需要数组维度，普通成员补全仍使用基础类型。 */
const findVariableSignatureType = (document: TextDocument, name: string, position: Position): string | null => {
    const declaration = findVariableDeclaration(document, name, position);
    if (!declaration)
        return null;
    const source = normalizedDocument(document);
    const suffix = source.getText().slice(declaration.token.end, source.offsetAt(position));
    const tokens = tokenize(suffix).filter(token => token.kind !== 'comment' && token.kind !== 'eof');
    const dimensions = readArrayDimensions(tokens, 0);
    return dimensions ? declaration.type + dimensions.suffix : null;
};

/** 把作用域查找结果映射为符号表可比较的声明位置。 */
const findVariableDeclarationPosition = (document: TextDocument, name: string, position: Position): Position | null => {
    const declaration = findVariableDeclaration(document, name, position);
    return declaration ? normalizedDocument(document).positionAt(declaration.token.start) : null;
};

/**
 * 读取向量类型的分量数（`float3` → 3），非向量返回 0
 */
const swizzleVectorBases = new Set([
    'float', 'half', 'int', 'uint', 'bool', 'double', 'min16float', 'min16int', 'min16uint',
]);

const readVectorComponentCount = (typeName: string): number => {
    if (typeName.length < 2)
        return 0;

    const last = typeName[typeName.length - 1];
    if (last < '2' || last > '4')
        return 0;

    const base = typeName.slice(0, typeName.length - 1);
    return swizzleVectorBases.has(base) ? Number(last) : 0;
};

/** 用同一词法规则识别跨行注释，已闭合的块注释不影响后续代码。 */
const isInsideComment = (document: TextDocument, position: Position): boolean => {
    const text = normalizeNewlines(document.getText({ start: { line: 0, character: 0 }, end: position }));
    const tokens = tokenize(text);
    const last = tokens[tokens.length - 2];
    return last?.kind === 'comment' && last.end === text.length &&
        (last.text.startsWith('//') || last.text.indexOf('*/', 2) < 0);
};

export {
    readMemberAccess,
    findMemberAccessType,
    findVariableSignatureType,
    readArrayDimensions,
    findVariableDeclarationPosition,
    isDeclarationAt,
    readVectorComponentCount,
    isInsideComment,
    declarationModifiers,
};
