import { SymbolKind } from 'vscode-languageserver';
import {
    ParseContext,
    SymbolNode,
    createSymbol,
    createRangeFromOffsets,
    tokensInRange,
} from './shared.DocumentSymbolProvider.js';
import { Token } from './shared.Tokenizer.js';

/**
 * 解析 Properties 中的属性声明（基于 token）
 *
 * 结构：`[特性] 名称 ( "显示名" , 类型 ) = 默认值`
 * 特性 `[...]` 内的标识符（如 Toggle）不是属性名，需要排除。
 */

/**
 * 从 `(` 开始找到配对的 `)` 下标
 */
const findCloseParen = (tokens: readonly Token[], openIndex: number): number => {
    let depth = 0;
    for (let scan = openIndex; scan < tokens.length; scan++) {
        const text = tokens[scan].text;
        if (text === '(')
            depth++;
        else if (text === ')') {
            depth--;
            if (depth === 0)
                return scan;
        }
    }
    return -1;
};

/**
 * 在括号内找到分隔显示名与类型的逗号
 */
const findTypeComma = (tokens: readonly Token[], openIndex: number, closeIndex: number): number => {
    let depth = 0;
    for (let scan = openIndex; scan < closeIndex; scan++) {
        const text = tokens[scan].text;
        if (text === '(')
            depth++;
        else if (text === ')')
            depth--;
        else if (text === ',' && depth === 1)
            return scan;
    }
    return -1;
};

/**
 * 读取属性的类型描述（逗号之后、右括号之前）
 */
const readPropertyType = (tokens: readonly Token[], openIndex: number, closeIndex: number): string => {
    const commaIndex = findTypeComma(tokens, openIndex, closeIndex);
    if (commaIndex <= 0)
        return '';
    return tokens.slice(commaIndex + 1, closeIndex).map(t => t.text).join('');
};

/**
 * 解析 Properties 块内的属性声明
 */
// 单遍扫描并按 token 角色分支，逻辑线性但分支较多
// eslint-disable-next-line complexity
const parseProperties = (
    context: ParseContext,
    parentSymbol: SymbolNode,
    startOffset: number,
    endOffset: number
): void => {
    if (context.token.isCancellationRequested)
        return;

    const tokens = tokensInRange(context, startOffset, endOffset);

    /** 当前是否位于特性方括号内 */
    let attributeDepth = 0;

    for (let index = 0; index < tokens.length; index++) {
        if (context.token.isCancellationRequested)
            return;

        const token = tokens[index];

        // 跟踪特性方括号
        if (token.text === '[') {
            attributeDepth++;
            continue;
        }
        if (token.text === ']') {
            if (attributeDepth > 0)
                attributeDepth--;
            continue;
        }

        // 特性内的标识符跳过（如 Toggle）
        if (attributeDepth > 0 || token.kind !== 'identifier')
            continue;

        // 名称后必须是 `(`
        const openIndex = index + 1;
        if (tokens[openIndex]?.text !== '(')
            continue;

        const closeIndex = findCloseParen(tokens, openIndex);
        if (closeIndex < 0)
            continue;

        const node = createSymbol(
            token.text,
            readPropertyType(tokens, openIndex, closeIndex),
            SymbolKind.Property,
            createRangeFromOffsets(context, token.start, tokens[closeIndex].end),
            createRangeFromOffsets(context, token.start, token.end)
        );
        parentSymbol.children.push(node);
        index = closeIndex;
    }
};

export { parseProperties };
