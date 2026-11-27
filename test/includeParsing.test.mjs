// #include 解析测试
//
// 修复前只用「行前缀是否含 //」判断注释，
// 块注释里的 #include 会被误识别，产生假的文档链接与跳转目标。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const require = createRequire(import.meta.url);
const { TextDocument } = require('vscode-languageserver-textdocument');
const { parseIncludes, pathToFileUri } = require('../dist/server/shared.SymbolCache.js');

/** 无工作区的上下文，只测解析逻辑 */
const makeContext = (workspaceFolders = []) => ({
    workspaceFolders,
    getDocument: () => null,
    getDocumentSymbols: () => [],
});

/** 解析一段文本中的 include */
const parse = (text, context = makeContext()) =>
    parseIncludes(context, TextDocument.create('file:///inc.shader', 'shaderlab', 1, text));

/** 取出 include 路径列表 */
const paths = (text, context) => parse(text, context).map(i => i.includePath);

// ===== 正常场景 =====

test('识别常规 include', () => {
    assert.deepEqual(paths('#include "a.hlsl"\n'), ['a.hlsl']);
});

test('识别多个 include', () => {
    assert.deepEqual(paths('#include "a.hlsl"\n#include "b.hlsl"\n'), ['a.hlsl', 'b.hlsl']);
});

test('识别带目录的 include 路径', () => {
    assert.deepEqual(paths('#include "sub/common.hlsl"\n'), ['sub/common.hlsl']);
});

test('识别缩进书写的 include', () => {
    assert.deepEqual(paths('    #include "a.hlsl"\n'), ['a.hlsl']);
});

// ===== 注释与字符串：不应识别 =====

test('行注释内的 include 不识别', () => {
    assert.deepEqual(paths('// #include "a.hlsl"\n'), []);
});

test('行尾注释内的 include 不识别', () => {
    assert.deepEqual(paths('float x; // #include "a.hlsl"\n'), []);
});

test('单行块注释内的 include 不识别', () => {
    assert.deepEqual(paths('/* #include "a.hlsl" */\n'), []);
});

test('多行块注释内的 include 不识别', () => {
    assert.deepEqual(paths('/*\n#include "a.hlsl"\n*/\n'), []);
});

test('块注释与正常 include 混用时只识别正常的', () => {
    const text = '/* x */\n#include "real.hlsl"\n/* #include "fake.hlsl" */\n';
    assert.deepEqual(paths(text), ['real.hlsl']);
});

test('字符串内的 include 不识别', () => {
    assert.deepEqual(paths('const char* s = "#include \\"a.hlsl\\"";\n'), []);
});

// ===== 格式边界 =====

test('无引号形式不解析', () => {
    assert.deepEqual(paths('#include <a.hlsl>\n'), []);
});

test('空引号不产生条目', () => {
    assert.deepEqual(paths('#include ""\n'), []);
});

// ===== 位置区间 =====

test('range 精确覆盖路径且不含引号', () => {
    const text = 'Shader "x"\n{\n    HLSLPROGRAM\n    #include "sub/common.hlsl"\n    ENDHLSL\n}\n';
    const result = parse(text);
    assert.equal(result.length, 1);

    const document = TextDocument.create('file:///inc.shader', 'shaderlab', 1, text);
    assert.equal(document.getText(result[0].range), 'sub/common.hlsl');
});

test('range 行号与源码一致', () => {
    const text = 'Shader "x"\n{\n    HLSLPROGRAM\n    #include "a.hlsl"\n    ENDHLSL\n}\n';
    const result = parse(text);
    assert.equal(result[0].range.start.line, 3);
});

// ===== 与真实文件结合 =====

test('块注释内的 include 不产生可解析路径', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inc-test-'));
    try {
        fs.writeFileSync(path.join(dir, 'real.hlsl'), 'float4 f() { return 0; }\n');
        fs.writeFileSync(path.join(dir, 'fake.hlsl'), 'float4 g() { return 1; }\n');

        const mainPath = path.join(dir, 'main.shader');
        const mainText = '/* #include "fake.hlsl" */\n#include "real.hlsl"\nShader "x" { }\n';
        fs.writeFileSync(mainPath, mainText);

        const context = makeContext([{ uri: pathToFileUri(dir), name: 'tmp' }]);
        const result = parse(mainText, context);

        assert.ok(!result.some(i => i.includePath === 'fake.hlsl'),
            `块注释内的 include 不应出现，实际: ${result.map(i => i.includePath).join(',')}`);
        assert.ok(result.some(i => i.includePath === 'real.hlsl' && i.resolvedPath),
            '真实 include 应被解析到磁盘路径');
    }
    finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
