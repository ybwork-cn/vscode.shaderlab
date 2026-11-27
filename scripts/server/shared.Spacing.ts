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
        // 运算符后接左括号留空格：`= (`
        return left.kind === 'punct' && binaryOperators.has(l);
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

    // `{` 前留空格，其后不留；`}` 后留空格
    if (r === '{')
        return true;
    if (l === '{' || r === '}')
        return false;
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
 * 把一行 token 组装为文本
 */
const renderLine = (tokens: readonly Token[]): string => {
    let text = '';
    for (let index = 0; index < tokens.length; index++) {
        const token = tokens[index];
        if (index > 0) {
            const previous = tokens[index - 1];
            const beforePrevious = index > 1 ? tokens[index - 2] : null;
            if (needsSpaceBetween(previous, token, beforePrevious))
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
