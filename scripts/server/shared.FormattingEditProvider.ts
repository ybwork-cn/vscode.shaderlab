import { TextDocument } from 'vscode-languageserver-textdocument';
import { CancellationToken, FormattingOptions, Range, TextEdit } from 'vscode-languageserver';
import { tokenize, normalizeNewlines } from './shared.Tokenizer.js';
import {
    splitIntoLines,
    mergeEmptyBlocks,
    meaningfulTokens,
    OutputLine,
} from './shared.Formatter.js';
import { renderLines } from './shared.Indenter.js';
import { parseCodeBlocks, CodeBlock } from './shared.CodeBlock.js';

/**
 * 结构化格式化入口
 *
 * 与旧实现的区别：不再对每行文本连续套用正则替换，
 * 而是先词法分析，再按 token 关系与括号结构重建文本。
 */

/** 判断偏移量是否落在某个代码段的代码体内 */
const isInCodeBody = (blocks: readonly CodeBlock[], offset: number): boolean => {
    for (const block of blocks) {
        // 代码体偏移由 CodeBlock 记录（绝对偏移），这里用 token 偏移直接比较
        if (offset >= block.bodyStartOffset && offset <= block.bodyEndOffset)
            return true;
    }
    return false;
};

/**
 * 格式化流水线产物
 *
 * 除逻辑行外还记录"每个逻辑行来自原文的哪一行"，
 * 使区间格式化能只替换选区覆盖的行，而不必退回全文替换。
 */
interface FormatPlan {
    /** 每个逻辑行对应的原文行号（0 基），与 lines 等长 */
    readonly lineNumbers: readonly number[];
    /** 逻辑行（已合并空块） */
    readonly lines: readonly OutputLine[];
    /** 每行是否位于代码段内 */
    readonly codeFlags: readonly boolean[];
    /** 缩进宽度 */
    readonly tabSize: number;
}

/**
 * 计算归一化文本中每一行的起始偏移
 * 用于把 token 偏移换算成原文行号
 */
const collectLineStarts = (text: string): number[] => {
    const starts: number[] = [0];
    for (let index = 0; index < text.length; index++) {
        if (text[index] === '\n')
            starts.push(index + 1);
    }
    return starts;
};

/**
 * 偏移量转行号（二分查找）
 */
const lineOfOffset = (lineStarts: readonly number[], offset: number): number => {
    let low = 0;
    let high = lineStarts.length - 1;
    while (low < high) {
        const middle = (low + high + 1) >> 1;
        if (lineStarts[middle] <= offset)
            low = middle;
        else
            high = middle - 1;
    }
    return low;
};

/**
 * 计算每个逻辑行来自原文的哪一行
 *
 * 空块合并可能把一行拆成多行，拆出的行共享原行行号，
 * 因此逐行取该行所有 token 的最小 start 再换算成行号。
 */
const collectLineNumbers = (lines: readonly OutputLine[], lineStarts: readonly number[]): number[] =>
    lines.map(line => {
        let offset = -1;
        for (const token of line.tokens) {
            if (offset < 0 || token.start < offset)
                offset = token.start;
        }
        return offset < 0 ? 0 : lineOfOffset(lineStarts, offset);
    });

/**
 * 构建格式化流水线
 * @param document 文档
 * @param tabSize 缩进宽度
 * @param token 取消标记
 */
const buildFormatPlan = (
    document: TextDocument,
    tabSize: number,
    token: CancellationToken
): FormatPlan | null => {
    const sourceText = normalizeNewlines(document.getText());
    const tokens = tokenize(sourceText);

    if (token.isCancellationRequested)
        return null;

    // 代码段用于区分"代码内保留换行"与"控制段压缩空块"
    const blocks = parseCodeBlocks(document, document.languageId);
    const isCodeFile = document.languageId !== 'shaderlab';

    const lines = splitIntoLines(meaningfulTokens(tokens));

    // 每行是否位于代码段内：取该行首个 token 的偏移判断
    const codeFlags = lines.map(line => {
        if (isCodeFile)
            return true;
        const first = line.tokens[0];
        if (!first)
            return false;
        return isInCodeBody(blocks, first.start);
    });

    const merged = mergeEmptyBlocks(lines, codeFlags);

    if (token.isCancellationRequested)
        return null;

    return {
        lineNumbers: collectLineNumbers(merged, collectLineStarts(sourceText)),
        lines: merged,
        codeFlags,
        tabSize,
    };
};

/**
 * 计算整篇文档的格式化结果
 * @param document 文档
 * @param tabSize 缩进宽度
 * @param token 取消标记
 */
const formatDocument = (document: TextDocument, tabSize: number, token: CancellationToken): string | null => {
    const plan = buildFormatPlan(document, tabSize, token);
    if (plan === null)
        return null;
    return renderLines(plan.lines, plan.codeFlags, plan.tabSize);
};

/**
 * 提供整篇文档格式化编辑
 */
const provideDocumentFormattingEdits = (
    document: TextDocument,
    options: FormattingOptions,
    token: CancellationToken
): TextEdit[] | null => {
    const newText = formatDocument(document, options.tabSize, token);
    if (newText === null)
        return null;

    const fullRange: Range = {
        start: document.positionAt(0),
        end: document.positionAt(document.getText().length),
    };
    return [{ range: fullRange, newText }];
};

/**
 * 计算每个逻辑行在渲染文本中的起始行下标
 * 逻辑行前的 blankLinesBefore 会额外占一行
 */
const collectRenderedLineStarts = (lines: readonly OutputLine[]): number[] => {
    const starts: number[] = [];
    let cursor = 0;
    for (const line of lines) {
        if (line.blankLinesBefore > 0)
            cursor++;
        starts.push(cursor);
        cursor++;
    }
    return starts;
};

/**
 * 找出与选区重叠的逻辑行区间
 *
 * 以原文行号为基准：选区覆盖的原文行 [selStart, selEnd] 内的逻辑行即为待格式化行。
 * 选区落在空行上时向前吸附到最近一条有内容的逻辑行，保证"选中空白处按格式化"有合理效果。
 */
const findLogicalLineSpan = (
    document: TextDocument,
    lineNumbers: readonly number[],
    range: Range
): { first: number; last: number } | null => {
    if (lineNumbers.length === 0)
        return null;

    const lastLineIndex = document.lineCount - 1;
    const selStart = Math.max(0, Math.min(range.start.line, lastLineIndex));
    const selEnd = Math.max(selStart, Math.min(range.end.line, lastLineIndex));

    let first = -1;
    let last = -1;
    for (let index = 0; index < lineNumbers.length; index++) {
        const line = lineNumbers[index];
        if (line < selStart || line > selEnd)
            continue;
        if (first < 0)
            first = index;
        last = index;
    }

    // 选区全是空行（没有对应逻辑行）：吸附到最近的上一行
    if (first < 0) {
        for (let index = lineNumbers.length - 1; index >= 0; index--) {
            if (lineNumbers[index] <= selStart) {
                first = index;
                last = index;
                break;
            }
        }
    }

    // 仍然找不到（选区首行之前没有任何内容）：退化为首个逻辑行
    if (first < 0) {
        first = 0;
        last = 0;
    }

    return { first, last };
};

/**
 * 提供区间格式化编辑
 *
 * 只替换选区覆盖的原文整行，不再等同全文替换：
 * 全文替换会让"格式化选区"改写整个文档，破坏撤销栈与折叠/光标状态。
 * 缩进层级仍按整篇推导，保证局部结果与全文格式化一致。
 */
const provideRangeFormattingEdits = (
    document: TextDocument,
    range: Range,
    options: FormattingOptions,
    token: CancellationToken
): TextEdit[] | null => {
    const plan = buildFormatPlan(document, options.tabSize, token);
    if (plan === null)
        return null;

    const span = findLogicalLineSpan(document, plan.lineNumbers, range);
    if (!span)
        return [];

    // 缩进层级依赖前文，因此先渲染全文再截取选中行
    const renderedLines = renderLines(plan.lines, plan.codeFlags, plan.tabSize).split('\n');
    // renderLines 末尾固定补一个换行，split 后最后一行为空串
    if (renderedLines.length > 0 && renderedLines[renderedLines.length - 1] === '')
        renderedLines.pop();

    const renderStarts = collectRenderedLineStarts(plan.lines);
    const sliceStart = renderStarts[span.first];
    const sliceEnd = span.last + 1 < renderStarts.length
        ? renderStarts[span.last + 1]
        : renderedLines.length;

    const replacement = renderedLines.slice(sliceStart, sliceEnd);
    if (replacement.length === 0)
        return [];

    // 替换范围按"整行"对齐：从选区首行行首到末行下一行行首
    const firstLine = plan.lineNumbers[span.first];
    const lastLine = plan.lineNumbers[span.last];
    const endsAtDocumentEnd = lastLine + 1 >= document.lineCount;

    const replaceStart = { line: firstLine, character: 0 };
    const replaceEnd = endsAtDocumentEnd
        ? document.positionAt(document.getText().length)
        : { line: lastLine + 1, character: 0 };

    // 被替换区间以换行结尾时，替换文本也要以换行结尾，避免与后续行粘连
    const newText = replacement.join('\n') + (endsAtDocumentEnd ? '' : '\n');

    return [{ range: { start: replaceStart, end: replaceEnd }, newText }];
};

export {
    formatDocument,
    buildFormatPlan,
    provideDocumentFormattingEdits,
    provideRangeFormattingEdits,
    findLogicalLineSpan,
};
