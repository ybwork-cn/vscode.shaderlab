import { OutputLine } from './shared.Formatter.js';
import { renderLine } from './shared.Spacing.js';

/**
 * 缩进计算与最终文本输出
 *
 * 层级由 token 中的括号、控制语句和预处理指令推导。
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

type IndentDepth = { braces: number; parens: number };
type ConditionalFrame = { entry: IndentDepth; ends: IndentDepth[]; hasElse: boolean };

/** 每个分支从相同深度开始，只把所有路径一致的深度传到 #endif 之后。 */
class ConditionalIndent {
    private readonly frames: ConditionalFrame[] = [];

    get level(): number { return this.frames.length; }

    advance(directive: string, depth: IndentDepth): { depth: IndentDepth; level: number } | undefined {
        if (conditionalStartDirectives.has(directive)) {
            const level = depth.braces + this.level;
            this.frames.push({ entry: depth, ends: [], hasElse: false });
            return { depth, level };
        }

        const frame = this.frames[this.level - 1];
        if (!frame)
            return undefined;
        const level = frame.entry.braces + this.level - 1;
        if (conditionalElseDirectives.has(directive)) {
            frame.ends.push(depth);
            frame.hasElse ||= directive === 'else';
            return { depth: frame.entry, level };
        }
        if (directive !== 'endif')
            return undefined;

        this.frames.pop();
        frame.ends.push(depth);
        if (!frame.hasElse)
            frame.ends.push(frame.entry);
        return {
            depth: {
                braces: frame.ends.every(end => end.braces === depth.braces) ? depth.braces : frame.entry.braces,
                parens: frame.ends.every(end => end.parens === depth.parens) ? depth.parens : frame.entry.parens,
            },
            level,
        };
    }
}

/**
 * 渲染单个逻辑行（含缩进与行尾注释对齐）
 */
const renderOutputLine = (line: OutputLine, level: number, tabSize: number, insertSpaces = true): string => {
    const depth = Math.max(0, level);
    const indent = insertSpaces ? ' '.repeat(depth * tabSize) : '\t'.repeat(depth);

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
}

/** 统计一行内的括号结构与起始符号。 */
const measureLine = (line: OutputLine): LineMetrics => {
    const first = line.tokens[0]?.text;
    return {
        opens: countOpenBraces(line),
        closes: countCloseBraces(line),
        opensParen: countOpenParens(line),
        closesParen: countCloseParens(line),
        startsWithCloseBrace: first === '}',
        startsWithCloseParen: first === ')',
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

type LocatedToken = { text: string; line: number };
const parenthesizedControls = new Set(['if', 'for', 'while', 'switch']);

/** 在同一代码段内配对分隔符，避免把表达式或块内的分号当作语句结束。 */
const matchDelimiters = (tokens: readonly LocatedToken[]): number[] => {
    const ends = new Array<number>(tokens.length).fill(-1);
    const stack: number[] = [];
    for (let index = 0; index < tokens.length; index++) {
        const { text } = tokens[index];
        if (text === '(' || text === '[' || text === '{') {
            stack.push(index);
            continue;
        }
        const opener = text === ')' ? '(' : text === ']' ? '[' : text === '}' ? '{' : '';
        if (!opener)
            continue;
        const start = stack.pop();
        if (start !== undefined && tokens[start].text === opener)
            ends[start] = index;
        else
            stack.length = 0;
    }
    return ends;
};

const readControlHeaderEnd = (tokens: readonly LocatedToken[], pairs: readonly number[], index: number): number =>
    tokens[index + 1]?.text === '(' ? pairs[index + 1] : -1;

/** 先确定内层 if 的 else 归属，再记录跨行的无花括号分支。 */
const markControlStatement = (
    tokens: readonly LocatedToken[],
    pairs: readonly number[],
    statementEnds: number[],
    changes: number[],
    index: number,
    headerEnd: number
): void => {
    const bodyStart = headerEnd + 1;
    const bodyEnd = statementEnds[bodyStart];
    if (bodyEnd < 0)
        return;

    const { text } = tokens[index];
    const following = tokens[bodyEnd + 1]?.text;
    let end = bodyEnd;
    if (text === 'if' && following === 'else') {
        end = statementEnds[bodyEnd + 1];
    } else if (text === 'do' && following === 'while') {
        const tailEnd = readControlHeaderEnd(tokens, pairs, bodyEnd + 1);
        if (tailEnd >= 0 && tokens[tailEnd + 1]?.text === ';')
            end = tailEnd + 1;
    }
    statementEnds[index] = end;

    const headerLine = tokens[headerEnd].line;
    if ((text === 'if' || text === 'else') && tokens[bodyStart].text !== '{'
        && tokens[bodyStart].line > headerLine) {
        changes[headerLine + 1]++;
        changes[tokens[bodyEnd].line + 1]--;
    }
};

/** 逆序计算语句终点，使外层控制语句可以使用内层语句的扫描结果。 */
const markBranchIndents = (tokens: readonly LocatedToken[], changes: number[]): void => {
    const pairs = matchDelimiters(tokens);
    const statementEnds = new Array<number>(tokens.length + 1).fill(-1);
    for (let index = tokens.length - 1; index >= 0; index--) {
        const { text } = tokens[index];
        const headerEnd = text === 'else' || text === 'do' ? index
            : parenthesizedControls.has(text) ? readControlHeaderEnd(tokens, pairs, index) : -1;
        if (headerEnd >= 0) {
            markControlStatement(tokens, pairs, statementEnds, changes, index, headerEnd);
        } else if (text === ';') {
            statementEnds[index] = index;
        } else if (text === '{') {
            statementEnds[index] = pairs[index];
        } else if (text === '(' || text === '[') {
            if (pairs[index] >= 0)
                statementEnds[index] = statementEnds[pairs[index] + 1];
        } else if (text !== '}' && text !== ')' && text !== ']') {
            statementEnds[index] = statementEnds[index + 1];
        }
    }
};

/** 预处理指令切断语句扫描，防止把不同编译分支里的 token 拼成一条语句。 */
const branchIndentChanges = (lines: readonly OutputLine[], codeFlags: readonly boolean[]): number[] => {
    const changes = new Array<number>(lines.length + 1).fill(0);
    let tokens: LocatedToken[] = [];
    for (const [index, line] of lines.entries()) {
        if (!codeFlags[index] || line.tokens[0]?.kind === 'preprocessor') {
            if (tokens.length > 0)
                markBranchIndents(tokens, changes);
            tokens = [];
            continue;
        }
        for (const token of line.tokens) {
            if (token.kind !== 'comment')
                tokens.push({ text: token.text, line: index });
        }
    }
    if (tokens.length > 0)
        markBranchIndents(tokens, changes);
    return changes;
};

/**
 * 按全文缩进上下文渲染，每个结果与一个逻辑行对应，可包含多行注释。
 */
const renderLogicalLines = (
    lines: readonly OutputLine[],
    codeFlags: readonly boolean[],
    tabSize: number,
    insertSpaces: boolean
): string[] => {
    const output: string[] = [];
    const branches = new ConditionalIndent();
    const changes = branchIndentChanges(lines, codeFlags);
    let branchIndent = 0;
    let depth = { braces: 0, parens: 0 };

    for (const [index, line] of lines.entries()) {
        branchIndent += changes[index];
        const directive = line.tokens[0]?.kind === 'preprocessor' ? readDirectiveName(line.tokens[0].text) : '';
        const conditionalLevel = branches.level;
        const directiveLevel = branches.advance(directive, depth);
        if (directiveLevel) {
            output.push(renderOutputLine(line, directiveLevel.level, tabSize, insertSpaces));
            depth = directiveLevel.depth;
            continue;
        }

        const metrics = measureLine(line);
        const renderLevel = computeRenderLevel(depth.braces + conditionalLevel + branchIndent, depth.parens, metrics);
        output.push(renderOutputLine(line, renderLevel, tabSize, insertSpaces));
        depth = {
            braces: depth.braces + metrics.opens - metrics.closes,
            parens: Math.max(0, depth.parens + metrics.opensParen - metrics.closesParen),
        };
    }

    return output;
};

export {
    renderLogicalLines,
    renderOutputLine,
};
