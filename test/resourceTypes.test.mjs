// 纹理 / Buffer 资源声明解析测试
//
// 修复前两类文档走了不同解析路径：
// - hlsl 文件走 parseHlslScript（含纹理/Buffer 专用解析）
// - shaderlab 代码段只走 parseScript（通用变量解析处理不了 `<` 开头的泛型参数）
// 导致 shaderlab 代码段内 StructuredBuffer<float4> / Buffer<float4> 等完全丢失。
//
// 另外 hlsl 侧 textureTypes 缺少 RWTexture* 系列，同样解析不出来。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { TextDocument } = require('vscode-languageserver-textdocument');
const { buildDocumentSymbols } = require('../dist/server/shaderlab.DocumentSymbolProvider.js');
const { buildHlslDocumentSymbols } = require('../dist/server/hlsl.DocumentSymbolProvider.js');

const noToken = { isCancellationRequested: false };

/** 打平符号树 */
const flatten = (symbols, out = []) => {
    for (const symbol of symbols ?? []) {
        out.push(symbol);
        flatten(symbol.children, out);
    }
    return out;
};

/** 解析 ShaderLab 代码段内的声明 */
const parseShaderlabBody = (body) => {
    const text = `Shader "x"
{
    SubShader
    {
        Pass
        {
            HLSLPROGRAM
${body}
            ENDHLSL
        }
    }
}
`;
    return flatten(buildDocumentSymbols(
        TextDocument.create('file:///res.shader', 'shaderlab', 1, text), noToken));
};

/** 解析 hlsl 文件内容 */
const parseHlsl = (body) => flatten(buildHlslDocumentSymbols(
    TextDocument.create('file:///res.hlsl', 'hlsl', 1, body + '\n'), noToken));

/** 在两类文档中断言同名符号存在且唯一 */
const expectBothDocuments = (declaration, name) => {
    const shaderlab = parseShaderlabBody('            ' + declaration);
    const hlsl = parseHlsl(declaration);

    assert.ok(shaderlab.some(s => s.name === name),
        `shaderlab 应解析出 ${name}\n声明: ${declaration}\n实际: ${shaderlab.map(s => s.name).join(',')}`);
    assert.ok(hlsl.some(s => s.name === name),
        `hlsl 应解析出 ${name}\n声明: ${declaration}\n实际: ${hlsl.map(s => s.name).join(',')}`);

    assert.equal(shaderlab.filter(s => s.name === name).length, 1,
        `shaderlab 中 ${name} 应唯一，实际: ${shaderlab.map(s => s.name).join(',')}`);
    assert.equal(hlsl.filter(s => s.name === name).length, 1,
        `hlsl 中 ${name} 应唯一，实际: ${hlsl.map(s => s.name).join(',')}`);
};

// ===== 纹理类型 =====

test('Texture1D 解析', () => expectBothDocuments('Texture1D tex;', 'tex'));
test('Texture2D 解析', () => expectBothDocuments('Texture2D tex;', 'tex'));
test('Texture3D 解析', () => expectBothDocuments('Texture3D tex;', 'tex'));
test('TextureCube 解析', () => expectBothDocuments('TextureCube tex;', 'tex'));
test('Texture2DMS 泛型解析', () => expectBothDocuments('Texture2DMS<float4> tex;', 'tex'));
test('Texture2DMSArray 泛型解析', () => expectBothDocuments('Texture2DMSArray<float4> tex;', 'tex'));

test('SamplerState 解析', () => expectBothDocuments('SamplerState samp;', 'samp'));
test('SamplerComparisonState 解析', () => expectBothDocuments('SamplerComparisonState samp;', 'samp'));

// ===== RW 纹理（原 hlsl 侧缺失）=====

test('RWTexture1D 泛型解析', () => expectBothDocuments('RWTexture1D<float4> rw;', 'rw'));
test('RWTexture2D 泛型解析', () => expectBothDocuments('RWTexture2D<float4> rw;', 'rw'));
test('RWTexture3D 泛型解析', () => expectBothDocuments('RWTexture3D<float4> rw;', 'rw'));
test('RWTexture2DArray 泛型解析', () => expectBothDocuments('RWTexture2DArray<float4> rw;', 'rw'));

// ===== Buffer 类型（原 shaderlab 代码段缺失）=====

test('Buffer 泛型解析', () => expectBothDocuments('Buffer<float4> buf;', 'buf'));
test('RWBuffer 泛型解析', () => expectBothDocuments('RWBuffer<float4> buf;', 'buf'));
test('StructuredBuffer 泛型解析', () => expectBothDocuments('StructuredBuffer<float4> buf;', 'buf'));
test('RWStructuredBuffer 泛型解析', () => expectBothDocuments('RWStructuredBuffer<float4> buf;', 'buf'));
test('AppendStructuredBuffer 泛型解析', () => expectBothDocuments('AppendStructuredBuffer<float4> buf;', 'buf'));
test('ConsumeStructuredBuffer 泛型解析', () => expectBothDocuments('ConsumeStructuredBuffer<float4> buf;', 'buf'));
test('ByteAddressBuffer 解析', () => expectBothDocuments('ByteAddressBuffer bab;', 'bab'));
test('RWByteAddressBuffer 解析', () => expectBothDocuments('RWByteAddressBuffer bab;', 'bab'));

// ===== 泛型参数细节 =====

test('泛型参数正确进入 detail', () => {
    const symbols = parseShaderlabBody('            Texture2D<float4> tex;');
    const tex = symbols.find(s => s.name === 'tex');
    assert.equal(tex?.detail, 'Texture2D<float4>');
});

test('无泛型参数时 detail 只有类型名', () => {
    const symbols = parseShaderlabBody('            Texture2D tex;');
    assert.equal(symbols.find(s => s.name === 'tex')?.detail, 'Texture2D');
});

test('嵌套泛型参数解析', () => {
    expectBothDocuments('Texture2D<Texture2D<float4>> nested;', 'nested');
});

test('泛型参数内含逗号与多个参数', () => {
    expectBothDocuments('Texture2D<vector<float, 4>> nested;', 'nested');
});

test('泛型后可跟数组维度', () => {
    expectBothDocuments('Texture2DArray<float4> arr[4];', 'arr');
});

test('泛型后可跟 register 绑定', () => {
    expectBothDocuments('Texture2D<float4> tex : register(t0);', 'tex');
});

test('数组与 register 同时出现', () => {
    expectBothDocuments('StructuredBuffer<float4> bufs[2] : register(t1);', 'bufs');
});

// ===== 与通用解析的边界 =====

test('非资源类型的泛型声明不被识别为符号', () => {
    // MyBuffer 不在资源类型清单内，通用解析也处理不了泛型，因此不产生符号
    const symbols = parseHlsl('MyBuffer<float4> custom;');
    assert.ok(!symbols.some(s => s.name === 'custom'),
        `不应识别未知类型，实际: ${symbols.map(s => s.name).join(',')}`);
});

test('普通变量声明仍由通用解析处理', () => {
    const symbols = parseShaderlabBody('            float4 normalVar;');
    assert.ok(symbols.some(s => s.name === 'normalVar'), symbols.map(s => s.name).join(','));
});

test('结构体字段不受影响', () => {
    const symbols = parseShaderlabBody(`            struct S
            {
                Texture2D<float4> tex;
                float4 color;
            };`);
    const names = symbols.map(s => s.name);
    assert.ok(names.includes('S'), names.join(','));
    assert.ok(names.includes('tex'), names.join(','));
    assert.ok(names.includes('color'), names.join(','));
});

test('函数内局部资源声明可解析', () => {
    const symbols = parseShaderlabBody(`            void F()
            {
                Texture2D<float4> localTex;
            }`);
    const names = symbols.map(s => s.name);
    assert.ok(names.includes('localTex'), names.join(','));
    assert.ok(names.includes('F'), names.join(','));
});

// ===== 多类型混合 =====

test('多种资源类型混合声明全部解析', () => {
    const body = `            Texture2D<float4> albedo;
            SamplerState samplerAlbedo;
            RWTexture2D<float4> output;
            StructuredBuffer<float4> instances;
            ByteAddressBuffer raw;`;
    const names = parseShaderlabBody(body).map(s => s.name);

    for (const expected of ['albedo', 'samplerAlbedo', 'output', 'instances', 'raw'])
        assert.ok(names.includes(expected), `应含 ${expected}，实际: ${names.join(',')}`);
});

test('重复解析结果稳定', () => {
    const body = `            Texture2D<float4> tex;
            StructuredBuffer<float4> buf;`;
    const first = parseShaderlabBody(body).map(s => `${s.name}:${s.detail}`).join(',');
    const second = parseShaderlabBody(body).map(s => `${s.name}:${s.detail}`).join(',');
    assert.equal(second, first);
});
