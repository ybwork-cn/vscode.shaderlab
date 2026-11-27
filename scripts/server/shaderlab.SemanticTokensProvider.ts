import { SemanticTokens, SemanticTokensBuilder, SemanticTokensLegend, SymbolKind } from 'vscode-languageserver';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { DocumentSymbol } from 'vscode-languageserver';
import { parseCodeBlocks, CodeBlock } from './shared.CodeBlock.js';

/**
 * 语义标记类型
 *
 * 说明：语法高亮采用混合模式
 * - TextMate 语法负责关键字、属性结构等静态高亮
 * - 语义标记负责函数/结构体/变量等声明类符号，以及代码段的语言归属
 */
const tokenTypes = [
    'type',        // 类型
    'class',       // 类
    'struct',      // 结构体
    'parameter',   // 参数
    'variable',    // 变量
    'property',    // 属性
    'method',      // 方法
    'macro',       // 宏
    'modifier',    // 修饰符
    'keyword',     // 关键字（用于代码段标记）
] as const;

const tokenModifiers = [
    'declaration', // 声明位置
    'definition',  // 定义位置
    'readonly',
    'static',
    'async',
    'deprecated',
    'abstract',
    'optional',
    'private',
    'protected',
    'public',
] as const;

const legend: SemanticTokensLegend = {
    tokenTypes: [...tokenTypes],
    tokenModifiers: [...tokenModifiers],
};

type TokenTypeName = typeof tokenTypes[number];
type TokenModifierName = typeof tokenModifiers[number];

type TokenEntry = {
    startOffset: number;
    endOffset: number;
    tokenType: TokenTypeName;
    modifiers?: TokenModifierName[];
};

/** 内建标量类型的基础名 */
const builtinScalarBases = ['fixed', 'float', 'int', 'half', 'uint', 'bool', 'double'];

/**
 * 构建内建标量/向量/矩阵类型集合
 * 覆盖 `float`、`float4`、`float4x4` 这类写法（与原正则语义一致）
 */
const buildBuiltinScalarTypes = (): Set<string> => {
    const result = new Set<string>();
    const dimensions = ['', '1', '2', '3', '4'];
    const matrixDimensions = ['1x1', '1x2', '1x3', '1x4',
        '2x1', '2x2', '2x3', '2x4',
        '3x1', '3x2', '3x3', '3x4',
        '4x1', '4x2', '4x3', '4x4'];

    for (const base of builtinScalarBases) {
        result.add(base);
        for (const dim of dimensions) {
            if (dim !== '')
                result.add(base + dim);
        }
        for (const matrix of matrixDimensions)
            result.add(base + matrix);
    }
    return result;
};

const builtinScalarTypes = buildBuiltinScalarTypes();

/** 内建采样器/纹理类型集合 */
const builtinSamplerTypes = new Set<string>([
    'sampler', 'sampler1D', 'sampler2D', 'sampler3D', 'samplerCUBE', 'sampler2DArray',
    'sampler2D_float', 'samplerCUBE_float',
    'Texture2D', 'Texture3D', 'TextureCube', 'Texture2DArray',
]);

/**
 * 读取文本开头的标识符（字母/下划线开头，后接字母、数字、下划线）
 * 对应原来的首标识符正则，空字符串或首字符不合规时返回空串
 */
const readLeadingIdentifier = (text: string): string => {
    if (text.length === 0)
        return '';
    const first = text[0];
    const isStart = (first >= 'a' && first <= 'z') || (first >= 'A' && first <= 'Z') || first === '_';
    if (!isStart)
        return '';

    let end = 1;
    while (end < text.length) {
        const ch = text[end];
        const isPart = (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z')
            || (ch >= '0' && ch <= '9') || ch === '_';
        if (!isPart)
            break;
        end++;
    }
    return text.slice(0, end);
};

/**
 * 判断类型名是否属于 HLSL/CG 内建标量、向量或矩阵类型
 */
const isBuiltinScalarType = (typeName: string): boolean => builtinScalarTypes.has(typeName);

/**
 * 判断是否属于内建采样器/纹理类型
 */
const isSamplerType = (typeName: string): boolean => builtinSamplerTypes.has(typeName);

/**
 * 把文档符号树转换成语义标记
 * 采用混合高亮策略，只标注声明类符号
 */
const collectSymbolTokens = (
    document: TextDocument,
    symbols: readonly DocumentSymbol[],
    tokens: TokenEntry[]
): void => {
    for (const symbol of symbols) {
        switch (symbol.kind) {
            case SymbolKind.Struct:
                // struct 关键字由 TextMate 负责，此处标注结构体名
                tokens.push({
                    startOffset: document.offsetAt(symbol.selectionRange.start),
                    endOffset: document.offsetAt(symbol.selectionRange.end),
                    tokenType: 'struct',
                    modifiers: ['declaration'],
                });
                break;

            case SymbolKind.Method:
            case SymbolKind.Function:
                tokens.push({
                    startOffset: document.offsetAt(symbol.selectionRange.start),
                    endOffset: document.offsetAt(symbol.selectionRange.end),
                    tokenType: 'method',
                    modifiers: ['declaration'],
                });
                break;

            case SymbolKind.Field:
                tokens.push({
                    startOffset: document.offsetAt(symbol.selectionRange.start),
                    endOffset: document.offsetAt(symbol.selectionRange.end),
                    tokenType: 'property',
                    modifiers: ['declaration'],
                });
                break;

            case SymbolKind.Variable: {
                tokens.push({
                    startOffset: document.offsetAt(symbol.selectionRange.start),
                    endOffset: document.offsetAt(symbol.selectionRange.end),
                    tokenType: 'variable',
                    modifiers: ['declaration'],
                });
                break;
            }

            case SymbolKind.Constant:
                tokens.push({
                    startOffset: document.offsetAt(symbol.selectionRange.start),
                    endOffset: document.offsetAt(symbol.selectionRange.end),
                    tokenType: 'macro',
                    modifiers: ['declaration'],
                });
                break;

            default:
                break;
        }

        // 标注声明的类型（如 float4、struct 名）
        if (symbol.kind === SymbolKind.Field || symbol.kind === SymbolKind.Variable || symbol.kind === SymbolKind.Method) {
            const typeToken = tryFindTypeToken(document, symbol);
            if (typeToken)
                tokens.push(typeToken);
        }

        if (symbol.children.length > 0)
            collectSymbolTokens(document, symbol.children, tokens);
    }
};

/**
 * 在声明行内查找类型标识符，用于类型高亮
 */
const tryFindTypeToken = (document: TextDocument, symbol: DocumentSymbol): TokenEntry | null => {
    if (!symbol.detail)
        return null;

    const detail = symbol.detail.trim();
    if (detail.length === 0)
        return null;

    // detail 可能是 "float4"、"Texture2D"、"cbuffer"、"（函数名）" 等形式
    const typeName = readLeadingIdentifier(detail);
    if (!typeName)
        return null;

    // 只处理内置类型与自定义结构体类型
    const startOffset = document.offsetAt(symbol.range.start);
    const rangeText = document.getText(symbol.range);
    if (!rangeText)
        return null;

    const index = rangeText.indexOf(typeName);
    if (index < 0)
        return null;
    // 避免把变量名本身当作类型
    if (index >= rangeText.indexOf(symbol.name))
        return null;

    const typeStart = startOffset + index;

    let tokenType: TokenTypeName;
    if (isBuiltinScalarType(typeName))
        tokenType = 'type';
    else if (isSamplerType(typeName))
        tokenType = 'type';
    else if (typeName === 'struct')
        return null;
    else
        tokenType = 'struct';

    return {
        startOffset: typeStart,
        endOffset: typeStart + typeName.length,
        tokenType,
    };
};

/**
 * 为代码段生成语言归属标记
 * 起始标记与结束标记标注为 keyword，代码体内的语言标识用于告知客户端该段属于 hlsl 或 cg
 */
const collectCodeBlockTokens = (
    document: TextDocument,
    blocks: readonly CodeBlock[],
    tokens: TokenEntry[]
): void => {
    for (const block of blocks) {
        tokens.push({
            startOffset: document.offsetAt(block.startKeywordRange.start),
            endOffset: document.offsetAt(block.startKeywordRange.end),
            tokenType: 'keyword',
            modifiers: ['declaration'],
        });
        tokens.push({
            startOffset: document.offsetAt(block.endKeywordRange.start),
            endOffset: document.offsetAt(block.endKeywordRange.end),
            tokenType: 'keyword',
        });
    }
};

/**
 * 文档符号查找（由 server 注入，避免循环依赖）
 */
type SymbolProvider = (document: TextDocument) => readonly DocumentSymbol[];

/**
 * 生成语义标记
 */
const buildSemanticTokens = (
    document: TextDocument,
    getSymbols: SymbolProvider
): SemanticTokens => {
    const tokens: TokenEntry[] = [];
    const symbols = getSymbols(document);

    collectSymbolTokens(document, symbols, tokens);

    // shaderlab 文档额外标注代码段起止标记
    const blocks = parseCodeBlocks(document, document.languageId);
    collectCodeBlockTokens(document, blocks, tokens);

    // 去重（同一区间只保留一个标记）
    const seen = new Set<string>();
    const unique = tokens
        .filter(t => t.endOffset > t.startOffset)
        .filter(t => {
            const key = `${t.startOffset}:${t.endOffset}`;
            if (seen.has(key))
                return false;
            seen.add(key);
            return true;
        })
        .sort((a, b) => a.startOffset - b.startOffset || a.endOffset - b.endOffset);

    const builder = new SemanticTokensBuilder();
    for (const token of unique) {
        const start = document.positionAt(token.startOffset);
        const end = document.positionAt(token.endOffset);
        // 语义标记不能跨行
        if (start.line !== end.line)
            continue;
        const length = end.character - start.character;
        if (length <= 0)
            continue;
        const typeIndex = tokenTypes.indexOf(token.tokenType);
        if (typeIndex < 0)
            continue;
        let modifiers = 0;
        for (const modifier of token.modifiers ?? []) {
            const index = tokenModifiers.indexOf(modifier);
            if (index >= 0)
                modifiers |= (1 << index);
        }
        builder.push(start.line, start.character, length, typeIndex, modifiers);
    }

    return builder.build();
};

export {
    legend,
    tokenTypes,
    tokenModifiers,
    buildSemanticTokens,
    collectSymbolTokens,
    collectCodeBlockTokens,
};
