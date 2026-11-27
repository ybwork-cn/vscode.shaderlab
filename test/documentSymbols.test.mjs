// 文档结构与符号解析测试
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { TextDocument } = require('vscode-languageserver-textdocument');
const { buildDocumentSymbols } = require('../dist/server/shaderlab.DocumentSymbolProvider.js');
const { buildHlslDocumentSymbols } = require('../dist/server/hlsl.DocumentSymbolProvider.js');
const { parseCodeBlocks } = require('../dist/server/shared.CodeBlock.js');

const noCancel = { isCancellationRequested: false };

/** 扁平化符号树 */
const flatten = (list, out = []) => {
    for (const s of list ?? []) {
        out.push(s);
        flatten(s.children, out);
    }
    return out;
};

/** 按名称查找符号 */
const find = (list, name) => flatten(list).find(s => s.name === name);

test('ShaderLab：解析出 Shader / Properties / SubShader / Pass', () => {
    const src = `Shader "Test/Name"
{
    Properties
    {
        _MainTex("Tex", 2D) = "white" {}
    }
    SubShader
    {
        Pass
        {
        }
    }
}
`;
    const symbols = buildDocumentSymbols(TextDocument.create('file:///t.shader', 'shaderlab', 1, src), noCancel);
    const names = flatten(symbols).map(s => s.name);
    for (const expected of ['Shader', 'Properties', 'SubShader', 'Pass'])
        assert.ok(names.includes(expected), `缺少 ${expected}，实际: ${names.join(',')}`);
});

test('ShaderLab：Properties 属性解析出名称与类型', () => {
    const src = `Shader "x"
{
    Properties
    {
        _MainTex("Tex", 2D) = "white" {}
        _Color("Tint", Color) = (1,1,1,1)
        [Toggle(_ON)] _Flag("Flag", Float) = 0
    }
}
`;
    const symbols = buildDocumentSymbols(TextDocument.create('file:///t.shader', 'shaderlab', 1, src), noCancel);
    const tex = find(symbols, '_MainTex');
    assert.ok(tex, '未解析出 _MainTex');
    assert.equal(tex.detail, '2D');

    const color = find(symbols, '_Color');
    assert.equal(color.detail, 'Color');

    // 特性宏 Toggle 不应被当成属性名
    assert.equal(find(symbols, 'Toggle'), undefined, 'Toggle 不应作为属性被解析');
    const flag = find(symbols, '_Flag');
    assert.ok(flag, '带特性的属性应正常解析');
    assert.equal(flag.detail, 'Float');
});

test('代码段：HLSLPROGRAM 标注 hlsl，CGPROGRAM 标注 cg', () => {
    const hlslSrc = `Shader "x"
{
    SubShader
    {
        Pass
        {
            HLSLPROGRAM
            void F() {}
            ENDHLSL
        }
    }
}
`;
    const hlslSymbols = buildDocumentSymbols(TextDocument.create('file:///t.shader', 'shaderlab', 1, hlslSrc), noCancel);
    const hlslBlock = find(hlslSymbols, 'HLSLPROGRAM');
    assert.ok(hlslBlock, '未解析出 HLSLPROGRAM');
    assert.equal(hlslBlock.detail, 'hlsl');

    const cgSrc = `Shader "x"
{
    SubShader
    {
        Pass
        {
            CGPROGRAM
            void F() {}
            ENDCG
        }
    }
}
`;
    const cgSymbols = buildDocumentSymbols(TextDocument.create('file:///t.shader', 'shaderlab', 1, cgSrc), noCancel);
    const cgBlock = find(cgSymbols, 'CGPROGRAM');
    assert.ok(cgBlock, '未解析出 CGPROGRAM');
    assert.equal(cgBlock.detail, 'cg');
});

test('代码段：内部结构体与函数被解析', () => {
    const src = `Shader "x"
{
    SubShader
    {
        Pass
        {
            HLSLPROGRAM
            struct v2f
            {
                float4 pos : SV_POSITION;
            };
            v2f vert()
            {
                v2f o;
                return o;
            }
            ENDHLSL
        }
    }
}
`;
    const symbols = buildDocumentSymbols(TextDocument.create('file:///t.shader', 'shaderlab', 1, src), noCancel);
    assert.ok(find(symbols, 'v2f'), '未解析出结构体 v2f');
    assert.ok(find(symbols, 'vert'), '未解析出函数 vert');
    assert.ok(find(symbols, 'pos'), '未解析出字段 pos');
});

test('结构体字段名称与类型不颠倒', () => {
    const src = `Shader "x"
{
    SubShader
    {
        Pass
        {
            HLSLPROGRAM
            struct appdata
            {
                float4 vertex : POSITION;
                float2 uv : TEXCOORD0;
            };
            ENDHLSL
        }
    }
}
`;
    const symbols = buildDocumentSymbols(TextDocument.create('file:///t.shader', 'shaderlab', 1, src), noCancel);
    const vertex = find(symbols, 'vertex');
    assert.ok(vertex, '未解析出字段 vertex');
    assert.equal(vertex.detail, 'float4', '字段名应为 vertex，类型为 float4');
});

test('代码段重复不会产生重复符号', () => {
    const src = `Shader "x"
{
    SubShader
    {
        Pass
        {
            HLSLPROGRAM
            void F() {}
            ENDHLSL
        }
    }
}
`;
    const symbols = buildDocumentSymbols(TextDocument.create('file:///t.shader', 'shaderlab', 1, src), noCancel);
    const blocks = flatten(symbols).filter(s => s.name === 'HLSLPROGRAM');
    assert.equal(blocks.length, 1, `HLSLPROGRAM 应只出现一次，实际 ${blocks.length} 次`);
});

test('HLSL：解析 struct / 函数 / cbuffer / 纹理 / Buffer / 宏', () => {
    const src = `#define FOO 1
Texture2D _MainTex;
SamplerState sampler_MainTex;
StructuredBuffer<float4> _Buffer;
cbuffer Params
{
    float4 _Color;
};
struct A
{
    float4 v;
};
void F()
{
}
`;
    const symbols = buildHlslDocumentSymbols(TextDocument.create('file:///t.hlsl', 'hlsl', 1, src), noCancel);
    const names = flatten(symbols).map(s => s.name);
    for (const expected of ['FOO', '_MainTex', 'sampler_MainTex', '_Buffer', 'Params', 'A', 'v', 'F'])
        assert.ok(names.includes(expected), `缺少 ${expected}，实际: ${names.join(',')}`);
});

test('HLSL：纹理/Buffer 不产生重复符号', () => {
    const src = `Texture2D _MainTex;
StructuredBuffer<float4> _Buffer;
`;
    const symbols = buildHlslDocumentSymbols(TextDocument.create('file:///t.hlsl', 'hlsl', 1, src), noCancel);
    assert.equal(flatten(symbols).filter(s => s.name === '_MainTex').length, 1);
    assert.equal(flatten(symbols).filter(s => s.name === '_Buffer').length, 1);
});

test('HLSL：struct 不会导致解析崩溃', () => {
    const src = 'struct A\n{\n    float4 v;\n};\n';
    assert.doesNotThrow(() => {
        buildHlslDocumentSymbols(TextDocument.create('file:///t.hlsl', 'hlsl', 1, src), noCancel);
    });
});

test('codeBlock：识别代码段范围与语言', () => {
    const src = `Shader "x"
{
    SubShader
    {
        Pass
        {
            HLSLPROGRAM
            code
            ENDHLSL
        }
    }
}
`;
    const blocks = parseCodeBlocks(TextDocument.create('file:///t.shader', 'shaderlab', 1, src), 'shaderlab');
    assert.equal(blocks.length, 1);
    assert.equal(blocks[0].startKeyword, 'HLSLPROGRAM');
    assert.equal(blocks[0].language, 'hlsl');
});

test('codeBlock：非 shaderlab 文档无代码段', () => {
    const blocks = parseCodeBlocks(TextDocument.create('file:///t.hlsl', 'hlsl', 1, 'HLSLPROGRAM\nENDHLSL\n'), 'hlsl');
    assert.deepEqual(blocks, []);
});

test('CRLF：代码段标记、代码体和段内符号使用正确的行列', () => {
    const lines = [
        'Shader "CRLF"', '{', '    SubShader', '    {', '        Pass', '        {',
        '            HLSLPROGRAM', '            float GlobalValue;', '            ENDHLSL',
        '        }', '    }', '}', '',
    ];
    const doc = TextDocument.create('file:///crlf.shader', 'shaderlab', 1, lines.join('\r\n'));
    const [block] = parseCodeBlocks(doc, 'shaderlab');
    assert.equal(block.startLine, 6);
    assert.equal(block.endLine, 8);
    assert.equal(doc.getText(block.startKeywordRange), 'HLSLPROGRAM');
    assert.equal(doc.getText(block.endKeywordRange), 'ENDHLSL');
    assert.equal(doc.getText(block.bodyRange), lines[7] + '\r\n');

    const symbol = find(buildDocumentSymbols(doc, noCancel), 'GlobalValue');
    assert.ok(symbol);
    assert.equal(doc.getText(symbol.selectionRange), 'GlobalValue');
});

test('缺失 ENDHLSL 时后续 Pass 仍独立解析', () => {
    const lines = ['Shader "x" {', 'SubShader {', 'Pass {', 'HLSLPROGRAM', 'float first;', '}',
        'Pass {', 'HLSLPROGRAM', 'float second;', 'ENDHLSL', '}', '}', '}'];
    const doc = TextDocument.create('file:///adjacent.shader', 'shaderlab', 1, lines.join('\n'));
    assert.deepEqual(parseCodeBlocks(doc, 'shaderlab').map(block => block.startLine), [7]);
    const blocks = parseCodeBlocks(doc, 'shaderlab', true);
    assert.deepEqual(blocks.map(block => block.startLine), [3, 7]);
    assert.ok(!blocks[0].bodyText.includes('second'));
    assert.match(blocks[1].bodyText, /float second;/);
});

test('缺失 ENDHLSL 时识别与 Pass 开括号同行的下一段', () => {
    const lines = ['Shader "x" {', 'SubShader {', 'Pass {', 'HLSLPROGRAM', 'float first;', '}',
        'Pass { HLSLPROGRAM', 'float second;', 'ENDHLSL', '}', '}', '}'];
    const doc = TextDocument.create('file:///inline-pass.shader', 'shaderlab', 1, lines.join('\n'));
    assert.deepEqual(parseCodeBlocks(doc, 'shaderlab').map(block => block.startLine), [6]);
    const blocks = parseCodeBlocks(doc, 'shaderlab', true);
    assert.deepEqual(blocks.map(block => block.startLine), [3, 6]);
    assert.equal(blocks[0].bodyRange.end.line, 6);
    assert.match(blocks[1].bodyText, /float second;/);
});

test('同行 ENDHLSL 前的函数仍出现在文档符号中', () => {
    const text = ['Shader "x" {', 'SubShader {', 'Pass { HLSLPROGRAM',
        '    float F() { return 0; } ENDHLSL', '}', '}', '}'].join('\r\n');
    const doc = TextDocument.create('file:///inline-end.shader', 'shaderlab', 1, text);
    const [block] = parseCodeBlocks(doc, 'shaderlab');
    assert.equal(doc.getText(block.bodyRange), '    float F() { return 0; } ');
    const fn = find(buildDocumentSymbols(doc, noCancel), 'F');
    assert.ok(fn);
    assert.equal(doc.getText(fn.selectionRange), 'F');
});

test('条件编译共用闭合括号时仍解析 Shader、Pass 和段内符号', () => {
    const text = ['Shader "x" {', 'SubShader {', 'Pass {', 'HLSLPROGRAM',
        'float F() {', '#if FAST', 'if (true) {', '#else', 'if (false) {', '#endif',
        'return 1;', '}', '}', 'float X;', 'ENDHLSL', '}', '}', '}'].join('\n');
    const doc = TextDocument.create('file:///conditional.shader', 'shaderlab', 1, text);
    const [root] = buildDocumentSymbols(doc, noCancel);
    assert.equal(root.name, 'Shader');
    const [subShader] = root.children;
    assert.equal(subShader.name, 'SubShader');
    const [pass] = subShader.children;
    assert.equal(pass.name, 'Pass');
    const [block] = pass.children;
    assert.equal(block.name, 'HLSLPROGRAM');
    const fn = find(block.children, 'F');
    assert.equal(fn.range.end.line, 12);
    assert.equal(find(block.children, 'X').selectionRange.start.line, 13);
});

test('HLSLPROGRAM 同行的函数进入代码体和文档符号', () => {
    const text = ['Shader "x" {', 'HLSLPROGRAM float F() { return 0; }', 'ENDHLSL', '}'].join('\r\n');
    const doc = TextDocument.create('file:///inline-start.shader', 'shaderlab', 1, text);
    const [block] = parseCodeBlocks(doc, 'shaderlab');
    assert.equal(doc.getText(block.bodyRange), ' float F() { return 0; }\r\n');
    assert.equal(doc.getText(find(buildDocumentSymbols(doc, noCancel), 'F').selectionRange), 'F');
});

test('缺失 ENDHLSL 时保留下一 Pass 的同行起始标记与函数', () => {
    const lines = ['Shader "x" {', 'SubShader {', 'Pass {', 'HLSLPROGRAM', 'float first;', '}',
        'Pass { HLSLPROGRAM float Second() { return 0; }', 'ENDHLSL', '}', '}', '}'];
    const doc = TextDocument.create('file:///inline-pass-body.shader', 'shaderlab', 1, lines.join('\n'));
    const blocks = parseCodeBlocks(doc, 'shaderlab');
    assert.deepEqual(blocks.map(block => [block.startLine, block.endLine]), [[6, 7]]);
    assert.match(blocks[0].bodyText, /^ float Second\(/);
    assert.deepEqual(parseCodeBlocks(doc, 'shaderlab', true).map(block => block.startLine), [3, 6]);
    const fn = find(buildDocumentSymbols(doc, noCancel), 'Second');
    assert.equal(fn.selectionRange.start.line, 6);
});
