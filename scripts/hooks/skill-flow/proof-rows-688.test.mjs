// #688 的測試：證明登記表的「出錯紀錄」與「查核報告」兩列生效，S1-06 的逐列檢查認得它們。
// 接縫：登記表原文（parseProofRegistry）與 S1-06 的入口 createProofChecks。紀錄寫進暫存目錄，不連線。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runCheck } from './check-lib.mjs';
import { appendRecord, baseRecord, loadLogPath } from './lib.mjs';
import { createProofChecks, parseProofRegistry } from './proof-checks.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(here, '../../..');
const REAL_MAP = JSON.parse(fs.readFileSync(path.join(here, 'skill-map.json'), 'utf8'));
const REGISTRY_TEXT = fs.readFileSync(path.join(REPO_ROOT, 'docs/agents/proof-registry.md'), 'utf8');
const rows = () => parseProofRegistry(REGISTRY_TEXT);

test('#688：登記表的出錯紀錄與查核報告兩列已生效，內容照 #658 的表', () => {
  for (const name of ['出錯紀錄', '查核報告']) {
    const row = rows().find((r) => r.name === name);
    assert.ok(row, `沒有「${name}」列`);
    assert.equal(row.inEffect, true, `「${name}」列還沒生效`);
    assert.equal(row.cells.length, 6);
  }
  const errors = rows().find((r) => r.name === '出錯紀錄');
  assert.deepEqual(errors.cells.slice(1, 4), ['回顧留言與檢查的案例', '每次回顧留言送出之後', '有回顧留言對不到任何一筆']);
  assert.ok(errors.cells[4].includes('出錯紀錄文件'));
  const audit = rows().find((r) => r.name === '查核報告');
  assert.deepEqual(audit.cells.slice(1, 4), ['決定查核', '規格或設計圖交給使用者之前，產出改過就重查', '產出在查核之後改過']);
  assert.ok(audit.cells[4].includes('【決定查核】'));
});

test('#688：登記表共有五列已生效，更新步驟的位置指到存在的文件', () => {
  assert.equal(rows().filter((r) => r.inEffect).length, 5);
  for (const name of ['出錯紀錄', '查核報告']) {
    const m = rows().find((r) => r.name === name).cells[5].match(/`([^`]+\.md)`/);
    assert.ok(m, `「${name}」的更新步驟沒有指到文件`);
    assert.ok(fs.existsSync(path.join(REPO_ROOT, m[1])), `${m[1]} 不存在`);
  }
});

test('#688：用這個 repo 的登記表，S2-09 是 block、回顧留言沒有對應的一筆時，S1-06 擋下，訊息帶出錯紀錄', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-688-'));
  const env = { ...process.env, SKILL_FLOW_LOG_DIR: dir };
  const event = { session_id: 's688', hook_event_name: 'Stop', cwd: REPO_ROOT };
  appendRecord(loadLogPath(dir, 's688'), { ...baseRecord('activity', event), kind: 'retro-comment', issue: 622, commentId: '7441274508' });
  const map = { ...REAL_MAP, enforce: true, checks: { ...REAL_MAP.checks, 'S1-06': { status: 'block' }, 'S2-09': { status: 'block' }, 'S2-01': { status: 'log-only' }, 'S2-03': { status: 'log-only' } } };
  const empty = '| 日期 | 錯的內容 | 類別 | 處理方式 | 案例的名稱 | 同一類第幾次發生 | 狀態 | 來源的回顧留言 |\n| -- | -- | -- | -- | -- | -- | -- | -- |\n';
  const s106 = createProofChecks({ errorLog: { readLog: () => empty } }).s106;
  const r = await runCheck(s106, event, map, { env });
  assert.equal(r.action, 'block');
  assert.match(r.message, /S1-06，出錯紀錄/);
});
