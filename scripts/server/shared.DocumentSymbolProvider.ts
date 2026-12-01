import { DocumentSymbol, SymbolKind, Position, Range } from 'vscode-languageserver';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { CancellationToken } from 'vscode-languageserver';
import { BracketInfo } from './shared.DocumentStructure.js';
import { Token, tokenize } from './shared.Tokenizer.js';
import { normalizedDocument } from './shared.TextUtils.js';

/**
 * 基于 token 的符号解析
 *
 * 与旧实现的区别：不再用正则从文本里"抠"声明，而是按 token 序列识别
 * `类型 名称` / `struct 名称 {` / `名称(...) : 语义 {` 等结构。
 */

interface ParseContext {
    document: TextDocument;
    token: CancellationToken;
    /** 全文 token（不含 eof），按 start 升序，用于二分检索 */
    tokens: Token[];
    /** 每个 token 的起始偏移，与 tokens 等长（二分检索用） */
    tokenStarts: number[];
    /**
     * 由上层专门解析的类型名（纹理/采样器/Buffer），通用变量解析需跳过
     *
     * 放在上下文而非模块级变量：hlsl 解析会设置该集合，
     * 若共享状态则后续 shaderlab 解析会把含纹理声明的符号整段丢掉。
     */
    reservedVariableTypes: ReadonlySet<string>;
}

/**
 * 建立解析上下文
 * @param reservedVariableTypes 通用变量解析需跳过的类型名
 */
const createParseContext = (
    document: TextDocument,
    token: CancellationToken,
    reservedVariableTypes: ReadonlySet<string> = new Set()
): ParseContext => {
    const source = normalizedDocument(document);
    const tokens = tokenize(source.getText()).filter(t => t.kind !== 'eof');
    return {
        document: source,
        token,
        tokens,
        tokenStarts: tokens.map(t => t.start),
        reservedVariableTypes,
    };
};

/**
 * 二分查找第一个 start >= offset 的 token 下标
 */
const lowerBound = (starts: readonly number[], offset: number): number => {
    let low = 0;
    let high = starts.length;
    while (low < high) {
        const middle = (low + high) >> 1;
        if (starts[middle] < offset)
            low = middle + 1;
        else
            high = middle;
    }
    return low;
};

/**
 * 二分查找第一个 start > offset 的 token 下标
 */
const upperBound = (starts: readonly number[], offset: number): number => {
    let low = 0;
    let high = starts.length;
    while (low < high) {
        const middle = (low + high) >> 1;
        if (starts[middle] <= offset)
            low = middle + 1;
        else
            high = middle;
    }
    return low;
};

/**
 * 取指定偏移区间内的 token 子序列
 *
 * 依赖 context.tokens 按 start 升序排列，用二分定位区间后切片，
 * 避免每次都线性扫描全文（嵌套解析会退化为 O(n²)）。
 */
const tokensInRange = (context: ParseContext, startOffset: number, endOffset: number): Token[] => {
    const begin = lowerBound(context.tokenStarts, startOffset);
    const end = upperBound(context.tokenStarts, endOffset);

    // 切片后再按 end 过滤：start 在区间内但跨出右边界的 token 需排除
    let last = end;
    while (last > begin && context.tokens[last - 1].end > endOffset)
        last--;

    return context.tokens.slice(begin, last);
};

/**
 * 内部使用的符号节点
 *
 * LSP 的 DocumentSymbol.children 是可选字段，
 * 但本项目解析出的节点一定有 children（可能为空数组）。
 * 用这个类型收窄，避免每处访问都判空。
 */
type SymbolNode = DocumentSymbol & { children: DocumentSymbol[] };

const createSymbol = (
    name: string,
    detail: string,
    kind: SymbolKind,
    range: Range,
    selectionRange: Range,
    children: DocumentSymbol[] = []
): SymbolNode => ({ name, detail, kind, range, selectionRange, children });

const createRangeFromOffsets = (
    context: ParseContext,
    startOffset: number,
    endOffset: number
): Range => ({
    start: context.document.positionAt(startOffset),
    end: context.document.positionAt(endOffset),
});

const comparePosition = (a: Position, b: Position): number => {
    if (a.line !== b.line)
        return a.line - b.line;
    return a.character - b.character;
};

const isAfterOrEqual = (a: Position, b: Position): boolean => comparePosition(a, b) >= 0;
const isBeforeOrEqual = (a: Position, b: Position): boolean => comparePosition(a, b) <= 0;

const isInsideChildRange = (position: Position, children: DocumentSymbol[]): boolean => {
    for (const child of children) {
        if (isAfterOrEqual(position, child.range.start) && isBeforeOrEqual(position, child.range.end))
            return true;
    }
    return false;
};

type BracketSlot = { kind: string; offsets: readonly number[] };
type BracketBranch = { entry: BracketSlot[]; ends: BracketSlot[][]; hasElse: boolean };

const mergeBracketBranches = (frame: BracketBranch, stack: BracketSlot[]): BracketSlot[] => {
    const paths = [...frame.ends, stack];
    if (!frame.hasElse)
        paths.push(frame.entry);
    if (!paths.every(path => path.length === stack.length && path.every((slot, index) => slot.kind === stack[index].kind)))
        return frame.entry.slice();
    return stack.map((slot, index) => ({
        kind: slot.kind,
        offsets: [...new Set(paths.flatMap(path => path[index].offsets))],
    }));
};

const pairClosingBracket = (stack: BracketSlot[], token: Token, map: Map<number, number>): void => {
    const expected = token.text === '}' ? '{' : '(';
    while (stack.length > 0) {
        const open = stack.pop();
        if (open?.kind !== expected)
            continue;
        for (const offset of open.offsets) {
            if (!map.has(offset))
                map.set(offset, token.end);
        }
        break;
    }
};

const conditionalOpeners = new Set(['if', 'ifdef', 'ifndef']);
/** 各条件分支独立配对，共用的闭合括号可对应多个分支中的开括号。 */
const buildBracketMap = (tokens: readonly Token[]): Map<number, number> => {
    const map = new Map<number, number>();
    const branches: BracketBranch[] = [];
    let stack: BracketSlot[] = [];
    for (const token of tokens) {
        if (token.kind === 'preprocessor') {
            const directive = /^#\s*(\w+)/.exec(token.text)?.[1];
            const frame = branches[branches.length - 1];
            if (directive && conditionalOpeners.has(directive)) {
                branches.push({ entry: stack.slice(), ends: [], hasElse: false });
            }
            else if (frame && (directive === 'elif' || directive === 'else')) {
                frame.ends.push(stack);
                frame.hasElse ||= directive === 'else';
                stack = frame.entry.slice();
            }
            else if (frame && directive === 'endif') {
                branches.pop();
                stack = mergeBracketBranches(frame, stack);
            }
        }
        else if (token.text === '{' || token.text === '(') {
            stack.push({ kind: token.text, offsets: [token.start] });
        }
        else if (token.text === '}' || token.text === ')') {
            pairClosingBracket(stack, token, map);
        }
    }
    return map;
};

/** 需要跳过的 token 种类（注释） */
const skippable = (token: Token): boolean => token.kind === 'comment' || token.kind === 'preprocessor';
/**
 * 查找偏移量之后第一个有效 token（跳过注释与预处理）
 *
 * 用二分定位而非从全文头部线性扫描，避免大文档下的重复遍历。
 */
const nextEffectiveToken = (context: ParseContext, offset: number): Token | undefined => {
    let index = lowerBound(context.tokenStarts, offset);
    while (index < context.tokens.length) {
        const token = context.tokens[index];
        if (!skippable(token))
            return token;
        index++;
    }
    return undefined;
};


/** 提取 token 序列中"有效"（非注释/预处理）的索引 */
const effectiveIndexes = (tokens: readonly Token[]): number[] => {
    const result: number[] = [];
    for (let index = 0; index < tokens.length; index++) {
        if (!skippable(tokens[index]))
            result.push(index);
    }
    return result;
};

const isIdentifierToken = (token: Token | undefined): boolean =>
    !!token && token.kind === 'identifier';

/**
 * 读取文本开头的单词（字母、数字、下划线）
 * 对应原来的首单词匹配，无匹配时返回空串
 */
const readLeadingWord = (text: string): string => {
    let end = 0;
    while (end < text.length) {
        const ch = text[end];
        const isWord = (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z')
            || (ch >= '0' && ch <= '9') || ch === '_';
        if (!isWord)
            break;
        end++;
    }
    return text.slice(0, end);
};

/**
 * 读取变量名中的数组尺寸后缀（`[4]` 这类，尺寸必须为数字）
 * 与原规则一致：只取第一个 `[数字]` 片段，非数字尺寸不算
 */
const readArrayDimensionSuffix = (text: string): string => {
    for (let index = 0; index < text.length; index++) {
        if (text[index] !== '[')
            continue;

        let cursor = index + 1;
        const digitStart = cursor;
        while (cursor < text.length && text[cursor] >= '0' && text[cursor] <= '9')
            cursor++;

        // 必须有至少一位数字，且以 `]` 结束
        if (cursor === digitStart || text[cursor] !== ']')
            continue;

        return text.slice(index, cursor + 1);
    }
    return '';
};

/**
 * 创建变量符号
 * @param typeName 类型名（如 float4）
 * @param varName 变量名（可含数组后缀）
 */
const createVariableSymbol = (
    parentSymbol: SymbolNode,
    typeName: string,
    varName: string,
    kind: SymbolKind,
    range: Range,
    selectionRange: Range
): DocumentSymbol | null => {
    // 防止把 return x; 识别成变量
    if (typeName === 'return')
        return null;

    const name = readLeadingWord(varName) || typeName;
    if (!name)
        return null;

    let detail = typeName;
    const arraySuffix = readArrayDimensionSuffix(varName);
    if (arraySuffix)
        detail += arraySuffix;

    const node = createSymbol(name, detail, kind, range, selectionRange);
    parentSymbol.children.push(node);
    return node;
};

/**
 * 收集数组维度后缀（`[4]`、`[2][3]`），返回后缀文本与后续下标
 */
const readArraySuffix = (
    tokens: readonly Token[],
    openIndex: number
): { suffix: string; nextIndex: number } => {
    let cursor = openIndex;
    let depth = 0;
    const parts: string[] = [];
    while (cursor < tokens.length) {
        const text = tokens[cursor].text;
        parts.push(text);
        if (text === '[')
            depth++;
        else if (text === ']') {
            depth--;
            if (depth === 0) {
                cursor++;
                break;
            }
        }
        cursor++;
    }
    return { suffix: parts.join(''), nextIndex: cursor };
};
const declarationSeparators = new Set([',', '=', ';', ':']);
const initializerBrackets = new Map([['(', ')'], ['[', ']'], ['{', '}']]);

/** 初始化表达式中只有最外层的逗号和分号能结束当前声明项。 */
const findInitializerSeparator = (tokens: readonly Token[], start: number): number => {
    const closers: string[] = [];
    for (let cursor = start; cursor < tokens.length; cursor++) {
        const { text } = tokens[cursor];
        const close = initializerBrackets.get(text);
        if (close) {
            closers.push(close);
        } else if (text === ')' || text === ']' || text === '}') {
            if (closers.pop() !== text)
                break;
        } else if (closers.length === 0 && (text === ',' || text === ';')) {
            return cursor;
        }
    }
    return -1;
};

type VariableDeclarator = { name: Token; suffix: string; separator: number };

const readVariableDeclarator = (tokens: readonly Token[], index: number): VariableDeclarator | null => {
    const name = tokens[index];
    if (!isIdentifierToken(name))
        return null;
    const array = tokens[index + 1]?.text === '[' ? readArraySuffix(tokens, index + 1) : undefined;
    const separator = array?.nextIndex ?? index + 1;
    return declarationSeparators.has(tokens[separator]?.text)
        ? { name, suffix: array?.suffix ?? '', separator }
        : null;
};

/** 按声明顺序记录符号，并返回外层扫描应恢复的位置之前的下标。 */
const parseVariableDeclarators = (
    context: ParseContext,
    parentSymbol: SymbolNode,
    tokens: readonly Token[],
    typeIndex: number,
    first: VariableDeclarator
): number => {
    const type = tokens[typeIndex];
    let cursor = typeIndex;
    let rangeStart = type.start;
    let declarator: VariableDeclarator | null = first;
    while (declarator && !context.token.isCancellationRequested) {
        const { name, suffix } = declarator;
        const separator: number = declarator.separator;
        const delimiter: Token = tokens[separator];
        const initialized: boolean = delimiter.text === '=';
        const rangeEnd = delimiter.text === ';' ? delimiter.end : name.end;
        createVariableSymbol(
            parentSymbol, type.text, name.text + suffix,
            initialized ? SymbolKind.Variable : SymbolKind.Field,
            createRangeFromOffsets(context, rangeStart, rangeEnd),
            createRangeFromOffsets(context, name.start, name.end)
        );

        const end: number = initialized ? findInitializerSeparator(tokens, separator + 1) : separator;
        cursor = end >= 0 ? end - 1 : separator - 1;
        if (tokens[end]?.text !== ',')
            break;
        declarator = readVariableDeclarator(tokens, end + 1);
        if (declarator)
            rangeStart = declarator.name.start;
    }
    return cursor;
};

/** 解析共享同一类型的变量与字段，并为每个声明项记录独立位置。 */
const parseVariables = (
    context: ParseContext,
    parentSymbol: SymbolNode,
    startOffset: number,
    endOffset: number
): void => {
    if (context.token.isCancellationRequested)
        return;

    const tokens = tokensInRange(context, startOffset, endOffset).filter(token => !skippable(token));
    for (let cursor = 0; cursor < tokens.length; cursor++) {
        if (context.token.isCancellationRequested)
            return;
        const type = tokens[cursor];
        // 纹理/Buffer 等类型由专门的解析器处理。
        if (!isIdentifierToken(type) || type.text === 'return' || context.reservedVariableTypes.has(type.text))
            continue;

        const declarator = readVariableDeclarator(tokens, cursor + 1);
        if (!declarator || isInsideChildRange(context.document.positionAt(declarator.name.start), parentSymbol.children))
            continue;

        cursor = parseVariableDeclarators(context, parentSymbol, tokens, cursor, declarator);
    }
};

/**
 * 解析结构体字段（`类型 名称 : 语义 ;` 与 `类型 名称 ;`）
 */
const parseStructFields = (
    context: ParseContext,
    parentSymbol: SymbolNode,
    startOffset: number,
    endOffset: number
): void => {
    parseVariables(context, parentSymbol, startOffset, endOffset);
};

/**
 * 解析函数参数（`类型 名称` 序列，支持 `out`/`inout` 修饰）
 */
const parseParameters = (
    context: ParseContext,
    parentSymbol: SymbolNode,
    startOffset: number,
    endOffset: number
): void => {
    if (context.token.isCancellationRequested)
        return;

    const tokens = tokensInRange(context, startOffset, endOffset);
    const indexes = effectiveIndexes(tokens);

    for (let cursor = 0; cursor < indexes.length; cursor++) {
        if (context.token.isCancellationRequested)
            return;

        const typeToken = tokens[indexes[cursor]];
        if (!isIdentifierToken(typeToken))
            continue;

        const nameToken = tokens[indexes[cursor + 1]];
        if (!isIdentifierToken(nameToken))
            continue;

        // 参数之间用 `,` 分隔，声明后应是 `,`、`:` 或结束
        const after = tokens[indexes[cursor + 2]];
        if (after && after.text !== ',' && after.text !== ':' && after.text !== '=')
            continue;

        createVariableSymbol(
            parentSymbol,
            typeToken.text,
            nameToken.text,
            SymbolKind.Variable,
            createRangeFromOffsets(context, typeToken.start, nameToken.end),
            createRangeFromOffsets(context, nameToken.start, nameToken.end)
        );

        cursor += 1;
    }
};

/**
 * 解析 cbuffer / tbuffer（按结构体处理）
 */
const parseCBufferTBuffer = (
    context: ParseContext,
    parentSymbol: SymbolNode,
    startOffset: number,
    endOffset: number
): void => {
    if (context.token.isCancellationRequested)
        return;

    const tokens = tokensInRange(context, startOffset, endOffset);
    const bracketMap = buildBracketMap(tokens);
    const indexes = effectiveIndexes(tokens);

    for (let cursor = 0; cursor < indexes.length; cursor++) {
        if (context.token.isCancellationRequested)
            return;

        const keyword = tokens[indexes[cursor]];
        if (!isIdentifierToken(keyword) || (keyword.text !== 'cbuffer' && keyword.text !== 'tbuffer'))
            continue;

        const nameToken = tokens[indexes[cursor + 1]];
        if (!isIdentifierToken(nameToken))
            continue;

        // 找到 `{`
        const braceIndex = indexes[cursor + 2];
        if (tokens[braceIndex]?.text !== '{')
            continue;

        const braceToken = tokens[braceIndex];
        const closeOffset = bracketMap.get(braceToken.start);
        if (closeOffset === undefined)
            continue;

        const range = createRangeFromOffsets(context, keyword.start, closeOffset);
        // 符号名用块名，detail 标注 cbuffer/tbuffer
        const bufferNode = createSymbol(
            nameToken.text,
            keyword.text,
            SymbolKind.Struct,
            range,
            createRangeFromOffsets(context, nameToken.start, nameToken.end)
        );
        parentSymbol.children.push(bufferNode);

        // 解析块内字段
        parseVariables(context, bufferNode, braceToken.end, closeOffset - 1);
    }
};

/**
 * 解析结构体定义
 */
const parseStructs = (
    context: ParseContext,
    parentSymbol: SymbolNode,
    startOffset: number,
    endOffset: number
): void => {
    if (context.token.isCancellationRequested)
        return;

    const tokens = tokensInRange(context, startOffset, endOffset);
    const bracketMap = buildBracketMap(tokens);
    const indexes = effectiveIndexes(tokens);

    for (let cursor = 0; cursor < indexes.length; cursor++) {
        if (context.token.isCancellationRequested)
            return;

        const keyword = tokens[indexes[cursor]];
        if (!isIdentifierToken(keyword) || keyword.text !== 'struct')
            continue;

        const nameToken = tokens[indexes[cursor + 1]];
        if (!isIdentifierToken(nameToken))
            continue;

        const braceIndex = indexes[cursor + 2];
        if (tokens[braceIndex]?.text !== '{')
            continue;

        const braceToken = tokens[braceIndex];
        const closeOffset = bracketMap.get(braceToken.start);
        if (closeOffset === undefined)
            continue;

        // `}` 之后若有 `;` 则纳入范围
        let rangeEnd = closeOffset;
        const afterBrace = nextEffectiveToken(context, closeOffset);
        if (afterBrace?.text === ';')
            rangeEnd = afterBrace.end;

        const node = createSymbol(
            nameToken.text,
            nameToken.text,
            SymbolKind.Struct,
            createRangeFromOffsets(context, keyword.start, rangeEnd),
            createRangeFromOffsets(context, nameToken.start, nameToken.end)
        );
        parentSymbol.children.push(node);

        parseStructFields(context, node, braceToken.end, closeOffset - 1);
    }
};

/**
 * 从参数括号之后查找函数体的 `{` 下标
 * @returns 找到时返回 { bodyBraceIndex, bodyClose }，否则 null
 */
const findFunctionBody = (
    tokens: readonly Token[],
    indexes: readonly number[],
    parenClose: number,
    bracketMap: Map<number, number>
): { bodyBraceIndex: number; bodyClose: number } | null => {
    const scanIndex = indexes.findIndex(i => tokens[i].start >= parenClose);
    if (scanIndex < 0)
        return null;

    for (let probe = scanIndex; probe < indexes.length; probe++) {
        const tokenIndex = indexes[probe];
        const token = tokens[tokenIndex];
        if (token.text === '{') {
            const close = bracketMap.get(token.start);
            if (close === undefined)
                return null;
            return { bodyBraceIndex: tokenIndex, bodyClose: close };
        }
        // 遇到 `;` 说明是声明而不是定义
        if (token.text === ';')
            return null;
    }
    return null;
};

/**
 * 解析函数定义
 * 形态：`返回类型 名称 ( 参数 ) [: 语义] { ... }`
 */
// 扫描 + 多段局部结构判断，分支线性
// eslint-disable-next-line complexity
const parseFunctions = (
    context: ParseContext,
    parentSymbol: SymbolNode,
    startOffset: number,
    endOffset: number
): void => {
    if (context.token.isCancellationRequested)
        return;

    const tokens = tokensInRange(context, startOffset, endOffset);
    const bracketMap = buildBracketMap(tokens);
    const indexes = effectiveIndexes(tokens);

    for (let cursor = 0; cursor < indexes.length; cursor++) {
        if (context.token.isCancellationRequested)
            return;

        const returnTypeIndex = indexes[cursor];
        const returnType = tokens[returnTypeIndex];
        if (!isIdentifierToken(returnType))
            continue;

        const nameIndex = indexes[cursor + 1];
        const nameToken = tokens[nameIndex];
        if (!isIdentifierToken(nameToken))
            continue;

        const parenIndex = indexes[cursor + 2];
        const parenToken = tokens[parenIndex];
        if (!parenToken || parenToken.text !== '(')
            continue;

        const parenClose = bracketMap.get(parenToken.start);
        if (parenClose === undefined)
            continue;

        // 找到函数体的 `{`
        const body = findFunctionBody(tokens, indexes, parenClose, bracketMap);
        if (!body)
            continue;

        const bodyToken = tokens[body.bodyBraceIndex];
        const bodyClose = body.bodyClose;

        const node = createSymbol(
            nameToken.text,
            returnType.text,
            SymbolKind.Method,
            createRangeFromOffsets(context, returnType.start, bodyClose),
            createRangeFromOffsets(context, nameToken.start, nameToken.end)
        );
        parentSymbol.children.push(node);

        // 参数
        parseParameters(context, node, parenToken.end, parenClose - 1);
        // 函数体内的局部变量与嵌套结构体
        parseStructs(context, node, bodyToken.end, bodyClose - 1);
        parseVariables(context, node, bodyToken.end, bodyClose - 1);

        // 跳过函数体，避免把函数体内的声明重复挂到父级
        while (cursor + 1 < indexes.length && tokens[indexes[cursor + 1]].start < bodyClose)
            cursor++;
    }
};

/**
 * 解析一段脚本（结构体、函数、变量、cbuffer/tbuffer）
 */
const parseScript = (
    context: ParseContext,
    parentSymbol: SymbolNode,
    bracketInfo: BracketInfo
): void => {
    if (context.token.isCancellationRequested)
        return;

    const startOffset = bracketInfo.start;
    const endOffset = bracketInfo.end;

    parseStructs(context, parentSymbol, startOffset, endOffset);
    parseFunctions(context, parentSymbol, startOffset, endOffset);
    parseCBufferTBuffer(context, parentSymbol, startOffset, endOffset);
    parseVariables(context, parentSymbol, startOffset, endOffset);
};

export {
    ParseContext,
    SymbolNode,
    createParseContext,
    tokensInRange,
    buildBracketMap,
    createSymbol,
    createRangeFromOffsets,
    comparePosition,
    isAfterOrEqual,
    isBeforeOrEqual,
    parseScript,
    parseVariables,
    parseParameters,
    parseStructFields,
    parseStructs,
    parseFunctions,
    parseCBufferTBuffer,
    effectiveIndexes,
};
