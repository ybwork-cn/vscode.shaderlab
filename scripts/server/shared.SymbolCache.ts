import * as path from 'path';
import * as fs from 'fs';
import { fileURLToPath, pathToFileURL } from 'url';
import { tokenize, Token } from './shared.Tokenizer.js';
import { normalizedDocument } from './shared.TextUtils.js';
import {
    DocumentSymbol,
    DocumentLink,
    Range,
    Position,
    Location,
    CancellationToken,
    WorkspaceFolder,
} from 'vscode-languageserver';
import { TextDocument } from 'vscode-languageserver-textdocument';

/**
 * #include 解析结果
 */
interface IncludeInfo {
    /** include 路径在文档中的区间（不含引号） */
    range: Range;
    /** 原始 include 路径 */
    includePath: string;
    /** 解析到的绝对路径，未找到时为 null */
    resolvedPath: string | null;
}

/**
 * 符号定义位置
 */
interface SymbolLocation {
    uri: string;
    symbol: DocumentSymbol;
}

/**
 * 文档上下文：把文档内容与工作区信息传给解析逻辑
 */
interface ServerContext {
    workspaceFolders: readonly WorkspaceFolder[];
    /** 按 URI 取（可能未打开的）文档 */
    getDocument(uri: string): TextDocument | null;
    /** 取文档符号（带缓存） */
    getDocumentSymbols(document: TextDocument): readonly DocumentSymbol[];
}

/**
 * 解析 Unity Package 路径
 * 尝试映射 Packages/xxx 到:
 * 1. <ProjectRoot>/Packages/xxx
 * 2. <ProjectRoot>/Library/PackageCache/xxx@ver
 */
const resolveUnityPackagePath = (projectRoot: string, includePath: string): string | null => {
    const normalized = includePath.replace(/\\/g, '/');
    if (!normalized.startsWith('Packages/'))
        return null;

    const parts = normalized.split('/');
    if (parts.length < 3)
        return null;

    const packageName = parts[1];
    const restPath = parts.slice(2).join(path.sep);

    const embeddedPath = path.join(projectRoot, 'Packages', packageName, restPath);
    if (fs.existsSync(embeddedPath))
        return embeddedPath;

    const packageCacheDir = path.join(projectRoot, 'Library', 'PackageCache');
    if (fs.existsSync(packageCacheDir)) {
        try {
            const entries = fs.readdirSync(packageCacheDir);
            const matchEntry = entries.find(entry => entry.startsWith(packageName + '@'));
            if (matchEntry) {
                const cachedPath = path.join(packageCacheDir, matchEntry, restPath);
                if (fs.existsSync(cachedPath))
                    return cachedPath;
            }
        }
        catch (e) {
            console.error(e);
        }
    }

    return null;
};

/**
 * 解析 include 路径
 * 搜索顺序：
 * 1. 相对于当前文件
 * 2. 工作区根目录
 * 3. Unity Packages（嵌入包与 PackageCache）
 */
const resolveIncludePath = (
    context: ServerContext,
    documentUri: string,
    includePath: string
): string | null => {
    const documentDir = path.dirname(documentUri);

    const relativePath = path.join(documentDir, includePath);
    if (fs.existsSync(relativePath))
        return relativePath;

    for (const folder of context.workspaceFolders) {
        const folderPath = fileUriToPath(folder.uri);

        const workspacePath = path.join(folderPath, includePath);
        if (fs.existsSync(workspacePath))
            return workspacePath;

        if (includePath.startsWith('Packages/')) {
            const unityPath = resolveUnityPackagePath(folderPath, includePath);
            if (unityPath)
                return unityPath;
        }
    }

    return null;
};

/**
 * 解析文档中所有 #include 语句
 */
const parseIncludes = (context: ServerContext, document: TextDocument): IncludeInfo[] => {
    const includes: IncludeInfo[] = [];
    const source = normalizedDocument(document);
    const text = source.getText();
    const documentPath = fileUriToPath(document.uri);

    // 指令文本和位置映射必须使用同一份归一化文档。
    const tokens = tokenize(text);
    for (const token of tokens) {
        if (token.kind !== 'preprocessor' || !/^#\s*include(?!\w)/.test(token.text))
            continue;

        const include = readIncludePath(text, token);
        if (!include)
            continue;

        includes.push({
            range: {
                start: source.positionAt(include.pathStart),
                end: source.positionAt(include.pathEnd),
            },
            includePath: include.includePath,
            resolvedPath: resolveIncludePath(context, documentPath, include.includePath),
        });
    }
    return includes;
};

/**
 * 从 `#include` 指令中取出引号包裹的路径及其在文档中的偏移
 * @returns 未找到引号路径时返回 null
 */
const readIncludePath = (
    text: string,
    token: Token
): { includePath: string; pathStart: number; pathEnd: number } | null => {
    if (token.end <= token.start)
        return null;

    // 在指令 token 内查找引号范围
    const quoteStart = text.indexOf('"', token.start);
    if (quoteStart < 0 || quoteStart >= token.end)
        return null;

    const quoteEnd = text.indexOf('"', quoteStart + 1);
    if (quoteEnd < 0 || quoteEnd >= token.end)
        return null;

    const includePath = text.slice(quoteStart + 1, quoteEnd);
    if (!includePath)
        return null;

    return { includePath, pathStart: quoteStart + 1, pathEnd: quoteEnd };
};

/**
 * 判断是否为 HLSL/CG 代码块标记组
 */
const codeBlockGroups = ['CGPROGRAM', 'CGINCLUDE', 'HLSLPROGRAM', 'HLSLINCLUDE'];

/**
 * 读取符号的子节点
 *
 * LSP 中 children 是可选字段，但本项目的节点总是带 children。
 * 统一在这里兜底，避免每处访问都判空。
 */
const childrenOf = (symbol: DocumentSymbol): readonly DocumentSymbol[] => symbol.children ?? [];

/**
 * 展开 cbuffer/tbuffer 的子符号
 */
const expandCBufferTBufferChildren = (symbols: readonly DocumentSymbol[]): DocumentSymbol[] => {
    const result: DocumentSymbol[] = [];
    for (const symbol of symbols) {
        if (symbol.detail === 'cbuffer' || symbol.detail === 'tbuffer')
            result.push(...childrenOf(symbol));
        else
            result.push(symbol);
    }
    return result;
};

/**
 * 获取导出的符号
 * - shaderlab：代码块标记的一级子符号（对 include 链可见）
 * - 其他文件：所有顶级符号
 */
const getExportedSymbols = (languageId: string, symbols: readonly DocumentSymbol[]): DocumentSymbol[] => {
    if (languageId !== 'shaderlab')
        return expandCBufferTBufferChildren(symbols);

    const result: DocumentSymbol[] = [];
    for (const symbol of symbols) {
        if (codeBlockGroups.includes(symbol.name))
            result.push(...expandCBufferTBufferChildren(childrenOf(symbol)));
        else
            result.push(...getExportedSymbols(languageId, childrenOf(symbol)));
    }
    return result;
};

const comparePosition = (a: { line: number; character: number }, b: { line: number; character: number }): number => {
    if (a.line !== b.line)
        return a.line - b.line;
    return a.character - b.character;
};

const containsPosition = (symbol: DocumentSymbol, position: { line: number; character: number }): boolean =>
    comparePosition(symbol.range.start, position) <= 0 && comparePosition(symbol.range.end, position) >= 0;

/**
 * 递归获取包含 position 的最小范围符号
 */
const getMinRangeSymbol = (symbol: DocumentSymbol, position: { line: number; character: number }): DocumentSymbol | null => {
    if (!containsPosition(symbol, position))
        return null;

    for (const child of childrenOf(symbol)) {
        const found = getMinRangeSymbol(child, position);
        if (found)
            return found;
    }
    return symbol;
};

/**
 * 获取包含 position 的符号路径（由外到内）
 */
const getSymbolStack = (
    symbol: DocumentSymbol,
    position: { line: number; character: number },
    stack: DocumentSymbol[]
): boolean => {
    if (!containsPosition(symbol, position))
        return false;

    stack.push(symbol);

    for (const child of childrenOf(symbol)) {
        if (getSymbolStack(child, position, stack))
            return true;
    }
    return true;
};

/**
 * 一个已解析的文档（带缓存）
 */
class CachedDocument {
    readonly uri: string;
    readonly document: TextDocument;
    readonly exportedSymbols: readonly DocumentSymbol[];
    readonly includes: readonly IncludeInfo[];

    constructor(context: ServerContext, document: TextDocument, private readonly symbols: readonly DocumentSymbol[]) {
        this.uri = document.uri;
        this.document = document;
        this.exportedSymbols = getExportedSymbols(document.languageId, symbols);
        this.includes = parseIncludes(context, document);
    }

    /**
     * 递归遍历 include 链（层序遍历，不重复）
     */
    public foreachIncludeRecursion(
        context: ServerContext,
        token: CancellationToken,
        func: (cached: CachedDocument) => boolean,
        position?: Position
    ): void {
        const visitedPaths = new Set<string>();
        const visitedUris = new Set([this.uri]);
        const queue: CachedDocument[] = [this];

        for (let index = 0; index < queue.length; index++) {
            const includes = index === 0 ? this.getVisibleIncludes(position) : queue[index].includes;
            for (const { resolvedPath } of includes) {
                if (token.isCancellationRequested)
                    return;
                if (!resolvedPath || visitedPaths.has(resolvedPath))
                    continue;
                visitedPaths.add(resolvedPath);

                const target = getSymbolCache()?.getCachedDocumentByPath(context, resolvedPath);
                if (!target || visitedUris.has(target.uri))
                    continue;
                visitedUris.add(target.uri);
                if (!func(target))
                    return;
                queue.push(target);
            }
        }
    }

    /** 当前位置所在代码段及按作用域排序的同语言共享段。 */
    public getVisibleCodeBlocks(position: Position): DocumentSymbol[] {
        const stack: DocumentSymbol[] = [];
        for (const root of this.symbols) {
            if (getSymbolStack(root, position, stack))
                break;
        }
        const blockIndex = stack.findIndex(symbol => codeBlockGroups.includes(symbol.name));
        if (blockIndex < 0)
            return [];

        const block = stack[blockIndex];
        const sharedBlockName = block.detail === 'cg' ? 'CGINCLUDE' : 'HLSLINCLUDE';
        const visible = [block];
        for (let index = blockIndex - 1; index >= 0; index--) {
            for (const sibling of childrenOf(stack[index])) {
                if (sibling !== block && sibling.name === sharedBlockName)
                    visible.push(sibling);
            }
        }
        return visible;
    }

    /** 按光标所在代码段查询导出符号，并纳入当前层级可见的共享段。 */
    public getVisibleExports(position: Position): readonly DocumentSymbol[] {
        if (this.document.languageId !== 'shaderlab')
            return this.exportedSymbols;

        return this.getVisibleCodeBlocks(position).flatMap(block => expandCBufferTBufferChildren(childrenOf(block)));
    }

    /** 仅过滤入口文件的 include，后续仍沿头文件的依赖继续查找。 */
    private getVisibleIncludes(position?: Position): readonly IncludeInfo[] {
        if (!position || this.document.languageId !== 'shaderlab')
            return this.includes;

        const blocks = this.getVisibleCodeBlocks(position);
        return this.includes.filter(include => blocks.some(block => containsPosition(block, include.range.start)));
    }

    /** 查找当前作用域或 include 链内首个匹配的导出符号。 */
    private findExportRecursion(
        context: ServerContext,
        predicate: (symbol: DocumentSymbol) => boolean,
        token: CancellationToken,
        position?: Position
    ): SymbolLocation | null {
        if (token.isCancellationRequested)
            return null;

        const own = (position ? this.getVisibleExports(position) : this.exportedSymbols).find(predicate);
        if (own)
            return { uri: this.uri, symbol: own };

        let result: SymbolLocation | null = null;
        this.foreachIncludeRecursion(context, token, target => {
            const symbol = target.exportedSymbols.find(predicate);
            if (!symbol)
                return true;
            result = { uri: target.uri, symbol };
            return false;
        }, position);
        return result;
    }

    /** 查找具名符号及其文档。 */
    public findSymbolRecursion(
        context: ServerContext,
        name: string,
        token: CancellationToken,
        position?: Position
    ): SymbolLocation | null {
        return this.findExportRecursion(context, symbol => symbol.name === name, token, position);
    }

    /** 按条件查询文档的导出符号。 */
    public queryExportedSymbols(predicate: (symbol: DocumentSymbol) => boolean): DocumentSymbol[] {
        return this.exportedSymbols.filter(predicate);
    }

    /** 按条件查询当前作用域和 include 链。 */
    public queryExportedSymbolRecursion(
        context: ServerContext,
        predicate: (symbol: DocumentSymbol) => boolean,
        token: CancellationToken,
        position?: Position
    ): DocumentSymbol | null {
        return this.findExportRecursion(context, predicate, token, position)?.symbol ?? null;
    }

    /**
     * 获取包含 position 的最小范围符号
     */
    public getMinRangeSymbol(position: { line: number; character: number }): DocumentSymbol | null {
        for (const symbol of this.exportedSymbols) {
            const found = getMinRangeSymbol(symbol, position);
            if (found)
                return found;
        }
        return null;
    }

    /**
     * 获取包含 position 的符号栈
     */
    public getSymbolStack(position: { line: number; character: number }): readonly DocumentSymbol[] {
        for (const symbol of this.exportedSymbols) {
            const stack: DocumentSymbol[] = [];
            if (getSymbolStack(symbol, position, stack))
                return stack;
        }
        return [];
    }
}

/**
 * 符号缓存管理
 * 以 URI 为键缓存文档符号，避免重复解析，支持跨文件查找
 */
class SymbolCache {
    private cache = new Map<string, CachedDocument>();

    constructor(private readonly context: ServerContext) { }

    /**
     * 获取文档的缓存（过期则重建）
     */
    public getCachedDocument(document: TextDocument): CachedDocument {
        const key = document.uri;
        const cached = this.cache.get(key);
        if (cached && cached.document.version === document.version)
            return cached;

        const symbols = this.context.getDocumentSymbols(document);
        const result = new CachedDocument(this.context, document, symbols);
        this.cache.set(key, result);
        return result;
    }

    /**
     * 按文件路径获取缓存，文件未打开时从磁盘加载
     */
    public getCachedDocumentByPath(context: ServerContext, fsPath: string): CachedDocument | null {
        const uri = pathToFileUri(fsPath);
        const document = context.getDocument(uri);
        if (!document)
            return null;
        return this.getCachedDocument(document);
    }

    /**
     * 缓存失效
     */
    public invalidate(uri: string): void {
        this.cache.delete(uri);
    }

    /**
     * 清空
     */
    public clear(): void {
        this.cache.clear();
    }
}

/** 文件路径转 file URI，保留路径中的空格和保留字符。 */
const pathToFileUri = (fsPath: string): string => pathToFileURL(fsPath).href;

/** file URI 转文件路径，同时接受无盘符的本地文档标识。 */
const fileUriToPath = (uri: string): string => {
    if (!uri.startsWith('file:'))
        return uri;

    const url = new URL(uri);
    if (process.platform === 'win32' && !url.hostname && !/^\/[a-z](?::|%3a)\//i.test(url.pathname))
        return decodeURIComponent(url.pathname);

    return fileURLToPath(url);
};

let symbolCache: SymbolCache | null = null;

const initSymbolCache = (context: ServerContext): SymbolCache => {
    const cache = new SymbolCache(context);
    symbolCache = cache;
    return cache;
};

/** 取全局符号缓存；未初始化时返回 null（调用方需判空） */
const getSymbolCache = (): SymbolCache | null => symbolCache;

/**
 * 构造 #include 的文档链接
 */
const buildDocumentLinks = (context: ServerContext, document: TextDocument): DocumentLink[] =>
    parseIncludes(context, document).map(include => {
        const link: DocumentLink = { range: include.range };
        if (include.resolvedPath) {
            link.target = pathToFileUri(include.resolvedPath);
            link.tooltip = include.resolvedPath;
        }
        else {
            link.tooltip = `无法找到文件: ${include.includePath}`;
        }
        return link;
    });

/**
 * 构造定义跳转位置
 */
const buildLocation = (uri: string, symbol: DocumentSymbol): Location => ({
    uri,
    range: symbol.selectionRange,
});

export {
    ServerContext,
    IncludeInfo,
    SymbolLocation,
    CachedDocument,
    SymbolCache,
    parseIncludes,
    resolveIncludePath,
    resolveUnityPackagePath,
    pathToFileUri,
    fileUriToPath,
    buildDocumentLinks,
    buildLocation,
    initSymbolCache,
    getSymbolCache,
    getExportedSymbols,
    getMinRangeSymbol,
    expandCBufferTBufferChildren,
};
