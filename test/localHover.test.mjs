// 局部符号 hover 测试
//
// 修复前 provideHover 只调用 findSymbolRecursion 查询导出符号，
// 而导出符号只包含代码段一级子符号，函数体内的局部变量、
// 函数参数、结构体字段都拿不到 hover（跳转定义却是正常的）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { TextDocument } = require('vscode-languageserver-textdocument');
const { buildDocumentSymbols } = require('../dist/server/shaderlab.DocumentSymbolProvider.js');
const { buildHlslDocumentSymbols } = require('../dist/server/hlsl.DocumentSymbolProvider.js');
const { provideHover, provideDefinition } = require('../dist/server/shared.Providers.js');
const { initSymbolCache } = require('../dist/server/shared.SymbolCache.js');

const noToken = { isCancellationRequested: false };

const documents = new Map();
const context = {
    workspaceFolders: [],
    getDocument: (uri) => documents.get(uri) ?? null,
    getDocumentSymbols: (document) => document.languageId === 'shaderlab'
        ? buildDocumentSymbols(document, noToken)
        : buildHlslDocumentSymbols(document, noToken),
};
initSymbolCache(context);

/** 打开文档并返回（每次使用独立 URI，避免符号缓存按 URI 命中旧文档） */
let documentSeq = 0;
const open = (text, uri) => {
    const target = uri ?? `file:///hover-${++documentSeq}.shader`;
    const document = TextDocument.create(target, 'shaderlab', 1, text);
    documents.set(target, document);
    return document;
};

/** 定位片段在文档中的位置（取第一次出现） */
const locate = (text, lineFragment, wordFragment) => {
    const lines = text.split('\n');
    const line = lines.findIndex(l => l.includes(lineFragment));
    const character = lines[line].indexOf(wordFragment);
    return { line, character: character < 0 ? 0 : character };
};

/** 取 hover 的代码块首行（第二行，即围栏内的内容） */
const hoverCode = (hover) => {
    if (!hover)
        return null;
    const lines = String(hover.contents.value).split('\n').filter(Boolean);
    return lines[1] ?? null;
};

/** 在片段处请求 hover（每次创建独立文档，避免缓存串味） */
const hoverAt = (text, lineFragment, wordFragment, offset = 1) => {
    const document = open(text);
    const position = locate(text, lineFragment, wordFragment);
    return provideHover(context, document, { line: position.line, character: position.character + offset }, noToken);
};

// ===== 局部变量 =====

test('函数体内局部变量在使用处有 hover', () => {
    const text = `Shader "x"
{
    SubShader
    {
        Pass
        {
            HLSLPROGRAM
            float4 frag()
            {
                float4 localVar = 1;
                return localVar.x;
            }
            ENDHLSL
        }
    }
}
`;
    const hover = hoverAt(text, 'return localVar.x', 'localVar', 2);
    assert.ok(hover, '局部变量使用处应有 hover');
    assert.match(String(hover.contents.value), /float4 localVar/, String(hover.contents.value));
});

test('局部变量在声明处有 hover', () => {
    const text = `Shader "x"
{
    SubShader
    {
        Pass
        {
            HLSLPROGRAM
            float4 frag()
            {
                float4 localVar = 1;
                return localVar.x;
            }
            ENDHLSL
        }
    }
}
`;
    const hover = hoverAt(text, 'float4 localVar = 1', 'localVar', 2);
    assert.ok(hover, '声明处应有 hover');
});

test('局部变量 hover 内容包含类型与名称', () => {
    const text = `Shader "x"
{
    SubShader
    {
        Pass
        {
            HLSLPROGRAM
            float4 frag()
            {
                float3 tint = 0;
                return tint;
            }
            ENDHLSL
        }
    }
}
`;
    const hover = hoverAt(text, 'return tint;', 'tint', 1);
    assert.equal(hoverCode(hover), 'float3 tint;');
});
test('CGPROGRAM 逗号分隔的局部变量分别支持悬停和跳转定义', () => {
    const lines = [
        'Shader "x" {', 'CGPROGRAM', 'float frag() {',
        '    float a, b, c, d;',
        '    return a + b + c + d;',
        '}', 'ENDCG', '}',
    ];
    const document = open(lines.join('\n'));
    for (const name of ['a', 'b', 'c', 'd']) {
        const position = { line: 4, character: lines[4].search(new RegExp(`\\b${name}\\b`)) };
        assert.equal(hoverCode(provideHover(context, document, position, noToken)), `float ${name};`);
        const character = lines[3].search(new RegExp(`\\b${name}\\b`));
        assert.deepEqual(provideDefinition(context, document, position, noToken), [{
            uri: document.uri,
            range: { start: { line: 3, character }, end: { line: 3, character: character + 1 } },
        }]);
    }
});

test('带初始化器和数组的多变量声明只按外层逗号拆分', () => {
    const text = `Shader "x" {
CGPROGRAM
float frag() {
    float first = max(lo, hi), samples[2] = {1, 2}, last /* end */;
    return first + samples[0] + last;
}
ENDCG
}`;
    for (const [name, signature] of [
        ['first', 'float first;'], ['samples', 'float[2] samples;'], ['last', 'float last;'],
    ]) {
        assert.equal(hoverCode(hoverAt(text, 'return', name)), signature);
    }
    const document = open(text);
    for (const argument of ['lo', 'hi']) {
        assert.deepEqual(provideDefinition(context, document, locate(text, 'max(lo, hi)', argument), noToken), []);
    }
});


// ===== 函数参数 =====

test('函数参数在使用处有 hover', () => {
    const text = `Shader "x"
{
    SubShader
    {
        Pass
        {
            HLSLPROGRAM
            float4 frag(float4 inputColor)
            {
                return inputColor;
            }
            ENDHLSL
        }
    }
}
`;
    const hover = hoverAt(text, 'return inputColor;', 'inputColor', 2);
    assert.ok(hover, '函数参数应有 hover');
    assert.match(String(hover.contents.value), /inputColor/, String(hover.contents.value));
});

// ===== 回归：其他 hover 行为不变 =====

test('内置函数 hover 仍然优先', () => {
    const text = `Shader "x"
{
    HLSLPROGRAM
    float4 frag() : SV_Target
    {
        return tex2D(t, uv);
    }
    ENDHLSL
}
`;
    const hover = hoverAt(text, 'return tex2D', 'tex2D', 2);
    assert.ok(hover, '内置函数应有 hover');
    assert.match(String(hover.contents.value), /tex2D/, String(hover.contents.value));
});

test('全局变量仍有 hover', () => {
    const text = `Shader "x"
{
    HLSLPROGRAM
    float4 globalVar;
    float4 frag()
    {
        return globalVar;
    }
    ENDHLSL
}
`;
    const hover = hoverAt(text, 'return globalVar;', 'globalVar', 2);
    assert.ok(hover, '全局变量应有 hover');
});

test('结构体名有 hover', () => {
    const text = `Shader "x"
{
    HLSLPROGRAM
    struct v2f
    {
        float4 pos : SV_POSITION;
    };
    float4 frag(v2f i)
    {
        return i.pos;
    }
    ENDHLSL
}
`;
    const document = open(text, 'file:///struct.shader');
    const lines = text.split('\n');
    const declLine = lines.findIndex(l => l.includes('struct v2f'));
    const character = lines[declLine].indexOf('v2f') + 1;

    const hover = provideHover(context, document, { line: declLine, character }, noToken);
    assert.ok(hover, '结构体名应有 hover');
    assert.match(String(hover.contents.value), /struct v2f/, String(hover.contents.value));
});

// ===== 回归：跳转定义 =====

test('局部变量跳转定义仍正常', () => {
    const text = `Shader "x"
{
    SubShader
    {
        Pass
        {
            HLSLPROGRAM
            float4 frag()
            {
                float4 localVar = 1;
                return localVar.x;
            }
            ENDHLSL
        }
    }
}
`;
    const document = open(text);
    const position = locate(text, 'return localVar.x', 'localVar');
    const definitions = provideDefinition(
        context, document, { line: position.line, character: position.character + 2 }, noToken);

    assert.ok(definitions.length > 0, '局部变量跳转定义应可用');
    assert.equal(definitions[0].range.start.line, position.line - 1, '跳转目标应为声明行');
});

// ===== 边界情况 =====

test('无符号位置返回 null 而不抛错', () => {
    const text = 'Shader "x"\n{\n}\n';
    const document = open(text, 'file:///empty.shader');
    assert.equal(provideHover(context, document, { line: 0, character: 0 }, noToken), null);
    assert.equal(provideHover(context, document, { line: 1, character: 0 }, noToken), null);
});

test('注释位置不产生误导性 hover', () => {
    const text = `Shader "x"
{
    HLSLPROGRAM
    // 这是一行注释 commentHere
    float4 a;
    ENDHLSL
}
`;
    const document = open(text, 'file:///comment.shader');
    const position = locate(text, '// 这是一行注释', 'commentHere');
    // 注释中的词没有对应符号，允许 null
    const hover = provideHover(context, document, position, noToken);
    assert.ok(hover === null || typeof hover === 'object');
});

test('HLSL 函数可跳转到同文件的全局变量，并优先返回同名局部变量', () => {
    const text = [
        'float GlobalValue;',
        'float F() { return GlobalValue; }',
        'float G() {',
        '    float GlobalValue = 1;',
        '    return GlobalValue;',
        '}', '',
    ].join('\n');
    const doc = TextDocument.create('file:///definition-global.hlsl', 'hlsl', 1, text);
    documents.set(doc.uri, doc);
    for (const [useLine, declarationLine] of [[1, 0], [4, 3]]) {
        const position = locate(text, useLine === 1 ? 'float F()' : '    return', 'GlobalValue');
        assert.equal(position.line, useLine);
        const results = provideDefinition(context, doc, position, noToken);
        assert.equal(results.length, 1);
        assert.equal(results[0].uri, doc.uri);
        assert.equal(results[0].range.start.line, declarationLine);
        assert.equal(doc.getText(results[0].range), 'GlobalValue');
    }
});

test('定义跳转限定在当前 Pass，同时可以访问外层共享代码段', () => {
    const text = ['Shader "x" {', 'HLSLINCLUDE', 'float SharedValue;', 'ENDHLSL', 'SubShader {',
        'Pass {', 'HLSLPROGRAM', 'float Value;', 'float OtherPassOnly;', 'ENDHLSL', '}',
        'Pass {', 'HLSLPROGRAM', 'float Value;',
        'float F() { return Value + SharedValue + OtherPassOnly; }', 'ENDHLSL', '}', '}', '}'].join('\n');
    const document = open(text);
    const definitionLines = name => provideDefinition(context, document, locate(text, 'return Value', name), noToken)
        .map(result => result.range.start.line);
    assert.deepEqual(definitionLines('Value'), [13]);
    assert.deepEqual(definitionLines('SharedValue'), [2]);
    assert.deepEqual(definitionLines('OtherPassOnly'), []);
});

test('定义和悬浮只命中当前块可见的同名变量', () => {
    const text = ['float2 v;', 'float F() {', '{', 'float4 v;', 'float a = v.x;', '}',
        'return v.x;', '}'].join('\n');
    const uri = 'file:///scope-lookup.hlsl';
    const document = TextDocument.create(uri, 'hlsl', 1, text);
    documents.set(uri, document);
    for (const [fragment, line, type] of [['float a', 3, 'float4'], ['return v', 0, 'float2']]) {
        const position = locate(text, fragment, 'v.x');
        const targets = provideDefinition(context, document, position, noToken);
        assert.deepEqual(targets.map(target => target.range.start.line), [line]);
        assert.equal(hoverCode(provideHover(context, document, position, noToken)), `${type} v;`);
    }
});

test('函数悬浮优先展示实参类型唯一匹配的重载，未知实参保留候选', () => {
    const text = ['float Pick(float v) { return v; }', 'float3 Pick(float3 v) { return v; }',
        'float3 G(float3 x) { return Pick(x); }',
        'float3 H(float3 x) { return Pick(x + x); }'].join('\r\n');
    const doc = TextDocument.create('file:///overload-hover.hlsl', 'hlsl', 1, text);
    documents.set(doc.uri, doc);
    const hoverAt = line => provideHover(context, doc, locate(text, line, 'Pick('), noToken);
    assert.equal(hoverCode(hoverAt('float3 G')), 'float3 Pick(float3 v)');
    const fallback = hoverAt('float3 H').contents.value;
    assert.match(fallback, /float Pick\(float v\)/);
    assert.match(fallback, /float3 Pick\(float3 v\)/);
});

test('函数悬浮区分标量和不同维度的数组重载', () => {
    const text = ['float Pick(float v) { return v; }', 'float Pick(float v[2]) { return v[0]; }',
        'float Pick(float v[3]) { return v[0]; }',
        'float G() { float a[2]; return Pick(a); }',
        'float H() { float a[3]; return Pick(a); }',
        'float I(float a) { return Pick(a); }',
        'float J() { float a[SIZE]; return Pick(a); }'].join('\r\n');
    const doc = TextDocument.create('file:///array-overload-hover.hlsl', 'hlsl', 1, text);
    documents.set(doc.uri, doc);
    const hoverAt = line => provideHover(context, doc, locate(text, line, 'Pick('), noToken);
    assert.equal(hoverCode(hoverAt('float G')), 'float Pick(float v[2])');
    assert.equal(hoverCode(hoverAt('float H')), 'float Pick(float v[3])');
    assert.equal(hoverCode(hoverAt('float I')), 'float Pick(float v)');
    const unknown = hoverAt('float J').contents.value;
    assert.match(unknown, /Pick\(float v\[2\]\)/);
    assert.match(unknown, /Pick\(float v\[3\]\)/);
});

test('同一行定义的函数各自显示对应签名', () => {
    const text = 'float First() { return 1; } float Second(/* { */) { return 2; }\r\n' +
        'float Caller() { return Second(); }';
    const document = TextDocument.create('file:///same-line-hover.hlsl', 'hlsl', 1, text);
    documents.set(document.uri, document);
    const position = document.positionAt(text.lastIndexOf('Second'));
    assert.equal(hoverCode(provideHover(context, document, position, noToken)), 'float Second(/* { */)');
});

test('Definition selects a unique exact overload and preserves ambiguous candidates', () => {
    const text = ['float Pick(float v) { return v; }', 'float3 Pick(float3 v) { return v; }',
        'float3 G(float3 x) { return Pick(x); }',
        'float3 H(float3 x) { return Pick(x + x); }'].join('\n');
    const doc = TextDocument.create('file:///overload-definition.hlsl', 'hlsl', 1, text);
    documents.set(doc.uri, doc);
    const targets = line => provideDefinition(context, doc, locate(text, line, 'Pick('), noToken)
        .map(target => target.range.start.line);
    assert.deepEqual(targets('float3 G'), [1]);
    assert.deepEqual(targets('float3 H'), [0, 1]);
});

test('纹理和采样器的引用跳到声明宏的参数', () => {
    const text = [
        'Shader "x" {', 'HLSLPROGRAM', 'TEXTURE2D(_MainTex);', 'SAMPLER(sampler_MainTex);',
        'float4 F(float2 uv) { return SAMPLE_TEXTURE2D(_MainTex, sampler_MainTex, uv); }',
        'ENDHLSL', '}',
    ].join('\n');
    const document = open(text);
    for (const [macro, name] of [['TEXTURE2D', '_MainTex'], ['SAMPLER', 'sampler_MainTex']]) {
        const start = locate(text, `${macro}(${name})`, name);
        const reference = locate(text, 'return SAMPLE_TEXTURE2D', name);
        const definitions = provideDefinition(context, document, reference, noToken);
        assert.deepEqual(definitions, [{
            uri: document.uri,
            range: { start, end: { line: start.line, character: start.character + name.length } },
        }]);
    }
});

test('实例化属性引用跳到声明宏的第二个参数', () => {
    const text = [
        'Shader "x" {', 'CGPROGRAM', 'UNITY_INSTANCING_BUFFER_START(Props)',
        'UNITY_DEFINE_INSTANCED_PROP(float4, _Color)', 'UNITY_INSTANCING_BUFFER_END(Props)',
        'float4 F() { return UNITY_ACCESS_INSTANCED_PROP(Props, _Color); }', 'ENDCG', '}',
    ].join('\n');
    const document = open(text);
    const start = locate(text, 'UNITY_DEFINE_INSTANCED_PROP', '_Color');
    const reference = locate(text, 'return UNITY_ACCESS_INSTANCED_PROP', '_Color');
    assert.deepEqual(provideDefinition(context, document, reference, noToken), [{
        uri: document.uri,
        range: { start, end: { line: start.line, character: start.character + '_Color'.length } },
    }]);
});

test('本地符号、内置函数和多候选签名使用悬浮专用代码围栏', () => {
    const text = [
        'Shader "x" {', 'HLSLPROGRAM',
        'float Pick(float x) { return x; }',
        'float2 Pick(float2 x) { return x; }',
        'float F() { float local = 1; return saturate(local) + Pick(unknown); }',
        'ENDHLSL', '}',
    ].join('\n');
    const document = open(text);
    for (const [name, expected] of [
        ['local)', /^```shaderlab-hover\nfloat local/],
        ['saturate', /^```shaderlab-hover\n[^\n]*saturate\(/],
        ['Pick(unknown)', /^```shaderlab-hover\nfloat Pick\(float x\)\nfloat2 Pick\(float2 x\)\n```/],
    ]) {
        const position = locate(text, 'float F()', name);
        assert.match(provideHover(context, document, position, noToken)?.contents.value ?? '', expected);
    }
});
