import {
    createConnection,
    TextDocuments,
    ProposedFeatures,
    InitializeParams,
    InitializeResult,
    TextDocumentSyncKind,
    SemanticTokensRegistrationOptions,
    WorkspaceFolder,
    CancellationToken,
} from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';
import * as fs from 'fs';
import * as path from 'path';

import {
    ServerContext,
    initSymbolCache,
    getSymbolCache,
    buildDocumentLinks,
    fileUriToPath,
    pathToFileUri,
} from './shared.SymbolCache.js';
import { buildDocumentSymbols } from './shaderlab.DocumentSymbolProvider.js';
import { buildHlslDocumentSymbols } from './hlsl.DocumentSymbolProvider.js';
import { legend, buildSemanticTokens } from './shaderlab.SemanticTokensProvider.js';
import {
    provideDocumentFormattingEdits,
    provideRangeFormattingEdits,
} from './shared.FormattingEditProvider.js';
import {
    provideHover,
    provideDefinition,
    provideCompletion,
    provideWorkspaceSymbols,
} from './shared.Providers.js';
import { provideHlslCompletion } from './hlsl.CompletionItemProvider.js';
import { getCodeBlockFoldingRanges, parseCodeBlocks } from './shared.CodeBlock.js';

const connection = createConnection(ProposedFeatures.all);
const documents: TextDocuments<TextDocument> = new TextDocuments(TextDocument);

/** 工作区文件夹 */
let workspaceFolders: WorkspaceFolder[] = [];

/** 打开的文档缓存（含磁盘上按需加载的文档） */
const documentCache = new Map<string, TextDocument>();

/**
 * 判断是否为 shaderlab 语言
 */
const isShaderLabLanguage = (languageId: string): boolean => languageId === 'shaderlab';

/**
 * 判断是否受支持的文档
 */
const isSupportedLanguage = (languageId: string): boolean =>
    languageId === 'shaderlab' || languageId === 'hlsl' || languageId === 'cg';

/**
 * 解析文档符号
 */
const parseDocumentSymbols = (document: TextDocument) =>
    isShaderLabLanguage(document.languageId)
        ? buildDocumentSymbols(document, CancellationToken.None)
        : buildHlslDocumentSymbols(document, CancellationToken.None);

/** 文档符号缓存（按版本） */
const symbolCache = new Map<string, { version: number; symbols: ReturnType<typeof parseDocumentSymbols> }>();

const getDocumentSymbols = (document: TextDocument) => {
    const cached = symbolCache.get(document.uri);
    if (cached && cached.version === document.version)
        return cached.symbols;

    const symbols = parseDocumentSymbols(document);
    symbolCache.set(document.uri, { version: document.version, symbols });
    return symbols;
};

/**
 * 服务端上下文
 */
const serverContext: ServerContext = {
    get workspaceFolders() {
        return workspaceFolders;
    },
    getDocument(uri: string): TextDocument | null {
        // 1. 已打开的文档
        const opened = documents.get(uri);
        if (opened) {
            documentCache.set(uri, opened);
            return opened;
        }

        // 2. 本地缓存
        const cached = documentCache.get(uri);
        if (cached)
            return cached;

        // 3. 从磁盘加载
        try {
            const filePath = fileUriToPath(uri);
            if (!fs.existsSync(filePath))
                return null;

            const content = fs.readFileSync(filePath, 'utf8');
            const document = TextDocument.create(uri, detectLanguageId(filePath), 1, content);
            documentCache.set(uri, document);
            return document;
        }
        catch (e) {
            console.error('读取文件失败:', uri, e);
            return null;
        }
    },
    getDocumentSymbols(document: TextDocument) {
        return getDocumentSymbols(document);
    },
};

/**
 * 扩展名 → 语言 ID 映射
 * 与 package.json 的 contributes.languages 保持一致
 */
const extensionLanguageMap: ReadonlyMap<string, string> = new Map([
    ['.shader', 'shaderlab'],
    ['.hlsl', 'hlsl'],
    ['.hlsli', 'hlsl'],
    ['.cginc', 'hlsl'],
    ['.compute', 'hlsl'],
    ['.cg', 'cg'],
]);

/** 受支持的 shader 文件扩展名（不含点），用于工作区扫描 */
const shaderFileExtensions: readonly string[] = [...extensionLanguageMap.keys()].map(ext => ext.slice(1));

/**
 * 根据文件扩展名推断语言 ID
 * 未识别的扩展名按 hlsl 处理（视作纯代码文件）
 */
const detectLanguageId = (filePath: string): string => {
    const ext = path.extname(filePath).toLowerCase();
    return extensionLanguageMap.get(ext) ?? 'hlsl';
};

/**
 * 递归查找工作区中的 shader 文件
 * 扩展名清单与 detectLanguageId 共用，避免两处不同步
 */
const findShaderFiles = (pattern: string): Promise<string[]> => {
    const result: string[] = [];
    const maxFiles = 500;
    const maxDepth = 12;

    const walk = (dir: string, depth: number): void => {
        if (result.length >= maxFiles || depth > maxDepth)
            return;

        let entries: fs.Dirent[];
        try {
            entries = fs.readdirSync(dir, { withFileTypes: true });
        }
        catch {
            return;
        }

        for (const entry of entries) {
            if (result.length >= maxFiles)
                return;
            // 跳过体积大且与源码无关的目录
            if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'Library')
                continue;

            const fullPath = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                walk(fullPath, depth + 1);
                continue;
            }

            const ext = path.extname(entry.name).toLowerCase().slice(1);
            if (shaderFileExtensions.includes(ext))
                result.push(fullPath);
        }
    };

    void pattern;
    for (const folder of workspaceFolders)
        walk(fileUriToPath(folder.uri), 0);

    return Promise.resolve(result);
};

initSymbolCache(serverContext);

connection.onInitialize((params: InitializeParams): InitializeResult => {
    workspaceFolders = params.workspaceFolders ?? [];

    const result: InitializeResult = {
        capabilities: {
            textDocumentSync: TextDocumentSyncKind.Incremental,
            documentFormattingProvider: true,
            documentRangeFormattingProvider: true,
            documentSymbolProvider: true,
            definitionProvider: true,
            hoverProvider: true,
            completionProvider: {
                triggerCharacters: ['.', ':'],
                resolveProvider: false,
            },
            documentLinkProvider: {
                resolveProvider: false,
            },
            workspaceSymbolProvider: true,
            foldingRangeProvider: true,
            semanticTokensProvider: {
                legend,
                full: true,
                range: false,
            } as SemanticTokensRegistrationOptions,
        },
    };

    return result;
});

connection.onInitialized(() => {
    connection.console.log('ShaderLab language server 已启动');
});

// ===== 文档同步 =====
documents.onDidChangeContent(change => {
    symbolCache.delete(change.document.uri);
    documentCache.delete(change.document.uri);
    const cache = getSymbolCache();
    if (cache)
        cache.invalidate(change.document.uri);
});

documents.onDidClose(e => {
    symbolCache.delete(e.document.uri);
    documentCache.delete(e.document.uri);
    const cache = getSymbolCache();
    if (cache)
        cache.invalidate(e.document.uri);
});

// ===== 格式化 =====
connection.onDocumentFormatting(params => {
    const document = documents.get(params.textDocument.uri);
    if (!document)
        return null;
    return provideDocumentFormattingEdits(document, params.options, CancellationToken.None);
});

connection.onDocumentRangeFormatting(params => {
    const document = documents.get(params.textDocument.uri);
    if (!document)
        return null;
    return provideRangeFormattingEdits(document, params.range, params.options, CancellationToken.None);
});

// ===== 文档符号（文档结构） =====
connection.onDocumentSymbol(params => {
    const document = documents.get(params.textDocument.uri);
    if (!document)
        return null;
    return getDocumentSymbols(document);
});

// ===== 语义标记（语法高亮补充 + 代码段语言归属） =====
connection.languages.semanticTokens.on(params => {
    const document = documents.get(params.textDocument.uri);
    if (!document)
        return { data: [] };
    return buildSemanticTokens(document, getDocumentSymbols);
});

// ===== 定义跳转 =====
connection.onDefinition(params => {
    const document = documents.get(params.textDocument.uri);
    if (!document)
        return null;
    return provideDefinition(serverContext, document, params.position, CancellationToken.None);
});

// ===== 悬浮提示 =====
connection.onHover(params => {
    const document = documents.get(params.textDocument.uri);
    if (!document)
        return null;
    return provideHover(serverContext, document, params.position, CancellationToken.None);
});

// ===== 补全 =====
connection.onCompletion(params => {
    const document = documents.get(params.textDocument.uri);
    if (!document)
        return null;

    // shaderlab 文档：先尝试成员补全；返回 null 表示光标在代码段内，
    // 此时回退到 HLSL 补全（类型、关键字、内建函数），与控制段行为区分开
    if (isShaderLabLanguage(document.languageId)) {
        const shaderlabItems = provideCompletion(serverContext, document, params.position);
        if (shaderlabItems !== null)
            return shaderlabItems;
    }

    return provideHlslCompletion(
        serverContext,
        document,
        params.position,
        CancellationToken.None,
        params.context?.triggerCharacter
    );
});

// ===== 文档链接（#include 跳转） =====
connection.onDocumentLinks(params => {
    const document = documents.get(params.textDocument.uri);
    if (!document)
        return null;
    return buildDocumentLinks(serverContext, document);
});

// ===== 工作区符号 =====
connection.onWorkspaceSymbol(async params => {
    if (params.query.length < 2)
        return [];
    return provideWorkspaceSymbols(serverContext, params.query, CancellationToken.None, findShaderFiles);
});

// ===== 折叠范围（代码段） =====
connection.onFoldingRanges(params => {
    const document = documents.get(params.textDocument.uri);
    if (!document)
        return null;
    const blocks = parseCodeBlocks(document, document.languageId);
    return getCodeBlockFoldingRanges(blocks);
});

// 文件变化时清理缓存
connection.onDidChangeWatchedFiles(() => {
    symbolCache.clear();
    documentCache.clear();
    const cache = getSymbolCache();
    if (cache)
        cache.clear();
});

documents.listen(connection);
connection.listen();

// 供内部使用，避免未引用告警
void isSupportedLanguage;
void pathToFileUri;
