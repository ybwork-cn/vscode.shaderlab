// 补全分发测试
//
// 修复前 shaderlab 文档只走成员访问补全（provideCompletion），
// 代码段内输入 `flo` 得不到任何类型/关键字补全，而 .hlsl 文件有 273 项。
// 修复后：成员补全优先，返回 null 时（光标在代码段内）回退到 HLSL 补全。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { TextDocument } = require('vscode-languageserver-textdocument');
const { buildDocumentSymbols } = require('../dist/server/shaderlab.DocumentSymbolProvider.js');
const { buildHlslDocumentSymbols } = require('../dist/server/hlsl.DocumentSymbolProvider.js');
const { provideCompletion } = require('../dist/server/shared.Providers.js');
const { provideHlslCompletion } = require('../dist/server/hlsl.CompletionItemProvider.js');
const { initSymbolCache } = require('../dist/server/shared.SymbolCache.js');

const noToken = { isCancellationRequested: false };

const documents = new Map();
const context = {
    workspaceFolders: [],
    getDocument: (uri) => documents.get(uri) ?? null,
    getDocumentSymbols: document => document.languageId === 'shaderlab'
        ? buildDocumentSymbols(document, noToken)
        : buildHlslDocumentSymbols(document, noToken),
};
initSymbolCache(context);

let documentSeq = 0;

/** 打开文档（每次独立 URI，避免缓存按 URI 命中旧内容） */
const open = (text, languageId = 'shaderlab') => {
    const extension = languageId === 'shaderlab' ? 'shader' : 'hlsl';
    const uri = `file:///completion-${++documentSeq}.${extension}`;
    const document = TextDocument.create(uri, languageId, 1, text);
    documents.set(uri, document);
    return document;
};

/**
 * 复刻 server.ts 的补全分发逻辑
 * @returns { source, items } —— source 表示由哪条路径处理
 */
const complete = (document, position, triggerCharacter) => {
    if (document.languageId === 'shaderlab') {
        const shaderlabItems = provideCompletion(document, position);
        if (shaderlabItems !== null)
            return { source: 'shaderlab', items: shaderlabItems };
    }
    return {
        source: 'hlsl',
        items: provideHlslCompletion(context, document, position, noToken, triggerCharacter),
    };
};

/** 在包含 fragment 的行上，将光标放到 word 之后 */
const completeAfter = (text, lineFragment, word, languageId) => {
    const document = open(text, languageId);
    const lines = text.split('\n');
    const line = lines.findIndex(l => l.includes(lineFragment));
    const character = lines[line].indexOf(word) + word.length;
    return complete(document, { line, character }, undefined);
};

// ===== 代码段内提供 HLSL 补全 =====

test('HLSLPROGRAM 代码段内提供类型补全', () => {
    const text = `Shader "x"
{
    SubShader
    {
        Pass
        {
            HLSLPROGRAM
            flo
            ENDHLSL
        }
    }
}
`;
    const result = completeAfter(text, 'flo', 'flo');
    assert.equal(result.source, 'hlsl', '代码段内应走 HLSL 补全');
    assert.ok(result.items.length > 0, '应有补全项');
});

test('代码段内的补全包含基础类型', () => {
    const text = `Shader "x"
{
    SubShader
    {
        Pass
        {
            HLSLPROGRAM
            flo
            ENDHLSL
        }
    }
}
`;
    const result = completeAfter(text, 'flo', 'flo');
    assert.ok(result.items.some(i => i.label === 'float'),
        `应包含 float，实际前几项: ${result.items.slice(0, 5).map(i => i.label).join(',')}`);
});

test('CGPROGRAM 代码段内同样有补全', () => {
    const text = `Shader "x"
{
    SubShader
    {
        Pass
        {
            CGPROGRAM
            flo
            ENDCG
        }
    }
}
`;
    const result = completeAfter(text, 'flo', 'flo');
    assert.equal(result.source, 'hlsl');
    assert.ok(result.items.length > 0);
});

test('HLSLINCLUDE 代码段内同样有补全', () => {
    const text = `Shader "x"
{
    HLSLINCLUDE
    flo
    ENDHLSL
    SubShader { }
}
`;
    const result = completeAfter(text, 'flo', 'flo');
    assert.equal(result.source, 'hlsl');
    assert.ok(result.items.length > 0);
});

// ===== 控制段不提供 HLSL 补全 =====

test('Properties 块内不提供 HLSL 补全', () => {
    const text = `Shader "x"
{
    Properties
    {
        flo
    }
}
`;
    const result = completeAfter(text, 'flo', 'flo');
    assert.equal(result.source, 'shaderlab', '控制段应走 shaderlab 路径');
    assert.equal(result.items.length, 0, '控制段不应有 HLSL 补全项');
});

test('Tags 块内不提供 HLSL 补全', () => {
    const text = `Shader "x"
{
    SubShader
    {
        Tags { "RenderType" = flo }
    }
}
`;
    const result = completeAfter(text, 'flo', 'flo');
    assert.equal(result.items.length, 0);
});

// ===== 成员访问补全仍优先 =====

test('成员访问补全不被 HLSL 补全覆盖', () => {
    const text = `Shader "x"
{
    SubShader
    {
        Pass
        {
            HLSLPROGRAM
            struct v2f
            {
                float4 pos : SV_POSITION;
                float2 uv : TEXCOORD0;
            };
            float4 frag()
            {
                v2f o;
                return o.
            }
            ENDHLSL
        }
    }
}
`;
    const document = open(text);
    const lines = text.split('\n');
    const line = lines.findIndex(l => l.trim().endsWith('return o.'));
    const character = lines[line].indexOf('o.') + 2;

    const result = complete(document, { line, character }, '.');
    assert.equal(result.source, 'shaderlab', '成员访问应走 shaderlab 路径');
    const labels = result.items.map(i => i.label);
    assert.ok(labels.includes('pos'), `应含 pos，实际: ${labels.join(',')}`);
    assert.ok(labels.includes('uv'), `应含 uv，实际: ${labels.join(',')}`);
});

// ===== hlsl 文件不受影响 =====

test('hlsl 文件补全正常', () => {
    const text = 'flo\nvoid F() { }\n';
    const result = completeAfter(text, 'flo', 'flo', 'hlsl');
    assert.ok(result.items.length > 0);
    assert.ok(result.items.some(i => i.label === 'float'));
});

// ===== 注释内不补全 =====

test('行注释内不提供补全', () => {
    const text = `Shader "x"
{
    HLSLPROGRAM
    // flo
    ENDHLSL
}
`;
    const document = open(text);
    const lines = text.split('\n');
    const line = lines.findIndex(l => l.includes('// flo'));
    const character = lines[line].indexOf('flo') + 3;

    const result = complete(document, { line, character }, undefined);
    assert.ok(!result.items || result.items.length === 0,
        `注释内不应补全，实际 ${result.items ? result.items.length : 0} 项`);
});

test('嵌入 HLSL 在结构体字段未命中时回退到向量分量补全', () => {
    const text = ['Shader "x"', '{', 'HLSLPROGRAM', 'float4 value;', 'float F() {',
        '    return value.', '}', 'ENDHLSL', '}'].join('\n');
    const result = completeAfter(text, 'return value.', 'value.');
    assert.equal(result.source, 'hlsl');
    assert.deepEqual(result.items.slice(0, 4).map(item => item.label), ['x', 'y', 'z', 'w']);
});

test('未输入 ENDHLSL 时，代码段末尾仍提供 HLSL 补全', () => {
    const result = completeAfter('Shader "x" {\nHLSLPROGRAM\nflo', 'flo', 'flo');
    assert.equal(result.source, 'hlsl');
    assert.ok(result.items.some(item => item.label === 'float'));
});

test('向量补全使用当前可见声明，保留参数及块作用域', () => {
    const text = [
        'float2 v;',
        'void First() { float4 v; }',
        'float F(float3 p) : SV_Target {',
        '    { float4 p; }',
        '    v.',
        '    p.',
        '}',
    ].join('\n');
    const components = name => completeAfter(text, `    ${name}.`, `${name}.`, 'hlsl').items
        .map(item => item.label).filter(label => 'xyzw'.includes(label) && label.length === 1);
    assert.deepEqual(components('v'), ['x', 'y']);
    assert.deepEqual(components('p'), ['x', 'y', 'z']);
});

test('两种语言都在行注释和块注释中抑制补全，离开注释后恢复', () => {
    const body = ['float4 v;', '// v.', '/* block', '    flo', '*/ flo'];
    for (const language of ['hlsl', 'shaderlab']) {
        const text = (language === 'hlsl' ? body : ['Shader "x" {', 'HLSLPROGRAM', ...body, 'ENDHLSL', '}'])
            .join('\n');
        for (const [line, word] of [['// v.', 'v.'], ['    flo', 'flo']]) {
            const { items } = completeAfter(text, line, word, language);
            assert.equal(items?.length ?? 0, 0);
        }
        const { items } = completeAfter(text, '*/ flo', 'flo', language);
        assert.ok(items.some(item => item.label === 'float'));
    }
});

test('向量补全在 for 循环体内采用初始化声明，循环结束后恢复外层类型', () => {
    const text = ['float2 v;', 'void F() {', 'for (float4 v = 0; v.x < 1; v.x++) {',
        '    v. /* inside */', '}', 'v. /* outside */', '}'].join('\n');
    for (const [line, expected] of [['inside', true], ['outside', false]]) {
        const { items } = completeAfter(text, line, 'v.', 'hlsl');
        assert.equal(items.some(item => item.label === 'w'), expected);
    }
});

test('带初始化表达式的多变量声明可遮蔽外层向量', () => {
    const text = ['float2 v;', 'void F() {', 'float a = max(1, 2), b = 3, v = 4;', 'v.', '}'].join('\n');
    assert.equal(completeAfter(text, 'v.', 'v.', 'hlsl').items, null);
});

test('嵌入语言段只读取当前段和同语言共享段的变量', () => {
    const text = [
        'Shader "x" {', 'HLSLINCLUDE', 'float2 v;', 'ENDHLSL',
        'CGINCLUDE', 'float4 v;', 'ENDCG', 'HLSLPROGRAM',
        'void F() {', '    v. /* HLSL */', '}', 'ENDHLSL', 'CGPROGRAM',
        'void G() {', '    v. /* CG */', '}', 'ENDCG', '}',
    ].join('\r\n');
    for (const [line, expected] of [['/* HLSL */', ['x', 'y']], ['/* CG */', ['x', 'y', 'z', 'w']]]) {
        const { items } = completeAfter(text, line, 'v.', 'shaderlab');
        assert.deepEqual(items.map(item => item.label).filter(label => /^[xyzw]$/.test(label)), expected);
    }
});

test('无花括号的 for 循环变量在单条语句内可见', () => {
    const text = ['float2 v;', 'void F() {', 'for (float4 v = 0; v.x < 1; v.x++)',
        '    if (v.x) Foo(v. /* inside */); else Foo(v.xy);',
        '    v. /* outside */', '}'].join('\n');
    for (const [line, expected] of [['inside', true], ['outside', false]]) {
        const { items } = completeAfter(text, line, 'v.', 'hlsl');
        assert.equal(items.some(item => item.label === 'w'), expected);
    }
});

test('数组声明项后的标量遮蔽外层向量', () => {
    for (const declaration of ['float a[2] = {1, 2}, v = 3;', 'float a[2][2], v = 3;']) {
        const text = ['float2 v;', 'void F() {', declaration, 'v.', '}'].join('\n');
        assert.equal(completeAfter(text, 'v.', 'v.', 'hlsl').items, null);
    }
});

test('数组补全只在下标消耗所有维度后提供向量分量', () => {
    const body = [
        'float4 colors[2];', 'float4 grid[ROWS][2];', 'int indices[2];', 'void F() {',
        '    colors. // array', '    colors[indices[0]]. // element',
        '    grid[0]. // row', '    grid[0][1].x // cell', '}',
    ];
    for (const language of ['hlsl', 'shaderlab']) {
        const lines = language === 'hlsl' ? body : ['Shader "x" {', 'HLSLPROGRAM', ...body, 'ENDHLSL', '}'];
        const text = lines.join('\n');
        for (const [expression, expected] of [
            ['colors.', []], ['colors[indices[0]].', ['x', 'y', 'z', 'w']],
            ['grid[0].', []], ['grid[0][1].x', ['x', 'y', 'z', 'w']],
        ]) {
            const { items } = completeAfter(text, `    ${expression} `, expression, language);
            if (expected.length === 0) {
                assert.equal(items?.length ?? 0, 0, `${language} ${expression}`);
            }
            else {
                assert.deepEqual(items?.slice(0, 4).map(item => item.label), expected, `${language} ${expression}`);
            }
        }
    }
});

test('嵌入 HLSL 为结构体数组元素补全字段', () => {
    const text = ['Shader "x" {', 'HLSLPROGRAM', 'struct Data { float strength; };',
        'Data values[2];', 'void F() {', '    values.', '    values[0].', '}', 'ENDHLSL', '}'].join('\n');
    const array = completeAfter(text, 'values.', 'values.', 'shaderlab');
    assert.equal(array.items?.length ?? 0, 0);
    const element = completeAfter(text, 'values[0].', 'values[0].', 'shaderlab');
    assert.deepEqual(element.items?.map(item => item.label), ['strength']);
});

test('Chained struct fields resolve to indexed vector elements', () => {
    const body = ['struct Data { float4 color; float3 samples[2]; };',
        'Data obj; Data values[2];', 'void F() {', 'obj.color.', 'values[0].color.',
        'values[0].samples[1].', 'values[0].samples.', '}'];
    for (const language of ['hlsl', 'shaderlab']) {
        const text = (language === 'hlsl' ? body : ['Shader "x" {', 'HLSLPROGRAM', ...body, 'ENDHLSL', '}']).join('\n');
        for (const [expression, axes] of [['obj.color.', 'xyzw'], ['values[0].color.', 'xyzw'],
            ['values[0].samples[1].', 'xyz'], ['values[0].samples.', '']]) {
            const { items } = completeAfter(text, expression, expression, language);
            const labels = (items ?? []).map(item => item.label).filter(label => /^[xyzw]$/.test(label));
            assert.deepEqual(labels, [...axes], `${language} ${expression}`);
        }
    }
});

test('Array subscripts can span lines in member completion', () => {
    const body = ['float4 colors[2];', 'void F() {', '    colors[', '        0].', '}'];
    for (const language of ['hlsl', 'shaderlab']) {
        const text = (language === 'hlsl' ? body : ['Shader "x" {', 'HLSLPROGRAM', ...body, 'ENDHLSL', '}']).join('\r\n');
        const { items } = completeAfter(text, '0].', '0].', language);
        assert.deepEqual(items?.slice(0, 4).map(item => item.label), ['x', 'y', 'z', 'w']);
    }
});
