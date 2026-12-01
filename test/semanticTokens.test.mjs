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
    assert.ok(decoded.some(t => t.type === 'function'), '应有 function 标记');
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
    assert.ok(decoded.some(t => t.type === 'function'), '应有 function 标记');
});

test('CRLF：嵌入代码段的两个标记均生成正确的语义标记', () => {
    const lines = ['Shader "CRLF"', '{', '', '    HLSLPROGRAM', '    float f;', '    ENDHLSL', '}'];
    const doc = TextDocument.create('file:///crlf.shader', 'shaderlab', 1, lines.join('\r\n'));
    const tokens = decodeTokens(buildSemanticTokens(doc, d => buildDocumentSymbols(d, noCancel)).data);
    assert.ok(tokens.some(t => t.type === 'keyword' && t.line === 3 && t.char === 4 && t.length === 11));
    assert.ok(tokens.some(t => t.type === 'keyword' && t.line === 5 && t.char === 4 && t.length === 7));
});

const highlightedText = (language, lines, newline = '\n') => {
    const document = TextDocument.create(`file:///test.${language}`, language, 1, lines.join(newline));
    const provideSymbols = language === 'shaderlab' ? buildDocumentSymbols : buildHlslDocumentSymbols;
    const tokens = decodeTokens(buildSemanticTokens(document, d => provideSymbols(d, noCancel)).data);
    let previous;
    return tokens.map(token => {
        assert.ok(token.char + token.length <= lines[token.line].length, '标记不得跨行');
        if (previous?.line === token.line)
            assert.ok(previous.char + previous.length <= token.char, '标记不得重叠');
        previous = token;
        return { ...token, text: lines[token.line].slice(token.char, token.char + token.length) };
    });
};

for (const [label, texture] of [
    ['同行', ['_MainTex("Diffuse", 2D) = "white" {}']],
    ['跨行', ['_MainTex("Diffuse", 2D) = "white"', '{', '}']],
]) {
    test(`ShaderLab：${label}纹理选项后继续按属性声明着色`, () => {
        const tokens = highlightedText('shaderlab', [
            'Shader "示例" {', 'Properties {', '[NoScaleOffset]', ...texture,
            '_Color("Tint", Color) = (1,1,1,1)', '_Float("Amount", Float) = 0.5',
            '_Range("Blend", Range(0, 1)) = 0', '}', 'SubShader { Cull Back }', '}',
        ], '\r\n');
        for (const [type, expected] of [
            ['type', ['2D', 'Color', 'Float', 'Range']],
            ['property', ['_MainTex', '_Color', '_Float', '_Range']],
            ['decorator', ['NoScaleOffset']], ['enumMember', ['Back']],
        ])
            assert.deepEqual(tokens.filter(token => token.type === type).map(token => token.text), expected);
    });
}

const codeLines = [
    '#include <shader.hlsl>', '#define SCALE 2.0', '/* 中文😀 {', 'return } */',
    'struct Input { float4 pos : SV_POSITION; };',
    'float4 Run(Input input) : SV_Target {',
    '    return saturate(input.pos * SCALE);', '}',
];

test('独立 HLSL、CG 与两个嵌入段生成一致的代码标记', () => {
    const signature = tokens => tokens.map(({ text, type, modifiers }) => [text, type, modifiers]);
    const standalone = signature(highlightedText('hlsl', codeLines, '\r\n'));
    assert.deepEqual(signature(highlightedText('cg', codeLines)), standalone);
    for (const [start, end] of [['HLSLPROGRAM', 'ENDHLSL'], ['CGPROGRAM', 'ENDCG']]) {
        const wrapped = highlightedText('shaderlab', ['Shader "x" {', start, ...codeLines, end, '}']);
        assert.deepEqual(signature(wrapped.filter(token => token.line >= 2 && token.line < 2 + codeLines.length)), standalone);
    }
    for (const [text, type, modifiers] of [
        ['#include', 'keyword', 32], ['<shader.hlsl>', 'string', 0], ['SCALE', 'macro', 1], ['SCALE', 'macro', 0],
        ['2.0', 'number', 0], ['/* 中文😀 {', 'comment', 0], ['return } */', 'comment', 0],
        ['Input', 'struct', 1], ['Input', 'struct', 0], ['input', 'parameter', 1],
        ['Run', 'function', 1], ['SV_POSITION', 'shaderSemantic', 2], ['return', 'keyword', 4],
        ['float4', 'type', 2], ['saturate', 'function', 2], ['pos', 'property', 0], ['*', 'operator', 0],
    ])
        assert.ok(standalone.some(entry => entry[0] === text && entry[1] === type && entry[2] === modifiers), `${text}: ${type}`);
});

test('未闭合的嵌入段继续生成基础高亮', () => {
    const tokens = highlightedText('shaderlab', ['Shader "x" {', 'CGPROGRAM', 'float4 f(', '/* end']);
    assert.ok(tokens.some(token => token.text === 'CGPROGRAM' && token.type === 'keyword'));
    assert.ok(tokens.some(token => token.text === 'float4' && token.type === 'type'));
    assert.ok(tokens.some(token => token.text === '/* end' && token.type === 'comment'));
});

test('CG 的 fixed 系列类型在独立文件和嵌入段均正确着色', () => {
    const lines = ['fixed4 F(fixed2 uv) { return fixed4(uv, 0, 1); }'];
    const types = tokens => tokens.filter(token => token.type === 'type').map(token => token.text);
    assert.deepEqual(types(highlightedText('cg', lines)), ['fixed4', 'fixed2', 'fixed4']);
    assert.deepEqual(types(highlightedText('shaderlab', ['Shader "x" {', 'CGPROGRAM', ...lines, 'ENDCG', '}'])),
        ['fixed4', 'fixed2', 'fixed4']);
});

test('ShaderLab 的 pragma 分别标记指令、阶段、入口函数和数字', () => {
    const lines = [
        '      #pragma target 3.5',
        '      #pragma vertex vert',
        '      #pragma fragment frag',
        '      #pragma shader_feature_local _ RESCUER_UNIFORM',
        '      #pragma multi_compile_instancing',
        '      #pragma fragment // 尚未填写入口函数',
        '      #pragma geometry geom',
    ];
    const tokens = highlightedText('shaderlab', ['Shader "x" {', 'HLSLPROGRAM', ...lines, 'ENDHLSL', '}'], '\r\n');
    assert.deepEqual(tokens.filter(token => token.line >= 2 && token.line < 2 + lines.length)
        .map(({ line, text, type }) => [line - 2, text, type]), [
        [0, '#pragma', 'shaderPragma'], [0, 'target', 'shaderPragma'], [0, '3.5', 'number'],
        [1, '#pragma', 'shaderPragma'], [1, 'vertex', 'shaderPragmaStage'], [1, 'vert', 'shaderPragmaEntryPoint'],
        [2, '#pragma', 'shaderPragma'], [2, 'fragment', 'shaderPragmaStage'], [2, 'frag', 'shaderPragmaEntryPoint'],
        [3, '#pragma', 'shaderPragma'], [3, 'shader_feature_local', 'shaderPragma'],
        [3, '_', 'keyword'], [3, 'RESCUER_UNIFORM', 'keyword'],
        [4, '#pragma', 'shaderPragma'], [4, 'multi_compile_instancing', 'shaderPragma'],
        [5, '#pragma', 'shaderPragma'], [5, 'fragment', 'shaderPragmaStage'], [5, '// 尚未填写入口函数', 'comment'],
        [6, '#pragma', 'shaderPragma'], [6, 'geometry', 'shaderPragmaStage'], [6, 'geom', 'shaderPragmaEntryPoint'],
    ]);
});

test('Unity 纹理和采样器宏仅将顶层声明的参数标为变量定义', () => {
    const lines = [
        'TEXTURE2D(_MainTex);',
        'SAMPLER(sampler_MainTex);',
        'TEXTURE2D(',
        '    /* 声明名称 */ _Positions);',
        'SAMPLER(sampler_Positions);',
        'TEXTURE2D(invalid, extra);',
        'void F() { SAMPLER(localCall); }',
        'float value = TEXTURE2D(expressionArgument);',
    ];
    for (const language of ['hlsl', 'cg', 'shaderlab']) {
        const source = language === 'shaderlab' ? ['Shader "x" {', 'HLSLPROGRAM', ...lines, 'ENDHLSL', '}'] : lines;
        const tokens = highlightedText(language, source, '\r\n');
        const argumentsToCheck = new Set([
            '_MainTex', 'sampler_MainTex', '_Positions', 'sampler_Positions',
            'invalid', 'extra', 'localCall', 'expressionArgument',
        ]);
        assert.deepEqual(tokens.filter(token => token.type === 'variable' && (token.modifiers & 1)
            && argumentsToCheck.has(token.text)).map(token => token.text),
        ['_MainTex', 'sampler_MainTex', '_Positions', 'sampler_Positions'], language);
    }
});

test('Unity 实例化属性宏的第二个参数在无分号时仍标为变量声明', () => {
    const names = ['_StartFrame', '_FrameCount', '_Duration', '_Phase', '_Color'];
    const lines = [
        'UNITY_INSTANCING_BUFFER_START(Props)',
        ...names.map((name, index) => `UNITY_DEFINE_INSTANCED_PROP(${index === 4 ? 'float4' : 'float'}, ${name})`),
        'UNITY_INSTANCING_BUFFER_END(Props)',
        'TEXTURE2D(_AfterBuffer);',
        'void F() { UNITY_DEFINE_INSTANCED_PROP(float, _Nested) }',
        'float value = UNITY_DEFINE_INSTANCED_PROP(float, _Expression);',
    ];
    for (const language of ['hlsl', 'cg', 'shaderlab']) {
        const source = language === 'shaderlab' ? ['Shader "x" {', 'HLSLPROGRAM', ...lines, 'ENDHLSL', '}'] : lines;
        const tokens = highlightedText(language, source, '\r\n');
        const argumentsToCheck = new Set([...names, '_AfterBuffer', '_Nested', '_Expression']);
        assert.deepEqual(tokens.filter(token => token.type === 'variable' && (token.modifiers & 1)
            && argumentsToCheck.has(token.text)).map(token => token.text), [...names, '_AfterBuffer'], language);
        const color = tokens.find(token => token.text === '_Color');
        assert.ok(tokens.some(token => token.line === color.line && token.text === 'float4' && token.type === 'type'), language);
    }
});

test('实例 ID 宏与结构体属性使用相同的高亮类别', () => {
    const lines = [
        '#define UNITY_VERTEX_INPUT_INSTANCE_ID uint instanceID;',
        'struct Attributes {',
        '    float4 position;',
        '    UNITY_VERTEX_INPUT_INSTANCE_ID',
        '};',
    ];
    for (const language of ['hlsl', 'cg', 'shaderlab']) {
        const source = language === 'shaderlab' ? ['Shader "x" {', 'HLSLPROGRAM', ...lines, 'ENDHLSL', '}'] : lines;
        const tokens = highlightedText(language, source);
        assert.deepEqual(tokens.filter(token => token.text === 'UNITY_VERTEX_INPUT_INSTANCE_ID' || token.text === 'position')
            .map(({ text, type }) => [text, type]), [
            ['UNITY_VERTEX_INPUT_INSTANCE_ID', 'macro'], ['position', 'property'], ['UNITY_VERTEX_INPUT_INSTANCE_ID', 'property'],
        ], language);
    }
});

test('Unity 立体渲染输出宏使用结构体属性高亮', () => {
    const lines = [
        'struct v2f',
        '{',
        '    float4 pos : SV_POSITION;',
        '    float4 vertex : TEXCOORD0;',
        '    UNITY_VERTEX_OUTPUT_STEREO',
        '};',
    ];
    for (const [language, source] of [
        ['hlsl', lines],
        ['cg', lines],
        ['shaderlab', ['Shader "x" {', 'HLSLPROGRAM', ...lines, 'ENDHLSL', '}']],
        ['shaderlab', ['Shader "x" {', 'CGPROGRAM', ...lines, 'ENDCG', '}']],
    ]) {
        const tokens = highlightedText(language, source);
        assert.deepEqual(tokens.filter(token => token.text === 'UNITY_VERTEX_OUTPUT_STEREO')
            .map(token => token.type), ['property'], source[1]);
    }
});

test('实例化缓冲区起止宏的名称使用 property 高亮', () => {
    const lines = [
        'UNITY_INSTANCING_BUFFER_START(Passenger)',
        'UNITY_INSTANCING_BUFFER_END(/* name */ Passenger)',
        'void F() { Use(Passenger); }',
    ];
    for (const language of ['hlsl', 'cg', 'shaderlab']) {
        const source = language === 'shaderlab' ? ['Shader "x" {', 'HLSLPROGRAM', ...lines, 'ENDHLSL', '}'] : lines;
        const offset = language === 'shaderlab' ? 2 : 0;
        const tokens = highlightedText(language, source, '\r\n');
        assert.deepEqual(tokens.filter(token => token.text === 'Passenger').map(({ line, type, modifiers }) => [line, type, modifiers]), [
            [offset, 'property', 0], [offset + 1, 'property', 0],
        ], language);
    }
});

test('实例化属性访问宏的第一个参数使用 property 高亮', () => {
    const lines = [
        'float F() {',
        '    float frame = UNITY_ACCESS_INSTANCED_PROP(Passenger, _StartFrame);',
        '    return UNITY_ACCESS_INSTANCED_PROP(/* buffer */',
        '        Fleet, Passenger) + Use(Passenger);',
        '}',
    ];
    for (const language of ['hlsl', 'cg', 'shaderlab']) {
        const source = language === 'shaderlab' ? ['Shader "x" {', 'HLSLPROGRAM', ...lines, 'ENDHLSL', '}'] : lines;
        const offset = language === 'shaderlab' ? 2 : 0;
        const tokens = highlightedText(language, source, '\r\n');
        assert.deepEqual(tokens.filter(token => token.type === 'property').map(({ line, text }) => [line - offset, text]), [
            [1, 'Passenger'], [3, 'Fleet'],
        ], language);
    }
});

test('声明中的未知类型按结构体着色，已声明的变量引用遵循作用域', () => {
    const lines = [
        'ExternalResult Evaluate(ExternalInput input) {',
        '    Light mainLight = GetMainLight();',
        '    float3 lightDirection = normalize(mainLight.direction);',
        '    { Light temporary = mainLight; Use(temporary); }',
        '    Use(temporary);',
        '    return Build(input, lightDirection);',
        '}',
        'void Other() { Use(mainLight); }',
    ];
    for (const language of ['hlsl', 'cg', 'shaderlab']) {
        const prefix = language === 'shaderlab' ? ['Shader "x" {', 'HLSLPROGRAM'] : [];
        const source = prefix.length ? [...prefix, ...lines, 'ENDHLSL', '}'] : lines;
        const names = new Set(['ExternalResult', 'ExternalInput', 'Light', 'float3', 'mainLight', 'direction',
            'temporary', 'input', 'lightDirection']);
        const actual = highlightedText(language, source, '\r\n').filter(token => names.has(token.text))
            .map(({ line, text, type, modifiers }) => [line - prefix.length, text, type, modifiers]);
        assert.deepEqual(actual, [
            [0, 'ExternalResult', 'struct', 0], [0, 'ExternalInput', 'struct', 0], [0, 'input', 'parameter', 1],
            [1, 'Light', 'struct', 0], [1, 'mainLight', 'variable', 1],
            [2, 'float3', 'type', 2], [2, 'lightDirection', 'variable', 1],
            [2, 'mainLight', 'variable', 0], [2, 'direction', 'property', 0],
            [3, 'Light', 'struct', 0], [3, 'temporary', 'variable', 1],
            [3, 'mainLight', 'variable', 0], [3, 'temporary', 'variable', 0],
            [5, 'input', 'parameter', 0], [5, 'lightDirection', 'variable', 0],
        ], language);
    }
});


test('条件编译行使用默认文本色，分支内保留类型和关键字标记', () => {
    const lines = [
        '#define FEATURE 1',
        '#ifdef FEATURE',
        '#ifndef OTHER',
        'float3 F(float weight, half3 color) { if (weight) return color; }',
        '#elif defined(FEATURE) || \\',
        '    FEATURE > 0',
        '#else',
        '#endif',
        '#endif',
        '#if FEATURE',
        '#endif',
    ];
    for (const language of ['hlsl', 'cg', 'shaderlab']) {
        const prefix = language === 'shaderlab' ? ['Shader "x" {', 'HLSLPROGRAM'] : [];
        const source = prefix.length ? [...prefix, ...lines, 'ENDHLSL', '}'] : lines;
        const tokens = highlightedText(language, source, '\r\n').filter(token => token.line >= prefix.length
            && token.line < prefix.length + lines.length);
        assert.deepEqual([...new Set(tokens.map(token => token.line - prefix.length))], [0, 3], language);
        assert.deepEqual(tokens.filter(token => token.line - prefix.length === 3 && ['type', 'keyword'].includes(token.type))
            .map(({ text, type, modifiers }) => [text, type, modifiers]), [
            ['float3', 'type', 2], ['float', 'type', 2], ['half3', 'type', 2],
            ['if', 'keyword', 4], ['return', 'keyword', 4],
        ], language);
    }
});

test('函数、成员方法、控制流和存储修饰符使用不同的标记', () => {
    const lines = [
        'Texture2D tex;',
        'float4 Shade(float2 uv : TEXCOORD0) {',
        '    const bool enabled = true;',
        '    if (enabled) clip(1);',
        '    return tex.Load(int3(uv, 0)) + External();',
        '}',
    ];
    const names = new Set(['Shade', 'TEXCOORD0', 'const', 'true', 'if', 'clip', 'return', 'Load', '+', 'External']);
    const tokens = highlightedText('hlsl', lines).filter(token => names.has(token.text));
    assert.deepEqual(tokens.map(({ text, type, modifiers }) => [text, type, modifiers]), [
        ['Shade', 'function', 1], ['TEXCOORD0', 'shaderSemantic', 2],
        ['const', 'keyword', 8], ['true', 'keyword', 16],
        ['if', 'keyword', 4], ['clip', 'function', 2],
        ['return', 'keyword', 4], ['Load', 'method', 0], ['+', 'operator', 0], ['External', 'function', 0],
    ]);
});
