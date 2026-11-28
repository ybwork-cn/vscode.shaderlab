// LSP 服务器集成测试：通过真实 stdio 协议驱动 dist/server/server.js
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');
const serverPath = path.join(projectRoot, 'dist', 'server', 'server.js');

let child;
let buffer = Buffer.alloc(0);
const pending = new Map();
let nextId = 1;
/** 保存 initialize 的返回，供能力注册测试使用 */
let initializeResult = null;

const send = (msg) => {
    const body = JSON.stringify({ jsonrpc: '2.0', ...msg });
    child.stdin.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
};

const request = (method, params) => new Promise((resolve) => {
    const id = nextId++;
    // 超时定时器在响应到达时清除，避免测试结束后仍有挂起的计时器
    const timer = setTimeout(() => {
        if (pending.has(id)) {
            pending.delete(id);
            resolve({ error: 'timeout' });
        }
    }, 15000);
    timer.unref?.();

    pending.set(id, (msg) => {
        clearTimeout(timer);
        resolve(msg);
    });
    send({ id, method, params });
});

const notify = (method, params) => send({ method, params });
const uriOf = (relative) => 'file:///' + path.join(projectRoot, relative).replace(/\\/g, '/');

before(async () => {
    assert.ok(fs.existsSync(serverPath), `服务器入口不存在: ${serverPath}（请先执行 npm run compile）`);

    child = spawn(process.execPath, [serverPath, '--stdio'], {
        cwd: projectRoot,
        stdio: ['pipe', 'pipe', 'pipe'],
    });

    child.stdout.on('data', (chunk) => {
        buffer = Buffer.concat([buffer, chunk]);
        while (true) {
            const headerEnd = buffer.indexOf('\r\n\r\n');
            if (headerEnd < 0) break;
            const header = buffer.subarray(0, headerEnd).toString();
            const match = /Content-Length:\s*(\d+)/i.exec(header);
            if (!match) break;
            const length = parseInt(match[1], 10);
            const bodyStart = headerEnd + 4;
            if (buffer.length < bodyStart + length) break;
            const body = buffer.subarray(bodyStart, bodyStart + length).toString();
            buffer = buffer.subarray(bodyStart + length);

            let msg;
            try { msg = JSON.parse(body); } catch { continue; }
            if (msg.id !== undefined && pending.has(msg.id)) {
                pending.get(msg.id)(msg);
                pending.delete(msg.id);
            }
        }
    });

    initializeResult = await request('initialize', {
        processId: process.pid,
        rootUri: uriOf('.'),
        workspaceFolders: [{ uri: uriOf('.'), name: 'test' }],
        capabilities: {},
    });
    notify('initialized', {});
});

after(() => {
    if (!child)
        return;
    // 先关 stdin，让服务器自然退出；超时再强制结束
    try { child.stdin.end(); } catch { /* ignore */ }
    child.kill();
});

test('服务器注册了预期的全部能力', () => {
    const caps = initializeResult?.result?.capabilities;
    assert.ok(caps, 'initialize 应返回 capabilities');

    assert.equal(caps.documentFormattingProvider, true);
    assert.equal(caps.documentSymbolProvider, true);
    assert.ok(caps.semanticTokensProvider, '应有语义标记能力');
    assert.equal(caps.hoverProvider, true);
    assert.equal(caps.definitionProvider, true);
    assert.ok(caps.completionProvider, '应有补全能力');
    assert.ok(caps.documentLinkProvider, '应有文档链接能力');
    assert.equal(caps.workspaceSymbolProvider, true);
});

test('ShaderLab 文档：格式化可用', async () => {
    const src = `Shader "T"
{
  Properties
  {
    _MainTex("a", 2D) = "white"{ }
  }
}
`;
    const uri = uriOf('test/test-include/lsp-t1.shader');
    notify('textDocument/didOpen', {
        textDocument: { uri, languageId: 'shaderlab', version: 1, text: src },
    });
    await new Promise(r => setTimeout(r, 200));

    const result = await request('textDocument/formatting', {
        textDocument: { uri },
        options: { tabSize: 4, insertSpaces: true },
    });
    assert.ok(result.result, '格式化应返回结果');
    assert.ok(result.result[0].newText.includes('= "white" {}'), result.result[0].newText);
});

test('ShaderLab 文档：文档结构包含代码段与语言归属', async () => {
    const src = `Shader "T"
{
    SubShader
    {
        Pass
        {
            HLSLPROGRAM
            void F() {}
            ENDHLSL
        }
    }
}
`;
    const uri = uriOf('test/test-include/lsp-t2.shader');
    notify('textDocument/didOpen', {
        textDocument: { uri, languageId: 'shaderlab', version: 1, text: src },
    });
    await new Promise(r => setTimeout(r, 200));

    const result = await request('textDocument/documentSymbol', { textDocument: { uri } });
    const flatten = (list, out = []) => {
        for (const s of list ?? []) { out.push(s); flatten(s.children, out); }
        return out;
    };
    const all = flatten(result.result);
    assert.ok(all.some(s => s.name === 'Shader'), '应解析出 Shader');
    assert.ok(all.some(s => s.name === 'HLSLPROGRAM' && s.detail === 'hlsl'), '代码段应归属 hlsl');
});

test('HLSL 文档：文档结构可用', async () => {
    const src = 'struct A\n{\n    float4 v;\n};\nvoid F()\n{\n}\n';
    const uri = uriOf('test/test-include/lsp-t1.hlsl');
    notify('textDocument/didOpen', {
        textDocument: { uri, languageId: 'hlsl', version: 1, text: src },
    });
    await new Promise(r => setTimeout(r, 200));

    const result = await request('textDocument/documentSymbol', { textDocument: { uri } });
    const names = (result.result ?? []).map(s => s.name);
    assert.ok(names.includes('A'), `应解析出结构体 A，实际: ${names.join(',')}`);
    assert.ok(names.includes('F'), `应解析出函数 F，实际: ${names.join(',')}`);
});

test('cg 语言文档：符号解析按 hlsl 处理（语言识别修复验证）', async () => {
    const src = 'struct A\n{\n    float4 v;\n};\nvoid F()\n{\n}\n';
    const uri = uriOf('test/test-include/lsp-t1.cg');
    notify('textDocument/didOpen', {
        textDocument: { uri, languageId: 'cg', version: 1, text: src },
    });
    await new Promise(r => setTimeout(r, 200));

    const result = await request('textDocument/documentSymbol', { textDocument: { uri } });
    const names = (result.result ?? []).map(s => s.name);
    assert.ok(names.includes('A'), `cg 文档应能解析符号，实际: ${names.join(',')}`);
    assert.ok(names.includes('F'), `cg 文档应能解析函数，实际: ${names.join(',')}`);
});

test('语义标记接口可用', async () => {
    const src = 'Shader "T"\n{\n    void F()\n    {\n        return;\n    }\n}\n';
    const uri = uriOf('test/test-include/lsp-t3.shader');
    notify('textDocument/didOpen', {
        textDocument: { uri, languageId: 'shaderlab', version: 1, text: src },
    });
    await new Promise(r => setTimeout(r, 200));

    const result = await request('textDocument/semanticTokens/full', { textDocument: { uri } });
    assert.ok(Array.isArray(result.result?.data), '语义标记应返回 data 数组');
});

test('文档链接：#include 可解析', async () => {
    const samplePath = path.join(projectRoot, 'test', 'test-include', 'sample.shader');
    const src = fs.readFileSync(samplePath, 'utf8');
    const uri = uriOf('test/test-include/sample.shader');
    notify('textDocument/didOpen', {
        textDocument: { uri, languageId: 'shaderlab', version: 1, text: src },
    });
    await new Promise(r => setTimeout(r, 200));

    const result = await request('textDocument/documentLink', { textDocument: { uri } });
    assert.ok((result.result ?? []).length >= 1, '应至少解析出一个 include 链接');
});
