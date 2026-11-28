// 模板泛型（尖括号）格式化测试
//
// 修复前 < > 一律按比较运算符处理，HLSL 资源类型被加空格：
//   StructuredBuffer<float4> buf;  →  StructuredBuffer < float4 > buf;
// 这会直接改坏 Unity SRP/URP 中大量 shader 代码。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { TextDocument } = require('vscode-languageserver-textdocument');
const { formatDocument } = require('../dist/server/shared.FormattingEditProvider.js');

const noToken = { isCancellationRequested: false };

/** 格式化文本 */
const format = (src, languageId = 'shaderlab') =>
    formatDocument(TextDocument.create('file:///generic.shader', languageId, 1, src), 4, noToken);

/** 包进 HLSLPROGRAM 代码段 */
const wrap = (body) => `Shader "x"
{
    HLSLPROGRAM
    ${body}
    ENDHLSL
}
`;

/** 断言格式化后包含期望文本 */
const expectContains = (body, expected) => {
    const out = format(wrap(body));
    assert.ok(out.includes(expected), `期望包含 ${JSON.stringify(expected)}\n实际输出:\n${out}`);
    return out;
};

// ===== 模板泛型：定界符紧贴 =====

test('StructuredBuffer 泛型不加空格', () => {
    expectContains('StructuredBuffer<float4> buf;', 'StructuredBuffer<float4> buf;');
});

test('RWStructuredBuffer 泛型不加空格', () => {
    expectContains('RWStructuredBuffer<float4> buf;', 'RWStructuredBuffer<float4> buf;');
});

test('Texture2D 泛型不加空格', () => {
    expectContains('Texture2D<float4> tex;', 'Texture2D<float4> tex;');
});

test('Texture2DArray 泛型不加空格', () => {
    expectContains('Texture2DArray<float4> arr;', 'Texture2DArray<float4> arr;');
});

test('RWTexture2D 泛型不加空格', () => {
    expectContains('RWTexture2D<float4> rw;', 'RWTexture2D<float4> rw;');
});

test('AppendStructuredBuffer 泛型不加空格', () => {
    expectContains('AppendStructuredBuffer<float4> app;', 'AppendStructuredBuffer<float4> app;');
});

test('嵌套模板泛型不加空格', () => {
    const out = format(wrap('Texture2D<Texture2D<int> > nested;'));
    // 嵌套的 > > 应合并为 >>，与 HLSL 习惯一致
    assert.ok(out.includes('Texture2D<Texture2D<int>> nested;'), out);
});

test('模板泛型后可跟数组维度', () => {
    expectContains('Texture2D<float4> arr[4];', 'Texture2D<float4> arr[4];');
});

test('模板泛型后可跟 register 绑定', () => {
    expectContains('Texture2D<float4> tex : register(t0);', 'Texture2D<float4> tex : register(t0);');
});

test('vector 泛型不加空格', () => {
    expectContains('vector<float, 4> v;', 'vector<float, 4> v;');
});

test('matrix 泛型不加空格', () => {
    expectContains('matrix<float, 4, 4> m;', 'matrix<float, 4, 4> m;');
});

test('几何着色器流类型泛型不加空格', () => {
    expectContains('TriangleStream<GeometryShaderOutput> stream;', 'TriangleStream<GeometryShaderOutput> stream;');
});

// ===== 比较运算符不受影响 =====

test('小于号仍是比较运算符', () => {
    expectContains('float a = b < c;', 'float a = b < c;');
});

test('大于号仍是比较运算符', () => {
    expectContains('float a = b > c;', 'float a = b > c;');
});

test('小于等于仍是比较运算符', () => {
    expectContains('float a = b <= c;', 'float a = b <= c;');
});

test('大于等于仍是比较运算符', () => {
    expectContains('float a = b >= c;', 'float a = b >= c;');
});

test('左移运算符保持不变', () => {
    expectContains('float a = b << 2;', 'float a = b << 2;');
});

test('右移运算符保持不变', () => {
    expectContains('float a = b >> 2;', 'float a = b >> 2;');
});

test('if 条件中的比较保持空格', () => {
    const out = format(wrap('if (a < b) { x = 1; }'));
    assert.ok(out.includes('if (a < b)'), out);
});

test('可泛型类型名用作比较时仍按比较处理', () => {
    // Buffer 是泛型类型名，但这里没有配对的 >，应退回比较运算
    const out = format(wrap('float a = Buffer < b;'));
    assert.ok(out.includes('Buffer < b'), out);
});

test('比较与模板混用互不干扰', () => {
    const out = format(wrap('Texture2D<float4> tex;\nfloat a = b < c;\nfloat d = e > f;'));
    assert.ok(out.includes('Texture2D<float4> tex;'), out);
    assert.ok(out.includes('float a = b < c;'), out);
    assert.ok(out.includes('float d = e > f;'), out);
});

// ===== hlsl 独立文件 =====

test('hlsl 文件中模板泛型正确', () => {
    const out = format('StructuredBuffer<float4> buf;\nTexture2D<float4> tex;\n', 'hlsl');
    assert.ok(out.includes('StructuredBuffer<float4> buf;'), out);
    assert.ok(out.includes('Texture2D<float4> tex;'), out);
});

test('hlsl 文件中比较运算正确', () => {
    const out = format('void F()\n{\n    bool a = b < c;\n}\n', 'hlsl');
    assert.ok(out.includes('bool a = b < c;'), out);
});

// ===== 幂等性 =====

test('模板泛型格式化幂等', () => {
    const cases = [
        'StructuredBuffer<float4> buf;',
        'Texture2D<float4> tex;',
        'Texture2D<Texture2D<int> > nested;',
        'Texture2D<float4> tex : register(t0);',
        'vector<float, 4> v;',
        'TriangleStream<GeometryShaderOutput> stream;',
    ];
    for (const body of cases) {
        const once = format(wrap(body));
        const twice = format(once);
        assert.equal(twice, once, `${body} 二次格式化结果应一致`);
    }
});

test('比较运算格式化幂等', () => {
    const once = format(wrap('float a = b < c;\nfloat d = e > f;'));
    assert.equal(format(once), once);
});
