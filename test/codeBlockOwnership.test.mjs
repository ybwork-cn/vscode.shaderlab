// 代码段归属测试
//
// 修复前 parseShader 只处理 Properties 与 SubShader，
// 直接写在 Shader 块里的 HLSLINCLUDE / CGINCLUDE 不会生成符号，
// 其内部的声明随之丢失（Unity 项目中 include 段常写在此位置）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { TextDocument } = require('vscode-languageserver-textdocument');
const { buildDocumentSymbols } = require('../dist/server/shaderlab.DocumentSymbolProvider.js');

const noToken = { isCancellationRequested: false };

/** 打平符号树 */
const flatten = (symbols, out = []) => {
    for (const symbol of symbols ?? []) {
        out.push(symbol);
        flatten(symbol.children, out);
    }
    return out;
};

const namesOf = (symbols) => flatten(symbols).map(s => s.name);

const parse = (text) =>
    buildDocumentSymbols(TextDocument.create('file:///block.shader', 'shaderlab', 1, text), noToken);

/** 包一层 Shader 块，代码段直接放在 Shader 内 */
const insideShader = (block) => `Shader "x"
{
    ${block}
    SubShader { }
}
`;

// ===== Shader 块直接子级的代码段 =====

test('Shader 块内的 HLSLINCLUDE 生成符号', () => {
    const names = namesOf(parse(insideShader('HLSLINCLUDE\n    float4 helper;\n    ENDHLSL')));
    assert.ok(names.includes('HLSLINCLUDE'), `应含 HLSLINCLUDE，实际: ${names.join(',')}`);
});

test('Shader 块内的 HLSLINCLUDE 解析出内部声明', () => {
    const names = namesOf(parse(insideShader('HLSLINCLUDE\n    float4 helper;\n    ENDHLSL')));
    assert.ok(names.includes('helper'), `应含 helper，实际: ${names.join(',')}`);
});

test('Shader 块内的 CGINCLUDE 生成符号', () => {
    const names = namesOf(parse(insideShader('CGINCLUDE\n    float4 helper2;\n    ENDCG')));
    assert.ok(names.includes('CGINCLUDE'), `应含 CGINCLUDE，实际: ${names.join(',')}`);
    assert.ok(names.includes('helper2'), `应含 helper2，实际: ${names.join(',')}`);
});

test('Shader 块内的 HLSLPROGRAM 也能处理', () => {
    const names = namesOf(parse(insideShader('HLSLPROGRAM\n    float4 prog;\n    ENDHLSL')));
    assert.ok(names.includes('HLSLPROGRAM'), `应含 HLSLPROGRAM，实际: ${names.join(',')}`);
    assert.ok(names.includes('prog'), `应含 prog，实际: ${names.join(',')}`);
});

test('Shader 块内的 CGPROGRAM 也能处理', () => {
    const names = namesOf(parse(insideShader('CGPROGRAM\n    float4 cgprog;\n    ENDCG')));
    assert.ok(names.includes('CGPROGRAM'), `应含 CGPROGRAM，实际: ${names.join(',')}`);
    assert.ok(names.includes('cgprog'), `应含 cgprog，实际: ${names.join(',')}`);
});

// ===== 归属层次正确性 =====

test('Shader 块内的 HLSLINCLUDE 挂在 Shader 直接子级', () => {
    const tree = parse(insideShader('HLSLINCLUDE\n    float4 helper;\n    ENDHLSL'));
    const shaderNode = tree[0];
    const include = shaderNode.children.find(c => c.name === 'HLSLINCLUDE');

    assert.ok(include, `HLSLINCLUDE 应是 Shader 的直接子级，实际子级: ${shaderNode.children.map(c => c.name).join(',')}`);
    assert.ok(include.children.some(c => c.name === 'helper'), 'helper 应在 HLSLINCLUDE 内');
});

test('SubShader 内的 HLSLINCLUDE 仍归属正确', () => {
    const names = namesOf(parse(`Shader "x"
{
    SubShader
    {
        HLSLINCLUDE
        float4 h1;
        ENDHLSL
        Pass { }
    }
}
`));
    assert.ok(names.includes('HLSLINCLUDE'), names.join(','));
    assert.ok(names.includes('h1'), names.join(','));
});

test('Pass 内的 HLSLPROGRAM 仍归属 Pass', () => {
    const tree = parse(`Shader "x"
{
    SubShader
    {
        Pass
        {
            HLSLPROGRAM
            float4 h2;
            ENDHLSL
        }
    }
}
`);
    const pass = tree[0].children.find(c => c.name === 'SubShader')
        ?.children.find(c => c.name === 'Pass');
    const program = pass?.children.find(c => c.name === 'HLSLPROGRAM');

    assert.ok(program, `Pass 内应有 HLSLPROGRAM，实际: ${pass?.children.map(c => c.name).join(',')}`);
    assert.ok(program.children.some(c => c.name === 'h2'));
});

// ===== 不重复归属 =====

test('多层代码段各自只归属一次', () => {
    const names = namesOf(parse(`Shader "x"
{
    HLSLINCLUDE
    float4 topHelper;
    ENDHLSL
    SubShader
    {
        Pass
        {
            HLSLPROGRAM
            float4 inPass;
            ENDHLSL
        }
    }
}
`));

    assert.equal(names.filter(n => n === 'HLSLINCLUDE').length, 1,
        `HLSLINCLUDE 应只出现 1 次，实际: ${names.join(',')}`);
    assert.equal(names.filter(n => n === 'HLSLPROGRAM').length, 1,
        `HLSLPROGRAM 应只出现 1 次，实际: ${names.join(',')}`);
    assert.ok(names.includes('topHelper'));
    assert.ok(names.includes('inPass'));
});

test('多个 Pass 的代码段互不干扰', () => {
    const names = namesOf(parse(`Shader "x"
{
    SubShader
    {
        Pass
        {
            HLSLPROGRAM
            float4 p1;
            ENDHLSL
        }
        Pass
        {
            CGPROGRAM
            float4 p2;
            ENDCG
        }
    }
}
`));

    assert.ok(names.includes('p1'), names.join(','));
    assert.ok(names.includes('p2'), names.join(','));
    assert.equal(names.filter(n => n === 'HLSLPROGRAM').length, 1, names.join(','));
    assert.equal(names.filter(n => n === 'CGPROGRAM').length, 1, names.join(','));
});

test('重复解析结果稳定', () => {
    const text = `Shader "x"
{
    HLSLINCLUDE
    float4 topHelper;
    ENDHLSL
    SubShader { }
}
`;
    const first = namesOf(parse(text)).join(',');
    const second = namesOf(parse(text)).join(',');
    assert.equal(second, first);
});
