// 格式化测试
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { TextDocument } = require('vscode-languageserver-textdocument');
const { formatDocument, provideDocumentFormattingEdits } = require('../dist/server/shared.FormattingEditProvider.js');

/** 便捷函数：格式化文本 */
const format = (src, languageId = 'shaderlab', tabSize = 4) => {
    const doc = TextDocument.create('file:///test.shader', languageId, 1, src);
    return formatDocument(doc, tabSize, { isCancellationRequested: false });
};

test('属性默认值后的空块保持紧凑', () => {
    const out = format(`Shader "x"
{
  Properties
  {
    _MainTex("Source albedo", 2D) = "white"{ }
  }
}
`);
    assert.ok(out.includes('_MainTex("Source albedo", 2D) = "white" {}'), out);
});

test('空控制段压缩为 xxx {}', () => {
    const out = format(`Shader "x"
{
    Properties{}
    SubShader { }
}
`);
    assert.ok(out.includes('Properties {}'), out);
    assert.ok(out.includes('SubShader {}'), out);
});

test('运算符两侧统一空格', () => {
    const out = format(`Shader "x"
{
    void F()
    {
        float a=1+2*3;
        float b=a+b;
        float c=-a;
    }
}
`);
    assert.ok(out.includes('float a = 1 + 2 * 3;'), out);
    assert.ok(out.includes('float b = a + b;'), out);
    assert.ok(out.includes('float c = -a;'), out);
});

test('for 循环头的分号不断行', () => {
    const out = format(`Shader "x"
{
    void F()
    {
        for (int i = 0; i < 2; i++)
        {
        }
    }
}
`);
    assert.ok(out.includes('for (int i = 0; i < 2; i++)'), out);
});

test('Tags 单行块保持单行', () => {
    const out = format(`Shader "x"
{
    SubShader
    {
        Tags{"RenderType"="Opaque"}
    }
}
`);
    assert.ok(out.includes('Tags { "RenderType" = "Opaque" }'), out);
});

test('单行结构体不被错误拆行', () => {
    const out = format(`Shader "x"
{
    struct A { float4 v : TEXCOORD0; };
}
`);
    assert.ok(out.includes('struct A { float4 v : TEXCOORD0; };'), out);
});

test('代码段内空函数体保留换行', () => {
    const out = format(`Shader "x"
{
    SubShader
    {
        Pass
        {
            HLSLPROGRAM
            void F() { }
            ENDHLSL
        }
    }
}
`);
    assert.ok(out.includes('void F()\n            {\n            }'), out);
});

test('行尾注释留在同一行', () => {
    const out = format(`Shader "x"
{
    void F()
    {
        return;   // 结尾
    }
}
`);
    assert.match(out, /return;\s+\/\/ 结尾/);
    assert.doesNotMatch(out, /return;\n\s+\/\//);
});

test('缩进层级正确', () => {
    const out = format(`Shader "x"
{
    SubShader
    {
        Pass
        {
            HLSLPROGRAM
            void F()
            {
                if (a)
                {
                    return;
                }
            }
            ENDHLSL
        }
    }
}
`);
    assert.ok(out.includes('                if (a)\n                {\n                    return;\n                }'), out);
});

test('CRLF 输入统一为 LF 输出', () => {
    const out = format('Shader "x"\r\n{\r\n    void F()\r\n    {\r\n        return;\r\n    }\r\n}\r\n');
    assert.ok(!out.includes('\r'), '输出不应包含 \\r');
});
test('CGPROGRAM 内无花括号的 if 只缩进它的语句体', () => {
    const src = `Shader "x"
{
SubShader
{
Pass
{
CGPROGRAM
float4 frag(v2f i) : SV_Target
{
if (i.uv.x < min(_StartPosition.x, _EndPosition.x))
return col;
return 0;
}
ENDCG
}
}
}
`;
    const out = format(src);
    assert.deepEqual(out.split('\n').slice(9, 13), [
        '                if (i.uv.x < min(_StartPosition.x, _EndPosition.x))',
        '                    return col;',
        '                return 0;',
        '            }',
    ]);
    assert.equal(format(out), out);
});

test('跨行条件和嵌套 if/else 的单语句体各自缩进', () => {
    const out = format(`void F()
{
if (
outer)
if (inner)
return;
else
{
return;
}
else if (other)
return;
next();
}
`, 'cg');
    assert.equal(out, `void F()
{
    if (
        outer)
        if (inner)
            return;
        else
        {
            return;
        }
    else if (other)
        return;
    next();
}
`);
});

test('格式化幂等', () => {
    const src = `Shader "x"
{
    Properties
    {
        _A("a", 2D) = "white"{ }
    }
    SubShader
    {
        Pass
        {
            HLSLPROGRAM
            void F() { }
            ENDHLSL
        }
    }
}
`;
    const once = format(src);
    assert.equal(format(once), once);
});

test('tabSize=2 生效', () => {
    const out = format(`Shader "x"
{
    void F()
    {
        return;
    }
}
`, 'shaderlab', 2);
    assert.ok(out.includes('  void F()'), out);
    assert.ok(out.includes('    return;'), out);
});

test('hlsl 文件整体按代码格式化', () => {
    const out = format('struct A\n{\n};\nvoid F()\n{\n}\n', 'hlsl');
    assert.ok(out.includes('struct A'), out);
    assert.ok(out.includes('void F()'), out);
});

test('provideDocumentFormattingEdits 返回整篇替换', () => {
    const doc = TextDocument.create('file:///t.shader', 'shaderlab', 1, 'Shader "x"\n{\n}\n');
    const edits = provideDocumentFormattingEdits(doc, { tabSize: 4, insertSpaces: true }, { isCancellationRequested: false });
    assert.equal(edits.length, 1);
    assert.equal(edits[0].range.start.line, 0);
    assert.equal(typeof edits[0].newText, 'string');
});

test('取消时返回 null', () => {
    const doc = TextDocument.create('file:///t.shader', 'shaderlab', 1, 'Shader "x"\n{\n}\n');
    assert.equal(formatDocument(doc, 4, { isCancellationRequested: true }), null);
});

test('格式化保留多行宏的续行和宏体', () => {
    const slash = '\\';
    const macro = [`#define INIT(x) ${slash}`, `    x = 0; ${slash}`, '    x += 1'].join('\n');
    const input = `${macro}\nfloat v=0;\n`;
    assert.equal(format(input, 'hlsl'), `${macro}\nfloat v = 0;\n`);
});

test('条件编译分支分别缩进，共用括号只计一次', () => {
    const input = ['float F() {', '#if FAST', 'if (true) {', '#elif OTHER', 'if (true) {',
        '#else', 'if (false) {', '#endif', 'return 1;', '}', '}', 'float X;', ''].join('\n');
    const expected = ['float F() {', '    #if FAST', '        if (true) {', '    #elif OTHER',
        '        if (true) {', '    #else', '        if (false) {', '    #endif',
        '        return 1;', '    }', '}', 'float X;', ''].join('\n');
    assert.equal(format(input, 'hlsl'), expected);
    assert.equal(format(expected, 'hlsl'), expected);
});

test('括号表达式作为第二个参数时，逗号后保留一个空格', () => {
    const input = 'float2 vatUV = float2(v.vat.x,(row + .5) * _Positions_TexelSize.y);';
    const expected = 'float2 vatUV = float2(v.vat.x, (row + .5) * _Positions_TexelSize.y);\n';
    assert.equal(format(input, 'hlsl'), expected);
    assert.equal(format(expected, 'hlsl'), expected);
});

test('Grouped ternary operands and for conditions follow separator spacing', () => {
    const ternary = 'float F(bool t, float a, float b) { return t ? (a) : (b); }\n';
    const loop = 'void F() { for (; (true);) { break; } }\n';
    assert.equal(format(ternary.replace(' ? (a) : (b)', '?(a):(b)'), 'hlsl'), ternary);
    assert.equal(format(loop.replace('; (true)', ';(true)'), 'hlsl'), loop);
});
