// 词法分析器测试
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { tokenize, normalizeNewlines } = require('../dist/server/shared.Tokenizer.js');

/** 便捷函数：取 token 的 [kind, text] 序列 */
const kinds = (src) => tokenize(normalizeNewlines(src))
    .filter(t => t.kind !== 'eof')
    .map(t => [t.kind, t.text]);

test('标识符与空白', () => {
    assert.deepEqual(kinds('float4 v;'), [
        ['identifier', 'float4'],
        ['identifier', 'v'],
        ['punct', ';'],
    ]);
});

test('数字字面量：整数、小数、科学计数、十六进制、后缀', () => {
    const numbers = (src) => tokenize(src).filter(t => t.kind === 'number').map(t => t.text);
    assert.deepEqual(numbers('1 1.5 1e3 1.5e-3 0x1F 2.0f 3u 4L'), ['1', '1.5', '1e3', '1.5e-3', '0x1F', '2.0f', '3u', '4L']);
});

test('ShaderLab 属性类型 2D / 3D / 2DArray 作为整体', () => {
    const numbers = (src) => tokenize(src).filter(t => t.kind === 'number').map(t => t.text);
    assert.deepEqual(numbers('2D'), ['2D']);
    assert.deepEqual(numbers('3D'), ['3D']);
    assert.deepEqual(numbers('2DArray'), ['2DArray']);
});

test('字符串字面量不跨行', () => {
    const tokens = kinds('"white"');
    assert.deepEqual(tokens, [['string', '"white"']]);
});

test('字符串内的花括号不计为标点', () => {
    const tokens = kinds('"a{}b"');
    assert.deepEqual(tokens, [['string', '"a{}b"']]);
});

test('行注释与块注释', () => {
    assert.deepEqual(kinds('// hi'), [['comment', '// hi']]);
    assert.deepEqual(kinds('/* a */'), [['comment', '/* a */']]);
});

test('预处理指令整行', () => {
    assert.deepEqual(kinds('#pragma vertex vert'), [['preprocessor', '#pragma vertex vert']]);
});

test('多字符运算符优先匹配', () => {
    const ops = (src) => tokenize(src).filter(t => t.kind === 'punct').map(t => t.text);
    assert.deepEqual(ops('<< >> <= >= == != && ||'), ['<<', '>>', '<=', '>=', '==', '!=', '&&', '||']);
});

test('换行与空行信息', () => {
    const tokens = tokenize(normalizeNewlines('a\nb\n\n\nc')).filter(t => t.kind !== 'eof');
    assert.equal(tokens[0].newlineBefore, false);
    assert.equal(tokens[1].newlineBefore, true);
    assert.equal(tokens[1].blankLinesBefore, 0);
    assert.equal(tokens[2].newlineBefore, true);
    assert.equal(tokens[2].blankLinesBefore, 2);
});

test('normalizeNewlines 统一换行符（逐字符扫描实现）', () => {
    assert.equal(normalizeNewlines('a\r\nb'), 'a\nb');
    assert.equal(normalizeNewlines('a\rb'), 'a\nb');
    assert.equal(normalizeNewlines('a\nb'), 'a\nb');
    assert.equal(normalizeNewlines('a\r\n\r\nb'), 'a\n\nb');
    assert.equal(normalizeNewlines(''), '');
});
