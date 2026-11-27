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

/** 读取语义标记 provider 源码，用于提取实际产出的 tokenType */
const readProviderSource = () => {
    const candidates = [
        path.resolve(process.cwd(), 'scripts', 'server', 'shaderlab.SemanticTokensProvider.ts'),
        path.resolve(import.meta.dirname, '..', 'scripts', 'server', 'shaderlab.SemanticTokensProvider.ts'),
    ];
    for (const candidate of candidates) {
        if (fs.existsSync(candidate))
            return fs.readFileSync(candidate, 'utf8');
    }
    throw new Error('未找到语义标记 provider 源码');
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

test('legend 中的每个 tokenType 都会被实际产出', () => {
    const source = readProviderSource();
    const produced = new Set([
        ...[...source.matchAll(/tokenType: '([^']+)'/g)].map(m => m[1]),
        ...[...source.matchAll(/tokenType\s*=\s*'(\w+)'/g)].map(m => m[1]),
    ]);

    const unused = tokenTypes.filter(type => !produced.has(type));
    assert.deepEqual(unused, [],
        `legend 声明但从未产出的 tokenType: ${unused.join(', ')}`);
});

test('实际产出的 tokenType 都在 legend 中声明', () => {
    const source = readProviderSource();
    const produced = new Set([
        ...[...source.matchAll(/tokenType: '([^']+)'/g)].map(m => m[1]),
        ...[...source.matchAll(/tokenType\s*=\s*'(\w+)'/g)].map(m => m[1]),
    ]);

    const undeclared = [...produced].filter(type => !tokenTypes.includes(type));
    assert.deepEqual(undeclared, [],
        `产出但未在 legend 声明的 tokenType: ${undeclared.join(', ')}`);
});

test('用到的 tokenModifier 都已声明', () => {
    const source = readProviderSource();
    const used = new Set([...source.matchAll(/modifiers: \[([^\]]*)\]/g)]
        .flatMap(m => [...m[1].matchAll(/'([^']+)'/g)].map(x => x[1])));

    const undeclared = [...used].filter(modifier => !tokenModifiers.includes(modifier));
    assert.deepEqual(undeclared, [], `未声明的 modifier: ${undeclared.join(', ')}`);

    const unusedModifiers = tokenModifiers.filter(modifier => !used.has(modifier));
    assert.deepEqual(unusedModifiers, [], `声明但未使用的 modifier: ${unusedModifiers.join(', ')}`);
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
