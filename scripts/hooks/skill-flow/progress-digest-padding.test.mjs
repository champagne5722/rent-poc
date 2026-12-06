// 回歸測試：寫入的 payload 尾端少了空白填充列時，摘要值仍必須和程式算出的相同。
// 2026-12-07 發生：主控照補法寫入進度表（revision 99），「功能」分頁送出 59 列，程式算出 60 列。
// 19 列資料完全相同，差別只在尾端的空白列，但摘要值不同，開場仍警告進度表過期。
// 接縫：digestPayload 與 compareProgress（寫入紀錄放暫存目錄，功能清單與票的資料注入假的）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { buildPayload, compareProgress, computeSheetRows, digestPayload, readLastWrite, recordWrite } from './progress-sheet.mjs';

const F = (id, specs) => ({ id, goal: '目標', name: `功能${id}`, phase: 'Phase 1', note: '備註', specs });
const LIST = { features: [F('F1', [{ name: '規格1', issue: 1 }]), F('F2', [{ name: '規格2', issue: 2 }])] };
const FACTS = { 1: { state: 'OPEN', total: 3, closed: 1, direction: false }, 2: { state: 'OPEN', total: 0, closed: 0, direction: false } };
const computed = () => buildPayload(computeSheetRows(LIST, FACTS, '2026-12-07'));
const dropTrailing = (payload, sheet, n) => ({ ...payload, edits: payload.edits.map((e) => (e.sheet === sheet ? { ...e, rows: e.rows.slice(0, e.rows.length - n) } : e)) });

test('尾端少了空白填充列：摘要值和程式算出的相同', () => {
  const full = computed();
  assert.equal(digestPayload(dropTrailing(full, '功能', 1)), digestPayload(full));
  assert.equal(digestPayload(dropTrailing(full, '功能', 2)), digestPayload(full));
  assert.equal(digestPayload(dropTrailing(full, '規格', 5)), digestPayload(full));
});

test('尾端多了空白列：摘要值和程式算出的相同', () => {
  const full = computed();
  const more = { ...full, edits: full.edits.map((e) => ({ ...e, rows: [...e.rows, Array(7).fill(null)] })) };
  assert.equal(digestPayload(more), digestPayload(full));
});

test('少了資料列：摘要值不同', () => {
  const full = computed();
  const rows = full.edits[0].rows.filter((r) => r.some((c) => c !== null)).slice(0, -1);
  assert.notEqual(digestPayload({ ...full, edits: [{ ...full.edits[0], rows }, full.edits[1]] }), digestPayload(full));
});

test('資料列中間夾空白列：摘要值不同', () => {
  const full = computed();
  const [first, ...rest] = full.edits[0].rows;
  const shifted = [Array(7).fill(null), first, ...rest];
  assert.notEqual(digestPayload({ ...full, edits: [{ ...full.edits[0], rows: shifted }, full.edits[1]] }), digestPayload(full));
});

test('寫入紀錄是少了填充列的 payload：compareProgress 判成 ok', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-padding-'));
  recordWrite(dir, digestPayload(dropTrailing(computed(), '功能', 1)));
  const r = await compareProgress({ logDir: dir, readList: () => LIST, fetchFacts: async () => FACTS });
  assert.equal(r.state, 'ok');
});

// 寫入紀錄依 hook 執行當下的 git 根目錄存放，主目錄與每個 worktree 各一份。
// 在主目錄寫入後，worktree 的對話必須讀得到，否則開場同樣誤判成過期或沒有寫入紀錄。
const fakeRepo = () => {
  const main = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-shared-'));
  const wt = path.join(main, '.claude', 'worktrees', 'w1');
  fs.mkdirSync(path.join(main, '.git', 'worktrees', 'w1'), { recursive: true });
  fs.mkdirSync(path.join(main, '.claude', 'skill-flow-loads'), { recursive: true });
  fs.mkdirSync(path.join(wt, '.claude', 'skill-flow-loads'), { recursive: true });
  fs.writeFileSync(path.join(wt, '.git'), `gitdir: ${path.join(main, '.git', 'worktrees', 'w1')}\n`);
  fs.writeFileSync(path.join(main, '.git', 'worktrees', 'w1', 'gitdir'), `${path.join(wt, '.git')}\n`);
  return { mainLog: path.join(main, '.claude', 'skill-flow-loads'), wtLog: path.join(wt, '.claude', 'skill-flow-loads') };
};
const writeAt = (dir, digest, ts) => fs.appendFileSync(path.join(dir, 'progress-writes.jsonl'), `${JSON.stringify({ type: 'progress-write', ts, digest })}\n`);

test('worktree 的對話讀得到主目錄最近一次的寫入', () => {
  const { mainLog, wtLog } = fakeRepo();
  writeAt(wtLog, 'old', '2026-12-06T10:00:00.000Z');
  writeAt(mainLog, 'new', '2026-12-06T19:36:09.813Z');
  assert.equal(readLastWrite(wtLog).digest, 'new');
  assert.equal(readLastWrite(mainLog).digest, 'new');
});

test('主目錄的對話讀得到 worktree 較新的寫入', () => {
  const { mainLog, wtLog } = fakeRepo();
  writeAt(mainLog, 'old', '2026-12-06T10:00:00.000Z');
  writeAt(wtLog, 'new', '2026-12-06T19:36:09.813Z');
  assert.equal(readLastWrite(mainLog).digest, 'new');
});
