import { Position, Range, TextDocument } from 'vscode-languageserver-textdocument';
import { FoldingRange } from 'vscode-languageserver';
import { tokenize, Token } from './shared.Tokenizer.js';
import { normalizedDocument } from './shared.TextUtils.js';

/**
 * 代码段对应的源语言
 */
type CodeLanguage = 'hlsl' | 'cg';

/**
 * 代码段种类
 * - program：可执行着色器程序段（HLSLPROGRAM / CGPROGRAM）
 * - include：可复用的代码包含段（HLSLINCLUDE / CGINCLUDE）
 */
type CodeBlockKind = 'program' | 'include';

/**
 * 一个嵌入在 ShaderLab 中的代码段
 */
interface CodeBlock {
    /** 起始标记，如 HLSLPROGRAM */
    readonly startKeyword: string;
    /** 结束标记，如 ENDHLSL */
    readonly endKeyword: string;
    /** 该代码段使用的着色器语言 */
    readonly language: CodeLanguage;
    /** 代码段种类 */
    readonly kind: CodeBlockKind;
    /** 起始标记所在行（0 基） */
    readonly startLine: number;
    /** 结束标记所在行（0 基） */
    readonly endLine: number;
    /** 起始标记在归一化 LF 文本中的偏移，供词法解析使用。 */
    readonly startKeywordOffset: number;
    /** 结束标记在归一化 LF 文本中的偏移。 */
    readonly endKeywordOffset: number;
    /** 起始标记的区间（不含换行） */
    readonly startKeywordRange: Range;
    /** 结束标记的区间（不含换行） */
    readonly endKeywordRange: Range;
    /** 代码体区间（位于起始标记行末与结束标记行首之间） */
    readonly bodyRange: Range;
    /** 代码体在归一化 LF 文本中的起始偏移。 */
    readonly bodyStartOffset: number;
    /** 代码体在归一化 LF 文本中的结束偏移。 */
    readonly bodyEndOffset: number;
    /** 代码体文本 */
    readonly bodyText: string;
}

/**
 * 代码段标记定义
 */
const codeBlockDefinitions: readonly {
    startKeyword: string;
    endKeyword: string;
    language: CodeLanguage;
    kind: CodeBlockKind;
}[] = [
    { startKeyword: 'HLSLPROGRAM', endKeyword: 'ENDHLSL', language: 'hlsl', kind: 'program' },
    { startKeyword: 'HLSLINCLUDE', endKeyword: 'ENDHLSL', language: 'hlsl', kind: 'include' },
    { startKeyword: 'CGPROGRAM', endKeyword: 'ENDCG', language: 'cg', kind: 'program' },
    { startKeyword: 'CGINCLUDE', endKeyword: 'ENDCG', language: 'cg', kind: 'include' },
];

/**
 * 是否为 shaderlab 文档（只有 shaderlab 文档才包含嵌入代码段）
 */
const isShaderLab = (languageId: string): boolean => languageId === 'shaderlab';

const startKeywords = new Set(codeBlockDefinitions.map(definition => definition.startKeyword));

const findBlockBoundary = (tokens: readonly Token[], from: number, keyword: string): Token | undefined => {
    for (let index = from; index < tokens.length; index++) {
        const token = tokens[index];
        if (token.kind !== 'identifier')
            continue;
        if (token.text === keyword)
            return token;

        // 支持独立标记以及与 Pass 开括号同一行的标记。
        const previous = tokens[index - 1];
        const opensPass = previous?.text === '{' && tokens[index - 2]?.text === 'Pass';
        const next = tokens[index + 1];
        if (startKeywords.has(token.text) && (token.newlineBefore || opensPass) &&
            (!next || next.newlineBefore || next.kind === 'comment'))
            return token;
    }
    return undefined;
};

/** 同行结束标记前的代码属于代码体，独立标记行的缩进则不属于代码体。 */
const getBodyOffsets = (text: string, start: Token, boundary: Token | undefined, closed: boolean) => {
    const boundaryOffset = boundary?.start ?? text.length;
    const endLineStart = boundary ? text.lastIndexOf('\n', boundaryOffset - 1) + 1 : text.length;
    const inlineEnd = closed && text.slice(endLineStart, boundaryOffset).trim().length > 0;
    const bodyEndOffset = inlineEnd ? boundaryOffset : endLineStart;
    const newline = text.indexOf('\n', start.end);
    const lineEnd = newline === -1 ? text.length : newline;
    const inlineStart = text.slice(start.end, Math.min(lineEnd, bodyEndOffset)).trim().length > 0;
    const nextLine = newline === -1 ? text.length : newline + 1;
    const bodyStartOffset = Math.min(inlineStart ? start.end : nextLine, bodyEndOffset);
    return { bodyStartOffset, bodyEndOffset };
};
/**
 * 解析文档中所有嵌入代码段
 *
 * 基于词法 token 识别起止标记：标记必然是独立标识符 token，
 * 因此不会误匹配字符串或注释中出现的同名文本。
 */
const parseCodeBlocks = (document: TextDocument, languageId: string, allowOpen = false): CodeBlock[] => {
    if (!isShaderLab(languageId))
        return [];

    const source = normalizedDocument(document);
    const text = source.getText();
    const tokens = tokenize(text).filter(t => t.kind !== 'eof');
    const blocks: CodeBlock[] = [];

    for (let index = 0; index < tokens.length; index++) {
        const token = tokens[index];
        if (token.kind !== 'identifier')
            continue;

        const definition = codeBlockDefinitions.find(d => d.startKeyword === token.text);
        if (!definition)
            continue;

        const boundary = findBlockBoundary(tokens, index + 1, definition.endKeyword);
        const closed = boundary?.text === definition.endKeyword;
        if (!closed && !allowOpen)
            continue;

        const startKeywordStart = token.start;
        const startKeywordEnd = token.end;
        const endKeywordStart = boundary?.start ?? text.length;
        const endKeywordEnd = closed && boundary ? boundary.end : endKeywordStart;

        const { bodyStartOffset, bodyEndOffset } = getBodyOffsets(text, token, boundary, closed);

        blocks.push({
            startKeyword: definition.startKeyword,
            endKeyword: definition.endKeyword,
            language: definition.language,
            kind: definition.kind,
            startLine: source.positionAt(startKeywordStart).line,
            endLine: source.positionAt(endKeywordStart).line,
            startKeywordOffset: startKeywordStart,
            endKeywordOffset: endKeywordStart,
            startKeywordRange: {
                start: source.positionAt(startKeywordStart),
                end: source.positionAt(startKeywordEnd),
            },
            endKeywordRange: {
                start: source.positionAt(endKeywordStart),
                end: source.positionAt(endKeywordEnd),
            },
            bodyRange: {
                start: source.positionAt(bodyStartOffset),
                end: source.positionAt(bodyEndOffset),
            },
            bodyStartOffset,
            bodyEndOffset,
            bodyText: text.slice(bodyStartOffset, Math.max(bodyStartOffset, bodyEndOffset)),
        });

        // 跳过代码体内部的 token，避免代码体中的关键字被当成新的起始标记
        while (index + 1 < tokens.length && tokens[index + 1].start < endKeywordEnd)
            index++;
    }

    return blocks;
};

/**
 * 判断位置是否落在某个代码段的代码体内（不含标记行）
 */
const findCodeBlockAt = (blocks: readonly CodeBlock[], position: Position): CodeBlock | null => {
    for (const block of blocks) {
        const { start, end } = block.bodyRange;
        const afterStart =
            position.line > start.line ||
            (position.line === start.line && position.character >= start.character);
        const beforeEnd =
            position.line < end.line ||
            (position.line === end.line && position.character <= end.character);
        if (afterStart && beforeEnd)
            return block;
    }
    return null;
};

/**
 * 判断位置是否落在某个代码段的起始或结束标记上
 */
const findCodeBlockMarkerAt = (blocks: readonly CodeBlock[], position: Position): { block: CodeBlock; keyword: string } | null => {
    for (const block of blocks) {
        const inStart =
            position.line === block.startKeywordRange.start.line &&
            position.character >= block.startKeywordRange.start.character &&
            position.character <= block.startKeywordRange.end.character;
        if (inStart)
            return { block, keyword: block.startKeyword };

        const inEnd =
            position.line === block.endKeywordRange.start.line &&
            position.character >= block.endKeywordRange.start.character &&
            position.character <= block.endKeywordRange.end.character;
        if (inEnd)
            return { block, keyword: block.endKeyword };
    }
    return null;
};

/**
 * 代码段折叠范围
 */
const getCodeBlockFoldingRanges = (blocks: readonly CodeBlock[]): FoldingRange[] =>
    blocks.map(block => ({
        startLine: block.startLine,
        endLine: block.endLine,
        kind: 'region',
    }));

export {
    CodeBlock,
    CodeLanguage,
    CodeBlockKind,
    codeBlockDefinitions,
    isShaderLab,
    parseCodeBlocks,
    findCodeBlockAt,
    findCodeBlockMarkerAt,
    getCodeBlockFoldingRanges,
};
