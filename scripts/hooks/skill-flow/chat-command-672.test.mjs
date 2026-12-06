// #672 的測試：R-03 對話的指令不得放在終端機指令的區塊。接縫是 runStopChecks（主控結束回合的共用入口）。
// 紀錄一律寫進暫存目錄（SKILL_FLOW_LOG_DIR）。不連 GitHub。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createStopChecks } from './stop-checks.mjs';
import { runStopChecks } from './stop-lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const REAL_MAP = JSON.parse(fs.readFileSync(path.join(here, 'skill-map.json'), 'utf8'));
const mapBlock = { ...REAL_MAP, enforce: true, checks: { ...REAL_MAP.checks, 'R-03': { status: 'block' } } };
const mapLog = { ...REAL_MAP, enforce: true, checks: { ...REAL_MAP.checks, 'R-03': { status: 'log-only' } } };
const setup = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-672-'));
  return { dir, env: { ...process.env, SKILL_FLOW_LOG_DIR: dir } };
};
const stop = (reply) => ({ session_id: 's672', hook_event_name: 'Stop', cwd: '/repo', last_assistant_message: reply });
const fence = (lang, body) => ['```' + lang, body, '```'].join('\n');
// 只跑 R-03，S1-06 要讀登記表與 GitHub，與這張票無關。
const r03 = () => createStopChecks().filter((c) => c.id === 'R-03');
const run = (reply, map, env) => runStopChecks(stop(reply), map, r03(), { env });
const lastDecision = (dir) => {
  const files = fs.readdirSync(dir).filter((f) => f.includes('decision'));
  const rows = files.flatMap((f) => fs.readFileSync(path.join(dir, f), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)));
  return rows.filter((d) => d.check === 'R-03').at(-1);
};

test('R-03 登記在對照表，狀態是 block（試跑 41590 筆，擋下 1 筆，該擋）', () => {
  assert.equal(REAL_MAP.checks['R-03'].status, 'block');
});

test('擋下：#608 關票後的回覆把 /retro 放在 bash 區塊', async () => {
  const { dir, env } = setup();
  const reply = ['#608 已關閉。要回顧請執行：', fence('bash', '/retro'), '完成。'].join('\n');
  const r = await run(reply, mapBlock, env);
  assert.equal(r.block, true);
  assert.match(r.message, /\/retro/);
  assert.match(r.message, /text/);
  assert.equal(lastDecision(dir).reason, 'chat-command-in-bash');
});

test('log-only：同一個回覆只記錄，不擋下', async () => {
  const { dir, env } = setup();
  const r = await run(fence('bash', '/retro'), mapLog, env);
  assert.equal(r.block, false);
  const d = lastDecision(dir);
  assert.equal(d.action, 'warn');
  assert.equal(d.reason, 'chat-command-in-bash');
});

test('放行：bash 區塊裡以斜線開頭的檔案路徑', async () => {
  const { dir, env } = setup();
  const reply = fence('bash', ['/usr/local/bin/node scripts/a.mjs', '/tmp/run.sh --flag', '/retro/notes.md'].join('\n'));
  const r = await run(reply, mapBlock, env);
  assert.equal(r.block, false);
  assert.equal(lastDecision(dir).reason, 'no-chat-command');
});

test('放行：照規則做，對話的指令放在 text 區塊', async () => {
  const { dir, env } = setup();
  const reply = ['在對話輸入：', fence('text', '/retro'), '終端機執行：', fence('bash', 'npm run test:scripts')].join('\n');
  const r = await run(reply, mapBlock, env);
  assert.equal(r.block, false);
  assert.equal(lastDecision(dir).action, 'allow');
});

test('擋下：skill 名稱帶外掛前綴、前面有提示符號與縮排', async () => {
  const { env } = setup();
  const r = await run(fence('bash', 'cd repo\n  $ /mattpocock-skills:retro 608'), mapBlock, env);
  assert.equal(r.block, true);
});

test('擋下：已知的對話指令（不是 skill）也算', async () => {
  const { env } = setup();
  const r = await run(fence('bash', '/clear'), mapBlock, env);
  assert.equal(r.block, true);
});

test('放行：行內與沒有標語言的區塊不算', async () => {
  const { env } = setup();
  const r = await run(['行內 `/retro` 不算。', fence('', '/retro')].join('\n'), mapBlock, env);
  assert.equal(r.block, false);
});

test('放行：回覆沒有文字，或不是主控的結束回合', async () => {
  const { env } = setup();
  assert.equal((await run('', mapBlock, env)).block, false);
  const sub = { ...stop(fence('bash', '/retro')), agent_id: 'a1' };
  assert.equal((await runStopChecks(sub, mapBlock, r03(), { env })).block, false);
});
