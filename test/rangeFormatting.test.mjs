// 区间格式化（rangeFormatting）测试
//
// 修复前 provideRangeFormattingEdits 直接返回全文替换，
// 会让"格式化选区"改写整个文档、破坏撤销栈与光标/折叠状态。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { TextDocument } = require('vscode-languageserver-textdocument');
const {
    provideDocumentFormattingEdits,
    provideRangeFormattingEdits,
} = require('../dist/server/shared.FormattingEditProvider.js');

const options = { tabSize: 4, insertSpaces: true };
const noToken = { isCancellationRequested: false };

/** 建立文档 */
const makeDoc = (text, languageId = 'shaderlab') =>
    TextDocument.create('file:///range.shader', languageId, 1, text);

/** 应用单个 TextEdit */
const applyEdit = (text, edit) => {
    const doc = TextDocument.create('file:///apply.shader', 'shaderlab', 1, text);
    const start = doc.offsetAt(edit.range.start);
    const end = doc.offsetAt(edit.range.end);
    return text.slice(0, start) + edit.newText + text.slice(end);
};

const sample = `Shader "x"
{
    Properties
    {
        _A("a", 2D) = "white"{ }
    }
    SubShader
    {
        Pass
        {
            HLSLPROGRAM
            float4 frag() : SV_Target
            {
                float a=1+2;
                return 0;
            }
            ENDHLSL
        }
    }
}
`;

test('区间格式化只替换选中行，不等同全文替换', () => {
    const doc = makeDoc(sample);
    const totalLines = sample.split('\n').length - 1;
    const edits = provideRangeFormattingEdits(
        doc,
        { start: { line: 4, character: 8 }, end: { line: 4, character: 40 } },
        options,
        noToken
    );

    assert.equal(edits.length, 1);
    const span = edits[0].range.end.line - edits[0].range.start.line;
    assert.ok(span < totalLines, `替换范围应远小于全文，实际覆盖 ${span} 行 / 共 ${totalLines} 行`);
    assert.equal(edits[0].range.start.line, 4, '替换范围应从选中行开始');
});

test('区间格式化结果正确且不波及其他行', () => {
    const doc = makeDoc(sample);
    const edit = provideRangeFormattingEdits(
        doc,
        { start: { line: 4, character: 8 }, end: { line: 4, character: 40 } },
        options,
        noToken
    )[0];
    const after = applyEdit(sample, edit);

    assert.ok(after.includes('_A("a", 2D) = "white" {}'), after);

    // 其余行必须逐字不变
    const beforeLines = sample.split('\n');
    const afterLines = after.split('\n');
    assert.equal(beforeLines.length, afterLines.length, '应用编辑后行数不应变化');
    const changed = beforeLines.filter((line, index) => line !== afterLines[index]);
    assert.equal(changed.length, 1, `只应有 1 行变化，实际 ${changed.length} 行：${changed.join(' | ')}`);
});

test('多行选区的结果与全文格式化一致', () => {
    const doc = makeDoc(sample);
    const range = { start: { line: 10, character: 16 }, end: { line: 13, character: 12 } };
    const edit = provideRangeFormattingEdits(doc, range, options, noToken)[0];
    const after = applyEdit(sample, edit);

    const fullText = provideDocumentFormattingEdits(doc, options, noToken)[0].newText;
    const fullLines = fullText.split('\n');
    const afterLines = after.split('\n');

    // 被格式化的行区间应与全文格式化结果相同
    const expected = fullLines.slice(10, 14).join('\n');
    const actual = afterLines.slice(10, 14).join('\n');
    assert.equal(actual, expected);
    assert.ok(after.includes('float a = 1 + 2;'), after);
});

test('缩进层级按整篇推导（选区不从头开始也正确）', () => {
    const doc = makeDoc(sample);
    // 只选最内层的语句，缩进应为 16 空格
    const edit = provideRangeFormattingEdits(
        doc,
        { start: { line: 13, character: 16 }, end: { line: 13, character: 30 } },
        options,
        noToken
    )[0];
    assert.ok(edit.newText.startsWith('                float a = 1 + 2;'),
        `缩进应保留 16 空格，实际: ${JSON.stringify(edit.newText)}`);
});

test('CRLF 文档行号映射不错位', () => {
    const crlf = sample.replace(/\n/g, '\r\n');
    const doc = makeDoc(crlf);
    const edit = provideRangeFormattingEdits(
        doc,
        { start: { line: 4, character: 8 }, end: { line: 4, character: 40 } },
        options,
        noToken
    )[0];

    assert.equal(edit.range.start.line, 4);
    assert.equal(edit.range.end.line, 5);
    assert.ok(edit.newText.includes('_A("a", 2D) = "white" {}'), edit.newText);
    // 替换范围覆盖的原文行必须是目标行
    assert.match(crlf.split('\r\n')[4], /^\s*_A/);
});

test('含空行的文档行号映射正确', () => {
    const text = `Shader "x"
{
    Properties
    {

        _B("b", 2D) = "white"{ }

    }
    SubShader { }
}
`;
    const doc = makeDoc(text);
    const edit = provideRangeFormattingEdits(
        doc,
        { start: { line: 5, character: 2 }, end: { line: 5, character: 30 } },
        options,
        noToken
    )[0];
    assert.equal(edit.range.start.line, 5);
    assert.ok(edit.newText.includes('_B("b", 2D) = "white" {}'), edit.newText);
});

test('越界选区不崩溃', () => {
    const doc = makeDoc(sample);
    const edits = provideRangeFormattingEdits(
        doc,
        { start: { line: 999, character: 0 }, end: { line: 1200, character: 0 } },
        options,
        noToken
    );
    assert.ok(Array.isArray(edits));
});

test('零宽选区有合理结果', () => {
    const doc = makeDoc(sample);
    const edits = provideRangeFormattingEdits(
        doc,
        { start: { line: 4, character: 12 }, end: { line: 4, character: 12 } },
        options,
        noToken
    );
    assert.ok(edits.length > 0);
    assert.equal(edits[0].range.start.line, 4);
});

test('选中纯空行时向前吸附', () => {
    const text = `Shader "x"
{
    Properties
    {

        _C("c", 2D) = "white"{ }
    }
}
`;
    const doc = makeDoc(text);
    const edits = provideRangeFormattingEdits(
        doc,
        { start: { line: 5, character: 0 }, end: { line: 5, character: 0 } },
        options,
        noToken
    );
    // 第 5 行是空行，应吸附到有内容的逻辑行
    assert.ok(edits.length > 0);
    assert.ok(edits[0].range.start.line <= 6);
    assert.ok(edits[0].newText.includes('_C("c", 2D) = "white" {}'), edits[0].newText);
});

test('对已格式化文档再次区间格式化保持稳定', () => {
    const doc = makeDoc(sample);
    const first = provideRangeFormattingEdits(
        doc,
        { start: { line: 4, character: 8 }, end: { line: 4, character: 40 } },
        options,
        noToken
    )[0];
    const once = applyEdit(sample, first);

    const doc2 = makeDoc(once);
    const second = provideRangeFormattingEdits(
        doc2,
        { start: { line: 4, character: 8 }, end: { line: 4, character: 40 } },
        options,
        noToken
    )[0];
    assert.equal(applyEdit(once, second), once, '重复区间格式化应幂等');
});

test('tabSize=2 时区间格式化生效', () => {
    const doc = makeDoc(sample);
    const edit = provideRangeFormattingEdits(
        doc,
        { start: { line: 4, character: 8 }, end: { line: 4, character: 40 } },
        { tabSize: 2, insertSpaces: true },
        noToken
    )[0];
    // 属性行深度为 2（Shader / Properties），tabSize=2 时缩进 4 空格
    assert.ok(edit.newText.startsWith('    _A('), JSON.stringify(edit.newText));
});

test('取消时返回 null', () => {
    const doc = makeDoc(sample);
    assert.equal(
        provideRangeFormattingEdits(
            doc,
            { start: { line: 4, character: 0 }, end: { line: 4, character: 10 } },
            options,
            { isCancellationRequested: true }
        ),
        null
    );
});

test('代码段内的空块区间格式化展开为多行', () => {
    const text = `Shader "x"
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
    const doc = makeDoc(text);
    const edit = provideRangeFormattingEdits(
        doc,
        { start: { line: 7, character: 12 }, end: { line: 7, character: 26 } },
        options,
        noToken
    )[0];
    // 代码段内的空块保留换行风格
    assert.ok(edit.newText.includes('void F()\n'), JSON.stringify(edit.newText));
    assert.ok(edit.newText.includes('{') && edit.newText.includes('}'), JSON.stringify(edit.newText));
});

test('多行注释之后的选区格式化保留原代码和相邻空行', () => {
    const text = '/* first\n * second\n */\nfloat a=1;\n\nfloat b=2;\n';
    const doc = makeDoc(text, 'hlsl');
    const range = { start: { line: 3, character: 0 }, end: { line: 3, character: 10 } };
    const [edit] = provideRangeFormattingEdits(doc, range, options, noToken);
    assert.equal(applyEdit(text, edit), text.replace('float a=1;', 'float a = 1;'));
});

test('选中多行块注释内部时包含整个注释和共享的原文行', () => {
    const text = 'void F() {\n/* first\n * second\n */float a=1;\nfloat b=2;\n}\n';
    const doc = makeDoc(text, 'hlsl');
    const range = { start: { line: 2, character: 0 }, end: { line: 2, character: 8 } };
    const [edit] = provideRangeFormattingEdits(doc, range, options, noToken);
    assert.deepEqual(edit.range, { start: { line: 1, character: 0 }, end: { line: 4, character: 0 } });
    assert.equal(applyEdit(text, edit), 'void F() {\n    /* first\n * second\n */\n    float a = 1;\nfloat b=2;\n}\n');
});

test('结束于下一行第零列的选区不编辑该行并保留 CRLF', () => {
    const text = 'float a=1;\r\nfloat b=2;\r\n';
    const doc = makeDoc(text, 'hlsl');
    const range = { start: { line: 0, character: 0 }, end: { line: 1, character: 0 } };
    const [edit] = provideRangeFormattingEdits(doc, range, options, noToken);
    assert.deepEqual(edit.range, range);
    assert.equal(applyEdit(text, edit), 'float a = 1;\r\nfloat b=2;\r\n');
});

test('全文和选区格式化均遵守 Tab 缩进设置', () => {
    const text = 'void F() {\nfloat a=1;\n}\n';
    const doc = makeDoc(text, 'hlsl');
    const tabs = { tabSize: 4, insertSpaces: false };
    const range = { start: { line: 1, character: 0 }, end: { line: 1, character: 10 } };
    const [full] = provideDocumentFormattingEdits(doc, tabs, noToken);
    const [partial] = provideRangeFormattingEdits(doc, range, tabs, noToken);
    assert.equal(full.newText, 'void F() {\n\tfloat a = 1;\n}\n');
    assert.equal(partial.newText, '\tfloat a = 1;\n');
});
