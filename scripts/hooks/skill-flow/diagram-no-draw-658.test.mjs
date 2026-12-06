// #658 的回歸測試。
// 沒有畫圖的工人，不得被 diagram-design 的完成檢查擋下回報。
// 例如只改圖冊文字的工人。
// 起因：2026-12-06 派工寫了 `skill：diagram-design`。
// 工人這一輪只改圖冊的說明文字。
// 回報被擋下，因為完成檢查沒有「沒有畫圖」的出口。
// 接縫：checkCompletion 檢查產出物與紀錄。
// 另一個接縫：decide 收事件，回傳擋下或放行。
// 紀錄全寫進暫存目錄。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { checkCompletion, NO_DIAGRAM_RE } from './completion-checks.mjs';
import { createFileStore, decide, MAX_BLOCKS } from './completion-gate.mjs';
import { assignmentLogPath } from './dispatch-rules.mjs';
import { appendRecord, baseRecord, loadLogPath } from './lib.mjs';

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-658-'));
const readJsonl = (file) => fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const ON = (() => {
  const mapFile = path.join(tmpDir(), 'skill-map.json');
  fs.writeFileSync(mapFile, JSON.stringify({ enforce: true, skills: [] }));
  return mapFile;
})();

const TEXT_ONLY = '完成。沒有畫圖：只改圖冊 README 與索引的說明文字，圖檔沒動。';
const DRAWN = '完成。來源檔：docs/design-atlas/diagrams/a.html\n匯出檔：docs/design-atlas/diagrams/a.svg';
const check = (over = {}) => checkCompletion({ skill: 'diagram-design', report: TEXT_ONLY, root: tmpDir(), loaded: [], toolRuns: [], ...over });

test('沒有畫圖：報告寫明「沒有畫圖：理由」，不查來源檔、匯出檔與檢查腳本，放行並留註記', async () => {
  const r = await check();
  assert.equal(r.ok, true);
  assert.deepEqual(r.missing, []);
  assert.deepEqual(r.notes, ['no-diagram']);
});

test('沒有畫圖：理由少於 4 個字不算', async () => {
  const r = await check({ report: '沒有畫圖：略' });
  assert.equal(r.ok, false);
});

test('沒有畫圖：只寫「沒有畫圖」沒有理由，仍然擋下', async () => {
  const r = await check({ report: '完成，沒有畫圖。' });
  assert.equal(r.ok, false);
});

test('真的畫了圖：報告寫了來源檔與匯出檔，同時寫「沒有畫圖」，仍然檢查，缺檢查紀錄擋下', async () => {
  const root = tmpDir();
  fs.mkdirSync(path.join(root, 'docs/design-atlas/diagrams'), { recursive: true });
  fs.writeFileSync(path.join(root, 'docs/design-atlas/diagrams/a.html'), '<svg/>');
  fs.writeFileSync(path.join(root, 'docs/design-atlas/diagrams/a.svg'), '<svg/>');
  const r = await check({ report: `${TEXT_ONLY}\n${DRAWN}`, root, loaded: ['diagram-design'] });
  assert.equal(r.ok, false);
  assert.ok(r.missing.some((m) => /自我檢查/.test(m)));
  assert.ok(r.missing.some((m) => /幾何檢查/.test(m)));
});

test('真的畫了圖：工人執行過檢查腳本，同時寫「沒有畫圖」，仍然檢查，缺來源檔與匯出檔擋下', async () => {
  const r = await check({ toolRuns: [{ kind: 'self-check', target: 'a.html', ok: true }], loaded: ['diagram-design'] });
  assert.equal(r.ok, false);
  assert.ok(r.missing.some((m) => /來源檔/.test(m)));
});

test('真的畫了圖卻沒寫證明：沒有「沒有畫圖」那一行，仍然擋下', async () => {
  const r = await check({ report: '完成，圖都畫好了。', loaded: ['diagram-design'] });
  assert.equal(r.ok, false);
  assert.ok(r.missing.length >= 3);
});

test('NO_DIAGRAM_RE：認得全形與半形冒號', () => {
  assert.ok(NO_DIAGRAM_RE.test('沒有畫圖：只改文字說明'));
  assert.ok(NO_DIAGRAM_RE.test('沒有畫圖: 只改文字說明'));
  assert.ok(!NO_DIAGRAM_RE.test('沒有畫圖'));
});

// decide

const handback = (message) => ({ hook_event_name: 'PreToolUse', tool_name: 'SubagentHandback', tool_input: { message }, session_id: 's1', agent_id: 'w1', cwd: '/x' });
function setup(runs = []) {
  const store = createFileStore(tmpDir());
  appendRecord(assignmentLogPath(store.dir), { type: 'assignment', session_id: 's1', assignment_id: 'a1', skill: 'diagram-design', skills: ['diagram-design'], source: null });
  appendRecord(assignmentLogPath(store.dir), { type: 'assignment-bound', assignment_id: 'a1', agent_id: 'w1', session_id: 's1' });
  for (const r of runs) appendRecord(loadLogPath(store.dir, 's1'), { ...baseRecord('tool-run', { session_id: 's1', agent_id: 'w1' }), ...r });
  return store;
}

test('decide：只改圖冊文字的工人，第一次回報就放行，不耗掉擋下次數，並留 release-note', async () => {
  const store = setup();
  const r = await decide(handback(TEXT_ONLY), { store, mapPath: ON, root: tmpDir() });
  assert.equal(r.block, false);
  assert.equal(store.blocks('w1'), 0);
  const last = readJsonl(path.join(store.dir, 'completion.jsonl')).at(-1);
  assert.equal(last.type, 'release-note');
  assert.deepEqual(last.notes, ['no-diagram']);
});

test('decide：真的畫了圖卻缺證明，擋下，直到上限', async () => {
  const store = setup();
  const deps = { store, mapPath: ON, root: tmpDir() };
  for (let i = 0; i < MAX_BLOCKS; i++) assert.equal((await decide(handback(DRAWN), deps)).block, true);
});
