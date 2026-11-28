import { Range, TextDocument } from 'vscode-languageserver-textdocument';
import { CancellationToken } from 'vscode-languageserver';

/**
 * 成对括号结构（`{}` 与 `()`）的解析结果
 */
class BracketInfo {
    readonly document: TextDocument;
    readonly start: number;
    private _end: number;
    get end() { return this._end; }
    readonly bracketType: '()' | '{}' | null;
    readonly children: BracketInfo[];

    constructor(document: TextDocument, start: number, bracketType: '()' | '{}' | null) {
        this.document = document;
        this.start = start;
        this._end = document.getText().length;
        this.bracketType = bracketType;
        this.children = [];
    }

    set_end(value: number) { this._end = value; }

    get text() {
        return this.document.getText(this.range);
    }

    get range(): Range {
        return {
            start: this.document.positionAt(this.start),
            end: this.document.positionAt(this.end),
        };
    }
}

/**
 * 获取所有成对的括号
 * @returns 结束位置
 */
const getBrackets = (
    text: string,
    start: number,
    root: BracketInfo,
    brackets: { key: '{' | '('; index: number }[],
    token: CancellationToken
): number => {
    let index = start;
    for (; index < text.length; index++) {
        if (token.isCancellationRequested)
            return index;

        const ch = text[index];
        if (ch === '{') {
            brackets.push({ key: '{', index });
            const current = new BracketInfo(root.document, index, '{}');
            root.children.push(current);
            index = getBrackets(text, index + 1, current, brackets, token);
        }
        else if (ch === '(') {
            brackets.push({ key: '(', index });
            const current = new BracketInfo(root.document, index, '()');
            root.children.push(current);
            index = getBrackets(text, index + 1, current, brackets, token);
        }
        else if (ch === '}') {
            if (brackets.length === 0)
                break;
            const last = brackets.pop();
            if (!last || last.key !== '{')
                break;
            root.set_end(index + 1);
            return index;
        }
        else if (ch === ')') {
            if (brackets.length === 0)
                break;
            const last = brackets.pop();
            if (!last || last.key !== '(')
                break;
            root.set_end(index + 1);
            return index;
        }
    }
    return index;
};

const documentStructureUtils = {
    getRootBracket(document: TextDocument, token: CancellationToken): BracketInfo {
        const text = document.getText();
        const rootBracket = new BracketInfo(document, 0, null);
        getBrackets(text, 0, rootBracket, [], token);
        return rootBracket;
    },
};

export { BracketInfo, documentStructureUtils };
