// 符号解析性能与稳定性测试
//
// 两个回归点：
// 1. tokensInRange 曾对全文 token 做线性 filter，嵌套解析退化为 O(n²)
// 2. claimedBlocks 曾是模块级可变状态，外部调用或并发解析会互相污染
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { TextDocument } = require('vscode-languageserver-textdocument');
const { buildDocumentSymbols, parseCodeBlocksInRange } =
    require('../dist/server/shaderlab.DocumentSymbolProvider.js');
const { createParseContext } = require('../dist/server/shared.DocumentSymbolProvider.js');
const { buildHlslDocumentSymbols } = require('../dist/server/hlsl.DocumentSymbolProvider.js');
const { parseCodeBlocks } = require('../dist/server/shared.CodeBlock.js');
const { buildSemanticTokens } = require('../dist/server/shaderlab.SemanticTokensProvider.js');

const noToken = { isCancellationRequested: false };

/** 打平符号树，取出所有符号 */
const flatten = (symbols, out = []) => {
    for (const symbol of symbols ?? []) {
        out.push(symbol);
        flatten(symbol.children, out);
    }
    return out;
};

/** 生成含 n 个函数的 shaderlab 文档 */
const makeShader = (n) => {
    const functions = [];
    for (let index = 0; index < n; index++) {
        functions.push(`            float4 fn${index}(float4 v)
            {
                float4 r = v * ${index}.0;
                return r;
            }`);
    }
    return `Shader "x"
{
    SubShader
    {
        Pass
        {
            HLSLPROGRAM
${functions.join('\n')}
            ENDHLSL
        }
    }
}
`;
};

const makeDoc = (text, languageId = 'shaderlab', version = 1) =>
    TextDocument.create('file:///perf.shader', languageId, version, text);

// ===== 1. 解析结果稳定性（无跨调用状态）=====

test('重复解析同一文档结果完全一致', () => {
    const doc = makeDoc(makeShader(5));
    const first = flatten(buildDocumentSymbols(doc, noToken)).map(s => s.name);
    const second = flatten(buildDocumentSymbols(doc, noToken)).map(s => s.name);
    const third = flatten(buildDocumentSymbols(doc, noToken)).map(s => s.name);

    assert.deepEqual(second, first);
    assert.deepEqual(third, first);
    assert.ok(first.includes('HLSLPROGRAM'), first.join(','));
});

test('交错解析不同文档互不影响', () => {
    const textA = makeShader(3);
    const textB = textA.replace('HLSLPROGRAM', 'CGPROGRAM')
        .replace('ENDHLSL', 'ENDCG')
        .replace(/fn/g, 'gb');

    const docA = makeDoc(textA, 'shaderlab', 1);
    const docB = makeDoc(textB, 'shaderlab', 2);

    const a1 = flatten(buildDocumentSymbols(docA, noToken)).map(s => s.name);
    const b1 = flatten(buildDocumentSymbols(docB, noToken)).map(s => s.name);
    const a2 = flatten(buildDocumentSymbols(docA, noToken)).map(s => s.name);
    const b2 = flatten(buildDocumentSymbols(docB, noToken)).map(s => s.name);

    assert.deepEqual(a2, a1, '文档 A 两次解析应一致');
    assert.deepEqual(b2, b1, '文档 B 两次解析应一致');
    assert.notDeepEqual(a1, b1, '不同文档结果应各自独立');
    assert.ok(a1.includes('HLSLPROGRAM'));
    assert.ok(b1.includes('CGPROGRAM'));
});

test('代码段偏移相同的两个文档都能正常解析', () => {
    // 两个文档长度与布局相同，代码段起始偏移恰好相同
    const textA = makeShader(2);
    const textB = textA.replace('"x"', '"y"');

    const namesA = flatten(buildDocumentSymbols(makeDoc(textA, 'shaderlab', 1), noToken)).map(s => s.name);
    const namesB = flatten(buildDocumentSymbols(makeDoc(textB, 'shaderlab', 1), noToken)).map(s => s.name);

    assert.ok(namesA.includes('HLSLPROGRAM'), namesA.join(','));
    assert.ok(namesB.includes('HLSLPROGRAM'), namesB.join(','));
});

test('导出的 parseCodeBlocksInRange 可独立调用', () => {
    const text = makeShader(1);
    const doc = makeDoc(text);
    const context = createParseContext(doc, noToken);
    const blocks = parseCodeBlocks(doc, 'shaderlab');

    const parent = {
        name: 'root',
        detail: '',
        kind: 1,
        range: { start: { line: 0, character: 0 }, end: { line: 999, character: 0 } },
        selectionRange: { start: { line: 0, character: 0 }, end: { line: 0, character: 6 } },
        children: [],
    };

    parseCodeBlocksInRange(context, parent, blocks, new Set(), 0, text.length);
    const names = flatten(parent.children).map(s => s.name);
    assert.ok(names.includes('HLSLPROGRAM'), `外部调用应产出代码段符号，实际: ${names.join(',')}`);
    assert.ok(names.includes('fn0'), `外部调用应解析出函数，实际: ${names.join(',')}`);
});

test('多 Pass 场景各代码段归属正确', () => {
    const text = `Shader "m"
{
    SubShader
    {
        Pass
        {
            HLSLPROGRAM
            float4 one() : SV_Target { return 0; }
            ENDHLSL
        }
        Pass
        {
            HLSLPROGRAM
            float4 two() : SV_Target { return 1; }
            ENDHLSL
        }
    }
}
`;
    const tree = buildDocumentSymbols(makeDoc(text), noToken)[0];
    const subShader = tree.children.find(c => c.name === 'SubShader');
    const passes = subShader.children.filter(c => c.name === 'Pass');

    assert.equal(passes.length, 2);
    for (const [index, expected] of [['one'], ['two']].entries()) {
        const block = passes[index].children.find(c => c.name === 'HLSLPROGRAM');
        assert.ok(block, `第 ${index + 1} 个 Pass 应有代码段`);
        const functions = flatten(block.children).map(s => s.name);
        assert.ok(functions.includes(expected[0]),
            `第 ${index + 1} 个 Pass 应包含 ${expected[0]}，实际: ${functions.join(',')}`);
    }
});

// ===== 2. 性能：复杂度不随规模平方增长 =====

test('符号解析耗时随规模近似线性增长', () => {
    const measure = (n) => {
        const text = makeShader(n);
        // 预热，排除首次 JIT 影响
        buildDocumentSymbols(makeDoc(text, 'shaderlab', 999), noToken);

        const rounds = 3;
        const begin = process.hrtime.bigint();
        for (let round = 0; round < rounds; round++)
            buildDocumentSymbols(makeDoc(text, 'shaderlab', 1000 + round), noToken);
        return Number(process.hrtime.bigint() - begin) / 1e6 / rounds;
    };

    const small = measure(50);
    const large = measure(400);
    // 规模 8 倍：线性约 8x，平方约 64x。取 24x 作为分界，留足抖动余量。
    const ratio = large / small;

    assert.ok(ratio < 24,
        `规模 8 倍时耗时增长 ${ratio.toFixed(1)}x（${small.toFixed(1)}ms → ${large.toFixed(1)}ms），疑似退化为 O(n²)`);
});

test('大文档语义标记可在合理时间内完成', () => {
    const doc = makeDoc(makeShader(300));
    const begin = process.hrtime.bigint();
    const tokens = buildSemanticTokens(doc, d => buildDocumentSymbols(d, noToken));
    const elapsed = Number(process.hrtime.bigint() - begin) / 1e6;

    assert.ok(tokens.data.length > 0, '应产出语义标记');
    assert.ok(elapsed < 3000, `语义标记耗时 ${elapsed.toFixed(0)}ms，超过 3s 上限`);
});

// ===== 3. tokensInRange 边界正确性 =====

test('区间切片不漏取边界 token', () => {
    // 属性行紧贴代码段，验证相邻区间的 token 不会互相蚕食
    const text = `Shader "x"
{
    Properties
    {
        _A("a", 2D) = "white"{ }
        _B("b", 2D) = "black"{ }
    }
    SubShader
    {
        Pass
        {
            HLSLPROGRAM
            float4 frag() : SV_Target { return 0; }
            ENDHLSL
        }
    }
}
`;
    const names = flatten(buildDocumentSymbols(makeDoc(text), noToken)).map(s => s.name);
    assert.ok(names.includes('_A'), names.join(','));
    assert.ok(names.includes('_B'), names.join(','));
    assert.ok(names.includes('frag'), names.join(','));
});

test('hlsl 大文件结构体与函数都能解析', () => {
    const chunks = [];
    for (let index = 0; index < 200; index++) {
        chunks.push(`struct S${index}
{
    float4 a;
    float b;
};
float4 h${index}(float4 v)
{
    float4 r = v;
    return r;
}`);
    }
    const doc = makeDoc(chunks.join('\n'), 'hlsl');
    // hlsl 有独立入口，shaderlab 的 buildDocumentSymbols 只处理 ShaderLab
    const symbols = flatten(buildHlslDocumentSymbols(doc, noToken)).map(s => s.name);

    // 抽样检查，避免断言过于依赖具体数量
    for (const name of ['S0', 'S100', 'S199', 'h0', 'h100', 'h199'])
        assert.ok(symbols.includes(name), `应包含 ${name}`);
});
