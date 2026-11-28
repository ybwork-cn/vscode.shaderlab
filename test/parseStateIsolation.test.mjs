// 解析状态隔离测试
//
// 修复前 reservedVariableTypes 是模块级可变状态：
// hlsl 解析会把它设为 {纹理/采样器/Buffer 类型}，
// 之后解析 shaderlab 文档时，代码段内的 Texture2D / SamplerState 声明会被整段跳过。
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

const namesOf = (symbols) => flatten(symbols).map(s => s.name);

const makeDoc = (text, languageId, version = 1) =>
    TextDocument.create('file:///isolation.' + (languageId === 'shaderlab' ? 'shader' : 'hlsl'), languageId, version, text);

/** 含纹理与采样器声明的 ShaderLab 文档（无模板参数，避免与泛型解析缺陷耦合） */
const shaderWithTextures = `Shader "x"
{
    SubShader
    {
        Pass
        {
            HLSLPROGRAM
            Texture2D myTex;
            SamplerState mySampler;
            float4 normalVar;
            void F() { }
            ENDHLSL
        }
    }
}
`;

test('hlsl 解析后 shaderlab 仍能解析出纹理符号', () => {
    // 先解析 hlsl，这会设置 reserved 集合
    buildHlslDocumentSymbols(makeDoc('Texture2D tex;\nSamplerState sp;\nvoid G() { }\n', 'hlsl'), noToken);

    const names = namesOf(buildDocumentSymbols(makeDoc(shaderWithTextures, 'shaderlab'), noToken));
    assert.ok(names.includes('myTex'), `应解析出 myTex，实际: ${names.join(',')}`);
});

test('hlsl 解析后 shaderlab 仍能解析出采样器符号', () => {
    buildHlslDocumentSymbols(makeDoc('Texture2D tex;\nSamplerState sp;\nvoid G() { }\n', 'hlsl'), noToken);

    const names = namesOf(buildDocumentSymbols(makeDoc(shaderWithTextures, 'shaderlab'), noToken));
    assert.ok(names.includes('mySampler'), `应解析出 mySampler，实际: ${names.join(',')}`);
});

test('hlsl 解析后 shaderlab 普通变量与函数不受影响', () => {
    buildHlslDocumentSymbols(makeDoc('Texture2D tex;\n', 'hlsl'), noToken);

    const names = namesOf(buildDocumentSymbols(makeDoc(shaderWithTextures, 'shaderlab'), noToken));
    assert.ok(names.includes('normalVar'));
    assert.ok(names.includes('F'));
});

test('hlsl 与 shaderlab 交替解析结果稳定', () => {
    const results = [];
    for (let index = 0; index < 4; index++) {
        buildHlslDocumentSymbols(makeDoc('Texture2D t;\nSamplerState s;\n', 'hlsl'), noToken);
        results.push(namesOf(buildDocumentSymbols(
            makeDoc(shaderWithTextures, 'shaderlab', 10 + index), noToken)
        ).join(','));
    }
    for (const result of results)
        assert.equal(result, results[0], `交替解析结果应一致，实际: ${results.join(' | ')}`);
});

test('hlsl 解析内部不产生重复符号（reserved 仍生效）', () => {
    const names = namesOf(buildHlslDocumentSymbols(makeDoc(
        'Texture2D tex;\nSamplerState sp;\nTexture2DArray<float4> arr;\nfloat4 normalVar;\nvoid F() { }\n',
        'hlsl'
    ), noToken));

    for (const name of ['tex', 'sp', 'arr', 'normalVar', 'F']) {
        const count = names.filter(n => n === name).length;
        assert.equal(count, 1, `${name} 应恰好出现 1 次，实际 ${count} 次，全部: ${names.join(',')}`);
    }
});

test('两个 shaderlab 文档交错解析互不影响', () => {
    const textA = shaderWithTextures;
    const textB = shaderWithTextures.replace(/myTex/g, 'otherTex').replace(/mySampler/g, 'otherSampler');

    const a1 = namesOf(buildDocumentSymbols(makeDoc(textA, 'shaderlab', 1), noToken));
    const b1 = namesOf(buildDocumentSymbols(makeDoc(textB, 'shaderlab', 2), noToken));
    const a2 = namesOf(buildDocumentSymbols(makeDoc(textA, 'shaderlab', 3), noToken));

    assert.deepEqual(a2, a1, '文档 A 两次解析应一致');
    assert.ok(b1.includes('otherTex'), `文档 B 应含 otherTex，实际: ${b1.join(',')}`);
    assert.ok(b1.includes('otherSampler'), `文档 B 应含 otherSampler，实际: ${b1.join(',')}`);
    assert.ok(!a1.includes('otherTex'), `文档 A 不应含文档 B 的符号，实际: ${a1.join(',')}`);
});

test('reserved 集合不泄漏到 shaderlab 的通用变量解析', () => {
    // 先用含大量资源类型的 hlsl 文档污染
    buildHlslDocumentSymbols(makeDoc(
        'Texture2D a;\nSamplerState b;\nStructuredBuffer<float4> c;\nRWTexture2D<float4> d;\n',
        'hlsl'
    ), noToken);

    // shaderlab 中含同名类型的使用不应导致符号丢失
    const names = namesOf(buildDocumentSymbols(makeDoc(shaderWithTextures, 'shaderlab'), noToken));
    assert.ok(names.includes('myTex'));
    assert.ok(names.includes('mySampler'));
    assert.ok(names.includes('normalVar'));
});
