// 语义标记 legend 一致性测试
//
// legend 是客户端解析语义标记的索引表：
// 声明了却不产出只会造成误解，产出了却未声明会让客户端无法渲染。
// 本测试确保 legend、实际产出、package.json 的 scope 三者一致。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import * as fs from 'node:fs';
import * as path from 'node:path';

const require = createRequire(import.meta.url);
const { TextDocument } = require('vscode-languageserver-textdocument');
const { tokenTypes, tokenModifiers, legend, buildSemanticTokens } =
    require('../dist/server/shaderlab.SemanticTokensProvider.js');
const { buildDocumentSymbols } = require('../dist/server/shaderlab.DocumentSymbolProvider.js');

const noToken = { isCancellationRequested: false };

/** 读取 package.json */
const readPackageJson = () => {
    const candidates = [
        path.resolve(process.cwd(), 'package.json'),
        path.resolve(import.meta.dirname, '..', 'package.json'),
    ];
    for (const candidate of candidates) {
        if (fs.existsSync(candidate))
            return JSON.parse(fs.readFileSync(candidate, 'utf8'));
    }
    throw new Error('未找到 package.json');
};

/** 解码语义标记数据并统计各类型数量 */
const countTokenTypes = (data) => {
    const counts = new Map();
    for (let index = 0; index < data.length; index += 5) {
        const typeIndex = data[index + 3];
        const name = legend.tokenTypes[typeIndex];
        counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    return counts;
};

// ===== legend 自身 =====

test('legend 的 tokenTypes 与导出列表一致', () => {
    assert.deepEqual(legend.tokenTypes, [...tokenTypes]);
});

test('legend 的 tokenModifiers 与导出列表一致', () => {
    assert.deepEqual(legend.tokenModifiers, [...tokenModifiers]);
});

test('legend 不包含重复项', () => {
    assert.equal(new Set(tokenTypes).size, tokenTypes.length, 'tokenTypes 有重复');
    assert.equal(new Set(tokenModifiers).size, tokenModifiers.length, 'tokenModifiers 有重复');
});

// ===== legend 与实际产出一致 =====

test('三种语言默认启用语义高亮且扩展未注册 TextMate grammar', () => {
    const { configurationDefaults, grammars } = readPackageJson().contributes;
    assert.equal(grammars, undefined);
    for (const language of ['shaderlab', 'hlsl', 'cg'])
        assert.equal(configurationDefaults[`[${language}]`]['editor.semanticHighlighting.enabled'], true);
});

// ===== package.json scope 覆盖 =====

test('每种语言的 semanticTokenScopes 覆盖全部 tokenType', () => {
    const pkg = readPackageJson();
    const entries = pkg.contributes?.semanticTokenScopes ?? [];
    assert.ok(entries.length > 0, 'package.json 应有 semanticTokenScopes');

    for (const entry of entries) {
        const scoped = Object.keys(entry.scopes ?? {});
        const missing = tokenTypes.filter(type => !scoped.includes(type));
        assert.deepEqual(missing, [],
            `${entry.language} 缺少 scope: ${missing.join(', ')}`);

        const extra = scoped.filter(scope => !tokenTypes.includes(scope));
        assert.deepEqual(extra, [],
            `${entry.language} 有 legend 中不存在的 scope: ${extra.join(', ')}`);
    }
});

test('三种语言都配置了 semanticTokenScopes', () => {
    const pkg = readPackageJson();
    const languages = (pkg.contributes?.semanticTokenScopes ?? []).map(e => e.language);
    for (const expected of ['shaderlab', 'hlsl', 'cg'])
        assert.ok(languages.includes(expected), `缺少 ${expected} 的 semanticTokenScopes`);
});

// ===== 运行时产出的类型都可渲染 =====

test('运行时产出的类型都能在 legend 中解析', () => {
    const text = `Shader "x"
{
    Properties
    {
        _A("a", 2D) = "white" {}
    }
    SubShader
    {
        Pass
        {
            HLSLPROGRAM
            struct v2f { float4 pos : SV_POSITION; };
            float4 frag(v2f i) : SV_Target
            {
                return i.pos;
            }
            ENDHLSL
        }
    }
}
`;
    const document = TextDocument.create('file:///legend.shader', 'shaderlab', 1, text);
    const tokens = buildSemanticTokens(document, d => buildDocumentSymbols(d, noToken));
    const counts = countTokenTypes(tokens.data);

    assert.ok(counts.size > 0, '应产出语义标记');
    for (const name of counts.keys())
        assert.ok(name !== undefined && tokenTypes.includes(name),
            `产出的类型 ${name} 不在 legend 中`);
});

test('语义标记仍能标记结构体、函数与字段', () => {
    const text = `Shader "x"
{
    HLSLPROGRAM
    struct v2f
    {
        float4 pos : SV_POSITION;
    };
    float4 frag(v2f i) : SV_Target
    {
        return i.pos;
    }
    ENDHLSL
}
`;
    const document = TextDocument.create('file:///legend2.shader', 'shaderlab', 1, text);
    const tokens = buildSemanticTokens(document, d => buildDocumentSymbols(d, noToken));
    const counts = countTokenTypes(tokens.data);

    assert.ok((counts.get('struct') ?? 0) > 0, '应有 struct 标记');
    assert.ok((counts.get('method') ?? 0) > 0, '应有 method 标记');
    assert.ok((counts.get('property') ?? 0) > 0, '应有 property 标记');
});
