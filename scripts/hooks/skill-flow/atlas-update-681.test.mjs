// #681 的測試：S2-05 圖冊更新紀錄新增的每一筆必須寫出新增或改掉的決定。接縫：runCheck 加 createAtlasUpdateCheck。
// 讀 diff 的函式注入假的結果，不碰 git。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createAtlasUpdateCheck } from './atlas-update-checks.mjs';
import { runCheck } from './check-lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const REAL_MAP = JSON.parse(fs.readFileSync(path.join(here, 'skill-map.json'), 'utf8'));
const map = { ...REAL_MAP, enforce: true, checks: { 'S2-05': { status: 'block' } } };
const env = () => ({ ...process.env, SKILL_FLOW_LOG_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-681c-')) });
const commit = { session_id: 's1', hook_event_name: 'PreToolUse', tool_name: 'Bash', cwd: '/repo', tool_input: { command: 'git commit -m "換圖"' } };
const make = (added) => createAtlasUpdateCheck({ readAdded: () => added });

// 真實事件：圖冊 README 2026-12-05 的一筆更新紀錄只寫「新增 D-06 草案」，沒寫依據的決定。
test('圖冊更新紀錄：新增的一筆沒有票號或 ADR，被擋下並列出那一筆與怎麼補', async () => {
  const r = await runCheck(make(['- 2026-12-05：新增 D-06 草案。D-05 第 3 步改成「選這一次要委託什麼」。']), commit, map, { env: env() });
  assert.equal(r.action, 'block');
  assert.equal(r.reason, 'atlas-record-no-decision');
  assert.match(r.message, /S2-05/);
  assert.match(r.message, /D-06/);
  assert.match(r.message, /補法/);
});

test('圖冊更新紀錄：每一筆都寫出票號或 ADR，放行', async () => {
  const added = ['- 2026-12-06：新增 D-14，依據 #693 的定案留言。', '- 2026-12-06：D-02 改依據 ADR-0100。'];
  const r = await runCheck(make(added), commit, map, { env: env() });
  assert.equal(r.action, 'allow');
  assert.equal(r.reason, 'atlas-record-ok');
});

test('圖冊更新紀錄：這次提交沒有新增紀錄，放行', async () => {
  const r = await runCheck(make([]), commit, map, { env: env() });
  assert.equal(r.reason, 'no-new-record');
});

test('圖冊更新紀錄：不是 git commit 的指令不適用', async () => {
  const r = await runCheck(make(['- 2026-12-05：x']), { ...commit, tool_input: { command: 'git status' } }, map, { env: env() });
  assert.equal(r.reason, 'not-commit');
});

test('圖冊更新紀錄：讀 diff 失敗，放行並留紀錄', async () => {
  const check = createAtlasUpdateCheck({ readAdded: () => { throw new Error('git 失敗'); } });
  const r = await runCheck(check, commit, map, { env: env() });
  assert.equal(r.action, 'note');
});

test('圖冊更新紀錄：狀態 log-only 只記錄', async () => {
  const r = await runCheck(make(['- 2026-12-05：x']), commit, { ...map, checks: { 'S2-05': { status: 'log-only' } } }, { env: env() });
  assert.equal(r.action, 'warn');
});
