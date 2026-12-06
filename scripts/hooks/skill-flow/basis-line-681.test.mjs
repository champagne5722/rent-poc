// #681 的測試：S2-05 規格與票必須標出依據（「依據的決定：」那一行）。
// 接縫：artifact-gate.mjs（PreToolUse，建 issue）與 runCheck 加 createBasisLineCheck。
// GitHub 與決策紀錄的查詢一律注入假的結果，不連線。紀錄寫進暫存目錄。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { basisLine, createBasisLineCheck, parseBasis } from './basis-line-checks.mjs';
import { GithubUnavailable, runCheck } from './check-lib.mjs';
import { appendRecord, decisionLogPath, errorLogPath, loadLogPath } from './lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const GATE = path.join(here, 'artifact-gate.mjs');
const REAL_MAP = JSON.parse(fs.readFileSync(path.join(here, 'skill-map.json'), 'utf8'));
const mapWith = (status, enforce = true) => ({ ...REAL_MAP, enforce, checks: { 'S2-05': { status } } });
const readJsonl = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

function setup(skill = 'to-tickets') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-681-'));
  if (skill) appendRecord(loadLogPath(dir, 's1'), { type: 'load', skill, agent_id: null });
  return { dir, env: { ...process.env, SKILL_FLOW_LOG_DIR: dir } };
}
const create = (body, title = 'S2-05 規格、票與設計圖必須標出依據') => ({
  session_id: 's1',
  hook_event_name: 'PreToolUse',
  tool_name: 'Bash',
  tool_input: { command: `gh issue create -R champagne5722/rent-poc --title "${title}" --body-file - <<'EOF'\n${body}\nEOF` },
});
const fakes = (issues = [658, 675], adrs = ['0009']) => ({
  issueExists: async (n) => issues.includes(n),
  adrExists: (id) => adrs.includes(id),
});
const decisions = (dir) => readJsonl(decisionLogPath(dir, 's1')).filter((d) => d.check === 'S2-05');

// 真實事件：#681 的本文有「依據的決定：」那一行，2026-12-05 之前建的票沒有。
const WITHOUT = '## Parent\n\n#658\n\n## What to build\n\n規格與票寫明依據哪幾份決定。';
const WITH = (line) => `## Parent\n\n#658\n\n依據的決定：${line}\n\n## What to build\n\n規格與票寫明依據哪幾份決定。`;

test('#681 本文格式：沒有「依據的決定：」那一行的票被擋下，訊息寫出缺哪一項與怎麼補', async () => {
  const { env } = setup();
  const r = await runCheck(createBasisLineCheck(fakes()), create(WITHOUT), mapWith('block'), { env });
  assert.equal(r.action, 'block');
  assert.equal(r.reason, 'no-basis-line');
  assert.match(r.message, /S2-05/);
  assert.match(r.message, /依據的決定：/);
  assert.match(r.message, /補法/);
  assert.match(r.message, /整個指令沒有執行/);
});

test('#681 本文格式：那一行是空的，被擋下', async () => {
  const { env } = setup();
  const r = await runCheck(createBasisLineCheck(fakes()), create(WITH('')), mapWith('block'), { env });
  assert.equal(r.action, 'block');
  assert.equal(r.reason, 'basis-line-empty');
});

test('#681 本文格式：列出的票查不到，被擋下並寫出票號', async () => {
  const { env } = setup();
  const r = await runCheck(createBasisLineCheck(fakes()), create(WITH('#658，#9999')), mapWith('block'), { env });
  assert.equal(r.action, 'block');
  assert.equal(r.reason, 'basis-issue-not-found');
  assert.match(r.message, /#9999/);
});

test('#681 本文格式：列出的決策紀錄查不到，被擋下並寫出編號', async () => {
  const { env } = setup();
  const r = await runCheck(createBasisLineCheck(fakes()), create(WITH('#658，ADR-0777')), mapWith('block'), { env });
  assert.equal(r.action, 'block');
  assert.equal(r.reason, 'basis-adr-not-found');
  assert.match(r.message, /ADR-0777/);
});

test('#681 照規則做：票號與決策紀錄都查得到，放行', async () => {
  const { env, dir } = setup();
  const r = await runCheck(createBasisLineCheck(fakes()), create(WITH('#658，#675，ADR-0009')), mapWith('block'), { env });
  assert.equal(r.action, 'allow');
  assert.equal(r.reason, 'basis-ok');
  assert.equal(decisions(dir)[0].action, 'allow');
});

test('#681 照規則做：「依據的決定：沒有」放行', async () => {
  const { env } = setup();
  const r = await runCheck(createBasisLineCheck(fakes()), create(WITH('沒有')), mapWith('block'), { env });
  assert.equal(r.action, 'allow');
});

test('#681 照規則做：粗體標籤與「檢查清單 S2-05」這類說明文字照常放行', async () => {
  const { env } = setup();
  const body = '**依據的決定**：#658，檢查清單 S2-05\n\n內容';
  const r = await runCheck(createBasisLineCheck(fakes()), create(body), mapWith('block'), { env });
  assert.equal(r.action, 'allow');
});

test('#681 查不到 GitHub：放行並留紀錄', async () => {
  const { env, dir } = setup();
  const deps = { issueExists: async () => { throw new GithubUnavailable(); }, adrExists: () => true };
  const r = await runCheck(createBasisLineCheck(deps), create(WITH('#658')), mapWith('block'), { env });
  assert.equal(r.action, 'note');
  assert.equal(r.reason, 'github-unavailable');
  assert.equal(readJsonl(errorLogPath(dir)).length, 1);
});

test('#681 沒載入 to-spec 與 to-tickets 的建 issue 不適用（例如 wayfinder 的地圖）', async () => {
  const { env } = setup('wayfinder');
  const r = await runCheck(createBasisLineCheck(fakes()), create(WITHOUT), mapWith('block'), { env });
  assert.equal(r.action, 'allow');
  assert.equal(r.reason, 'not-spec-or-ticket');
});

test('#681 不是建 issue 的指令不適用', async () => {
  const { env } = setup();
  const ev = { session_id: 's1', hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'gh issue comment 1 --body hi' } };
  const r = await runCheck(createBasisLineCheck(fakes()), ev, mapWith('block'), { env });
  assert.equal(r.reason, 'not-issue-create');
});

test('#681 內文是變數時讀不到，放行', async () => {
  const { env } = setup();
  const ev = { session_id: 's1', hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'gh issue create --title t --body "$BODY"' } };
  const r = await runCheck(createBasisLineCheck(fakes()), ev, mapWith('block'), { env });
  assert.equal(r.action, 'allow');
  assert.equal(r.reason, 'body-unreadable');
});

test('#681 狀態是 log-only：缺那一行只記錄不擋下', async () => {
  const { env, dir } = setup();
  const r = await runCheck(createBasisLineCheck(fakes()), create(WITHOUT), mapWith('log-only'), { env });
  assert.equal(r.action, 'warn');
  assert.equal(decisions(dir)[0].action, 'warn');
});

test('對照表登記 S2-05 的狀態是 block（試跑：建 issue 擋下 17 筆、規格改本文擋下 19 筆，經判斷都是該擋）', () => {
  assert.equal(REAL_MAP.checks['S2-05'].status, 'block');
});

test('basisLine 與 parseBasis 的解析', () => {
  assert.equal(basisLine('abc\n依據的決定：#1，ADR-0002\nx'), '#1，ADR-0002');
  assert.equal(basisLine('沒有這一行'), null);
  assert.deepEqual(parseBasis('#658，#675，ADR-9，ADR-0009'), { issues: [658, 675], adrs: ['0009'], none: false });
  assert.equal(parseBasis('沒有。').none, true);
});

// 接縫：artifact-gate.mjs 的行程。依據的決定寫「沒有」或缺少，兩種都不需要連線。
function gate(t, body, status) {
  const mapPath = path.join(t.dir, 'map.json');
  fs.writeFileSync(mapPath, JSON.stringify(mapWith(status)));
  const env = { ...t.env, SKILL_FLOW_MAP: mapPath };
  delete env.CI;
  return spawnSync('node', [GATE], { input: JSON.stringify(create(body)), encoding: 'utf8', env });
}

test('#681 artifact-gate：狀態 block，缺那一行的建 issue 結束碼 2', () => {
  const t = setup();
  const r = gate(t, WITHOUT, 'block');
  assert.equal(r.status, 2);
  assert.match(r.stderr, /S2-05/);
  assert.equal(decisions(t.dir)[0].reason, 'no-basis-line');
});

test('#681 artifact-gate：狀態 block，寫「沒有」的建 issue 放行', () => {
  const t = setup();
  const r = gate(t, WITH('沒有'), 'block');
  assert.equal(r.status, 0);
});

// 試跑的真實事件（2026-12-06 判斷為誤擋）：規格 #658 用標題「### 依據的決定」加清單。
test('#681 試跑誤擋 9b1cf655（規格 #658）：標題加清單的寫法放行', async () => {
  const { env } = setup();
  const body = '## Further Notes\n\n### 依據的決定\n\n- 票：#658、#675\n- 決策紀錄：沒有。\n\n### 其他\n內容';
  const r = await runCheck(createBasisLineCheck(fakes()), create(body), mapWith('block'), { env });
  assert.equal(r.action, 'allow');
  assert.equal(r.reason, 'basis-ok');
});

test('#681 標題寫法：標題底下沒有任何東西，仍被擋下', async () => {
  const { env } = setup();
  const r = await runCheck(createBasisLineCheck(fakes()), create('### 依據的決定\n\n### 其他\n內容'), mapWith('block'), { env });
  assert.equal(r.reason, 'basis-line-empty');
});

// 試跑的真實事件（誤擋）：#611 以 --parent 建在地圖 #610 底下。
const withParent = (body) => {
  const ev = create(body);
  ev.tool_input.command = ev.tool_input.command.replace('gh issue create', 'gh issue create --parent 610');
  return ev;
};
test('#681 試跑誤擋 c5f3be54（#611）：上層票是地圖的子票放行', async () => {
  const { env } = setup();
  const deps = { ...fakes(), fetchParent: async () => ({ labels: ['wayfinder:map'] }) };
  const r = await runCheck(createBasisLineCheck(deps), withParent(WITHOUT), mapWith('block'), { env });
  assert.equal(r.action, 'allow');
  assert.equal(r.reason, 'map-child');
});

test('#681 上層票不是地圖（規格拆出的票）仍要有那一行', async () => {
  const { env } = setup();
  const deps = { ...fakes(), fetchParent: async () => ({ labels: [] }) };
  const r = await runCheck(createBasisLineCheck(deps), withParent(WITHOUT), mapWith('block'), { env });
  assert.equal(r.reason, 'no-basis-line');
});

test('#681 查不到上層票：放行並留紀錄', async () => {
  const { env } = setup();
  const deps = { ...fakes(), fetchParent: async () => { throw new GithubUnavailable(); } };
  const r = await runCheck(createBasisLineCheck(deps), withParent(WITHOUT), mapWith('block'), { env });
  assert.equal(r.reason, 'github-unavailable');
  assert.equal(r.action, 'note');
});

test('#681 artifact-gate：狀態 log-only，缺那一行放行並留紀錄', () => {
  const t = setup();
  const r = gate(t, WITHOUT, 'log-only');
  assert.equal(r.status, 0);
  assert.equal(decisions(t.dir)[0].action, 'warn');
});
