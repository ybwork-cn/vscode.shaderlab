import {
    CancellationToken,
    CompletionItem,
    CompletionItemKind,
    InsertTextFormat,
    MarkupKind,
    Position,
    SymbolKind,
} from 'vscode-languageserver';
import { TextDocument } from 'vscode-languageserver-textdocument';
import {
    HLSL_SCALAR_TYPES,
    HLSL_VECTOR_TYPES,
    HLSL_MATRIX_TYPES,
    HLSL_SAMPLER_TYPES,
    HLSL_TEXTURE_TYPES,
    HLSL_RW_TEXTURE_TYPES,
    HLSL_BUFFER_TYPES,
    HLSL_ALL_KEYWORDS,
    HLSL_ALL_FUNCTIONS,
    HLSL_ALL_SEMANTICS,
    HLSL_COMPUTE_SEMANTICS,
    createFunctionCompletionItem,
    createTypeCompletionItem,
    createKeywordCompletionItem,
    createSemanticCompletionItem,
} from '../hlsl.Builtins.js';
import { ServerContext, getSymbolCache, fileUriToPath } from './shared.SymbolCache.js';
import { textUtils, isWordChar } from './shared.TextUtils.js';
import { tokenize, normalizeNewlines } from './shared.Tokenizer.js';
import {
    readMemberAccessVariable,
    findVariableType,
    readVectorComponentCount,
    isInsideLineComment,
} from './shared.CompletionUtils.js';

/**
 * 自动完成项缓存（构造后不变，进程内复用）
 */
let cachedTypeItems: CompletionItem[] | null = null;
let cachedKeywordItems: CompletionItem[] | null = null;
let cachedFunctionItems: CompletionItem[] | null = null;
let cachedSemanticItems: CompletionItem[] | null = null;

const getTypeCompletionItems = (): CompletionItem[] => {
    if (cachedTypeItems)
        return cachedTypeItems;

    const items: CompletionItem[] = [];

    for (const type of HLSL_SCALAR_TYPES) {
        const item = createTypeCompletionItem(type);
        item.sortText = '0_' + type;
        items.push(item);
    }
    for (const type of HLSL_VECTOR_TYPES) {
        const item = createTypeCompletionItem(type);
        item.sortText = '1_' + type;
        items.push(item);
    }
    for (const type of HLSL_MATRIX_TYPES) {
        const item = createTypeCompletionItem(type);
        item.sortText = '2_' + type;
        items.push(item);
    }
    for (const type of HLSL_SAMPLER_TYPES) {
        const item = createTypeCompletionItem(type);
        item.sortText = '3_' + type;
        items.push(item);
    }
    for (const type of HLSL_TEXTURE_TYPES) {
        const item = createTypeCompletionItem(type);
        item.sortText = '4_' + type;
        items.push(item);
    }
    for (const type of HLSL_RW_TEXTURE_TYPES) {
        const item = createTypeCompletionItem(type);
        item.detail = 'HLSL RW Texture (Compute Shader)';
        item.sortText = '5_' + type;
        items.push(item);
    }
    for (const type of HLSL_BUFFER_TYPES) {
        const item = createTypeCompletionItem(type);
        item.sortText = '6_' + type;
        items.push(item);
    }

    cachedTypeItems = items;
    return items;
};

const getKeywordCompletionItems = (): CompletionItem[] => {
    if (cachedKeywordItems)
        return cachedKeywordItems;

    const items = HLSL_ALL_KEYWORDS.map(keyword => {
        const item = createKeywordCompletionItem(keyword);
        item.sortText = '7_' + keyword;
        return item;
    });

    for (const keyword of ['numthreads', 'groupshared']) {
        items.push({
            label: keyword,
            kind: CompletionItemKind.Keyword,
            detail: 'Compute Shader Keyword',
            sortText: '7_' + keyword,
        });
    }

    cachedKeywordItems = items;
    return items;
};

const computeCategoryOrder: Record<string, string> = {
    math: '8_0_',
    texture: '8_1_',
    intrinsic: '8_2_',
    compute: '8_3_',
    barrier: '8_4_',
    atomic: '8_5_',
    unity: '8_6_',
};

const getFunctionCompletionItems = (): CompletionItem[] => {
    if (cachedFunctionItems)
        return cachedFunctionItems;

    cachedFunctionItems = HLSL_ALL_FUNCTIONS.map(func => {
        const item = createFunctionCompletionItem(func);
        item.sortText = (computeCategoryOrder[func.category] || '8_9_') + func.name;
        return item;
    });
    return cachedFunctionItems;
};

const getSemanticCompletionItems = (): CompletionItem[] => {
    if (cachedSemanticItems)
        return cachedSemanticItems;

    cachedSemanticItems = HLSL_ALL_SEMANTICS.map(semantic => {
        const item = createSemanticCompletionItem(semantic);
        item.sortText = '9_' + semantic.name;
        return item;
    });
    return cachedSemanticItems;
};

/**
 * 结构体字段补全
 */
const provideStructFieldCompletion = (
    context: ServerContext,
    document: TextDocument,
    position: Position,
    variableName: string,
    token: CancellationToken
): CompletionItem[] => {
    const typeName = findVariableType(document, variableName, position);
    if (!typeName)
        return [];

    const cache = getSymbolCache();
    if (!cache)
        return [];

    const cached = cache.getCachedDocument(document);
    const structSymbol = cached.queryExportedSymbolRecursion(
        context,
        sym => sym.kind === SymbolKind.Struct && sym.name === typeName,
        token,
        position
    );
    if (!structSymbol)
        return [];

    return (structSymbol.children ?? []).map(field => ({
        label: field.name,
        kind: CompletionItemKind.Field,
        detail: field.detail,
        sortText: '0_' + field.name,
    }));
};

/**
 * Swizzle 补全（.xyz / .rgb）
 */
const provideSwizzleCompletion = (typeName: string): CompletionItem[] => {
    const componentCount = readVectorComponentCount(typeName);
    if (componentCount === 0)
        return [];
    const items: CompletionItem[] = [];
    const push = (label: string) => items.push({ label, kind: CompletionItemKind.Property });

    for (const c of ['x', 'y', 'z', 'w'].slice(0, componentCount))
        push(c);
    for (const c of ['r', 'g', 'b', 'a'].slice(0, componentCount))
        push(c);

    if (componentCount >= 2) {
        push('xy');
        push('rg');
    }
    if (componentCount >= 3) {
        push('xyz');
        push('rgb');
    }
    if (componentCount >= 4) {
        push('xyzw');
        push('rgba');
    }
    return items;
};

/**
 * 判断是否在语义位置（`:` 之后，且不是 `::`）
 * 从光标向左跳过空白，若遇到单个冒号则为语义位置
 */
const isInSemanticPosition = (document: TextDocument, position: Position): boolean => {
    const line = textUtils.lineText(document, position.line);
    let cursor = position.character - 1;

    // 跳过已输入的部分标识符
    while (cursor >= 0 && isWordChar(line[cursor]))
        cursor--;
    // 跳过空白
    while (cursor >= 0 && (line[cursor] === ' ' || line[cursor] === '\t'))
        cursor--;

    if (cursor < 0 || line[cursor] !== ':')
        return false;
    // `::` 是命名空间，不算语义位置
    return !(cursor > 0 && line[cursor - 1] === ':');
};

/**
 * 判断是否 compute shader 文件
 * 通过 token 判断是否存在 `[numthreads(...)]` 或 RW 资源声明
 */
const isComputeShader = (document: TextDocument): boolean => {
    const filePath = fileUriToPath(document.uri).toLowerCase();
    if (filePath.endsWith('.compute'))
        return true;

    const tokens = tokenize(normalizeNewlines(document.getText())).filter(t => t.kind !== 'eof');

    for (let index = 0; index < tokens.length; index++) {
        const token = tokens[index];

        // RW 资源声明：RWTexture / RWStructuredBuffer 等
        if (token.kind === 'identifier' && token.text.startsWith('RW'))
            return true;

        // `[ numthreads`
        if (token.text === '[') {
            let probe = index + 1;
            while (probe < tokens.length && tokens[probe].kind === 'comment')
                probe++;
            if (tokens[probe]?.text === 'numthreads')
                return true;
        }
    }
    return false;
};

/**
 * 判断行前缀是否位于 `#include "..."` 或 `<...>` 路径中
 * 逐字符检查：出现 `#` 开头且包含 `include` 与引号/尖括号
 */
const isInsideIncludeDirective = (linePrefix: string): boolean => {
    const trimmed = linePrefix.trimStart();
    if (!trimmed.startsWith('#'))
        return false;
    if (!trimmed.includes('include'))
        return false;
    return trimmed.includes('"') || trimmed.includes('<');
};

/**
 * 提供 HLSL 自动完成
 */
const provideHlslCompletion = (
    context: ServerContext,
    document: TextDocument,
    position: Position,
    token: CancellationToken,
    triggerCharacter?: string
): CompletionItem[] | null => {
    const lineText = textUtils.lineText(document, position.line);
    const linePrefix = lineText.substring(0, position.character);

    // 1. 成员访问 `.`
    // triggerCharacter 为 '.' 时光标刚在点之后，行前缀中已包含该点
    const memberVariable = readMemberAccessVariable(linePrefix);
    if (triggerCharacter === '.' || memberVariable !== null) {
        if (memberVariable) {
            const fieldItems = provideStructFieldCompletion(context, document, position, memberVariable, token);
            if (fieldItems.length > 0)
                return fieldItems;

            const typeName = findVariableType(document, memberVariable, position);
            if (typeName) {
                const swizzleItems = provideSwizzleCompletion(typeName);
                if (swizzleItems.length > 0)
                    return swizzleItems;
            }
        }
        return null;
    }

    // 2. 语义位置
    if (isInSemanticPosition(document, position)) {
        const semanticItems = getSemanticCompletionItems();
        if (isComputeShader(document)) {
            const computeSemantics = HLSL_COMPUTE_SEMANTICS.map(s => {
                const item = createSemanticCompletionItem(s);
                item.sortText = '0_' + s.name;
                return item;
            });
            return [...computeSemantics, ...semanticItems];
        }
        return semanticItems;
    }

    // 3. #include 与注释中不补全
    if (isInsideIncludeDirective(linePrefix))
        return null;
    if (isInsideLineComment(linePrefix) || linePrefix.includes('/*'))
        return null;

    // 4. 通用补全
    const items: CompletionItem[] = [];
    items.push(...getTypeCompletionItems());
    items.push(...getKeywordCompletionItems());
    items.push(...getFunctionCompletionItems());

    if (isComputeShader(document)) {
        items.push({
            label: 'numthreads',
            kind: CompletionItemKind.Snippet,
            insertText: '[numthreads(${1:8}, ${2:8}, ${3:1})]',
            insertTextFormat: InsertTextFormat.Snippet,
            detail: 'Compute Shader Thread Group Size',
            documentation: { kind: MarkupKind.Markdown, value: '定义计算着色器的线程组大小' },
            sortText: '0_numthreads',
        });
        items.push({
            label: 'kernel',
            kind: CompletionItemKind.Snippet,
            insertText: '[numthreads(${1:8}, ${2:8}, ${3:1})]\nvoid ${4:CSMain}(uint3 id : SV_DispatchThreadID)\n{\n\t$0\n}',
            insertTextFormat: InsertTextFormat.Snippet,
            detail: 'Compute Shader Kernel Function',
            documentation: { kind: MarkupKind.Markdown, value: '创建一个计算着色器入口函数' },
            sortText: '0_kernel',
        });
    }

    return items;
};

export { provideHlslCompletion };
