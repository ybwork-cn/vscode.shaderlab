import { Position } from 'vscode-languageserver';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { Token, tokenize, normalizeNewlines } from './shared.Tokenizer.js';
import { isWordChar, normalizedDocument } from './shared.TextUtils.js';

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

/**
 * 在行前缀中定位 `.` 成员访问，返回被访问的变量名
 * 例如 `v.`、`v.xy` 返回 `v`；不是成员访问返回 null
 */
const readMemberAccessVariable = (linePrefix: string): string | null => {
    // 跳过已输入的部分标识符，再跳过空白，定位到 `.`
    const cursor = skipWhitespaceBackward(linePrefix, readWordStartBackward(linePrefix, linePrefix.length) - 1);
    if (cursor < 0 || linePrefix[cursor] !== '.')
        return null;

    // `..` 不是成员访问
    if (cursor > 0 && linePrefix[cursor - 1] === '.')
        return null;

    // 取 `.` 之前的标识符
    const end = skipWhitespaceBackward(linePrefix, cursor - 1) + 1;
    const start = readWordStartBackward(linePrefix, end);

    if (start === end)
        return null;
    return linePrefix.slice(start, end);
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
    return candidate;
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

type ScopedDeclaration = { type: string; token: Token };
type VariableScope = {
    boundary: '{' | '(' | null;
    declaration: ScopedDeclaration | null;
    bodyKind?: 'function' | 'for';
};

/** 参数和循环初始化变量只传入其对应语句体。 */
const findFunctionBody = (tokens: readonly Token[], close: number): number => {
    const next = close + 1;
    if (tokens[next]?.text === ':')
        return tokens[next + 2]?.text === '{' ? next + 2 : -1;
    return tokens[next]?.text === '{' ? next : -1;
};

/** 只使用光标位置仍然可见的声明，保留外层声明和最近的遮蔽关系。 */
const findVariableDeclaration = (document: TextDocument, variableName: string, position: Position): ScopedDeclaration | null => {
    const textBefore = document.getText({ start: { line: 0, character: 0 }, end: position });
    const tokens = tokenize(normalizeNewlines(textBefore)).filter(t => t.kind !== 'eof' && t.kind !== 'comment');
    const scopes: VariableScope[] = [{ boundary: null, declaration: null }];
    const bodyDeclarations = new Map<number, ScopedDeclaration>();

    for (const [index, current] of tokens.entries()) {
        const scope = scopes[scopes.length - 1];
        if (current.kind === 'punct') {
            updateVariableScopes(tokens, scopes, bodyDeclarations, index);
            continue;
        }
        if (current.text === variableName && isDeclarationAt(tokens, index)) {
            const type = resolveDeclaredType(tokens, index);
            if (type)
                scope.declaration = { type, token: current };
        }
    }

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
                if (body >= 0)
                    bodyDeclarations.set(body, scope.declaration);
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

const findVariableType = (document: TextDocument, variableName: string, position: Position): string | null =>
    findVariableDeclaration(document, variableName, position)?.type ?? null;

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
    readMemberAccessVariable,
    findVariableType,
    findVariableDeclarationPosition,
    isDeclarationAt,
    readVectorComponentCount,
    isInsideComment,
    declarationModifiers,
};
