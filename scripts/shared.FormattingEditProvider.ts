import $ from './$.js';
import * as vscode from 'vscode';

type Line = {
    content: string;
    comment: string;
    indent: number;
    // 是否位于代码段内（HLSLPROGRAM、CGPROGRAM、HLSLINCLUDE、CGINCLUDE，或 hlsl 文件整体）
    inCode: boolean;
};

// 代码段起止标记
const codeBlockStartRegex = /^\s*(?:HLSLPROGRAM|CGPROGRAM|HLSLINCLUDE|CGINCLUDE)\b/i;
const codeBlockEndRegex = /^\s*(?:ENDHLSL|ENDCG)\b/i;

// 字符串占位，避免字符串内的 `{`、`}`、`;` 参与换行规则
const stringPlaceholderPrefix = '__shaderLabString__';
const stringPlaceholderRegex = /__shaderLabString__(\d*)__end__/gm;

const protectStrings = (text: string): { text: string; strings: string[] } => {
    const strings: string[] = [];
    const result = text.replace(/".*?"/gm, v => {
        strings.push(v);
        return `${stringPlaceholderPrefix}${strings.length - 1}__end__`;
    });
    return { text: result, strings };
};

const restoreStrings = (text: string, strings: string[]): string => {
    if (strings.length === 0)
        return text;
    return text.replace(stringPlaceholderRegex, (_, v1) => strings[v1]);
};

const splitLineAndComment = (text: string): Line => {
    const commentIndex = text.indexOf('//');
    return {
        content: commentIndex === -1 ? text.trim() : text.slice(0, commentIndex).trim(),
        comment: commentIndex === -1 ? '' : text.slice(commentIndex).trim(),
        indent: 0,
        inCode: false,
    };
};

const replaceByLine = (lines: Line[], regex: RegExp, asyncFn: (v: string, ...others: string[]) => string): void => {
    const result: Line[] = [];
    lines.forEach(line => {
        const protectedLine = protectStrings(line.content);
        line.content = restoreStrings($.replace(protectedLine.text, regex, asyncFn), protectedLine.strings);
        const splitContents = line.content.split('\n');
        if (splitContents.length == 1)
            result.push(line);
        else {
            const newLines: Line[] = [];
            for (let j = 0; j < splitContents.length; j++) {
                newLines.push({
                    content: splitContents[j],
                    comment: '',
                    indent: 0,
                    inCode: line.inCode,
                });
            }
            newLines.at(-1).comment = line.comment;
            result.push(...newLines);
        }
    });
    lines.length = 0;
    lines.push(...result);
};

/**
 * 标记每行是否位于代码段内
 * - hlsl 文件（.hlsl/.hlsli/.cginc/.compute）整体都是代码
 * - shaderlab 文件只把 HLSLPROGRAM、CGPROGRAM、HLSLINCLUDE、CGINCLUDE 之间的行视为代码
 */
const markCodeLines = (lines: Line[], wholeFileIsCode: boolean): void => {
    let inCode = wholeFileIsCode;
    for (const line of lines) {
        if (!wholeFileIsCode) {
            if (codeBlockStartRegex.test(line.content))
                inCode = true;
            else if (codeBlockEndRegex.test(line.content))
                inCode = false;
        }
        line.inCode = inCode;
    }
};

/**
 * 处理空块 `{}`：
 * - 代码段内保留换行（`{` 与 `}` 各占一行）
 * - 控制段内压缩为紧凑形式，并在前面补一个空格
 *   （如 `Properties {}`、`_MainTex("Source albedo", 2D) = "white" {}`）
 */
const formatEmptyBlocks = (lines: Line[]): void => {
    const result: Line[] = [];
    for (const line of lines) {
        if (!line.content.includes('{}')) {
            result.push(line);
            continue;
        }

        // 字符串内的花括号不参与处理
        const protectedLine = protectStrings(line.content);
        let content = protectedLine.text;

        content = line.inCode
            ? content.replaceAll(/\{\}/g, '{\n}')
            : content.replaceAll(/(\S)\{\}/g, (v, v1) => `${v1} {}`);

        content = restoreStrings(content, protectedLine.strings);

        const splitContents = content.split('\n');
        for (let i = 0; i < splitContents.length; i++) {
            result.push({
                content: splitContents[i],
                comment: i === splitContents.length - 1 ? line.comment : '',
                indent: 0,
                inCode: line.inCode,
            });
        }
    }
    lines.length = 0;
    lines.push(...result);
};

const formatLine = (line: Line): void => {
    let stringIndex = 0;
    const strings: string[] = [];
    let text = line.content;
    text = $.replace(text, /".*?"/gm, (v) => {
        strings.push(v);
        return `__string__${stringIndex++}__endstring__`;
    });

    text = $.replace(text, /\t/gm, () => ' ');

    text = $.replace(text, /[)\w]( *[+\-*/]?= *)[(\w]/gm, (v, v1) => v.replace(v1, ` ${v1.trim()} `));
    text = $.replace(text, /[&|]{2}/gm, (v) => ` ${v} `);
    text = $.replace(text, /[)\w]([<>=!]=?)[(\w]/gm, (v, v1) => v.replace(v1, ` ${v1} `));
    text = $.replace(text, /[)\w]( *[+\-*/] *)[(\w]/gm, (v, v1) => v.replace(v1, ` ${v1} `));
    text = $.replace(text, /:/gm, () => ` : `);
    text = $.replace(text, /\?/gm, () => ` ? `);
    text = $.replace(text, /([+\-*/])-/gm, (v, v1) => v.replace(v1, `${v1} `));
    text = $.replace(text, /\)([+\-*/])/gm, (v, v1) => v.replace(v1, ` ${v1}`));
    text = $.replace(text, /if\s*\(/gm, () => `if (`);
    text = $.replace(text, /for\s*\(/gm, () => `for (`);
    text = $.replace(text, /while\s*\(/gm, () => `while (`);
    text = $.replace(text, /switch\s*\(/gm, () => `switch (`);

    text = $.replace(text, / *;/gm, () => '; ');
    text = $.replace(text, / *, */gm, () => ', ');
    text = $.replace(text, /\( */gm, () => '(');
    text = $.replace(text, /\S+( *\))/gm, (v, v1) => v.replace(v1, `)`));
    text = $.replace(text, /\) *{/gm, () => ')\n{');
    text = $.replace(text, /(\};\s*?)\S+/gm, (v, v1) => v.replace(v1, '}\n'));
    text = $.replace(text, /^ +/gm, () => '');
    text = $.replace(text, / +$/gm, () => '');

    text = $.replace(text, /\S+( +)(\/\/)?/gm, (v, v1, v2) => {
        if (v2 == undefined)
            return v.replace(v1, ` `);
        else
            return v;
    });

    text = $.replace(text, /__string__(\d*)__endstring__/gm, (_, v1) => strings[v1]);

    text = $.replace(text, / +$/gm, () => '');

    line.content = text;
};

// eslint-disable-next-line complexity
const ResetTabs = (lines: Line[], tabSize: number): string => {
    let tabLevel = 0;
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const lineText = line.content;
        const isBlockStart = lineText.startsWith('{');
        const isBlockEnd = lineText.startsWith('}');
        const isInlineBlock = lineText.startsWith('{') && lineText.endsWith('}');

        const isPreDefIf = lineText.startsWith('#if');
        const isPreDefElif = lineText.startsWith('#elif');
        const isPreDefElse = lineText.startsWith('#else');
        const isPreDefEndIf = lineText.startsWith('#endif');
        const isPreDefStart = isPreDefIf || isPreDefElif || isPreDefElse;
        const isPreDefEnd = isPreDefElif || isPreDefElse || isPreDefEndIf;

        if (isBlockEnd || isPreDefEnd)
            tabLevel--;
        let curTabLevel = tabLevel;
        if (i > 0 && !isBlockStart) {
            if (/^\s*if|else\b/.test(lines[i - 1].content))
                curTabLevel++;
            if (/^[?:]/.test(line.content))
                curTabLevel++;
        }
        if (tabLevel > 0 && line.content.length + line.comment.length > 0)
            line.indent = curTabLevel * tabSize;
        if (isBlockStart && !isInlineBlock || isPreDefStart)
            tabLevel++;
    }

    let text = "";
    for (const line of lines) {
        text += ' '.repeat(line.indent) + line.content;
        let padding = line.content.length % tabSize;
        if (line.content.length !== 0 && padding === 0)
            padding = tabSize;
        const comment = line.comment.trimEnd();
        if (comment.length > 0)
            text += ' '.repeat(padding) + comment;
        text += '\n';
    }

    text = $.replace(text, /\n+$/, () => '\n');

    return text;
};

const provideDocumentFormattingEdits = (document: vscode.TextDocument, options: vscode.FormattingOptions, token: vscode.CancellationToken): vscode.ProviderResult<vscode.TextEdit[]> => {
    const sourceText = document.getText();
    const fullRange = new vscode.Range(
        document.positionAt(0),
        document.positionAt(sourceText.length)
    );

    const text = $.replace(sourceText, /\r\n/g, () => '\n');

    const lines: Line[] = text
        .replaceAll(/\r/g, '')
        .split('\n')
        .map(splitLineAndComment);

    if (token.isCancellationRequested)
        return null;

    markCodeLines(lines, document.languageId !== 'shaderlab');

    replaceByLine(lines, /(\s*{\s*)/gm, (v, v1) => v.replace(v1, '{'));
    replaceByLine(lines, /(\s*}\s*)/gm, (v, v1) => v.replace(v1, '}'));

    replaceByLine(lines, /(;).+/gm, (v, v1) => v.replace(v1, ';\n'));

    formatEmptyBlocks(lines);
    replaceByLine(lines, /.+({)(?!\s*})/gm, (v, v1) => v.replace(v1, '\n{'));
    replaceByLine(lines, /({)(?!\s*}|$)/gm, (v, v1) => v.replace(v1, '{\n'));
    replaceByLine(lines, /(?<!{\s*)(?<=.)(})/gm, (v, v1) => v.replace(v1, '\n}'));
    replaceByLine(lines, /(})(?!;).+/gm, (v, v1) => v.replace(v1, '}\n'));

    if (token.isCancellationRequested)
        return null;

    for (let index = 0; index < lines.length; index++) {
        formatLine(lines[index]);
        if (token.isCancellationRequested)
            return null;
    }

    const newText = ResetTabs(lines, options.tabSize);
    if (token.isCancellationRequested)
        return null;

    const textEdit = new vscode.TextEdit(fullRange, newText);
    return [textEdit];
};

const provider: vscode.DocumentFormattingEditProvider = {
    provideDocumentFormattingEdits
};

/**
 * 格式化工具
 */
const registerDocumentFormattingEditProvider = (selector: vscode.DocumentSelector, context: vscode.ExtensionContext) => {
    const documentFormattingEditProvider = vscode.languages.registerDocumentFormattingEditProvider(
        selector,
        provider
    );
    context.subscriptions.push(documentFormattingEditProvider);
};

export { registerDocumentFormattingEditProvider };
