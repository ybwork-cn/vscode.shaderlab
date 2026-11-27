import { Token } from './shared.Tokenizer.js';

/**
 * 逻辑行切分与空块处理
 *
 * 断行依据 token 的语法角色，不做文本正则替换。
 */

/**
 * 一个逻辑输出行
 */
interface OutputLine {
    tokens: Token[];
    /** 整行只有注释 */
    isCommentOnly: boolean;
    /** 该行前的空行数量 */
    blankLinesBefore: number;
}

/** 去掉 eof */
const meaningfulTokens = (tokens: readonly Token[]): Token[] =>
    tokens.filter(t => t.kind !== 'eof');

/**
 * 判断某位置是否位于圆括号深度内
 * 圆括号内的 `;` 不结束语句（`for (a; b; c)` 场景）
 */
const isInsideParens = (tokens: readonly Token[], upto: number): boolean => {
    let depth = 0;
    for (let index = 0; index < upto; index++) {
        const text = tokens[index].text;
        if (text === '(')
            depth++;
        else if (text === ')')
            depth--;
    }
    return depth > 0;
};

/**
 * 构建一个独立成行的 OutputLine
 */
const standalone = (tokens: Token[], blankLinesBefore: number): OutputLine => ({
    tokens,
    isCommentOnly: tokens.every(t => t.kind === 'comment'),
    blankLinesBefore,
});

/**
 * 判断 `}` 是否应留在当前行（与其 `{` 同行输入的单行块）
 */
const keepsCloseOnSameLine = (current: readonly Token[], token: Token): boolean =>
    current.some(t => t.text === '{') && !token.newlineBefore;

/**
 * 判断 `{` 是否应留在当前行（`Tags {` 形式的块头：输入中 `{` 未换行）
 */
const keepsBraceOnSameLine = (current: readonly Token[], token: Token): boolean =>
    current.length > 0 && !token.newlineBefore;

/**
 * 行切分的游标状态
 */
interface SplitState {
    lines: OutputLine[];
    current: Token[];
    pendingBlank: number;
}

const flush = (state: SplitState): void => {
    if (state.current.length === 0)
        return;
    state.lines.push({
        tokens: state.current,
        isCommentOnly: state.current.every(t => t.kind === 'comment'),
        blankLinesBefore: state.pendingBlank,
    });
    state.current = [];
    state.pendingBlank = 0;
};

/**
 * 处理 `}` 分支
 * @returns 消费的额外 token 数（0 或 1）
 */
const handleCloseBrace = (state: SplitState, token: Token, next: Token | undefined): number => {
    // 单行块内的 `}` 留在当前行
    if (keepsCloseOnSameLine(state.current, token)) {
        state.current.push(token);
        return 0;
    }

    flush(state);
    const blank = token.newlineBefore ? token.blankLinesBefore : 0;
    const isTrailing = next && (next.text === ';' || (next.kind === 'comment' && !next.newlineBefore));
    if (isTrailing) {
        state.lines.push(standalone([token, next], blank));
        return 1;
    }
    state.lines.push(standalone([token], blank));
    return 0;
};

/**
 * 处理 `{` 分支
 * @returns 消费的额外 token 数（0 或 1）
 */
const handleOpenBrace = (state: SplitState, token: Token, next: Token | undefined): number => {
    // `{ }` 空块与前面内容同行
    const isImmediatelyEmpty = next && next.text === '}' && !next.newlineBefore;
    if (isImmediatelyEmpty) {
        if (token.newlineBefore) {
            flush(state);
            state.pendingBlank = token.blankLinesBefore;
        }
        state.current.push(token, next);
        return 1;
    }

    // 块头 `Tags {`：保持同行
    if (keepsBraceOnSameLine(state.current, token)) {
        state.current.push(token);
        return 0;
    }

    // 独立成行的 `{`
    flush(state);
    state.pendingBlank = token.newlineBefore ? token.blankLinesBefore : 0;
    state.current = [token];
    return 0;
};

/**
 * 处理 `;` 分支
 * @returns 消费的额外 token 数（0 或 1）
 */
const handleSemicolon = (state: SplitState, tokens: readonly Token[], index: number): number => {
    const next = tokens[index + 1];
    const isTrailing = next && next.kind === 'comment' && !next.newlineBefore;
    if (isTrailing)
        state.current.push(next);
    flush(state);
    return isTrailing ? 1 : 0;
};

/**
 * 把 token 流切分为逻辑行
 *
 * 断行依据 token 的语法角色：
 * - 预处理指令、行首注释各自独占一行
 * - `}` 结束块并独占一行（`};` 保留分号同行）
 * - `{` 开启新块：前面有内容则断行；`{ }` 空块与前面的内容同行
 * - `;` 结束一条语句（圆括号内除外）
 * - 行尾注释归入当前行
 * - 其余情况沿用输入的换行（保留用户分行意图）
 */
const splitIntoLines = (tokens: readonly Token[]): OutputLine[] => {
    const state: SplitState = { lines: [], current: [], pendingBlank: 0 };

    for (let index = 0; index < tokens.length; index++) {
        const token = tokens[index];
        const next = tokens[index + 1];

        // 预处理指令独占一行
        if (token.kind === 'preprocessor') {
            flush(state);
            const blank = token.newlineBefore ? token.blankLinesBefore : 0;
            state.lines.push(standalone([token], blank));
            continue;
        }

        // 行首注释独占一行
        if (token.kind === 'comment' && token.newlineBefore) {
            flush(state);
            state.lines.push(standalone([token], token.blankLinesBefore));
            continue;
        }

        if (token.text === '}') {
            index += handleCloseBrace(state, token, next);
            continue;
        }

        if (token.text === '{') {
            index += handleOpenBrace(state, token, next);
            continue;
        }

        // 沿用输入换行
        if (token.newlineBefore) {
            flush(state);
            state.pendingBlank = token.blankLinesBefore;
        }

        state.current.push(token);

        // `;` 结束语句（圆括号内、以及块未闭合时不断行）
        const hasUnclosedBrace = state.current.some(t => t.text === '{');
        if (token.text === ';' && !hasUnclosedBrace && !isInsideParens(tokens, index)) {
            index += handleSemicolon(state, tokens, index);
            continue;
        }

        // 行尾注释结束当前行
        if (token.kind === 'comment')
            flush(state);
    }

    flush(state);
    return state.lines;
};

/**
 * 行内的 `{ }` 空块位置
 */
const findInlineEmptyBlock = (tokens: readonly Token[]): number => {
    for (let index = 0; index < tokens.length; index++) {
        if (tokens[index].text === '{' && tokens[index + 1]?.text === '}')
            return index;
    }
    return -1;
};

/**
 * 把一个含 `{ }` 的行按区域拆成若干行
 */
const expandEmptyBlockLine = (
    line: OutputLine,
    openIndex: number,
    inCode: boolean
): OutputLine[] => {
    const before = line.tokens.slice(0, openIndex);
    const openToken = line.tokens[openIndex];
    const closeToken = line.tokens[openIndex + 1];
    const after = line.tokens.slice(openIndex + 2);

    if (inCode) {
        // 代码段：`{` 与 `}` 各自成行
        const result: OutputLine[] = [];
        if (before.length > 0)
            result.push(standalone(before, line.blankLinesBefore));
        result.push(standalone([openToken], before.length > 0 ? 0 : line.blankLinesBefore));
        result.push(standalone([closeToken, ...after], 0));
        return result;
    }

    // 控制段：与前文同行
    return [standalone([...before, openToken, closeToken, ...after], line.blankLinesBefore)];
};

/**
 * 空块 `{ }` 的区域处理：
 * - 控制段保持紧凑，与前面的内容同行
 * - 代码段展开为 `{` / `}` 各占一行
 */
const mergeEmptyBlocks = (lines: OutputLine[], inCodeFlags: boolean[]): OutputLine[] => {
    const result: OutputLine[] = [];

    for (let index = 0; index < lines.length; index++) {
        const line = lines[index];
        const openIndex = findInlineEmptyBlock(line.tokens);

        if (openIndex < 0)
            result.push(line);
        else
            result.push(...expandEmptyBlockLine(line, openIndex, inCodeFlags[index] ?? false));
    }

    return result;
};

export {
    OutputLine,
    splitIntoLines,
    mergeEmptyBlocks,
    meaningfulTokens,
    findInlineEmptyBlock,
};
