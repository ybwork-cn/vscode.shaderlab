// 单行块花括号内空格测试
//
// 修复前 `{` 之后与 `}` 之前都不加空格：
//   if(a){b=1;}  →  if (a) {b = 1; }
// 修复后非空块内部两侧各留一个空格，空块 `{}` 仍保持紧凑。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { TextDocument } = require('vscode-languageserver-textdocument');
const { formatDocument } = require('../dist/server/shared.FormattingEditProvider.js');

const noToken = { isCancellationRequested: false };

const format = (src, languageId = 'shaderlab') =>
    formatDocument(TextDocument.create('file:///brace.shader', languageId, 1, src), 4, noToken);

/** 断言格式化输出包含期望文本 */
const expectContains = (src, expected) => {
    const out = format(src);
    assert.ok(out.includes(expected), `期望包含 ${JSON.stringify(expected)}\n实际输出:\n${out}`);
    return out;
};

// ===== 单行块内有空格 =====

test('单行 if 块花括号内留空格', () => {
    expectContains(`Shader "x"
{
    void F()
    {
        if(a){b=1;}
    }
}
`, 'if (a) { b = 1; }');
});

test('单行 for 块花括号内留空格', () => {
    expectContains(`Shader "x"
{
    void F()
    {
        for(int i=0;i<3;i++){a+=i;}
    }
}
`, 'for (int i = 0; i < 3; i++) { a += i; }');
});

test('单行 else 块花括号内留空格', () => {
    expectContains(`Shader "x"
{
    void F()
    {
        if(a){b=1;}else{c=2;}
    }
}
`, '{ c = 2; }');
});

test('单行 while 块花括号内留空格', () => {
    expectContains(`Shader "x"
{
    void F()
    {
        while(a){b();}
    }
}
`, 'while (a) { b(); }');
});

test('单行结构体花括号内留空格', () => {
    expectContains(`Shader "x"
{
    HLSLPROGRAM
    struct A { float4 v; };
    ENDHLSL
}
`, 'struct A { float4 v; };');
});

test('Tags 单行块花括号内留空格', () => {
    expectContains(`Shader "x"
{
    SubShader
    {
        Tags{"a"="b"}
    }
}
`, 'Tags { "a" = "b" }');
});

// ===== 空块保持紧凑 =====

test('属性默认值后的空块保持紧凑', () => {
    expectContains(`Shader "x"
{
    Properties
    {
        _A("a", 2D) = "white"{ }
    }
}
`, '_A("a", 2D) = "white" {}');
});

test('Properties 空块保持紧凑', () => {
    expectContains(`Shader "x"
{
    Properties{}
    SubShader { }
}
`, 'Properties {}');
});

test('SubShader 空块保持紧凑', () => {
    expectContains(`Shader "x"
{
    SubShader { }
}
`, 'SubShader {}');
});

// ===== 代码段空函数体保留换行 =====

test('代码段内的空函数体展开为多行', () => {
    const out = format(`Shader "x"
{
    HLSLPROGRAM
    void F() { }
    ENDHLSL
}
`);
    assert.ok(out.includes('void F()\n'), out);
    assert.ok(!out.includes('void F() {}'), `不应压成一行: ${out}`);
});

// ===== 组合场景 =====

test('属性空块与单行 Tags 块共存', () => {
    const out = format(`Shader "x"
{
    Properties
    {
        _A("a", 2D) = "white"{ }
    }
    SubShader
    {
        Tags{"RenderType"="Opaque"}
    }
}
`);
    assert.ok(out.includes('_A("a", 2D) = "white" {}'), out);
    assert.ok(out.includes('Tags { "RenderType" = "Opaque" }'), out);
});

// ===== 幂等性 =====

test('单行块格式化幂等', () => {
    const cases = [
        `Shader "x"\n{\n    void F()\n    {\n        if(a){b=1;}\n    }\n}\n`,
        `Shader "x"\n{\n    HLSLPROGRAM\n    struct A { float4 v; };\n    ENDHLSL\n}\n`,
        `Shader "x"\n{\n    SubShader\n    {\n        Tags{"a"="b"}\n    }\n}\n`,
    ];
    for (const source of cases) {
        const once = format(source);
        assert.equal(format(once), once, `二次格式化应一致:\n${once}`);
    }
});

test('空块格式化幂等', () => {
    const source = `Shader "x"\n{\n    Properties\n    {\n        _A("a", 2D) = "white"{ }\n    }\n    SubShader { }\n}\n`;
    const once = format(source);
    assert.equal(format(once), once);
});
