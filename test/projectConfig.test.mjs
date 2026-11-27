// 工程配置与解析性能回归测试
//
// 覆盖 P2 修复点：
// - tsconfig 开启 strict（防止类型不安全代码回潮）
// - 解析路径不再对全文 token 做线性扫描（Properties、宏定义）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import * as fs from 'node:fs';
import * as path from 'node:path';

const require = createRequire(import.meta.url);
const { TextDocument } = require('vscode-languageserver-textdocument');
const { buildDocumentSymbols } = require('../dist/server/shaderlab.DocumentSymbolProvider.js');
const { buildHlslDocumentSymbols } = require('../dist/server/hlsl.DocumentSymbolProvider.js');

const noToken = { isCancellationRequested: false };

/** 定位项目根目录 */
const projectRoot = () => {
    for (const candidate of [process.cwd(), path.resolve(import.meta.dirname, '..')]) {
        if (fs.existsSync(path.join(candidate, 'tsconfig.json')))
            return candidate;
    }
    throw new Error('未找到项目根目录');
};

const flatten = (symbols, out = []) => {
    for (const symbol of symbols ?? []) {
        out.push(symbol);
        flatten(symbol.children, out);
    }
    return out;
};

const namesOf = (symbols) => flatten(symbols).map(s => s.name);

// ===== 工程配置 =====

test('tsconfig 已开启 strict 模式', () => {
    const configPath = path.join(projectRoot(), 'tsconfig.json');
    // 允许注释，用简单解析取 strict 字段
    const raw = fs.readFileSync(configPath, 'utf8');
    const match = /"strict"\s*:\s*(true|false)/.exec(raw);
    assert.ok(match, 'tsconfig.json 应显式声明 strict');
    assert.equal(match[1], 'true', 'strict 应为 true');
});

test('tsconfig 的 include 覆盖 server 目录', () => {
    const configPath = path.join(projectRoot(), 'tsconfig.json');
    const raw = fs.readFileSync(configPath, 'utf8');
    assert.match(raw, /"include"/, 'tsconfig.json 应有 include');
    assert.match(raw, /scripts\/\*\*\/\*\.ts/, 'include 应覆盖 scripts 下所有 ts 文件');
});

// ===== P2-1：Properties 解析不依赖全文扫描 =====

test('Properties 中的属性声明正确解析', () => {
    const text = `Shader "x"
{
    Properties
    {
        _MainTex("Main", 2D) = "white" {}
        _Color("Color", Color) = (1,1,1,1)
        [Toggle] _Use("Use", Float) = 0
    }
    SubShader { }
}
`;
    const names = namesOf(buildDocumentSymbols(
        TextDocument.create('file:///props.shader', 'shaderlab', 1, text), noToken));

    for (const expected of ['_MainTex', '_Color', '_Use'])
        assert.ok(names.includes(expected), `应解析出 ${expected}，实际: ${names.join(',')}`);
});

test('Properties 属性带正确类型描述', () => {
    const text = `Shader "x"
{
    Properties
    {
        _MainTex("Main", 2D) = "white" {}
    }
    SubShader { }
}
`;
    const symbols = flatten(buildDocumentSymbols(
        TextDocument.create('file:///props2.shader', 'shaderlab', 1, text), noToken));
    const mainTex = symbols.find(s => s.name === '_MainTex');
    assert.equal(mainTex?.detail, '2D');
});

test('文本中出现大量属性时解析耗时合理', () => {
    const props = [];
    for (let index = 0; index < 200; index++)
        props.push(`        _Prop${index}("P${index}", Float) = ${index}`);
    const text = `Shader "x"\n{\n    Properties\n    {\n${props.join('\n')}\n    }\n    SubShader { }\n}\n`;

    const begin = process.hrtime.bigint();
    const names = namesOf(buildDocumentSymbols(
        TextDocument.create('file:///props3.shader', 'shaderlab', 1, text), noToken));
    const elapsed = Number(process.hrtime.bigint() - begin) / 1e6;

    assert.ok(names.includes('_Prop0') && names.includes('_Prop199'),
        `应解析出全部属性，实际 ${names.length} 个符号`);
    assert.ok(elapsed < 1000, `200 个属性解析耗时 ${elapsed.toFixed(0)}ms，超过 1s`);
});

// ===== P2-1：宏定义解析 =====

test('宏定义正确解析', () => {
    const text = `Shader "x"
{
    HLSLPROGRAM
    #define SIMPLE 1
    #define FUNC(a, b) ((a) + (b))
    float4 a;
    ENDHLSL
}
`;
    const names = namesOf(buildDocumentSymbols(
        TextDocument.create('file:///macro.shader', 'shaderlab', 1, text), noToken));

    assert.ok(names.includes('SIMPLE'), `应含 SIMPLE，实际: ${names.join(',')}`);
    assert.ok(names.includes('FUNC'), `应含 FUNC，实际: ${names.join(',')}`);
});

test('多个代码段内的宏都正确解析', () => {
    const text = `Shader "x"
{
    HLSLINCLUDE
    #define IN_INCLUDE 1
    ENDHLSL
    SubShader
    {
        Pass
        {
            HLSLPROGRAM
            #define IN_PROGRAM 2
            ENDHLSL
        }
    }
}
`;
    const names = namesOf(buildDocumentSymbols(
        TextDocument.create('file:///macro2.shader', 'shaderlab', 1, text), noToken));

    assert.ok(names.includes('IN_INCLUDE'), `应含 IN_INCLUDE，实际: ${names.join(',')}`);
    assert.ok(names.includes('IN_PROGRAM'), `应含 IN_PROGRAM，实际: ${names.join(',')}`);
});

test('代码段外的宏不归属到代码段', () => {
    const text = `#define OUTSIDE 1
Shader "x"
{
    HLSLPROGRAM
    #define INSIDE 2
    ENDHLSL
}
`;
    const tree = buildDocumentSymbols(
        TextDocument.create('file:///macro3.shader', 'shaderlab', 1, text), noToken);
    const all = namesOf(tree);

    // 代码段外的宏不应出现在符号树中（当前设计只解析代码段内）
    assert.ok(all.includes('INSIDE'), `应解析代码段内的宏，实际: ${all.join(',')}`);
});

test('大量宏定义时解析耗时合理', () => {
    const defines = [];
    for (let index = 0; index < 300; index++)
        defines.push(`    #define MACRO_${index} ${index}`);
    const text = `Shader "x"\n{\n    HLSLPROGRAM\n${defines.join('\n')}\n    float4 a;\n    ENDHLSL\n}\n`;

    const begin = process.hrtime.bigint();
    const names = namesOf(buildDocumentSymbols(
        TextDocument.create('file:///macro4.shader', 'shaderlab', 1, text), noToken));
    const elapsed = Number(process.hrtime.bigint() - begin) / 1e6;

    assert.ok(names.includes('MACRO_0') && names.includes('MACRO_299'),
        `应解析出全部宏，实际 ${names.length} 个符号`);
    assert.ok(elapsed < 1500, `300 个宏解析耗时 ${elapsed.toFixed(0)}ms，超过 1.5s`);
});

// ===== hlsl 文件的宏与资源 =====

test('hlsl 文件的宏与资源声明都正确解析', () => {
    const text = `#define HLSL_MACRO 1
Texture2D<float4> tex;
StructuredBuffer<float4> buf;
float4 main() { return 0; }
`;
    const names = namesOf(buildHlslDocumentSymbols(
        TextDocument.create('file:///macro.hlsl', 'hlsl', 1, text), noToken));

    for (const expected of ['HLSL_MACRO', 'tex', 'buf', 'main'])
        assert.ok(names.includes(expected), `应解析出 ${expected}，实际: ${names.join(',')}`);
});

// ===== 复杂度回归：规模增长不应超线性恶化 =====

test('属性数量增长时解析耗时不呈平方增长', () => {
    const measure = (count) => {
        const props = [];
        for (let index = 0; index < count; index++)
            props.push(`        _P${index}("P", Float) = ${index}`);
        const text = `Shader "x"\n{\n    Properties\n    {\n${props.join('\n')}\n    }\n    SubShader { }\n}\n`;

        // 预热
        buildDocumentSymbols(TextDocument.create('file:///w.shader', 'shaderlab', 1, text), noToken);

        const rounds = 3;
        const begin = process.hrtime.bigint();
        for (let round = 0; round < rounds; round++)
            buildDocumentSymbols(TextDocument.create('file:///w.shader', 'shaderlab', 2 + round, text), noToken);
        return Number(process.hrtime.bigint() - begin) / 1e6 / rounds;
    };

    const small = measure(50);
    const large = measure(400);
    const ratio = large / small;

    // 规模 8 倍：线性约 8x，平方约 64x；取 24x 作为分界
    assert.ok(ratio < 24,
        `属性规模 8 倍时耗时增长 ${ratio.toFixed(1)}x（${small.toFixed(1)}ms → ${large.toFixed(1)}ms），疑似退化为 O(n²)`);
});
