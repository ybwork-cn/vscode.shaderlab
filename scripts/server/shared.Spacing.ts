import { Token } from './shared.Tokenizer.js';

/**
 * 空格规则
 *
 * 全部判断基于 token 种类与相邻关系，不做文本正则替换。
 * 为了让每段规则可读，拆成若干小函数组合判断。
 */

/** 视为"值/表达式结尾"的 token */
const isValueEnd = (token: Token): boolean =>
    token.kind === 'identifier' || token.kind === 'number' || token.kind === 'string';

/** 二元运算符（两侧留空格） */
const binaryOperators = new Set([
    '=', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=',
    '==', '!=', '<=', '>=', '<', '>', '&&', '||',
    '+', '-', '*', '/', '%', '&', '|', '^', '<<', '>>',
]);

/** 一元前缀运算符（紧贴其后的操作数） */
const unaryPrefixOperators = new Set(['!', '~']);

/** 控制关键字：其后的 `(` 前留一个空格 */
const controlKeywords = new Set(['if', 'for', 'while', 'switch', 'return', 'else', 'do']);

/** 这些 token 之后出现的 `-`/`+` 属于一元符号 */
const unaryContextTexts = new Set(['(', '[', ',', ';', '{', '}', '?', ':']);

/** 左括号类：其右侧不加空格 */
const opensNoSpaceAfter = new Set(['(', '[', '.', '::']);

/** 右括号类：其左侧不加空格 */
const closesNoSpaceBefore = new Set([')', ']', ',', ';']);

const groupingSeparators = new Set([',', ';', '?', ':']);

/**
 * 判断 `-`/`+` 在该位置是否为一元符号
 */
const isUnarySign = (signToken: Token, before: Token | null): boolean => {
    if (signToken.text !== '-' && signToken.text !== '+')
        return false;
    if (!before)
        return true;
    if (before.kind === 'punct')
        return unaryContextTexts.has(before.text) || binaryOperators.has(before.text);
    return before.kind === 'identifier' && controlKeywords.has(before.text);
};

/**
 * 括号与分隔符相关的空格规则
 * @returns true/false 表示已确定；null 表示需继续后续判断
 */
const bracketRule = (left: Token, right: Token): boolean | null => {
    const l = left.text;
    const r = right.text;

    if (r === '(') {
        if (left.kind === 'identifier' && controlKeywords.has(l))
            return true;
        // 分隔符或二元运算符后的分组括号需要空格，如 `, (` 和 `= (`。
        return left.kind === 'punct' && (groupingSeparators.has(l) || binaryOperators.has(l));
    }

    if (closesNoSpaceBefore.has(r))
        return false;
    if (l === ';')
        return true;
    if (opensNoSpaceAfter.has(l))
        return false;
    if (l === ',')
        return true;
    return null;
};

/**
 * 花括号与冒号相关的空格规则
 */
const braceAndColonRule = (left: Token, right: Token): boolean | null => {
    const l = left.text;
    const r = right.text;

    // 冒号（语义绑定 / 三元）与三元问号两侧留空格
    if (r === ':' || l === ':' || r === '?' || l === '?')
        return true;

    // `{` 前留空格
    if (r === '{')
        return true;

    // 空块 `{}` 内部不留空格；有内容时 `{ x }` 两侧各留一个空格
    if (l === '{' && r === '}')
        return false;
    if (l === '{' || r === '}')
        return true;

    if (l === '}')
        return true;

    // 下标/特性方括号紧贴
    if (r === '[')
        return false;
    return null;
};

/**
 * 运算符相关的空格规则
 */
const operatorRule = (left: Token, right: Token, beforeLeft: Token | null): boolean | null => {
    const l = left.text;
    const r = right.text;

    if (unaryPrefixOperators.has(l))
        return false;

    // 一元正负号与其操作数之间不留空格
    if ((l === '-' || l === '+') && isUnarySign(left, beforeLeft))
        return false;

    // 二元运算符两侧留空格
    if (binaryOperators.has(r) || binaryOperators.has(l))
        return true;

    // `++` / `--` 紧贴
    if (r === '++' || r === '--' || l === '++' || l === '--')
        return false;

    return null;
};

/**
 * 判断两个相邻 token 之间是否需要空格
 */
const needsSpaceBetween = (left: Token, right: Token, beforeLeft: Token | null = null): boolean => {
    // 注释前留空格
    if (right.kind === 'comment')
        return true;

    const bracket = bracketRule(left, right);
    if (bracket !== null)
        return bracket;

    const brace = braceAndColonRule(left, right);
    if (brace !== null)
        return brace;

    const operator = operatorRule(left, right, beforeLeft);
    if (operator !== null)
        return operator;

    // 右括号后紧跟标识符留空格（`] _Cull`、`) x`）
    const l = left.text;
    if ((l === ']' || l === ')') && right.kind === 'identifier')
        return true;

    // 值与值相邻需要空格（`float a`、`float4 x`）
    return isValueEnd(left) && isValueEnd(right);
};

/**
 * 可带模板参数的 HLSL 类型名
 *
 * 只有这些类型名之后的 `<` 才按模板定界符处理，
 * 其余 `<`/`>` 仍是比较运算符，避免把 `a < b` 判成模板。
 */
const genericTypeNames = new Set([
    // 资源类型
    'Buffer', 'RWBuffer',
    'StructuredBuffer', 'RWStructuredBuffer',
    'AppendStructuredBuffer', 'ConsumeStructuredBuffer',
    'ByteAddressBuffer', 'RWByteAddressBuffer',
    'Texture1D', 'Texture1DArray',
    'Texture2D', 'Texture2DArray', 'Texture2DMS', 'Texture2DMSArray',
    'Texture3D', 'TextureCube', 'TextureCubeArray',
    'RWTexture1D', 'RWTexture1DArray',
    'RWTexture2D', 'RWTexture2DArray', 'RWTexture3D',
    'SamplerState', 'SamplerComparisonState',
    // 几何着色器流类型
    'InputPatch', 'OutputPatch', 'PointStream', 'LineStream', 'TriangleStream',
    // 泛型构造
    'vector', 'matrix',
]);

/** 模板定界符的角色 */
type TemplateDelimiter = 'open' | 'close';

/**
 * 从 `<` 向后查找配对的 `>`
 *
 * 遇到语句边界（`;`、花括号、圆括号）说明这不是模板，
 * 借此避免把比较运算误判成模板。
 */
const findTemplateClose = (tokens: readonly Token[], openIndex: number): number => {
    let depth = 1;
    for (let index = openIndex + 1; index < tokens.length; index++) {
        const text = tokens[index].text;
        if (text === '<')
            depth++;
        else if (text === '>') {
            depth--;
            if (depth === 0)
                return index;
        }
        else if (text === '>>') {
            depth -= 2;
            if (depth <= 0)
                return index;
        }
        else if (text === ';' || text === '{' || text === '}' || text === '(' || text === ')')
            return -1;
    }
    return -1;
};

/**
 * 标记一行内属于模板泛型的 `<` 与 `>`
 *
 * 判定条件：`<` 紧跟在可泛型类型名之后，且能在语句边界前找到配对的 `>`。
 * 未配对的（如 `a < b`）不标记，交回普通运算符规则处理。
 */
const markTemplateDelimiters = (tokens: readonly Token[]): (TemplateDelimiter | null)[] => {
    const marks: (TemplateDelimiter | null)[] = tokens.map(() => null);

    for (let index = 0; index < tokens.length; index++) {
        if (tokens[index].text !== '<' || marks[index] !== null)
            continue;

        const typeToken = index > 0 ? tokens[index - 1] : null;
        if (!typeToken || typeToken.kind !== 'identifier' || !genericTypeNames.has(typeToken.text))
            continue;

        const closeIndex = findTemplateClose(tokens, index);
        if (closeIndex < 0)
            continue;

        marks[index] = 'open';
        marks[closeIndex] = 'close';

        // 标记内部的嵌套定界符
        for (let inner = index + 1; inner < closeIndex; inner++) {
            const text = tokens[inner].text;
            if (text === '<')
                marks[inner] = 'open';
            else if (text === '>')
                marks[inner] = 'close';
        }
    }

    return marks;
};

/**
 * 按模板定界符决定该处是否需要空格
 * @returns true/false 表示已确定；null 表示不是模板相关位置
 */
const templateSpacing = (
    tokens: readonly Token[],
    marks: readonly (TemplateDelimiter | null)[],
    index: number
): boolean | null => {
    const current = marks[index];
    if (current === 'open')
        return false;   // `Type<`
    if (current === 'close')
        return false;   // `Arg>`

    const previous = marks[index - 1];
    if (previous === 'open')
        return false;   // `<Arg`
    if (previous === 'close')
        return isValueEnd(tokens[index]);   // `> 变量名` 留一个空格

    return null;
};

/**
 * 把一行 token 组装为文本
 */
const renderLine = (tokens: readonly Token[]): string => {
    const templateMarks = markTemplateDelimiters(tokens);

    let text = '';
    for (let index = 0; index < tokens.length; index++) {
        const token = tokens[index];
        if (index > 0) {
            const previous = tokens[index - 1];
            const beforePrevious = index > 1 ? tokens[index - 2] : null;

            const template = templateSpacing(tokens, templateMarks, index);
            const needsSpace = template === null
                ? needsSpaceBetween(previous, token, beforePrevious)
                : template;

            if (needsSpace)
                text += ' ';
        }
        text += token.text;
    }
    return text;
};

export {
    isValueEnd,
    isUnarySign,
    needsSpaceBetween,
    renderLine,
    binaryOperators,
    controlKeywords,
};
