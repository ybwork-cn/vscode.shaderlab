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
const { parseIncludes, pathToFileUri, fileUriToPath, buildDocumentLinks, initSymbolCache } =
    require('../dist/server/shared.SymbolCache.js');
const { provideHover, provideDefinition } = require('../dist/server/shared.Providers.js');
const { buildDocumentSymbols } = require('../dist/server/shaderlab.DocumentSymbolProvider.js');
const { buildHlslDocumentSymbols } = require('../dist/server/hlsl.DocumentSymbolProvider.js');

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

test('CRLF 文档能够解析 include 并准确定位路径', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inc-crlf-'));
    try {
        const target = path.join(dir, 'common.hlsl');
        fs.writeFileSync(target, 'float value;\n');
        const text = ['// first', '// second', '// third', '#include "common.hlsl"', ''].join('\r\n');
        const doc = TextDocument.create(pathToFileUri(path.join(dir, 'main.hlsl')), 'hlsl', 1, text);
        const [include] = parseIncludes(makeContext(), doc);
        assert.equal(include.resolvedPath, target);
        assert.deepEqual(include.range.start, { line: 3, character: 10 });
        assert.equal(doc.getText(include.range), 'common.hlsl');
    }
    finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('循环 include 中可找到已声明的符号，缺失符号只查询每个文档一次', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inc-cycle-'));
    const token = { isCancellationRequested: false };
    try {
        const docs = new Map();
        const add = (name, text) => {
            const file = path.join(dir, name);
            fs.writeFileSync(file, text);
            const uri = pathToFileUri(file);
            const doc = TextDocument.create(uri, 'hlsl', 1, text);
            docs.set(uri, doc);
            return doc;
        };
        const root = add('entry.hlsl', '#include "common.hlsl"\nfloat F() { return UnknownName; }\n');
        add('common.hlsl', '#include "entry.hlsl"\nfloat KnownValue;\n');
        const reads = new Map();
        const context = {
            workspaceFolders: [],
            getDocument: uri => {
                reads.set(uri, (reads.get(uri) ?? 0) + 1);
                return docs.get(uri) ?? null;
            },
            getDocumentSymbols: doc => buildHlslDocumentSymbols(doc, token),
        };
        const cache = initSymbolCache(context).getCachedDocument(root);
        const match = cache.findSymbolRecursion(context, 'KnownValue', token);
        assert.equal(match?.symbol.name, 'KnownValue');
        reads.clear();
        assert.equal(provideHover(context, root, { line: 1, character: 21 }, token), null);
        assert.ok(reads.size > 0);
        assert.ok([...reads.values()].every(count => count === 1));
        assert.equal(cache.queryExportedSymbolRecursion(context, symbol => symbol.name === 'UnknownName', token), null);
    }
    finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('定义跳转只沿当前 Pass 和外层共享代码段的 include 查找', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inc-pass-'));
    const token = { isCancellationRequested: false };
    try {
        const docs = new Map();
        const addHeader = (name, text) => {
            const file = path.join(dir, name);
            fs.writeFileSync(file, text);
            const uri = pathToFileUri(file);
            docs.set(uri, TextDocument.create(uri, 'hlsl', 1, text));
            return uri;
        };
        const privateUri = addHeader('private.hlsl', 'float PrivateValue;\n');
        addHeader('shared.hlsl', '#include "nested.hlsl"\n');
        const nestedUri = addHeader('nested.hlsl', 'float SharedValue;\n');
        const lines = [
            'Shader "x" {', 'HLSLINCLUDE', '#include "shared.hlsl"', 'ENDHLSL', 'SubShader {',
            'Pass {', 'HLSLPROGRAM', '#include "private.hlsl"',
            'float First() { return PrivateValue; }', 'ENDHLSL', '}',
            'Pass {', 'HLSLPROGRAM', 'float Second() { return PrivateValue + SharedValue; }',
            'ENDHLSL', '}', '}', '}',
        ];
        const doc = TextDocument.create(pathToFileUri(path.join(dir, 'main.shader')), 'shaderlab', 1, lines.join('\n'));
        const context = {
            workspaceFolders: [],
            getDocument: uri => docs.get(uri) ?? null,
            getDocumentSymbols: d => d.languageId === 'shaderlab'
                ? buildDocumentSymbols(d, token)
                : buildHlslDocumentSymbols(d, token),
        };
        initSymbolCache(context);
        const targets = (line, word) => provideDefinition(context, doc, {
            line, character: lines[line].indexOf(word),
        }, token).map(result => result.uri);
        assert.deepEqual(targets(8, 'PrivateValue'), [privateUri]);
        assert.deepEqual(targets(13, 'PrivateValue'), []);
        assert.deepEqual(targets(13, 'SharedValue'), [nestedUri]);
    }
    finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('含空格、百分号和井号的 include 支持链接及定义跳转', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shader uri-'));
    try {
        const filename = 'common %data#v.hlsl';
        const target = path.join(dir, filename);
        const header = 'float IncludedValue;\n';
        fs.writeFileSync(target, header);
        const text = `#include "${filename}"\nfloat F() { return IncludedValue; }\n`;
        const doc = TextDocument.create(pathToFileUri(path.join(dir, 'main.hlsl')), 'hlsl', 1, text);
        const token = { isCancellationRequested: false };
        const context = {
            workspaceFolders: [],
            getDocument(uri) {
                const filePath = fileUriToPath(uri);
                if (filePath !== target)
                    return null;
                return TextDocument.create(uri, 'hlsl', 1, fs.readFileSync(filePath, 'utf8'));
            },
            getDocumentSymbols: document => buildHlslDocumentSymbols(document, token),
        };
        const [link] = buildDocumentLinks(context, doc);
        assert.match(link.target, /common%20%25data%23v\.hlsl$/);
        assert.equal(fileUriToPath(link.target), target);
        assert.equal(doc.getText(link.range), filename);
        initSymbolCache(context);
        const position = doc.positionAt(text.indexOf('IncludedValue'));
        assert.deepEqual(provideDefinition(context, doc, position, token).map(result => result.uri), [link.target]);
    }
    finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
