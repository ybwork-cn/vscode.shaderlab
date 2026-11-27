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
 * 计算所有行的缩进层级并输出最终文本
 */
const renderLines = (lines: readonly OutputLine[], inCodeFlags: readonly boolean[], tabSize: number): string => {
    const output: string[] = [];
    let level = 0;

    for (let index = 0; index < lines.length; index++) {
        const line = lines[index];
        const preprocessor = getPreprocessorEffect(line);

        // 预处理指令的层级回退先于花括号处理
        if (preprocessor.before !== 0)
            level += preprocessor.before;

        const opens = countOpenBraces(line);
        const closes = countCloseBraces(line);

        // 行首为 `}` 时，该 `}` 对应"先退级再输出"
        const startsWithClose = line.tokens[0]?.text === '}';

        // `{ }` 同行空块：净变化为 0，且按当前层级输出
        const isInlineEmptyBlock = opens === 1 && closes === 1
            && line.tokens[0]?.text === '{'
            && line.tokens[line.tokens.length - 1]?.text === '}';

        const renderLevel = startsWithClose ? level - 1 : level;
        const text = renderOutputLine(line, renderLevel, tabSize);

        if (line.blankLinesBefore > 0)
            output.push('');

        output.push(text);

        // 用本行净变化更新层级，避免重复配平
        if (!isInlineEmptyBlock)
            level += opens - closes;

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
