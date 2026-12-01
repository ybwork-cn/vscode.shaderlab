import { TextDocument } from 'vscode-languageserver-textdocument';
import { CancellationToken, FormattingOptions, Range, TextEdit } from 'vscode-languageserver';
import { tokenize } from './shared.Tokenizer.js';
import { splitIntoLines, mergeEmptyBlocks, meaningfulTokens, OutputLine } from './shared.Formatter.js';
import { renderLogicalLines } from './shared.Indenter.js';
import { parseCodeBlocks, CodeBlock } from './shared.CodeBlock.js';
import { normalizedDocument } from './shared.TextUtils.js';

/** 判断归一化后的偏移是否位于嵌入代码段的代码体内。 */
const isInCodeBody = (blocks: readonly CodeBlock[], offset: number): boolean =>
    blocks.some(block => offset >= block.bodyStartOffset && offset < block.bodyEndOffset);

interface SourceLineSpan {
    readonly first: number;
    readonly last: number;
}

interface FormatPlan {
    readonly lines: readonly OutputLine[];
    readonly codeFlags: readonly boolean[];
    /** 各逻辑行覆盖的原文行，含多行 token 占用的全部行。 */
    readonly sourceSpans: readonly SourceLineSpan[];
}

const buildFormatPlan = (document: TextDocument, token: CancellationToken): FormatPlan | null => {
    if (token.isCancellationRequested)
        return null;

    const source = normalizedDocument(document);
    const tokens = tokenize(source.getText());
    const blocks = parseCodeBlocks(source, source.languageId);
    const isCodeFile = source.languageId !== 'shaderlab';
    const lines = splitIntoLines(meaningfulTokens(tokens));
    const isCodeLine = (line: OutputLine): boolean => isCodeFile || isInCodeBody(blocks, line.tokens[0].start);
    const merged = mergeEmptyBlocks(lines, lines.map(isCodeLine));

    if (token.isCancellationRequested)
        return null;

    return {
        lines: merged,
        codeFlags: merged.map(isCodeLine),
        sourceSpans: merged.map(({ tokens }) => ({
            first: source.positionAt(tokens[0].start).line,
            last: source.positionAt(tokens[tokens.length - 1].end - 1).line,
        })),
    };
};

/** 保留被编辑区间的换行风格，新插入的换行默认沿用文档风格。 */
const applyLineEndings = (text: string, document: TextDocument, range: Range): string => {
    const eolPattern = /\r\n|\r|\n/;
    const local = document.getText(range).match(eolPattern);
    const eol = (local ?? document.getText().match(eolPattern))?.[0] ?? '\n';
    return eol === '\n' ? text : text.replace(/\n/g, eol);
};

/** 在统一缩进上下文中渲染逻辑行，空白行只在选区内部插入。 */
const renderSpan = (
    plan: FormatPlan,
    options: FormattingOptions,
    first: number,
    end: number,
    includeLeadingBlank = false
): string => {
    const rendered = renderLogicalLines(plan.lines, plan.codeFlags, options.tabSize, options.insertSpaces);
    return rendered.slice(first, end).map((line, index) => {
        const keepBlank = (index > 0 || includeLeadingBlank) && plan.lines[first + index].blankLinesBefore > 0;
        return keepBlank ? '\n' + line : line;
    }).join('\n');
};

/** 计算全文格式化结果，默认使用空格缩进。 */
const formatDocument = (
    document: TextDocument,
    tabSize: number,
    token: CancellationToken,
    insertSpaces = true
): string | null => {
    const plan = buildFormatPlan(document, token);
    if (!plan)
        return null;

    const text = renderSpan(plan, { tabSize, insertSpaces }, 0, plan.lines.length, true);
    return text + '\n';
};

/** 提供整篇文档格式化编辑。 */
const provideDocumentFormattingEdits = (
    document: TextDocument,
    options: FormattingOptions,
    token: CancellationToken
): TextEdit[] | null => {
    const newText = formatDocument(document, options.tabSize, token, options.insertSpaces);
    if (newText === null)
        return null;

    const fullRange: Range = {
        start: document.positionAt(0),
        end: document.positionAt(document.getText().length),
    };
    return [{ range: fullRange, newText }];
};

/** 只选择与选区相交的逻辑行，再纳入共享原文行的其他逻辑行。 */
const findLogicalLineSpan = (
    document: TextDocument,
    sourceSpans: readonly SourceLineSpan[],
    range: Range
): SourceLineSpan | null => {
    if (sourceSpans.length === 0)
        return null;

    const lastLineIndex = document.lineCount - 1;
    const selStart = Math.max(0, Math.min(range.start.line, lastLineIndex));
    const endsAtNextLine = range.end.character === 0 && range.end.line > range.start.line;
    const selEnd = Math.max(selStart, Math.min(range.end.line - Number(endsAtNextLine), lastLineIndex));

    let first = sourceSpans.findIndex(span => span.last >= selStart);
    if (first < 0 || sourceSpans[first].first > selEnd)
        return null;

    let last = first;
    while (first > 0 && sourceSpans[first - 1].last >= sourceSpans[first].first)
        first--;
    while (last + 1 < sourceSpans.length &&
        sourceSpans[last + 1].first <= Math.max(selEnd, sourceSpans[last].last))
        last++;

    return { first, last };
};

/** 按整行生成选区编辑，包含跨行注释首尾，避免只替换其中一部分。 */
const provideRangeFormattingEdits = (
    document: TextDocument,
    range: Range,
    options: FormattingOptions,
    token: CancellationToken
): TextEdit[] | null => {
    const plan = buildFormatPlan(document, token);
    if (!plan)
        return null;

    const span = findLogicalLineSpan(document, plan.sourceSpans, range);
    if (!span)
        return [];

    const firstLine = plan.sourceSpans[span.first].first;
    const lastLine = plan.sourceSpans[span.last].last;
    const hasTrailingNewline = lastLine + 1 < document.lineCount;
    const editRange = {
        start: { line: firstLine, character: 0 },
        end: hasTrailingNewline
            ? { line: lastLine + 1, character: 0 }
            : document.positionAt(document.getText().length),
    };
    const replacement = renderSpan(plan, options, span.first, span.last + 1);
    const newText = applyLineEndings(replacement + (hasTrailingNewline ? '\n' : ''), document, editRange);
    return [{ range: editRange, newText }];
};

export { formatDocument, provideDocumentFormattingEdits, provideRangeFormattingEdits };
