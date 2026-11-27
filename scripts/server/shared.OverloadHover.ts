import { DocumentSymbol, Position } from 'vscode-languageserver';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { declarationModifiers, findVariableSignatureType, readArrayDimensions } from './shared.CompletionUtils.js';
import { normalizedDocument } from './shared.TextUtils.js';
import { Token, tokenize } from './shared.Tokenizer.js';

const closingTokens = new Map([['(', ')'], ['[', ']'], ['{', '}']]);

/** 提取调用或签名的参数，忽略嵌套表达式里的逗号。 */
const readArguments = (tokens: readonly Token[]): Token[][] | null => {
    if (tokens[0]?.text !== '(')
        return null;

    const args: Token[][] = [];
    const expected = [')'];
    let current: Token[] = [];
    for (const token of tokens.slice(1)) {
        if (token.text === expected[expected.length - 1]) {
            expected.pop();
            if (expected.length === 0) {
                if (current.length > 0 || args.length > 0)
                    args.push(current);
                return args;
            }
        }
        else if (expected.length === 1 && token.text === ',') {
            args.push(current);
            current = [];
            continue;
        }
        else {
            const closing = closingTokens.get(token.text);
            if (closing)
                expected.push(closing);
        }
        current.push(token);
    }
    return null;
};

const codeTokens = (text: string): Token[] => tokenize(text).filter(token =>
    token.kind !== 'comment' && token.kind !== 'eof');

/** 只采用可可靠推断的实参类型，复杂表达式保留全部候选。 */
const readCallTypes = (document: TextDocument, wordEnd: Position): string[] | null => {
    const source = normalizedDocument(document);
    const offset = source.offsetAt(wordEnd);
    const args = readArguments(codeTokens(source.getText().slice(offset)));
    if (!args)
        return null;
    const types: string[] = [];
    for (const arg of args) {
        const [value] = arg;
        if (arg.length !== 1 || value.kind !== 'identifier')
            return null;
        const type = findVariableSignatureType(document, value.text, source.positionAt(offset + value.start));
        if (!type)
            return null;
        types.push(type);
    }
    return types;
};

const readParameterType = (tokens: readonly Token[]): string | null => {
    const start = tokens.findIndex(token => !declarationModifiers.has(token.text));
    const type = tokens[start];
    const name = tokens[start + 1];
    if (type?.kind !== 'identifier' || name?.kind !== 'identifier')
        return null;
    const dimensions = readArrayDimensions(tokens, start + 2);
    if (!dimensions)
        return null;
    const next = tokens[dimensions.end];
    return !next || next.text === ':' || next.text === '=' ? type.text + dimensions.suffix : null;
};

/** 判断声明是否与每个已知实参类型精确匹配。 */
const matchesParameterTypes = (document: TextDocument, symbol: DocumentSymbol, types: readonly string[]): boolean => {
    const source = normalizedDocument(document);
    const args = readArguments(codeTokens(source.getText({ start: symbol.selectionRange.end, end: symbol.range.end })));
    if (args?.length === 1 && args[0].length === 1 && args[0][0].text === 'void')
        return types.length === 0;
    return args?.length === types.length && args.every((arg, index) => readParameterType(arg) === types[index]);
};

export { readCallTypes, matchesParameterTypes };
