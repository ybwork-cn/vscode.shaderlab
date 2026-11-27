import { DocumentSymbol, SymbolKind } from 'vscode-languageserver';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { CancellationToken } from 'vscode-languageserver';
import { BracketInfo } from './shared.DocumentStructure.js';
import {
    ParseContext,
    SymbolNode,
    createParseContext,
    createSymbol,
    createRangeFromOffsets,
    tokensInRange,
} from './shared.DocumentSymbolProvider.js';
import { CodeBlock, parseCodeBlocks } from './shared.CodeBlock.js';
import { parseProperties } from './shaderlab.Properties.js';
import { parseHlslScript } from './hlsl.DocumentSymbolProvider.js';
import { createResourceTypeSet } from './shared.ResourceTypes.js';
import { Token } from './shared.Tokenizer.js';

/**
 * ShaderLab 文档结构解析（基于 token）
 *
 * 按 `关键字 [名称] {` 的结构识别 Shader / Properties / SubShader / Pass 与代码段，
 * 不使用正则从文本里匹配。
 */

/** 已归属到代码段节点的代码段起始偏移集合（每次解析独立创建，不跨文档共享） */
type ClaimedBlocks = Set<number>;

/** 一个 `关键字 [名称] {` 形式的块头 */
interface BlockHeader {
    keyword: Token;
    /** 关键字与 `{` 之间的名称 token（如 Shader 名、Pass 名） */
    nameToken: Token | null;
    openBrace: Token;
    closeOffset: number;
}

const skippable = (token: Token): boolean =>
    token.kind === 'comment' || token.kind === 'preprocessor';

/**
 * 建立 `{` 偏移 → `}` 结束偏移的配对表
 */
const buildBraceMap = (tokens: readonly Token[]): Map<number, number> => {
    const map = new Map<number, number>();
    const stack: Token[] = [];
    for (const token of tokens) {
        if (token.text === '{')
            stack.push(token);
        else if (token.text === '}' && stack.length > 0) {
            const open = stack.pop();
            if (open)
                map.set(open.start, token.end);
        }
    }
    return map;
};

/**
 * 从关键字之后查找 `{`，途中最多接受一个名称 token
 */
const findBraceAfterKeyword = (
    tokens: readonly Token[],
    keywordIndex: number
): { nameToken: Token | null; braceToken: Token | null } => {
    let nameToken: Token | null = null;
    for (let probe = keywordIndex + 1; probe < tokens.length; probe++) {
        const token = tokens[probe];
        if (skippable(token))
            continue;
        if (token.text === '{')
            return { nameToken, braceToken: token };
        // 名称（字符串或标识符）只接受一个
        if ((token.kind === 'string' || token.kind === 'identifier') && !nameToken) {
            nameToken = token;
            continue;
        }
        break;
    }
    return { nameToken, braceToken: null };
};

/**
 * 查找指定关键字的所有块头
 */
const findBlockHeaders = (
    context: ParseContext,
    keyword: string,
    searchFrom: number,
    searchTo: number,
    blocks: readonly CodeBlock[] = []
): BlockHeader[] => {
    // 嵌入语言的括号不属于 ShaderLab 容器，条件分支也不能改变外层配对。
    let blockIndex = 0;
    const tokens = tokensInRange(context, searchFrom, searchTo).filter(token => {
        while (blocks[blockIndex] && blocks[blockIndex].endKeywordOffset < token.start)
            blockIndex++;
        const block = blocks[blockIndex];
        return !block || token.start < block.startKeywordOffset;
    });
    const braceMap = buildBraceMap(tokens);
    const result: BlockHeader[] = [];

    for (let index = 0; index < tokens.length; index++) {
        const token = tokens[index];
        if (token.kind !== 'identifier' || token.text.toLowerCase() !== keyword.toLowerCase())
            continue;

        const found = findBraceAfterKeyword(tokens, index);
        if (!found.braceToken)
            continue;

        const closeOffset = braceMap.get(found.braceToken.start);
        if (closeOffset === undefined)
            continue;

        result.push({
            keyword: token,
            nameToken: found.nameToken,
            openBrace: found.braceToken,
            closeOffset,
        });

        // 跳过该块，避免块内同名关键字被重复识别
        while (index + 1 < tokens.length && tokens[index + 1].start < closeOffset)
            index++;
    }

    return result;
};

/**
 * 在指定区间内创建代码段符号，并把代码体按 hlsl/cg 解析
 */
const parseCodeBlocksInRange = (
    context: ParseContext,
    parentSymbol: SymbolNode,
    blocks: readonly CodeBlock[],
    claimed: ClaimedBlocks,
    rangeStart: number,
    rangeEnd: number
): void => {
    for (const block of blocks) {
        if (context.token.isCancellationRequested)
            return;

        if (block.startKeywordOffset < rangeStart || block.endKeywordOffset > rangeEnd)
            continue;

        // 同一代码段只归属最内层节点
        if (claimed.has(block.startKeywordOffset))
            continue;
        claimed.add(block.startKeywordOffset);

        // 代码段符号的 detail 标注语言归属（hlsl / cg）
        const node = createSymbol(
            block.startKeyword,
            block.language,
            block.kind === 'program' ? SymbolKind.Module : SymbolKind.Namespace,
            { start: block.startKeywordRange.start, end: block.endKeywordRange.end },
            block.startKeywordRange
        );
        parentSymbol.children.push(node);

        // 代码体按对应语言解析（与独立 hlsl 文件共用同一套解析，能力保持一致）
        parseHlslScript(context, node, block.bodyStartOffset, block.bodyEndOffset);
    }
};

/**
 * 解析 SubShader：Pass 块与直接写在其中的代码段
 */
const parseSubShader = (
    context: ParseContext,
    parentSymbol: SymbolNode,
    bracket: BracketInfo,
    blocks: readonly CodeBlock[],
    claimed: ClaimedBlocks
): void => {
    if (context.token.isCancellationRequested)
        return;

    for (const header of findBlockHeaders(context, 'Pass', bracket.start, bracket.end, blocks)) {
        if (context.token.isCancellationRequested)
            return;

        const nameToken = header.nameToken;
        const selectionRange = nameToken
            ? createRangeFromOffsets(context, nameToken.start, nameToken.end)
            : createRangeFromOffsets(context, header.keyword.start, header.keyword.end);

        const node = createSymbol(
            'Pass',
            nameToken ? nameToken.text : '',
            SymbolKind.Package,
            createRangeFromOffsets(context, header.keyword.start, header.closeOffset),
            selectionRange
        );
        parentSymbol.children.push(node);

        parseCodeBlocksInRange(context, node, blocks, claimed, header.openBrace.end, header.closeOffset - 1);
    }

    // 直接写在 SubShader 里的代码段
    parseCodeBlocksInRange(context, parentSymbol, blocks, claimed, bracket.start, bracket.end);
};

/**
 * 解析 Shader 块：Properties 与 SubShader
 */
const parseShader = (
    context: ParseContext,
    parentSymbol: SymbolNode,
    bracket: BracketInfo,
    blocks: readonly CodeBlock[],
    claimed: ClaimedBlocks
): void => {
    if (context.token.isCancellationRequested)
        return;

    // Properties
    for (const header of findBlockHeaders(context, 'Properties', bracket.start, bracket.end, blocks)) {
        const node = createSymbol(
            'Properties',
            '',
            SymbolKind.Package,
            createRangeFromOffsets(context, header.keyword.start, header.closeOffset),
            createRangeFromOffsets(context, header.keyword.start, header.keyword.end)
        );
        parentSymbol.children.push(node);
        parseProperties(context, node, header.openBrace.end, header.closeOffset - 1);
    }

    // SubShader
    for (const header of findBlockHeaders(context, 'SubShader', bracket.start, bracket.end, blocks)) {
        if (context.token.isCancellationRequested)
            return;

        const node = createSymbol(
            'SubShader',
            '',
            SymbolKind.Package,
            createRangeFromOffsets(context, header.keyword.start, header.closeOffset),
            createRangeFromOffsets(context, header.keyword.start, header.keyword.end)
        );
        parentSymbol.children.push(node);

        // 空块 `SubShader { }` 没有内容需要解析
        if (header.closeOffset <= header.openBrace.start + 2)
            continue;

        const subBracket = new BracketInfo(context.document, header.openBrace.start, '{}');
        subBracket.set_end(header.closeOffset);
        parseSubShader(context, node, subBracket, blocks, claimed);
    }

    // 直接写在 Shader 块里的代码段（HLSLINCLUDE / CGINCLUDE 常见于此位置）
    // 已归属到 SubShader/Pass 的代码段由 claimed 集合排除，不会重复
    parseCodeBlocksInRange(context, parentSymbol, blocks, claimed, bracket.start, bracket.end);
};

/**
 * 解析整个 ShaderLab 文档的符号树
 */
const buildDocumentSymbols = (document: TextDocument, token: CancellationToken): DocumentSymbol[] => {
    if (token.isCancellationRequested)
        return [];

    // 每次解析独立创建，避免不同文档/并发解析之间相互影响
    const claimed: ClaimedBlocks = new Set<number>();

    // 代码段内的纹理/Buffer 由专用解析处理，通用变量解析需跳过这些类型
    const context = createParseContext(document, token, createResourceTypeSet());
    const blocks = parseCodeBlocks(document, document.languageId);

    // 顶层 `Shader "名称" {`
    const headers = findBlockHeaders(context, 'Shader', 0, Number.MAX_SAFE_INTEGER, blocks);
    const root = headers[0];
    if (!root)
        return [];

    const rootSymbol = createSymbol(
        'Shader',
        root.nameToken ? root.nameToken.text : '',
        SymbolKind.File,
        createRangeFromOffsets(context, root.keyword.start, root.closeOffset),
        createRangeFromOffsets(context, root.keyword.start, root.keyword.end)
    );

    const rootBracket = new BracketInfo(document, root.openBrace.start, '{}');
    rootBracket.set_end(root.closeOffset);
    parseShader(context, rootSymbol, rootBracket, blocks, claimed);

    return [rootSymbol];
};

export {
    buildDocumentSymbols,
    findBlockHeaders,
    parseCodeBlocksInRange,
};
