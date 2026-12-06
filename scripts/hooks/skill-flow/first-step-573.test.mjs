// #573、#669 的測試：流程第一步卡、開場與壓縮之後交付卡、使用者提示不附提醒。
// 所有紀錄都寫進暫存資料夾（SKILL_FLOW_LOG_DIR）。用固定事件樣本，不啟動 Claude Code。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { markWorker } from './artifact-gate-lib.mjs';
import { readCard } from './first-step-card.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../..');
const readme = fs.readFileSync(path.join(here, 'README.md'), 'utf8');
const map = JSON.parse(fs.readFileSync(path.join(here, 'skill-map.json'), 'utf8'));
const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `skill-flow-${n}-`));
// 開場檢查會讀家目錄的外掛旗標（#704）。預設用沒有旗標名單的對照表複本，測試不受開發機的外掛狀態影響。
const noFlagMap = path.join(tmp('map-default'), 'map.json');
fs.writeFileSync(noFlagMap, JSON.stringify({ ...map, flagSkills: [] }));
const runHook = (script, event, env) =>
  spawnSync('node', [path.join(here, script)], {
    input: typeof event === 'string' ? event : JSON.stringify(event),
    encoding: 'utf8',
    env: { ...process.env, SKILL_FLOW_NO_PROGRESS: '1', ...(script === 'session-start-check.mjs' ? { SKILL_FLOW_MAP: noFlagMap } : {}), ...env },
  });
const submit = (prompt, extra = {}) => ({ session_id: 's573', hook_event_name: 'UserPromptSubmit', prompt, ...extra });
const ctxOf = (r) => (r.stdout ? JSON.parse(r.stdout).hookSpecificOutput.additionalContext : '');
// 不依賴這台電腦裝了哪些外掛：給開場檢查一份沒有 skill 的對照表，位置檢查不會有警告（CI 沒有外掛）。
const noSkillsMap = (dir) => {
  const f = path.join(dir, 'empty-map.json');
  fs.writeFileSync(f, JSON.stringify({ enforce: true, skills: [] }));
  return f;
};
const START = { session_id: 's573', hook_event_name: 'SessionStart', source: 'startup' };

// ---- 說明文件 ----

test('說明文件最前面有流程第一步卡，不超過 20 行', () => {
  const card = readCard();
  assert.ok(card);
  assert.ok(card.split('\n').length <= 20, `卡有 ${card.split('\n').length} 行`);
  assert.match(card, /^## 流程第一步卡/);
  assert.equal(readme.indexOf('\n## ') + 1, readme.indexOf('## 流程第一步卡'), '卡必須是第一個小節');
});

test('卡有兩條：新的大範圍沒有地圖用 wayfinder，地圖列在範圍外另立地圖', () => {
  const card = readCard();
  assert.match(card, /沒有地圖涵蓋[^\n]*`wayfinder`/);
  assert.match(card, /列在範圍外[^\n]*另立地圖[^\n]*`wayfinder`/);
});

test('卡提到的 skill 都在對照表裡', () => {
  const names = new Set(map.skills.map((s) => s.name));
  const found = [...readCard().matchAll(/`([a-z-]+)`/g)].map((m) => m[1]);
  assert.ok(found.length >= 5);
  for (const n of found.filter((x) => x !== 'criteria')) assert.ok(names.has(n), n);
});

test('判準摘要表有「新的大範圍、還沒有地圖」一列，對照表的 wayfinder 判準與它一致', () => {
  const row = readme.split('\n').find((l) => l.startsWith('| 新的大範圍'));
  assert.ok(row, '摘要表缺這一列');
  assert.match(row, /`wayfinder`/);
  const crit = map.skills.find((s) => s.name === 'wayfinder').criteria.join('\n');
  assert.match(crit, /還沒有地圖/);
  assert.match(crit, /列在範圍外[^\n]*另立地圖/);
});

// ---- 開場交付 ----

test('主控開場時收到卡的全文，內容與說明文件相同', () => {
  const r = runHook('session-start-check.mjs', START, { SKILL_FLOW_LOG_DIR: tmp('log') });
  assert.equal(r.status, 0);
  assert.ok(ctxOf(r).includes(readCard()));
  assert.ok(ctxOf(r).length <= 10000);
});

test('卡與警告同時存在時，兩者都交付，總長不超過 10000 字元', () => {
  const logDir = tmp('log');
  const home = tmp('home');
  const mapFile = path.join(logDir, 'map.json');
  fs.writeFileSync(mapFile, JSON.stringify({ enforce: true, skills: [{ name: 'x', skillMd: '~/nope/*/SKILL.md' }] }));
  const r = runHook('session-start-check.mjs', START, { SKILL_FLOW_LOG_DIR: logDir, SKILL_FLOW_MAP: mapFile, SKILL_FLOW_HOME: home, SKILL_FLOW_ROOT: home });
  const ctx = ctxOf(r);
  assert.match(ctx, /\[skill-flow 警告\]/);
  assert.ok(ctx.includes(readCard()));
  assert.ok(ctx.length <= 10000);
});

test('工作對話的開場不交付卡', () => {
  const logDir = tmp('log');
  markWorker(logDir, { sessionId: 's573', source: 'session' });
  assert.equal(runHook('session-start-check.mjs', START, { SKILL_FLOW_LOG_DIR: logDir, SKILL_FLOW_MAP: noSkillsMap(logDir) }).stdout, '');
});

test('讀不到卡時放行，留錯誤紀錄，不輸出卡', () => {
  const logDir = tmp('log');
  const r = runHook('session-start-check.mjs', START, { SKILL_FLOW_LOG_DIR: logDir, SKILL_FLOW_CARD_FILE: path.join(logDir, 'none.md'), SKILL_FLOW_MAP: noSkillsMap(logDir) });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, '');
  assert.equal(JSON.parse(fs.readFileSync(path.join(logDir, 'errors.jsonl'), 'utf8').trim().split('\n')[0]).hook, 'first-step-card');
});

test('說明文件沒有卡的標記時放行，不輸出', () => {
  const logDir = tmp('log');
  const f = path.join(logDir, 'README.md');
  fs.writeFileSync(f, '# 沒有卡\n');
  const r = runHook('session-start-check.mjs', START, { SKILL_FLOW_LOG_DIR: logDir, SKILL_FLOW_CARD_FILE: f, SKILL_FLOW_MAP: noSkillsMap(logDir) });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, '');
});

// ---- 壓縮之後的交付與使用者提示（#669）----

const COMPACT = { ...START, source: 'compact' };

test('壓縮事件：主控重新收到流程第一步卡與警告（S1-11）', () => {
  const logDir = tmp('log');
  const home = tmp('home');
  const mapFile = path.join(logDir, 'map.json');
  fs.writeFileSync(mapFile, JSON.stringify({ enforce: true, skills: [{ name: 'x', skillMd: '~/nope/*/SKILL.md' }] }));
  const ctx = ctxOf(runHook('session-start-check.mjs', COMPACT, { SKILL_FLOW_LOG_DIR: logDir, SKILL_FLOW_MAP: mapFile, SKILL_FLOW_HOME: home, SKILL_FLOW_ROOT: home }));
  assert.match(ctx, /\[skill-flow 警告\]/);
  assert.ok(ctx.includes(readCard()));
});

test('壓縮事件：工作對話不收到卡', () => {
  const logDir = tmp('log');
  markWorker(logDir, { sessionId: 's573', source: 'session' });
  assert.equal(runHook('session-start-check.mjs', COMPACT, { SKILL_FLOW_LOG_DIR: logDir, SKILL_FLOW_MAP: noSkillsMap(logDir) }).stdout, '');
});

test('settings.json 的 SessionStart 比對含 compact，壓縮後才會觸發（S1-11）', () => {
  const s = JSON.parse(fs.readFileSync(path.join(root, '.claude/settings.json'), 'utf8'));
  const matchers = s.hooks.SessionStart.map((e) => e.matcher).join('|').split('|');
  for (const m of ['startup', 'resume', 'clear', 'compact']) assert.ok(matchers.includes(m), m);
});

test('使用者親自送出提示：輸出不含流程提醒（S1-12）', () => {
  const r = runHook('skip-flow.mjs', submit('把租屋前台納入 Phase 1'), { SKILL_FLOW_LOG_DIR: tmp('log') });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, '');
});

test('提示含 [skip-flow]：只交付授權說明，不含流程提醒', () => {
  const ctx = ctxOf(runHook('skip-flow.mjs', submit('放行 [skip-flow]'), { SKILL_FLOW_LOG_DIR: tmp('log') }));
  assert.match(ctx, /skill-flow：使用者寫了/);
  assert.ok(!ctx.includes('流程第一步卡'));
});

for (const [label, text] of [
  ['子代理的回報', 'x <agent-message from="a">完成了</agent-message>'],
  ['其他對話的訊息', 'Another Claude session sent a message: 請看一下'],
  ['其他對話的標籤', '<cross-session-message>hi</cross-session-message>'],
  ['背景通知', '<task-notification><status>done</status></task-notification>'],
  ['系統通知', '[SYSTEM NOTIFICATION] 背景工作結束'],
  ['system-reminder', '<system-reminder>提醒</system-reminder>'],
]) {
  test(`${label}送達時，不輸出任何內容`, () => {
    const r = runHook('skip-flow.mjs', submit(text), { SKILL_FLOW_LOG_DIR: tmp('log') });
    assert.equal(r.status, 0);
    assert.equal(r.stdout, '');
  });
}

test('有 agent_id 的事件（子代理）不輸出任何內容', () => {
  assert.equal(runHook('skip-flow.mjs', submit('做這個', { agent_id: 'ag1' }), { SKILL_FLOW_LOG_DIR: tmp('log') }).stdout, '');
});

test('工作對話內的工人不輸出任何內容（session 標記與 root 標記）', () => {
  const a = tmp('log');
  markWorker(a, { sessionId: 's573', source: 'session' });
  assert.equal(runHook('skip-flow.mjs', submit('做這個'), { SKILL_FLOW_LOG_DIR: a }).stdout, '');
  const b = tmp('log');
  markWorker(b, { source: 'root' });
  assert.equal(runHook('skip-flow.mjs', submit('做這個'), { SKILL_FLOW_LOG_DIR: b }).stdout, '');
});

test('出錯時放行：壞輸入、紀錄資料夾不可寫，結束碼 0，提示不被擋', () => {
  assert.equal(runHook('skip-flow.mjs', 'not json', { SKILL_FLOW_LOG_DIR: tmp('log') }).status, 0);
  const file = path.join(tmp('x'), 'afile');
  fs.writeFileSync(file, 'x');
  const r = runHook('skip-flow.mjs', submit('新需求'), { SKILL_FLOW_LOG_DIR: path.join(file, 'sub') });
  assert.equal(r.status, 0);
  assert.ok(!r.stdout.includes('"decision"'));
});

test('settings.json 的 UserPromptSubmit 與 SessionStart 找不到腳本時放行，enforce 仍是 true', () => {
  const s = JSON.parse(fs.readFileSync(path.join(root, '.claude/settings.json'), 'utf8'));
  for (const ev of ['UserPromptSubmit', 'SessionStart']) for (const e of s.hooks[ev]) for (const h of e.hooks) assert.match(h.command, /\|\| exit 0/);
  assert.equal(map.enforce, true);
});
