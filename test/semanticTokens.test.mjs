// 语义标记测试
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { TextDocument } = require('vscode-languageserver-textdocument');
const { buildSemanticTokens, legend } = require('../dist/server/shaderlab.SemanticTokensProvider.js');
const { buildDocumentSymbols } = require('../dist/server/shaderlab.DocumentSymbolProvider.js');
const { buildHlslDocumentSymbols } = require('../dist/server/hlsl.DocumentSymbolProvider.js');

const noCancel = { isCancellationRequested: false };

/**
 * 解码语义标记为可读结构
 * 返回 [{ line, char, length, type, modifiers }]
 */
const decodeTokens = (data) => {
    const result = [];
    let line = 0;
    let char = 0;
    for (let i = 0; i < data.length; i += 5) {
        const deltaLine = data[i];
        const deltaChar = data[i + 1];
        const length = data[i + 2];
        const typeIndex = data[i + 3];
        const modifiers = data[i + 4];

        line += deltaLine;
        char = deltaLine === 0 ? char + deltaChar : deltaChar;
        result.push({ line, char, length, type: legend.tokenTypes[typeIndex], modifiers });
    }
    return result;
};

test('legend 包含代码段归属所需的 keyword 类型', () => {
    assert.ok(legend.tokenTypes.includes('keyword'), 'legend 应包含 keyword');
    assert.ok(Array.isArray(legend.tokenModifiers));
});

test('ShaderLab：为代码段起止标记生成 keyword 标记', () => {
    const src = `Shader "x"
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
`;
    const doc = TextDocument.create('file:///t.shader', 'shaderlab', 1, src);
    const symbols = buildDocumentSymbols(doc, noCancel);
    const tokens = buildSemanticTokens(doc, () => symbols);
    const decoded = decodeTokens(tokens.data ?? []);

    assert.ok(decoded.length > 0, '应生成语义标记');
    // 起止标记所在行（0 基）
    const startLine = src.split('\n').findIndex(l => l.includes('HLSLPROGRAM'));
    const endLine = src.split('\n').findIndex(l => l.includes('ENDHLSL'));
    const keywordTokens = decoded.filter(t => t.type === 'keyword');
    assert.ok(keywordTokens.some(t => t.line === startLine), 'HLSLPROGRAM 应被标记为 keyword');
    assert.ok(keywordTokens.some(t => t.line === endLine), 'ENDHLSL 应被标记为 keyword');
});

test('ShaderLab：结构体/函数/字段生成对应标记', () => {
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
                return (v2f)0;
            }
            ENDHLSL
        }
    }
}
`;
    const doc = TextDocument.create('file:///t.shader', 'shaderlab', 1, src);
    const symbols = buildDocumentSymbols(doc, noCancel);
    const decoded = decodeTokens(buildSemanticTokens(doc, () => symbols).data ?? []);

    assert.ok(decoded.some(t => t.type === 'struct'), '应有 struct 标记');
    assert.ok(decoded.some(t => t.type === 'method'), '应有 method 标记');
    assert.ok(decoded.some(t => t.type === 'property'), '应有 property（字段）标记');
});

test('语义标记不跨行', () => {
    const src = `Shader "x"
{
    void F()
    {
        return;
    }
}
`;
    const doc = TextDocument.create('file:///t.shader', 'shaderlab', 1, src);
    const symbols = buildDocumentSymbols(doc, noCancel);
    const data = buildSemanticTokens(doc, () => symbols).data ?? [];

    // 每 5 个一组，length 必须大于 0（跨行会导致 length 异常）
    for (let i = 0; i < data.length; i += 5) {
        assert.ok(data[i + 2] > 0, `第 ${i / 5} 个 token 长度为 0`);
    }
});

test('语义标记类型索引合法', () => {
    const src = `Shader "x"
{
    SubShader
    {
        Pass
        {
            HLSLPROGRAM
            struct A { float4 v; };
            ENDHLSL
        }
    }
}
`;
    const doc = TextDocument.create('file:///t.shader', 'shaderlab', 1, src);
    const symbols = buildDocumentSymbols(doc, noCancel);
    const data = buildSemanticTokens(doc, () => symbols).data ?? [];
    const typeCount = legend.tokenTypes.length;

    for (let i = 0; i < data.length; i += 5)
        assert.ok(data[i + 3] < typeCount, `tokenType 索引越界: ${data[i + 3]}`);
});

test('HLSL 文档：结构体与函数生成标记', () => {
    const src = `struct A
{
    float4 v;
};
void F()
{
}
`;
    const doc = TextDocument.create('file:///t.hlsl', 'hlsl', 1, src);
    const symbols = buildHlslDocumentSymbols(doc, noCancel);
    const decoded = decodeTokens(buildSemanticTokens(doc, () => symbols).data ?? []);

    assert.ok(decoded.some(t => t.type === 'struct'), '应有 struct 标记');
    assert.ok(decoded.some(t => t.type === 'method'), '应有 method 标记');
});

test('CRLF：嵌入代码段的两个标记均生成正确的语义标记', () => {
    const lines = ['Shader "CRLF"', '{', '', '    HLSLPROGRAM', '    float f;', '    ENDHLSL', '}'];
    const doc = TextDocument.create('file:///crlf.shader', 'shaderlab', 1, lines.join('\r\n'));
    const tokens = decodeTokens(buildSemanticTokens(doc, d => buildDocumentSymbols(d, noCancel)).data);
    assert.ok(tokens.some(t => t.type === 'keyword' && t.line === 3 && t.char === 4 && t.length === 11));
    assert.ok(tokens.some(t => t.type === 'keyword' && t.line === 5 && t.char === 4 && t.length === 7));
});
