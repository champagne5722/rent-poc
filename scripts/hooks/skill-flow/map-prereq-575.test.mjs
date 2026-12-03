// #575 的測試：建立帶 wayfinder:map 標籤的 issue 之前，檢查 wayfinder 規定的前置 skill 載入過。
// 縫隙有三個：detectMapCreate（指令解析）、decideArtifacts（判斷）、artifact-gate 的 CLI（載入紀錄寫進暫存目錄）。
// 測試不呼叫真實的 GitHub。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { decideArtifacts, detectMapCreate } from './artifact-gate-lib.mjs';
import { checkCompletion, MAP_SECTIONS, WAYFINDER_PREREQS } from './completion-checks.mjs';
import { appendRecord, loadLogPath, loadMap } from './lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const GATE = path.join(here, 'artifact-gate.mjs');
const REAL_MAP = loadMap();
const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `skill-flow-575-${name}-`));
const readJsonl = (file) => fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const bash = (command, extra = {}) => ({ session_id: 's1', hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, ...extra });

const MAP_CMD = 'gh issue create -R champagne5722/rent-poc --title "租屋前台" --label wayfinder:map --body-file /tmp/map.md';
const CHILD_CMD = 'gh issue create -R champagne5722/rent-poc --title "盤點" --label wayfinder:research --body b';
const decide = (command, loaded, over = {}, map = REAL_MAP) =>
  decideArtifacts(bash(command), map, { role: 'controller', hasLoaded: (s) => loaded.includes(s), loadUnreadable: () => false, ...over })[0];

test('detectMapCreate：--label、-l、等號、逗號分隔、gh api 的 labels 欄位都認得，內文與其他標籤不算', () => {
  for (const cmd of [
    'gh issue create --title t --label wayfinder:map',
    'gh issue create --title t -l wayfinder:map',
    'gh issue create --title t --label=wayfinder:map',
    'gh issue create --title t --label "ready-for-agent,wayfinder:map"',
    "gh issue create --title t --label 'wayfinder:map' --body b",
    'gh api repos/a/b/issues -f title=t -f "labels[]=wayfinder:map"',
    'gh api repos/a/b/issues -X POST -F labels=wayfinder:map',
  ]) assert.equal(detectMapCreate(cmd), true, cmd);
  for (const cmd of [
    CHILD_CMD,
    'gh issue create --title t --label ready-for-agent',
    'gh issue create --title "wayfinder:map" --body "這張票屬於 wayfinder:map 地圖"',
    'gh issue create --title t --label wayfinder:mapping',
    'gh issue edit 5 --add-label wayfinder:map',
  ]) assert.equal(detectMapCreate(cmd), false, cmd);
});

test('標準來自同一處：WAYFINDER_PREREQS 是 grilling（或 grill-with-docs）與 domain-modeling', () => {
  assert.deepEqual(WAYFINDER_PREREQS.map((g) => g.any), [['grilling', 'grill-with-docs'], ['domain-modeling']]);
  for (const g of WAYFINDER_PREREQS) assert.ok(g.role.length > 0);
});

test('完成檢查表的 wayfinder 項目用同一份標準：缺 grilling 與 domain-modeling 列出，grill-with-docs 也算', async () => {
  const body = MAP_SECTIONS.map((s) => `## ${s}\n\nx`).join('\n\n');
  const mapIssue = { number: 7, body, state: 'OPEN', labels: ['wayfinder:map'], parent: null, blockedBy: [], blocking: [] };
  const run = (loaded) => checkCompletion({ skill: 'wayfinder', report: '產出物：#7', fetchIssue: async () => mapIssue, loaded });
  const none = await run([]);
  assert.equal(none.ok, false);
  assert.ok(none.missing.some((m) => m.includes('「grilling」')));
  assert.ok(none.missing.some((m) => m.includes('「domain-modeling」')));
  assert.equal((await run(['grilling', 'domain-modeling'])).ok, true);
  assert.equal((await run(['grill-with-docs', 'domain-modeling'])).ok, true);
  assert.equal((await run(['grill-with-docs'])).ok, false);
});

for (const enforce of [true, false]) {
  const blocked = enforce ? 'block' : 'warn';
  const map = { ...REAL_MAP, enforce };

  test(`enforce=${enforce}：重放來源事件，只載入 wayfinder 就建地圖 issue，${enforce ? '擋下' : '只記錄'}，訊息寫出缺哪一個與作用`, () => {
    const r = decide(MAP_CMD, ['wayfinder'], {}, map);
    assert.equal(r.action, blocked);
    assert.equal(r.reason, 'map-prereq-missing');
    assert.match(r.message, /缺少 `grilling` 或 `grill-with-docs`：步驟 1：逐題定案這張地圖的目的地/);
    assert.match(r.message, /缺少 `domain-modeling`：步驟 1：整理這張地圖用到的領域用詞/);
    assert.doesNotMatch(r.message, /缺少 `wayfinder`/);
    assert.match(r.message, /`\[skip-flow\]`/);
    assert.ok(r.message.length <= 1500);
  });

  test(`enforce=${enforce}：缺 wayfinder 本身時也列出`, () => {
    const r = decide(MAP_CMD, ['grilling', 'domain-modeling'], {}, map);
    assert.equal(r.action, blocked);
    assert.match(r.message, /缺少 `wayfinder`：立地圖的流程本身/);
    assert.doesNotMatch(r.message, /缺少 `grilling`/);
  });
}

test('三項都載入後建地圖 issue 放行：grilling 或 grill-with-docs 都行', () => {
  for (const loaded of [['wayfinder', 'grilling', 'domain-modeling'], ['wayfinder', 'grill-with-docs', 'domain-modeling']]) {
    const r = decide(MAP_CMD, loaded);
    assert.deepEqual([r.action, r.reason, r.op], ['allow', 'map-prereqs-loaded', true]);
  }
});

test('建一般的子票不受影響：只載入 wayfinder 或 to-tickets 仍放行，沒載入任何負責 skill 照舊擋下', () => {
  assert.equal(decide(CHILD_CMD, ['wayfinder']).action, 'allow');
  assert.equal(decide(CHILD_CMD, ['to-tickets']).action, 'allow');
  assert.equal(decide('gh issue create --title t --body "提到 wayfinder:map"', ['wayfinder']).action, 'allow');
  assert.equal(decide(CHILD_CMD, []).reason, 'skill-not-loaded');
});

test('載入紀錄讀不到時放行並留註記，不擋下', () => {
  const r = decide(MAP_CMD, [], { loadUnreadable: () => true });
  assert.deepEqual([r.action, r.reason], ['note', 'load-log-unreadable']);
});

test('一個指令建兩張 issue：地圖被擋、子票放行，各留一筆', () => {
  const r = decideArtifacts(bash(`${MAP_CMD} && ${CHILD_CMD}`), REAL_MAP, { role: 'controller', hasLoaded: (s) => s === 'wayfinder', loadUnreadable: () => false });
  assert.deepEqual(r.map((x) => x.action), ['block', 'allow']);
});

// ---- CLI 層 ----

function runGate(event, { loads = [], logDir = tmp('log'), env = {} } = {}) {
  for (const skill of loads) appendRecord(loadLogPath(logDir, event.session_id), { type: 'load', skill, agent_id: null, session_id: event.session_id });
  const r = spawnSync(process.execPath, [GATE], { input: JSON.stringify(event), encoding: 'utf8', env: { ...process.env, SKILL_FLOW_LOG_DIR: logDir, ...env } });
  const file = path.join(logDir, `${event.session_id}.decisions.jsonl`);
  return { ...r, records: fs.existsSync(file) ? readJsonl(file) : [], logDir };
}

test('CLI 重放來源事件：只載入 wayfinder，結束碼 2，紀錄有原因代碼，不含指令全文', () => {
  const r = runGate(bash(MAP_CMD), { loads: ['wayfinder'] });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /缺少 `domain-modeling`/);
  const rec = r.records.at(-1);
  assert.deepEqual([rec.type, rec.reason, rec.action], ['artifact', 'map-prereq-missing', 'block']);
  assert.ok(!JSON.stringify(r.records).includes('租屋前台'));
});

test('CLI：三項都載入放行；一般子票放行', () => {
  const ok = runGate(bash(MAP_CMD), { loads: ['wayfinder', 'grilling', 'domain-modeling'] });
  assert.equal(ok.status, 0);
  assert.equal(ok.records.at(-1).reason, 'map-prereqs-loaded');
  const child = runGate(bash(CHILD_CMD), { loads: ['wayfinder'] });
  assert.equal(child.status, 0);
  assert.equal(child.records.at(-1).reason, 'loaded');
});

test('CLI：使用者的 [skip-flow] 放行一次，授權用掉後再擋', () => {
  const logDir = tmp('log');
  appendRecord(path.join(logDir, 's1.skip-flow.jsonl'), { type: 'skip-flow-grant', session_id: 's1', id: 'g1', ts: new Date().toISOString() });
  assert.equal(runGate(bash(MAP_CMD), { loads: ['wayfinder'], logDir }).status, 0);
  assert.equal(runGate(bash(MAP_CMD), { logDir }).status, 2);
});

test('CLI：讀不到載入紀錄、對照表壞掉、輸入壞掉時一律放行並留紀錄', () => {
  const logDir = tmp('log');
  fs.mkdirSync(loadLogPath(logDir, 's1')); // 載入紀錄的路徑是資料夾，讀取會失敗
  const unreadable = runGate(bash(MAP_CMD), { logDir });
  assert.equal(unreadable.status, 0);
  assert.equal(unreadable.records.at(-1).reason, 'load-log-unreadable');
  const badMap = path.join(logDir, 'bad.json');
  fs.writeFileSync(badMap, JSON.stringify({ enforce: true, skills: [null] }));
  assert.equal(runGate(bash(MAP_CMD), { env: { SKILL_FLOW_MAP: badMap } }).status, 0);
  const garbage = spawnSync(process.execPath, [GATE], { input: 'not json', encoding: 'utf8', env: { ...process.env, SKILL_FLOW_LOG_DIR: tmp('log') } });
  assert.equal(garbage.status, 0);
});

test('說明文件寫明建地圖 issue 的前置檢查', () => {
  const readme = fs.readFileSync(path.join(here, 'README.md'), 'utf8');
  assert.match(readme, /### 建地圖 issue 的前置檢查（#575）/);
  assert.match(readme, /map-prereq-missing/);
  assert.match(readme, /WAYFINDER_PREREQS/);
});
