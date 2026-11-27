import {
    CancellationToken,
    CompletionItem,
    CompletionItemKind,
    DocumentSymbol,
    Hover,
    Location,
    MarkupKind,
    Position,
    SymbolKind,
    WorkspaceSymbol,
} from 'vscode-languageserver';
import { TextDocument } from 'vscode-languageserver-textdocument';
import {
    ServerContext,
    SymbolLocation,
    getSymbolCache,
    pathToFileUri,
} from './shared.SymbolCache.js';
import { textUtils } from './shared.TextUtils.js';
import { tokenize, normalizeNewlines } from './shared.Tokenizer.js';
import { findCodeBlockAt, parseCodeBlocks } from './shared.CodeBlock.js';
import {
    readMemberAccessVariable,
    findVariableType,
} from './shared.CompletionUtils.js';
import { getBuiltinFunctionHover } from '../hlsl.Builtins.js';

/**
 * 去掉块注释行上的装饰符（块注释起止符号与行首星号）并修剪空白
 */
const stripBlockCommentDecoration = (line: string): string => {
    let start = 0;
    let end = line.length;

    // 去掉行首的 `/**`、`/*`、`*`
    while (start < end && (line[start] === ' ' || line[start] === '\t'))
        start++;
    if (line.startsWith('/**', start))
        start += 3;
    else if (line.startsWith('/*', start))
        start += 2;
    else if (line[start] === '*')
        start += 1;
    // `*` 后允许一个空格
    if (line[start] === ' ')
        start++;

    // 去掉行尾的块注释结束标记（星号 + 斜杠）
    while (end > start && (line[end - 1] === ' ' || line[end - 1] === '\t'))
        end--;
    if (end >= start + 2 && line[end - 1] === '/' && line[end - 2] === '*')
        end -= 2;

    return line.slice(start, end).trim();
};

/**
 * 从一行声明中按 token 提取类型名与变量名
 * 支持 `float4 v;`、`StructuredBuffer<float4> buf;` 等形式
 */
const readTypeAndName = (lineText: string): { typeName: string; name: string } | null => {
    const tokens = tokenize(normalizeNewlines(lineText)).filter(t => t.kind !== 'eof');
    // 去掉注释
    const code = tokens.filter(t => t.kind !== 'comment');
    if (code.length < 2)
        return null;

    const typeToken = code[0];
    if (typeToken.kind !== 'identifier')
        return null;

    // 泛型 `Type<元素>` 形式，类型名带上尖括号部分
    let cursor = 1;
    let typeName = typeToken.text;
    if (code[cursor]?.text === '<') {
        let depth = 0;
        let end = cursor;
        for (; end < code.length; end++) {
            if (code[end].text === '<')
                depth++;
            else if (code[end].text === '>') {
                depth--;
                if (depth === 0) {
                    end++;
                    break;
                }
            }
        }
        typeName += code.slice(cursor, end).map(t => t.text).join('');
        cursor = end;
    }

    const nameToken = code[cursor];
    if (!nameToken || nameToken.kind !== 'identifier')
        return null;

    return { typeName, name: nameToken.text };
};

/**
 * 提取声明上方的 /// 文档注释
 */
const extractDocComment = (document: TextDocument, symbolStartLine: number): string | null => {
    const comments: string[] = [];
    let lineNum = symbolStartLine - 1;

    while (lineNum >= 0) {
        const lineText = textUtils.lineText(document, lineNum).trim();

        if (lineText.startsWith('///')) {
            comments.unshift(lineText.substring(3).trim());
            lineNum--;
        }
        else if (lineText === '') {
            if (lineNum > 0 && textUtils.lineText(document, lineNum - 1).trim().startsWith('///'))
                lineNum--;
            else
                break;
        }
        else if (lineText.endsWith('*/')) {
            const blockComment: string[] = [];
            while (lineNum >= 0) {
                const blockLine = textUtils.lineText(document, lineNum);
                blockComment.unshift(blockLine);
                if (blockLine.includes('/**') || blockLine.includes('/*'))
                    break;
                lineNum--;
            }
            const cleanedComment = blockComment
                .join('\n')
                .split('\n')
                .map(line => stripBlockCommentDecoration(line))
                .filter(line => line.length > 0)
                .join('\n');
            if (cleanedComment)
                comments.unshift(cleanedComment);
            break;
        }
        else {
            break;
        }
    }

    return comments.length > 0 ? comments.join('\n') : null;
};

/**
 * 获取定义文本（用于 hover 展示）
 */
const getDefinitionText = (document: TextDocument, symbol: DocumentSymbol): string => {
    switch (symbol.kind) {
        case SymbolKind.Method:
        case SymbolKind.Function: {
            const startLine = symbol.range.start.line;
            let funcText = '';
            let line = startLine;
            while (line < document.lineCount) {
                const text = textUtils.lineText(document, line);
                funcText += text + '\n';
                if (text.includes('{')) {
                    funcText = funcText.split('{')[0].trim();
                    break;
                }
                line++;
            }
            return funcText || textUtils.lineText(document, startLine);
        }

        case SymbolKind.Struct:
            return `struct ${symbol.name}`;

        case SymbolKind.Variable:
        case SymbolKind.Field: {
            if (symbol.detail)
                return `${symbol.detail} ${symbol.name};`;
            // detail 缺失时，从声明行按 token 提取「类型 + 名称」
            const lineText = textUtils.lineText(document, symbol.range.start.line);
            const declaration = readTypeAndName(lineText);
            if (declaration)
                return `${declaration.typeName} ${declaration.name};`;
            return lineText.trim();
        }

        case SymbolKind.Constant:
            return textUtils.lineText(document, symbol.range.start.line).trim();

        default:
            return document.getText(symbol.range).trim();
    }
};

/**
 * 构造 hover
 */
const buildHover = (code: string, language: string, extraMarkdown?: string): Hover => {
    let value = '```' + language + '\n' + code + '\n```';
    if (extraMarkdown)
        value += '\n\n' + extraMarkdown;
    return {
        contents: {
            kind: MarkupKind.Markdown,
            value,
        },
    };
};

/**
 * 为单个符号构造 hover
 */
const buildSymbolHover = (
    context: ServerContext,
    fallbackDocument: TextDocument,
    location: SymbolLocation
): Hover => {
    const targetDocument = context.getDocument(location.uri) ?? fallbackDocument;
    const language = targetDocument.languageId === 'shaderlab' ? 'hlsl' : targetDocument.languageId;
    const defText = getDefinitionText(targetDocument, location.symbol);
    const comment = extractDocComment(targetDocument, location.symbol.range.start.line);

    const extras: string[] = [];
    if (comment)
        extras.push(`---\n${comment}`);
    if (location.uri !== fallbackDocument.uri)
        extras.push(`*Defined in: ${location.uri}*`);

    return buildHover(defText, language, extras.length > 0 ? extras.join('\n\n') : undefined);
};

/**
 * 提供 hover
 */
/**
 * 判断位置是否落在 include 路径上，并构造提示
 */
const buildIncludeHover = (
    cached: { includes: readonly { range: { start: Position; end: Position }; includePath: string; resolvedPath: string | null }[] },
    position: Position
): Hover | null => {
    for (const include of cached.includes) {
        const inRange =
            position.line === include.range.start.line &&
            position.character >= include.range.start.character &&
            position.character <= include.range.end.character;
        if (!inRange)
            continue;

        const value = include.resolvedPath
            ? `**Include File**\n\n📁 ${include.resolvedPath}`
            : `**Include File**\n\n⚠️ 无法找到文件: ${include.includePath}`;
        return { contents: { kind: MarkupKind.Markdown, value } };
    }
    return null;
};

/**
 * 提供 hover
 */
const provideHover = (
    context: ServerContext,
    document: TextDocument,
    position: Position,
    token: CancellationToken
): Hover | null => {
    const cache = getSymbolCache();
    if (!cache)
        return null;

    const cached = cache.getCachedDocument(document);

    // 1. #include 路径上显示文件信息
    const includeHover = buildIncludeHover(cached, position);
    if (includeHover)
        return includeHover;

    const word = textUtils.wordAt(document, position);
    if (!word)
        return null;

    // 2. 内置函数提示
    const builtin = getBuiltinFunctionHover(word);
    if (builtin)
        return builtin;

    // 3. 同文件内由内向外查找（局部变量、函数参数、结构体字段等）
    // findSymbolRecursion 只查询导出符号，查不到函数体内的局部声明
    const localSymbol = findSymbolInStack(document.uri, word, cached.getSymbolStack(position));
    if (localSymbol)
        return buildSymbolHover(context, document, localSymbol);

    // 4. include 链中的符号定义
    const found = cached.findSymbolRecursion(context, word, token);
    if (found)
        return buildSymbolHover(context, document, found);

    return null;
};

/**
 * 沿符号栈由内向外查找同文件定义
 * @returns 命中的符号与其所在 URI
 */
const findSymbolInStack = (
    uri: string,
    word: string,
    symbolStack: readonly DocumentSymbol[]
): SymbolLocation | null => {
    for (let index = symbolStack.length - 1; index >= 0; index--) {
        const symbol = symbolStack[index];
        const children = symbol.children ?? [];

        const target = children.find(child => child.name === word);
        if (target)
            return { uri, symbol: target };

        // 代码段内的声明（如 CGINCLUDE 组）也需要查看
        for (const group of children) {
            const nested = (group.children ?? []).find(child => child.name === word);
            if (nested)
                return { uri, symbol: nested };
        }
    }
    return null;
};

/**
 * 提供定义跳转
 */
const provideDefinition = (
    context: ServerContext,
    document: TextDocument,
    position: Position,
    token: CancellationToken
): Location[] => {
    const cache = getSymbolCache();
    if (!cache)
        return [];

    const word = textUtils.wordAt(document, position);
    if (!word)
        return [];

    const results: Location[] = [];
    const cached = cache.getCachedDocument(document);

    // 优先解析当前作用域，避免同名全局符号遮盖局部定义。
    const local = findSymbolInStack(document.uri, word, cached.getSymbolStack(position));
    if (local) {
        results.push({ uri: local.uri, range: local.symbol.selectionRange });
    }
    else {
        const ownSymbols = cached.queryExportedSymbols(symbol => symbol.name === word);
        for (const symbol of ownSymbols)
            results.push({ uri: document.uri, range: symbol.selectionRange });
    }

    // include 链（只处理文档顶级导出符号）
    cached.foreachIncludeRecursion(context, token, target => {
        const symbols = target.queryExportedSymbols(symbol => symbol.name === word);
        for (const symbol of symbols)
            results.push({ uri: target.uri, range: symbol.selectionRange });
        return true;
    });

    return results;
};

/**
 * 提供补全（结构体成员访问 `v.`）
 *
 * @returns 成员补全列表；光标位于代码段内的非成员访问位置时返回 null，
 *          由调用方交给 HLSL 补全处理（类型、关键字、内建函数）
 */
const provideCompletion = (
    document: TextDocument,
    position: Position
): CompletionItem[] | null => {
    const linePrefix = textUtils.lineText(document, position.line).substring(0, position.character);

    // 识别 `.` 成员访问，取被访问的变量名
    const variableName = readMemberAccessVariable(linePrefix);
    if (!variableName) {
        // 非成员访问：代码段内交给 HLSL 补全，控制段（Properties/Tags 等）不做补全
        const blocks = parseCodeBlocks(document, document.languageId);
        return findCodeBlockAt(blocks, position) ? null : [];
    }

    // 按 token 推断变量类型（可正确处理 `float4 a, b;`）
    const typeName = findVariableType(document, variableName, position);
    if (!typeName)
        return [];

    const cache = getSymbolCache();
    if (!cache)
        return [];

    const cached = cache.getCachedDocument(document);
    const target = cached.queryExportedSymbols(symbol => symbol.name === typeName)[0];
    if (!target)
        return [];

    return (target.children ?? []).map(field => ({
        label: field.name,
        detail: field.detail,
        kind: CompletionItemKind.Field,
    }));
};

/**
 * 提供工作区符号搜索
 */
const provideWorkspaceSymbols = async (
    context: ServerContext,
    query: string,
    token: CancellationToken,
    findFiles: () => Promise<string[]>
): Promise<WorkspaceSymbol[]> => {
    if (!query || query.length < 2)
        return [];

    const lowerQuery = query.toLowerCase();
    const results: WorkspaceSymbol[] = [];
    const cache = getSymbolCache();
    if (!cache)
        return results;

    // 扩展名过滤由 findFiles 负责（与语言注册共用同一份清单）
    const files = await findFiles();
    for (const filePath of files) {
        if (token.isCancellationRequested)
            break;

        try {
            const uri = pathToFileUri(filePath);
            const document = context.getDocument(uri);
            if (!document)
                continue;

            const cached = cache.getCachedDocument(document);
            const symbols = cached.queryExportedSymbols(symbol => symbol.name.toLowerCase().includes(lowerQuery));
            for (const symbol of symbols) {
                results.push({
                    name: symbol.name,
                    kind: symbol.kind,
                    containerName: symbol.name,
                    location: { uri, range: symbol.selectionRange },
                });
            }
        }
        catch (e) {
            console.error(`Failed to get symbols from: ${filePath}`, e);
        }
    }

    return results;
};

export {
    provideHover,
    provideDefinition,
    provideCompletion,
    provideWorkspaceSymbols,
    buildHover,
    extractDocComment,
    getDefinitionText,
    SymbolLocation,
};
