// 只給測試用：做一個有舊資料的看板資料夾，與在另一個程序裡跑更新。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { COUNTS } from '../check.mjs';
import { DONE, OUTPUTS } from '../update.mjs';

const CRASH = path.join(path.dirname(fileURLToPath(import.meta.url)), 'crash.mjs');
export const T1 = '2026-12-28T10:00:00.000Z';
export const T2 = '2026-12-28T11:00:00.000Z';
export const counts = Object.fromEntries(Object.keys(COUNTS).map((k) => [k, 100]));
export const history = (at) => ({ version: 1, passed: { 'F01-1/E01': { rev: 1, at: T1 } }, days: { [at.slice(0, 10)]: { at, states: { 'F01-1': 'can' }, defs: {} } }, runs: [] });
export const read = (dir, name) => readFileSync(path.join(dir, name), 'utf8');

export function board(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'board-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const put = (name, text) => writeFileSync(path.join(dir, name), typeof text === 'string' ? text : JSON.stringify(text));
  put('需求清單.json', { features: [] }); put('現在的狀況.json', {}); put('看板.html', '舊的看板'); put('history.json', history(T1)); put('上次成功.json', { takenAt: T1, counts });
  return { dir, put };
}

/** 外面看得到的整套檔案的內容。沒有的檔記成 null。 */
export const visible = (dir) => JSON.stringify(OUTPUTS.map((f) => { try { return createHash('sha256').update(readFileSync(path.join(dir, f))).digest('hex'); } catch { return null; } }));
/** 另開一個程序跑真的 update()，在第 n 個會動到磁碟的動作出事（fixtures/crash.mjs）。 */
export const crash = (dir, mode, n) => new Promise((done) => {
  const child = spawn(process.execPath, [CRASH, dir, mode, String(n)], { stdio: ['ignore', 'pipe', 'ignore'] });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.on('close', (code, signal) => done({ code, signal, out }));
});
/** 以前更新過的看板：每個檔案都有舊的內容。linked 是已經換成捷徑的，不然是第一次改用這個做法。 */
export async function oldBoard(t, linked) {
  const { dir, put } = board(t);
  for (const f of ['證明.html', 'leaks.md', 'leaks.json']) put(f, `舊的 ${f}`);
  if (linked) assert.equal((await crash(dir, 'none', 0)).code, DONE);
  return dir;
}
