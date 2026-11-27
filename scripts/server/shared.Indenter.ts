import { OutputLine } from './shared.Formatter.js';
import { renderLine } from './shared.Spacing.js';

/**
 * 缩进计算与最终文本输出
 *
 * 层级完全由 token 中的花括号与预处理指令推导，不做文本模式匹配。
 */

/** 行内 `{` 数量（字符串是独立 token，不会误计） */
const countOpenBraces = (line: OutputLine): number =>
    line.tokens.filter(t => t.text === '{').length;

/** 行内 `}` 数量 */
const countCloseBraces = (line: OutputLine): number =>
    line.tokens.filter(t => t.text === '}').length;

/** 行内 `(` 数量（函数签名、控制语句跨行时用于续行缩进） */
const countOpenParens = (line: OutputLine): number =>
    line.tokens.filter(t => t.text === '(').length;

/** 行内 `)` 数量 */
const countCloseParens = (line: OutputLine): number =>
    line.tokens.filter(t => t.text === ')').length;

/**
 * 从预处理指令行中取出指令名（`#` 之后的字母部分）
 */
const readDirectiveName = (text: string): string => {
    const body = text.trimStart();
    let index = 1;
    while (index < body.length && (body[index] === ' ' || body[index] === '\t'))
        index++;
    const start = index;
    while (index < body.length) {
        const ch = body[index];
        const isLetter = (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z');
        if (!isLetter)
            break;
        index++;
    }
    return body.slice(start, index);
};

/** 条件编译起始指令 */
const conditionalStartDirectives = new Set(['if', 'ifdef', 'ifndef']);
/** 条件编译分支切换指令 */
const conditionalElseDirectives = new Set(['else', 'elif']);

/**
 * 预处理指令的层级调整
 * - `#if` / `#ifdef` / `#ifndef` 之后 +1
 * - `#else` / `#elif` 之前 -1，之后 +1
 * - `#endif` 之前 -1
 */
const getPreprocessorEffect = (line: OutputLine): { before: number; after: number } => {
    const first = line.tokens[0];
    if (!first || first.kind !== 'preprocessor')
        return { before: 0, after: 0 };

    const directive = readDirectiveName(first.text);

    if (conditionalStartDirectives.has(directive))
        return { before: 0, after: 1 };
    if (conditionalElseDirectives.has(directive))
        return { before: -1, after: 1 };
    if (directive === 'endif')
        return { before: -1, after: 0 };
    return { before: 0, after: 0 };
};

/**
 * 渲染单个逻辑行（含缩进与行尾注释对齐）
 */
const renderOutputLine = (line: OutputLine, level: number, tabSize: number): string => {
    const indent = ' '.repeat(Math.max(0, level) * tabSize);

    if (line.isCommentOnly)
        return indent + line.tokens[0].text;

    const codeTokens = line.tokens.filter(t => t.kind !== 'comment');
    const commentTokens = line.tokens.filter(t => t.kind === 'comment');

    const code = renderLine(codeTokens);
    if (commentTokens.length === 0)
        return indent + code;

    // 行尾注释按代码长度对齐到下一个缩进位（沿用既有对齐风格）
    const comment = commentTokens.map(t => t.text).join(' ');
    let padding = code.length % tabSize;
    if (code.length !== 0 && padding === 0)
        padding = tabSize;
    return indent + code + ' '.repeat(padding) + comment;
};

/**
 * 单行的结构计量结果
 */
interface LineMetrics {
    opens: number;
    closes: number;
    opensParen: number;
    closesParen: number;
    startsWithCloseBrace: boolean;
    startsWithCloseParen: boolean;
    isInlineEmptyBlock: boolean;
}

/**
 * 统计一行内的括号结构与起始符号
 */
const measureLine = (line: OutputLine): LineMetrics => {
    const opens = countOpenBraces(line);
    const closes = countCloseBraces(line);
    const first = line.tokens[0]?.text;
    const last = line.tokens[line.tokens.length - 1]?.text;

    return {
        opens,
        closes,
        opensParen: countOpenParens(line),
        closesParen: countCloseParens(line),
        startsWithCloseBrace: first === '}',
        startsWithCloseParen: first === ')',
        // `{ }` 同行空块：净变化为 0，且按当前层级输出
        isInlineEmptyBlock: opens === 1 && closes === 1 && first === '{' && last === '}',
    };
};

/**
 * 计算该行的输出层级
 *
 * - 行首为 `}`：先退一级
 * - 位于未闭合圆括号内：缩进一级，让多行参数与签名体区分开
 *   以 `)` 开头的是结构收尾（`) : SV_Target`、纯 `)`），与首行同层级；
 *   其余处于括号内的行（含 `uv);`）都是内容行，需要额外缩进
 */
const computeRenderLevel = (level: number, parenDepth: number, metrics: LineMetrics): number => {
    const base = metrics.startsWithCloseBrace ? level - 1 : level;
    const isParenContinuation = parenDepth > 0
        && !metrics.startsWithCloseBrace
        && !metrics.startsWithCloseParen;
    return base + (isParenContinuation ? 1 : 0);
};

/**
 * 计算所有行的缩进层级并输出最终文本
 */
const renderLines = (lines: readonly OutputLine[], inCodeFlags: readonly boolean[], tabSize: number): string => {
    const output: string[] = [];
    let level = 0;
    /** 未闭合圆括号的层数，用于多行签名/参数列表的续行缩进 */
    let parenDepth = 0;

    for (let index = 0; index < lines.length; index++) {
        const line = lines[index];
        const preprocessor = getPreprocessorEffect(line);

        // 预处理指令的层级回退先于花括号处理
        if (preprocessor.before !== 0)
            level += preprocessor.before;

        const metrics = measureLine(line);
        const renderLevel = computeRenderLevel(level, parenDepth, metrics);

        if (line.blankLinesBefore > 0)
            output.push('');

        output.push(renderOutputLine(line, renderLevel, tabSize));

        // 用本行净变化更新层级，避免重复配平
        if (!metrics.isInlineEmptyBlock)
            level += metrics.opens - metrics.closes;

        parenDepth = Math.max(0, parenDepth + metrics.opensParen - metrics.closesParen);

        if (preprocessor.after !== 0)
            level += preprocessor.after;

        if (level < 0)
            level = 0;
    }

    // 去掉尾部多余空行，保留单个结尾换行
    while (output.length > 0 && output[output.length - 1] === '')
        output.pop();

    return output.join('\n') + '\n';
};

export {
    renderLines,
    renderOutputLine,
    getPreprocessorEffect,
};
