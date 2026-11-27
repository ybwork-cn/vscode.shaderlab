import { Position } from 'vscode-languageserver';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { Token, tokenize, normalizeNewlines } from './shared.Tokenizer.js';
import { isWordChar } from './shared.TextUtils.js';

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

/**
 * 从变量名下标向前回溯，找出该声明的类型名
 * 处理两种情况：
 * 1. 直接声明：`float4 v` → v 前一个 token 即类型
 * 2. 多变量声明：`float4 a, b` → 向前越过多条 `名称 ,` 直到类型名
 * @returns 类型名，无法确定时返回 null
 */
const resolveDeclaredType = (tokens: readonly Token[], nameIndex: number): string | null => {
    let cursor = nameIndex - 1;

    // 跳过多变量声明中前面的 `名称 ,` 片段：向前看 `,` 前是否为名称
    while (cursor >= 1) {
        const token = tokens[cursor];
        if (token.text !== ',')
            break;
        // `,` 之前应是前一个变量名
        const previousName = tokens[cursor - 1];
        if (!previousName || previousName.kind !== 'identifier')
            break;
        cursor -= 2;
    }

    const typeToken = tokens[cursor];
    if (!typeToken || typeToken.kind !== 'identifier')
        return null;

    // 修饰符（in/out/...）时，真正的类型名还要往左一个
    if (declarationModifiers.has(typeToken.text)) {
        const beforeModifier = tokens[cursor - 1];
        if (beforeModifier && beforeModifier.kind === 'identifier')
            return beforeModifier.text;
        return null;
    }

    return typeToken.text;
};

/**
 * 推断变量的类型名
 *
 * 通过 token 扫描找到变量名最后一次声明位置，再回溯解析其类型名。
 */
const findVariableType = (document: TextDocument, variableName: string, position: Position): string | null => {
    const textBefore = document.getText({
        start: { line: 0, character: 0 },
        end: position,
    });
    const tokens = tokenize(normalizeNewlines(textBefore)).filter(t => t.kind !== 'eof');

    let lastType: string | null = null;

    for (let index = 1; index < tokens.length; index++) {
        const current = tokens[index];
        if (current.kind !== 'identifier' || current.text !== variableName)
            continue;
        if (!isDeclarationAt(tokens, index))
            continue;

        const resolved = resolveDeclaredType(tokens, index);
        if (resolved)
            lastType = resolved;
    }

    return lastType;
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

/**
 * 判断行前缀是否进入行注释（`//`）
 */
const isInsideLineComment = (linePrefix: string): boolean => {
    for (let index = 0; index + 1 < linePrefix.length; index++) {
        if (linePrefix[index] === '/' && linePrefix[index + 1] === '/')
            return true;
    }
    return false;
};

export {
    readMemberAccessVariable,
    findVariableType,
    isDeclarationAt,
    readVectorComponentCount,
    isInsideLineComment,
    declarationModifiers,
};
