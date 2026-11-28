// 多行括号续行缩进测试
//
// 修复前缩进只由花括号层级推导，
// 多行函数签名的参数行与签名首行同层级，格式化后完全失去可读性。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { TextDocument } = require('vscode-languageserver-textdocument');
const { formatDocument } = require('../dist/server/shared.FormattingEditProvider.js');

const noToken = { isCancellationRequested: false };

const format = (src, languageId = 'shaderlab') =>
    formatDocument(TextDocument.create('file:///indent.shader', languageId, 1, src), 4, noToken);

/** 包进代码段 */
const wrap = (body) => `Shader "x"
{
    HLSLPROGRAM
${body}
    ENDHLSL
}
`;

/** 取包含指定片段的行 */
const lineWith = (text, fragment) => text.split('\n').find(line => line.includes(fragment)) ?? '';

/** 计算行首空格数 */
const indentOf = (line) => line.length - line.trimStart().length;

// ===== 多行函数签名 =====

test('多行函数签名的参数行获得续行缩进', () => {
    const out = format(wrap(`    float4 frag(
        float4 p : SV_POSITION,
        float2 uv : TEXCOORD0
    ) : SV_Target
    {
        return p;
    }`));

    const firstParam = lineWith(out, 'float4 p');
    const signature = lineWith(out, 'float4 frag(');

    assert.ok(indentOf(firstParam) > indentOf(signature),
        `参数行缩进应大于签名行\n签名: ${JSON.stringify(signature)}\n参数: ${JSON.stringify(firstParam)}`);
});

test('多个参数行缩进一致', () => {
    const out = format(wrap(`    float4 frag(
        float4 p : SV_POSITION,
        float2 uv : TEXCOORD0
    ) : SV_Target
    {
        return p;
    }`));

    const first = lineWith(out, 'float4 p');
    const second = lineWith(out, 'float2 uv');
    assert.equal(indentOf(second), indentOf(first));
});

test('签名结尾的右括号回到签名层级', () => {
    const out = format(wrap(`    float4 frag(
        float4 p : SV_POSITION
    ) : SV_Target
    {
        return p;
    }`));

    const signature = lineWith(out, 'float4 frag(');
    const closing = lineWith(out, ') : SV_Target');

    assert.equal(indentOf(closing), indentOf(signature),
        `右括号行应与签名行同层级\n签名: ${JSON.stringify(signature)}\n右括号: ${JSON.stringify(closing)}`);
});

test('多行签名格式化幂等', () => {
    const source = wrap(`    float4 frag(
        float4 p : SV_POSITION,
        float2 uv : TEXCOORD0
    ) : SV_Target
    {
        return p;
    }`);
    const once = format(source);
    assert.equal(format(once), once);
});

// ===== 控制语句跨行 =====

test('if 条件跨行时次行缩进', () => {
    const out = format(`Shader "x"
{
    void F()
    {
        if (a &&
        b)
        {
            x = 1;
        }
    }
}
`);

    const firstLine = lineWith(out, 'if (a &&');
    const secondLine = lineWith(out, 'b)');
    assert.ok(indentOf(secondLine) > indentOf(firstLine),
        `条件续行应有额外缩进\n首行: ${JSON.stringify(firstLine)}\n次行: ${JSON.stringify(secondLine)}`);
});

test('控制语句跨行格式化幂等', () => {
    const source = `Shader "x"
{
    void F()
    {
        if (a &&
        b)
        {
            x = 1;
        }
    }
}
`;
    const once = format(source);
    assert.equal(format(once), once);
});

// ===== 函数调用跨行 =====

test('函数调用的参数跨行时缩进', () => {
    const out = format(wrap(`    float4 frag() : SV_Target
    {
        return tex2D(
        sampler,
        uv);
    }`));

    const callLine = lineWith(out, 'return tex2D(');
    const argLine = lineWith(out, 'sampler,');
    assert.ok(indentOf(argLine) > indentOf(callLine),
        `调用参数应有额外缩进\n调用: ${JSON.stringify(callLine)}\n参数: ${JSON.stringify(argLine)}`);
});

// ===== 单行场景不受影响 =====

test('单行函数签名不引入额外缩进', () => {
    const out = format(wrap(`    float4 frag(float4 p : SV_POSITION) : SV_Target
    {
        return p;
    }`));

    assert.ok(out.includes('float4 frag(float4 p : SV_POSITION) : SV_Target'), out);
    const declLine = lineWith(out, 'float4 frag(');
    // 代码段内为 4 空格缩进
    assert.equal(indentOf(declLine), 4, `实际: ${JSON.stringify(declLine)}`);
});

test('单行括号不产生续行缩进', () => {
    const out = format(wrap(`    void F()
    {
        float a = (1 + 2) * 3;
        return;
    }`));

    const line = lineWith(out, 'float a = (1 + 2) * 3;');
    assert.equal(indentOf(line), 8, `实际: ${JSON.stringify(line)}`);
});

test('结构体字段不受影响', () => {
    const out = format(wrap(`    struct v2f
    {
        float4 pos : SV_POSITION;
        float2 uv : TEXCOORD0;
    };`));

    const field = lineWith(out, 'float4 pos');
    assert.equal(indentOf(field), 8, `实际: ${JSON.stringify(field)}`);
});

test('for 循环头不产生额外缩进', () => {
    const out = format(`Shader "x"
{
    void F()
    {
        for (int i = 0; i < 2; i++)
        {
            x += i;
        }
    }
}
`);

    const forLine = lineWith(out, 'for (int i');
    assert.equal(indentOf(forLine), 8, `实际: ${JSON.stringify(forLine)}`);
});

// ===== 嵌套括号 =====

test('嵌套调用跨行时缩进正确', () => {
    const out = format(wrap(`    float4 frag() : SV_Target
    {
        return saturate(
        tex2D(
        sampler,
        uv));
    }`));

    // 只校验不崩溃且缩进递增
    const outer = lineWith(out, 'return saturate(');
    const inner = lineWith(out, 'tex2D(');
    assert.ok(indentOf(inner) >= indentOf(outer), out);
});

test('括号闭合后恢复层级', () => {
    const out = format(wrap(`    float4 frag() : SV_Target
    {
        float a = foo(
        1);
        float b = 2;
        return a + b;
    }`));

    const afterCall = lineWith(out, 'float b = 2;');
    const beforeCall = lineWith(out, 'float a = foo(');
    assert.equal(indentOf(afterCall), indentOf(beforeCall),
        `括号闭合后应恢复\n调用行: ${JSON.stringify(beforeCall)}\n后续行: ${JSON.stringify(afterCall)}`);
});
