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

test('TextMate 语法只注册到悬浮片段语言，三个源文件语言默认启用语义高亮', () => {
    const { configurationDefaults, grammars, languages } = readPackageJson().contributes;
    assert.deepEqual(grammars.map(grammar => grammar.language), ['shaderlab-hover']);
    const hoverLanguage = languages.find(language => language.id === 'shaderlab-hover');
    assert.ok(hoverLanguage.aliases.includes('shaderlab-hover'));
    assert.equal(hoverLanguage.extensions, undefined);
    const grammar = JSON.parse(fs.readFileSync(new URL(`../${grammars[0].path}`, import.meta.url), 'utf8'));
    assert.equal(grammar.scopeName, grammars[0].scopeName);
    for (const language of ['shaderlab', 'hlsl', 'cg'])
        assert.equal(configurationDefaults[`[${language}]`]['editor.semanticHighlighting.enabled'], true);
});

// ===== package.json scope 覆盖 =====

test('主题 scope 使用 legend 中声明的类型和修饰符', () => {
    const { semanticTokenScopes } = readPackageJson().contributes;
    for (const { scopes } of semanticTokenScopes) {
        assert.deepEqual(Object.keys(scopes).filter(scope => {
            const [type, ...modifiers] = scope.split('.');
            return !tokenTypes.includes(type) || modifiers.some(modifier => !tokenModifiers.includes(modifier));
        }), []);
    }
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
    assert.ok((counts.get('function') ?? 0) > 0, '应有 function 标记');
    assert.ok((counts.get('property') ?? 0) > 0, '应有 property 标记');
});

test('三种着色器语言使用与 TypeScript 习惯一致的主题 scope', () => {
    const { semanticTokenModifiers, semanticTokenScopes, semanticTokenTypes } = readPackageJson().contributes;
    const [shared, ...languages] = semanticTokenScopes;
    assert.equal(shared.language, undefined);
    assert.deepEqual(languages.map(entry => entry.language), ['shaderlab', 'hlsl', 'cg']);
    for (const { scopes } of languages) {
        assert.deepEqual(scopes['type.defaultLibrary'], ['storage.type']);
        assert.deepEqual(scopes.struct, ['entity.name.type.struct']);
        assert.deepEqual(scopes.operator, ['keyword.operator']);
    }
    assert.deepEqual(shared.scopes['keyword.controlFlow'], ['keyword.control']);
    assert.deepEqual(shared.scopes['keyword.storage'], ['storage.modifier']);
    assert.deepEqual(shared.scopes['keyword.literal'], ['constant.language']);
    assert.deepEqual(shared.scopes['keyword.directive'], ['keyword.control.directive']);
    assert.deepEqual(shared.scopes['shaderSemantic.defaultLibrary'], ['constant.language.semantic']);
    assert.deepEqual(semanticTokenModifiers.map(entry => entry.id), tokenModifiers.slice(2));
    assert.ok(semanticTokenTypes.some(entry => entry.id === 'shaderSemantic'));
});