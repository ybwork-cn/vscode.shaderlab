/**
 * ShaderLab / HLSL 词法分析器
 *
 * 采用逐字符扫描（而非正则）产出 token，供格式化与符号解析共用。
 * 每个 token 都带有文档绝对偏移与"之前是否有空白/换行"的信息，
 * 结构化格式化据此判断换行、缩进与空格，不再依赖逐行正则替换。
 */

/**
 * token 种类
 */
type TokenKind =
    | 'identifier'   // 标识符 / 关键字
    | 'number'       // 数字字面量
    | 'string'       // 字符串字面量（含引号）
    | 'punct'        // 标点与运算符：{ } ( ) ; , : ? . [ ] 以及各类运算符
    | 'comment'      // 行注释 //... 与块注释 /*...*/
    | 'preprocessor' // 预处理指令行（#pragma、#define、#include、#if 等）
    | 'eof';

/**
 * 一个 token
 */
interface Token {
    kind: TokenKind;
    /** 原始文本 */
    text: string;
    /** 文档内起始偏移 */
    start: number;
    /** 文档内结束偏移（不含） */
    end: number;
    /** token 之前是否出现过空白（空格/制表符） */
    spaceBefore: boolean;
    /** token 之前是否有换行 */
    newlineBefore: boolean;
    /** 该 token 之前空行的数量（连续换行数 - 1，最小 0） */
    blankLinesBefore: number;
}

/** 多字符运算符，按长度降序匹配，避免 `<<` 被拆成两个 `<` */
const multiCharOperators = [
    '<<=', '>>=',
    '==', '!=', '<=', '>=', '&&', '||', '++', '--',
    '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=',
    '<<', '>>', '->', '::',
];

/** 单字符标点/运算符 */
const singleCharPunct = '{}()[];,:.?<>=+-*/%&|^!~@';

const isDigit = (ch: string): boolean => ch >= '0' && ch <= '9';

const isHexDigit = (ch: string): boolean =>
    isDigit(ch) || (ch >= 'a' && ch <= 'f') || (ch >= 'A' && ch <= 'F');

/** 标识符首字符：字母或下划线 */
const isIdentifierStart = (ch: string): boolean =>
    (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_';

/** 标识符后续字符：字母、数字、下划线 */
const isIdentifierPart = (ch: string): boolean =>
    isIdentifierStart(ch) || isDigit(ch);

/**
 * 词法分析
 * @param text 源文本（不应包含 \r，调用方需先做换行归一化）
 */
// 主循环按字符种类分派，分支多但每个分支都很简单，拆分反而降低可读性
// eslint-disable-next-line complexity
const tokenize = (text: string, wholeDirectives = true): Token[] => {
    const tokens: Token[] = [];
    let index = 0;
    let spaceBefore = false;
    let newlineCount = 0;

    const push = (kind: TokenKind, start: number, end: number, blankLines: number): void => {
        tokens.push({
            kind,
            text: text.slice(start, end),
            start,
            end,
            spaceBefore,
            newlineBefore: blankLines > 0 || newlineCount > 0,
            blankLinesBefore: Math.max(0, blankLines),
        });
        spaceBefore = false;
        newlineCount = 0;
    };

    while (index < text.length) {
        const ch = text[index];

        // 换行
        if (ch === '\n') {
            newlineCount++;
            index++;
            continue;
        }

        // 空白
        if (ch === ' ' || ch === '\t') {
            spaceBefore = true;
            index++;
            continue;
        }

        // 行注释
        if (ch === '/' && text[index + 1] === '/') {
            const start = index;
            while (index < text.length && text[index] !== '\n')
                index++;
            push('comment', start, index, newlineCount > 1 ? newlineCount - 1 : 0);
            continue;
        }

        // 块注释
        if (ch === '/' && text[index + 1] === '*') {
            const start = index;
            index += 2;
            while (index < text.length && !(text[index] === '*' && text[index + 1] === '/'))
                index++;
            index = Math.min(index + 2, text.length);
            push('comment', start, index, newlineCount > 1 ? newlineCount - 1 : 0);
            continue;
        }

        // 把反斜杠续行保留在同一 token 内，格式化不会拆开宏体。
        if (wholeDirectives && ch === '#') {
            const start = index;
            while (index < text.length) {
                if (text[index] === '\n' && text[index - 1] !== '\\')
                    break;
                index++;
            }
            push('preprocessor', start, index, newlineCount > 1 ? newlineCount - 1 : 0);
            continue;
        }

        // 字符串字面量
        if (ch === '"') {
            const start = index;
            index++;
            while (index < text.length) {
                if (text[index] === '\\') {
                    index += 2;
                    continue;
                }
                if (text[index] === '"') {
                    index++;
                    break;
                }
                // 字符串不跨行，遇到换行即终止（容错）
                if (text[index] === '\n')
                    break;
                index++;
            }
            push('string', start, index, newlineCount > 1 ? newlineCount - 1 : 0);
            continue;
        }

        // 数字字面量：整数、小数、科学计数、十六进制、后缀
        if (isDigit(ch) || (ch === '.' && isDigit(text[index + 1]))) {
            const start = index;

            if (ch === '0' && (text[index + 1] === 'x' || text[index + 1] === 'X')) {
                index += 2;
                while (index < text.length && (isHexDigit(text[index]) || text[index] === '_'))
                    index++;
            }
            else {
                while (index < text.length && (isDigit(text[index]) || text[index] === '_'))
                    index++;
                // 小数部分（避免把 `1..` 之类误吞，且不与成员访问冲突）
                if (text[index] === '.' && isDigit(text[index + 1])) {
                    index++;
                    while (index < text.length && (isDigit(text[index]) || text[index] === '_'))
                        index++;
                }
                // 指数部分
                if (text[index] === 'e' || text[index] === 'E') {
                    let lookahead = index + 1;
                    if (text[lookahead] === '+' || text[lookahead] === '-')
                        lookahead++;
                    if (isDigit(text[lookahead])) {
                        index = lookahead;
                        while (index < text.length && isDigit(text[index]))
                            index++;
                    }
                }
            }

            // 数值后缀：f/F/h/H/l/L/u/U 及其组合
            while (index < text.length) {
                const suffix = text[index];
                if (suffix === 'f' || suffix === 'F' || suffix === 'h' || suffix === 'H'
                    || suffix === 'l' || suffix === 'L' || suffix === 'u' || suffix === 'U')
                    index++;
                else
                    break;
            }

            // ShaderLab 属性类型（2D / 3D / 2DArray / 1D）紧跟在数字后，作为整体保留
            if (index < text.length && (text[index] === 'D' || text[index] === 'd')) {
                index++;
                // 2DArray / 3DArray 形式
                if (text.startsWith('Array', index))
                    index += 'Array'.length;
            }

            push('number', start, index, newlineCount > 1 ? newlineCount - 1 : 0);
            continue;
        }

        // 标识符 / 关键字
        if (isIdentifierStart(ch)) {
            const start = index;
            while (index < text.length && isIdentifierPart(text[index]))
                index++;
            push('identifier', start, index, newlineCount > 1 ? newlineCount - 1 : 0);
            continue;
        }

        // 多字符运算符
        let matched = false;
        for (const op of multiCharOperators) {
            if (text.startsWith(op, index)) {
                const start = index;
                index += op.length;
                push('punct', start, index, newlineCount > 1 ? newlineCount - 1 : 0);
                matched = true;
                break;
            }
        }
        if (matched)
            continue;

        // 单字符标点
        if (singleCharPunct.includes(ch)) {
            const start = index;
            index++;
            push('punct', start, index, newlineCount > 1 ? newlineCount - 1 : 0);
            continue;
        }

        // 其他未知字符按单字符吞掉，保证不丢内容
        const start = index;
        index++;
        push('punct', start, index, newlineCount > 1 ? newlineCount - 1 : 0);
    }

    tokens.push({
        kind: 'eof',
        text: '',
        start: text.length,
        end: text.length,
        spaceBefore: false,
        newlineBefore: newlineCount > 0,
        blankLinesBefore: Math.max(0, newlineCount - 1),
    });

    return tokens;
};

/**
 * 把换行符归一化为 \n（逐字符扫描，避免正则）
 */
const normalizeNewlines = (text: string): string => {
    if (!text.includes('\r'))
        return text;

    let result = '';
    for (let index = 0; index < text.length; index++) {
        const ch = text[index];
        if (ch === '\r') {
            // \r\n 只输出一个 \n；单独的 \r 也转为 \n
            result += '\n';
            if (text[index + 1] === '\n')
                index++;
            continue;
        }
        result += ch;
    }
    return result;
};

export {
    Token,
    TokenKind,
    tokenize,
    normalizeNewlines,
    isIdentifierStart,
    isIdentifierPart,
    isDigit,
};
