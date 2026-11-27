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
    readMemberAccess,
    findMemberAccessType,
    findVariableDeclarationPosition,
    isInsideComment,
} from './shared.CompletionUtils.js';
import { getBuiltinFunctionHover } from '../hlsl.Builtins.js';
import { readCallTypes, matchesParameterTypes } from './shared.OverloadHover.js';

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
            const text = normalizeNewlines(document.getText(symbol.range));
            let parenDepth = 0;
            for (const token of tokenize(text)) {
                if (token.kind !== 'punct')
                    continue;
                if (token.text === '(')
                    parenDepth++;
                else if (token.text === ')')
                    parenDepth--;
                else if (token.text === '{' && parenDepth === 0)
                    return text.slice(0, token.start).trim();
            }
            return text.trim();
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
    const localSymbol = findSymbolInStack(document, word, position, cached.getSymbolStack(position));
    const found = localSymbol ?? cached.findSymbolRecursion(context, word, token, position);
    if (!found)
        return null;
    if (isFunctionSymbol(found.symbol))
        return buildOverloadHover(context, document, token, position, found);
    return buildSymbolHover(context, document, found);
};

const isFunctionSymbol = (symbol: DocumentSymbol): boolean =>
    symbol.kind === SymbolKind.Method || symbol.kind === SymbolKind.Function;

/** 只在唯一精确匹配时显示单个重载，无法消歧时列出候选签名。 */
const buildOverloadHover = (
    context: ServerContext, document: TextDocument, token: CancellationToken,
    position: Position, found: SymbolLocation
): Hover => {
    const wordRange = textUtils.wordRangeAt(document, position);
    const cached = getSymbolCache()?.getCachedDocument(document);
    if (!wordRange || !cached)
        return buildSymbolHover(context, document, found);

    const matchesName = (symbol: DocumentSymbol) => symbol.name === found.symbol.name && isFunctionSymbol(symbol);
    const candidates: SymbolLocation[] = [];
    for (const symbol of cached.getVisibleExports(position).filter(matchesName))
        candidates.push({ uri: document.uri, symbol });
    cached.foreachIncludeRecursion(context, token, target => {
        for (const symbol of target.queryExportedSymbols(matchesName))
            candidates.push({ uri: target.uri, symbol });
        return true;
    }, position);
    if (candidates.length < 2 || !candidates.some(candidate => candidate.symbol === found.symbol))
        return buildSymbolHover(context, document, found);

    const withDocuments = readOverloadDocuments(context, document, candidates);
    const exact = findExactOverload(document, wordRange.end, candidates, withDocuments);
    if (exact)
        return buildSymbolHover(context, document, exact);
    const signatures = withDocuments.map(({ candidate, source }) => getDefinitionText(source, candidate.symbol));
    return buildHover([...new Set(signatures)].join('\n'), document.languageId === 'cg' ? 'cg' : 'hlsl');
};

const readOverloadDocuments = (context: ServerContext, document: TextDocument, candidates: readonly SymbolLocation[]) =>
    candidates.flatMap(candidate => {
        const source = candidate.uri === document.uri ? document : context.getDocument(candidate.uri);
        return source ? [{ candidate, source }] : [];
    });

/** 只有全部候选可比较且恰有一个精确匹配时才缩小结果。 */
const findExactOverload = (
    document: TextDocument, wordEnd: Position, candidates: readonly SymbolLocation[],
    withDocuments: ReturnType<typeof readOverloadDocuments>
): SymbolLocation | undefined => {
    if (candidates.length < 2 || withDocuments.length !== candidates.length)
        return undefined;
    const types = readCallTypes(document, wordEnd);
    if (!types)
        return undefined;
    const exact = withDocuments.filter(({ candidate, source }) => matchesParameterTypes(source, candidate.symbol, types));
    return exact.length === 1 ? exact[0].candidate : undefined;
};

/**
 * 沿符号栈由内向外查找同文件定义
 * @returns 命中的符号与其所在 URI
 */
const findSymbolInStack = (
    document: TextDocument,
    word: string,
    position: Position,
    symbolStack: readonly DocumentSymbol[]
): SymbolLocation | null => {
    const uri = document.uri;
    for (let index = symbolStack.length - 1; index >= 0; index--) {
        const symbol = symbolStack[index];
        const children = symbol.children ?? [];
        const candidates = children.filter(child => child.name === word);
        const isFunction = symbol.kind === SymbolKind.Function || symbol.kind === SymbolKind.Method;
        if (isFunction && candidates.length > 0) {
            // 文档符号将函数内声明平铺，按实际可见的声明位置筛选。
            const wordEnd = textUtils.wordRangeAt(document, position)?.end ?? position;
            const declaration = findVariableDeclarationPosition(document, word, wordEnd);
            const target = candidates.find(child => child.selectionRange.start.line === declaration?.line &&
                child.selectionRange.start.character === declaration.character);
            if (target)
                return { uri, symbol: target };
            continue;
        }
        if (candidates.length > 0)
            return { uri, symbol: candidates[0] };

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

    const candidates: SymbolLocation[] = [];
    const cached = cache.getCachedDocument(document);

    // 局部变量优先，函数则继续收集同名重载。
    const local = findSymbolInStack(document, word, position, cached.getSymbolStack(position));
    if (local && !isFunctionSymbol(local.symbol)) {
        candidates.push(local);
    }
    else {
        const ownSymbols = cached.getVisibleExports(position).filter(symbol => symbol.name === word);
        for (const symbol of ownSymbols)
            candidates.push({ uri: document.uri, symbol });
        if (local && !ownSymbols.includes(local.symbol))
            candidates.unshift(local);
    }

    cached.foreachIncludeRecursion(context, token, target => {
        for (const symbol of target.queryExportedSymbols(symbol => symbol.name === word))
            candidates.push({ uri: target.uri, symbol });
        return true;
    }, position);

    const toLocation = ({ uri, symbol }: SymbolLocation): Location => ({ uri, range: symbol.selectionRange });
    const wordEnd = textUtils.wordRangeAt(document, position)?.end ?? position;
    if (candidates.length > 1 && candidates.every(candidate => isFunctionSymbol(candidate.symbol))) {
        const exact = findExactOverload(document, wordEnd, candidates, readOverloadDocuments(context, document, candidates));
        if (exact)
            return [toLocation(exact)];
    }
    return candidates.map(toLocation);
};

/** 代码段内未命中结构体字段时，交给 HLSL 补全处理。 */
const provideCompletion = (
    document: TextDocument,
    position: Position
): CompletionItem[] | null => {
    const blocks = parseCodeBlocks(document, document.languageId, true);
    if (!findCodeBlockAt(blocks, position))
        return [];

    if (isInsideComment(document, position))
        return [];
    const access = readMemberAccess(document, position);
    const cached = getSymbolCache()?.getCachedDocument(document);
    if (!access || !cached)
        return null;

    const visible = cached.getVisibleExports(position);
    const lookup = (type: string) => visible.find(symbol => symbol.kind === SymbolKind.Struct && symbol.name === type);
    const typeName = findMemberAccessType(document, access, position,
        (type, name) => lookup(type)?.children?.find(field => field.name === name)?.detail);
    const fields = typeName ? lookup(typeName)?.children : undefined;
    if (!fields?.length)
        return null;

    return fields.map(field => ({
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
