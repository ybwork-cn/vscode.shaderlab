import { Position, Range, TextDocument } from 'vscode-languageserver-textdocument';
import { normalizeNewlines } from './shared.Tokenizer.js';

/** 为词法偏移提供同一份 LF 文本及对应的行列映射。 */
const normalizedDocument = (document: TextDocument): TextDocument => {
    const original = document.getText();
    if (!original.includes('\r'))
        return document;
    return TextDocument.create(document.uri, document.languageId, document.version, normalizeNewlines(original));
};

export { normalizedDocument };

/**
 * 是否为标识符字符（字母、数字、下划线）
 */
const isWordChar = (ch: string): boolean =>
    (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9') || ch === '_';

/**
 * 文本工具：把基于偏移量的解析结果转换为 LSP 的 Position/Range
 */
const textUtils = {
    /**
     * 偏移量转 Position
     */
    positionAt(document: TextDocument, offset: number): Position {
        return document.positionAt(offset);
    },

    /**
     * 偏移量区间转 Range
     */
    rangeOf(document: TextDocument, startOffset: number, endOffset: number): Range {
        return {
            start: document.positionAt(startOffset),
            end: document.positionAt(endOffset),
        };
    },

    /**
     * 获取文档全文
     */
    textOf(document: TextDocument): string {
        return document.getText();
    },

    /**
     * 获取指定区间文本
     */
    textInRange(document: TextDocument, range: Range): string {
        return document.getText(range);
    },

    /**
     * 获取某一行的文本（不含换行符）
     */
    lineText(document: TextDocument, line: number): string {
        if (line < 0 || line >= document.lineCount)
            return '';
        const text = document.getText();
        const lineStart = document.offsetAt({ line, character: 0 });
        const lineEnd = line + 1 < document.lineCount
            ? document.offsetAt({ line: line + 1, character: 0 })
            : text.length;
        // 去掉行尾换行符（\n 或 \r\n）
        let contentEnd = lineEnd;
        if (contentEnd > lineStart && text[contentEnd - 1] === '\n')
            contentEnd--;
        if (contentEnd > lineStart && text[contentEnd - 1] === '\r')
            contentEnd--;
        return text.slice(lineStart, contentEnd);
    },

    /**
     * 偏移量转行号
     */
    lineAt(document: TextDocument, offset: number): number {
        return document.positionAt(offset).line;
    },

    /**
     * 获取单词区间（用于 hover/definition 定位光标下的标识符）
     */
    wordRangeAt(document: TextDocument, position: Position): Range | null {
        const line = textUtils.lineText(document, position.line);
        const { character } = position;
        if (character > line.length)
            return null;

        let start = character;
        let end = character;
        if (character < line.length && isWordChar(line[character]))
            end = character + 1;
        else if (character > 0 && isWordChar(line[character - 1]))
            start = character - 1;
        else
            return null;

        while (start > 0 && isWordChar(line[start - 1]))
            start--;
        while (end < line.length && isWordChar(line[end]))
            end++;

        return {
            start: { line: position.line, character: start },
            end: { line: position.line, character: end },
        };
    },

    /**
     * 获取单词文本
     */
    wordAt(document: TextDocument, position: Position): string | null {
        const range = textUtils.wordRangeAt(document, position);
        if (!range)
            return null;
        return document.getText(range);
    },
};

export { textUtils, isWordChar };
