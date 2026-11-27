import { DocumentSymbol, SymbolKind } from 'vscode-languageserver';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { CancellationToken } from 'vscode-languageserver';
import { BracketInfo } from './shared.DocumentStructure.js';
import {
    ParseContext,
    createParseContext,
    createRangeFromOffsets,
    createSymbol,
    parseScript,
} from './shared.DocumentSymbolProvider.js';

/**
 * HLSL 文档结构解析（基于 token）
 *
 * 在通用脚本解析（结构体/函数/变量/cbuffer）之上，
 * 额外识别 #define 宏、纹理与 Buffer 声明。
 */

/** 纹理/采样器类型名 */
const textureTypes = new Set([
    'Texture2D', 'Texture3D', 'TextureCube', 'Texture2DArray', 'Texture1D', 'Texture1DArray',
    'Texture2DMS', 'Texture2DMSArray', 'TextureCubeArray',
    'SamplerState', 'SamplerComparisonState',
]);

/** Buffer 类型名 */
const bufferTypes = new Set([
    'StructuredBuffer', 'RWStructuredBuffer', 'Buffer', 'RWBuffer',
    'ByteAddressBuffer', 'RWByteAddressBuffer',
    'AppendStructuredBuffer', 'ConsumeStructuredBuffer',
]);

const isNameChar = (ch: string): boolean =>
    (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9') || ch === '_';

/**
 * 从 `#define` 行中拆出宏名、参数列表与值
 */
const parseDefineText = (line: string): { name: string; params: string; value: string } | null => {
    const keywordIndex = line.indexOf('#define');
    if (keywordIndex < 0)
        return null;

    const afterDefine = line.slice(keywordIndex + '#define'.length).trim();
    if (!afterDefine)
        return null;

    let nameEnd = 0;
    while (nameEnd < afterDefine.length && isNameChar(afterDefine[nameEnd]))
        nameEnd++;
    if (nameEnd === 0)
        return null;

    const name = afterDefine.slice(0, nameEnd);
    let rest = afterDefine.slice(nameEnd);

    // 函数式宏：紧跟名称的 `(...)` 是参数列表
    let params = '';
    if (rest.startsWith('(')) {
        let depth = 0;
        let closeIndex = -1;
        for (let scan = 0; scan < rest.length; scan++) {
            if (rest[scan] === '(')
                depth++;
            else if (rest[scan] === ')') {
                depth--;
                if (depth === 0) {
                    closeIndex = scan;
                    break;
                }
            }
        }
        if (closeIndex >= 0) {
            params = rest.slice(0, closeIndex + 1);
            rest = rest.slice(closeIndex + 1);
        }
    }

    return { name, params, value: rest.trim() };
};

/**
 * 把宏定义拆解为 detail 文本
 */
const buildMacroDetail = (params: string, value: string): string => {
    let detail = params;
    if (value.length > 30)
        detail += ' = ' + value.substring(0, 30) + '...';
    else if (value)
        detail += ' = ' + value;
    return detail.trim();
};

/**
 * 解析 #define 宏定义
 */
const parseDefines = (
    context: ParseContext,
    parentSymbol: DocumentSymbol,
    startOffset: number,
    endOffset: number
): void => {
    if (context.token.isCancellationRequested)
        return;

    for (const token of context.tokens) {
        if (token.kind !== 'preprocessor')
            continue;
        if (token.start < startOffset || token.end > endOffset)
            continue;

        const parsed = parseDefineText(token.text);
        if (!parsed)
            continue;

        const nameIndex = token.text.indexOf(parsed.name);
        const nameOffset = token.start + (nameIndex >= 0 ? nameIndex : 0);

        parentSymbol.children.push(createSymbol(
            parsed.name,
            buildMacroDetail(parsed.params, parsed.value),
            SymbolKind.Constant,
            createRangeFromOffsets(context, token.start, token.end),
            createRangeFromOffsets(context, nameOffset, nameOffset + parsed.name.length)
        ));
    }
};

/**
 * 从类型名之后解析出元素类型、变量名与后续 token 位置
 */
const readDeclarationName = (
    tokens: readonly { kind: string; text: string }[],
    typeEndIndex: number
): { elementType: string; nameIndex: number } | null => {
    let probe = typeEndIndex + 1;
    let elementType = '';

    // 可选泛型参数 `< 元素类型 >`
    if (tokens[probe]?.text === '<') {
        const elementToken = tokens[probe + 1];
        if (elementToken && elementToken.kind === 'identifier') {
            elementType = elementToken.text;
            probe += 2;
            if (tokens[probe]?.text === '>')
                probe++;
        }
    }

    const nameToken = tokens[probe];
    if (!nameToken || nameToken.kind !== 'identifier')
        return null;

    return { elementType, nameIndex: probe };
};

/**
 * 解析 `类型 [<元素类型>] 名称 [ : register(...) ] ;` 形式的声明
 */
const parseTypedDeclarations = (
    context: ParseContext,
    parentSymbol: DocumentSymbol,
    startOffset: number,
    endOffset: number,
    types: ReadonlySet<string>
): void => {
    if (context.token.isCancellationRequested)
        return;

    const tokens = context.tokens.filter(t => t.start >= startOffset && t.end <= endOffset);

    for (let index = 0; index < tokens.length; index++) {
        if (context.token.isCancellationRequested)
            return;

        const typeToken = tokens[index];
        if (typeToken.kind !== 'identifier' || !types.has(typeToken.text))
            continue;

        const declaration = readDeclarationName(tokens, index);
        if (!declaration)
            continue;

        const nameToken = tokens[declaration.nameIndex];
        const after = tokens[declaration.nameIndex + 1];
        if (after && after.text !== ';' && after.text !== ':' && after.text !== ',')
            continue;

        const detail = declaration.elementType
            ? `${typeToken.text}<${declaration.elementType}>`
            : typeToken.text;

        parentSymbol.children.push(createSymbol(
            nameToken.text,
            detail,
            SymbolKind.Variable,
            createRangeFromOffsets(context, typeToken.start, nameToken.end),
            createRangeFromOffsets(context, nameToken.start, nameToken.end)
        ));
    }
};

/**
 * 解析 HLSL 脚本段（结构体、函数、变量、宏、纹理、Buffer）
 */
const parseHlslScript = (
    context: ParseContext,
    parentSymbol: DocumentSymbol,
    startOffset: number,
    endOffset: number
): void => {
    if (context.token.isCancellationRequested)
        return;

    parseTypedDeclarations(context, parentSymbol, startOffset, endOffset, textureTypes);
    parseTypedDeclarations(context, parentSymbol, startOffset, endOffset, bufferTypes);

    const bracket = new BracketInfo(context.document, startOffset, null);
    bracket.set_end(endOffset);

    parseScript(context, parentSymbol, bracket);
    parseDefines(context, parentSymbol, startOffset, endOffset);
};

/**
 * 解析 HLSL 文档（.hlsl/.hlsli/.cginc/.compute）
 */
const buildHlslDocumentSymbols = (document: TextDocument, token: CancellationToken): DocumentSymbol[] => {
    if (token.isCancellationRequested)
        return [];

    // 让通用变量解析跳过纹理/Buffer 类型，避免与专用解析器重复
    // 通过上下文传入而非模块级状态，避免污染后续 shaderlab 解析
    const context = createParseContext(
        document,
        token,
        new Set([...textureTypes, ...bufferTypes])
    );
    const text = document.getText();
    const range = createRangeFromOffsets(context, 0, text.length);
    const rootSymbol = createSymbol('HLSL', '', SymbolKind.File, range, range);

    parseHlslScript(context, rootSymbol, 0, text.length);
    return rootSymbol.children;
};

export {
    parseDefines,
    parseHlslScript,
    buildHlslDocumentSymbols,
    parseDefineText,
    textureTypes,
    bufferTypes,
};
