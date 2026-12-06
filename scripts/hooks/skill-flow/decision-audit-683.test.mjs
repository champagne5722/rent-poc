// #683 的測試：決定查核子代理的定義與回報格式。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseAuditReport } from './decision-audit-report.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const agentFile = path.join(here, '../../../.claude/agents/decision-auditor.md');

const item = (id) => `### ${id}
- 產出原文：「每月 5 號收租」
- 決定原文：「每月 1 號收租」
- 出處：#600 定案留言
- 判定：確定
`;
const full = `## 漏了
${item('漏了-1')}
## 多了
無

## 不符
${item('不符-1')}
${item('不符-2')}`;

test('完整報告通過，並回傳各類條數', () => {
  const r = parseAuditReport(full);
  assert.equal(r.ok, true);
  assert.deepEqual(r.counts, { 漏了: 1, 多了: 0, 不符: 2 });
});

test('缺一類時失敗', () => {
  const r = parseAuditReport(full.replace(/## 多了\n無\n\n/, ''));
  assert.equal(r.ok, false);
  assert.match(r.errors.join('\n'), /缺少類別：多了/);
});

test('條目缺編號時失敗', () => {
  const r = parseAuditReport(full.replace('### 不符-2', '### 不符'));
  assert.equal(r.ok, false);
  assert.match(r.errors.join('\n'), /編號/);
});

test('編號不連號時失敗', () => {
  const r = parseAuditReport(full.replace('### 不符-2', '### 不符-3'));
  assert.equal(r.ok, false);
  assert.match(r.errors.join('\n'), /不符-2/);
});

test('條目缺欄位時失敗', () => {
  const r = parseAuditReport(full.replace('- 出處：#600 定案留言\n', ''));
  assert.equal(r.ok, false);
  assert.match(r.errors.join('\n'), /出處/);
});

test('判定只能是確定或不確定', () => {
  const r = parseAuditReport(full.replace('判定：確定', '判定：大概'));
  assert.equal(r.ok, false);
  assert.match(r.errors.join('\n'), /判定/);
});

test('類別的內容既不是條目也不是「無」時失敗', () => {
  const r = parseAuditReport(full.replace('## 多了\n無', '## 多了\n沒有多的'));
  assert.equal(r.ok, false);
});

test('子代理定義：只有唯讀工具、模型 Opus、寫明回報格式', () => {
  const text = fs.readFileSync(agentFile, 'utf8');
  const fm = text.match(/^---\n([\s\S]*?)\n---/)[1];
  const tools = fm.match(/^tools:\s*(.+)$/m)[1].split(',').map((s) => s.trim());
  assert.deepEqual(tools.sort(), ['Bash', 'Glob', 'Grep', 'Read']);
  assert.match(fm, /^model:\s*opus$/m);
  assert.match(fm, /^name:\s*decision-auditor$/m);
  for (const k of ['## 漏了', '## 多了', '## 不符', '產出原文', '決定原文', '出處', '判定：確定', '不確定']) {
    assert.ok(text.includes(k), `定義缺少 ${k}`);
  }
  assert.match(text, /唯讀/);
});

test('子代理定義內的範例通過格式檢查', () => {
  const text = fs.readFileSync(agentFile, 'utf8');
  const m = text.match(/```report\n([\s\S]*?)```/);
  assert.ok(m, '定義必須含 ```report 範例');
  assert.equal(parseAuditReport(m[1]).ok, true);
});
