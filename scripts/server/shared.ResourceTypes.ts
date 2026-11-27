import { DocumentSymbol, SymbolKind } from 'vscode-languageserver';
import {
    ParseContext,
    createRangeFromOffsets,
    createSymbol,
    tokensInRange,
} from './shared.DocumentSymbolProvider.js';
import { Token } from './shared.Tokenizer.js';

/**
 * 纹理 / 采样器 / Buffer 声明解析
 *
 * 这类声明的形态是 `类型 [<泛型参数>] 名称 [数组] [ : register(...) ] ;`，
 * 通用变量解析（parseVariables）要求类型名后紧跟标识符，
 * 无法处理 `<` 开头的泛型参数，因此单独走这条路径。
 *
 * shaderlab 的嵌入代码段与独立 hlsl 文件共用本模块，
 * 避免两处各自维护导致行为不一致。
 */

/** 纹理 / 采样器类型名 */
const textureTypes = new Set([
    'Texture1D', 'Texture1DArray',
    'Texture2D', 'Texture2DArray', 'Texture2DMS', 'Texture2DMSArray',
    'Texture3D',
    'TextureCube', 'TextureCubeArray',
    // 可读写纹理
    'RWTexture1D', 'RWTexture1DArray',
    'RWTexture2D', 'RWTexture2DArray',
    'RWTexture3D',
    // 采样器
    'SamplerState', 'SamplerComparisonState',
]);

/** Buffer 类型名 */
const bufferTypes = new Set([
    'Buffer', 'RWBuffer',
    'StructuredBuffer', 'RWStructuredBuffer',
    'AppendStructuredBuffer', 'ConsumeStructuredBuffer',
    'ByteAddressBuffer', 'RWByteAddressBuffer',
]);

/** 所有需要走专用解析的资源类型 */
const resourceTypes = new Set([...textureTypes, ...bufferTypes]);

/**
 * 从 `<` 开始读取泛型参数，返回参数文本（含尖括号）与 `>` 之后的下标
 *
 * 支持嵌套：`Texture2D<Texture2D<float4>>`、`Texture2D<vector<float, 4>>`。
 * 注意 tokenizer 会把连续的 `>>` 合成单个 token，需要按剩余深度拆分。
 */
const readGenericArguments = (
    tokens: readonly Token[],
    openIndex: number
): { text: string; nextIndex: number } | null => {
    let depth = 0;
    let text = '';
    let index = openIndex;

    for (; index < tokens.length; index++) {
        const raw = tokens[index].text;

        // `>>` 一次闭合两层；剩余深度为 1 时只闭合当前层，另一个 `>` 属于外层
        if (raw === '>>') {
            const closes = Math.min(2, depth);
            depth -= closes;
            text += '>'.repeat(closes);

            if (depth === 0) {
                // 只用了 `>>` 中的一部分，剩下的 `>` 需留给外层继续处理
                if (closes < 2)
                    return { text, nextIndex: index };
                return { text, nextIndex: index + 1 };
            }
            continue;
        }

        if (raw === '<') {
            depth++;
            text += '<';
            continue;
        }
        if (raw === '>') {
            depth--;
            text += '>';
            if (depth === 0)
                return { text, nextIndex: index + 1 };
            continue;
        }

        // 参数内部的逗号去掉其后空格；其余 token 原样拼接
        if (raw === ',')
            text += ', ';
        else
            text += raw;
    }

    // 未闭合，说明不是完整的泛型声明
    return null;
};

/**
 * 解析 `类型 [<泛型参数>] 名称 ...` 形式的资源声明
 * @param types 需要识别的类型名集合
 */
const parseResourceDeclarations = (
    context: ParseContext,
    parentSymbol: DocumentSymbol,
    startOffset: number,
    endOffset: number,
    types: ReadonlySet<string>
): void => {
    if (context.token.isCancellationRequested)
        return;

    const tokens = tokensInRange(context, startOffset, endOffset);

    for (let index = 0; index < tokens.length; index++) {
        if (context.token.isCancellationRequested)
            return;

        const typeToken = tokens[index];
        if (typeToken.kind !== 'identifier' || !types.has(typeToken.text))
            continue;

        let cursor = index + 1;
        let genericArgs = '';

        // 可选的泛型参数
        if (tokens[cursor]?.text === '<') {
            const generic = readGenericArguments(tokens, cursor);
            if (!generic)
                continue;
            genericArgs = generic.text;
            cursor = generic.nextIndex;
        }

        const nameToken = tokens[cursor];
        if (!nameToken || nameToken.kind !== 'identifier')
            continue;

        // 名称之后允许数组维度与语义/寄存器绑定
        const after = tokens[cursor + 1];
        if (after && after.text !== ';' && after.text !== ':' && after.text !== ',' && after.text !== '[')
            continue;

        const detail = typeToken.text + genericArgs;

        parentSymbol.children.push(createSymbol(
            nameToken.text,
            detail,
            SymbolKind.Variable,
            createRangeFromOffsets(context, typeToken.start, nameToken.end),
            createRangeFromOffsets(context, nameToken.start, nameToken.end)
        ));

        // 跳过已消费的 token，避免重复识别
        index = cursor;
    }
};

/**
 * 解析一段代码内的全部资源声明（纹理 + Buffer）
 */
const parseResourceTypes = (
    context: ParseContext,
    parentSymbol: DocumentSymbol,
    startOffset: number,
    endOffset: number
): void => {
    parseResourceDeclarations(context, parentSymbol, startOffset, endOffset, textureTypes);
    parseResourceDeclarations(context, parentSymbol, startOffset, endOffset, bufferTypes);
};

/**
 * 构造解析上下文时使用的保留类型集合
 *
 * 让通用变量解析跳过这些类型，避免与专用解析重复产生符号。
 */
const createResourceTypeSet = (): ReadonlySet<string> => resourceTypes;

export {
    textureTypes,
    bufferTypes,
    resourceTypes,
    parseResourceDeclarations,
    parseResourceTypes,
    createResourceTypeSet,
    readGenericArguments,
};
