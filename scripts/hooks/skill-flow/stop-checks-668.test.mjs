// #668 的測試：S1-06 主控結束回合時逐列檢查證明登記表，以及結束回合共用的入口。接縫是 runStopChecks。
// GitHub 的查詢一律注入假的結果，不連線。紀錄寫進暫存目錄（SKILL_FLOW_LOG_DIR）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { extractProofActivities } from './activity.mjs';
import { GithubUnavailable } from './check-lib.mjs';
import { createFileStore, decide } from './completion-gate.mjs';
import { appendRecord, baseRecord, decisionLogPath, loadLogPath } from './lib.mjs';
import { createProofChecks, parseProofRegistry } from './proof-checks.mjs';
import { handlePrompt } from './skip-flow.mjs';
import { blocksThisTurn, runStopChecks } from './stop-lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const REAL_MAP = JSON.parse(fs.readFileSync(path.join(here, 'skill-map.json'), 'utf8'));
const mapBlock = { ...REAL_MAP, enforce: true, checks: { ...REAL_MAP.checks, 'S1-06': { status: 'block' }, 'S2-01': { status: 'log-only' }, 'S2-03': { status: 'log-only' } } };
const mapLog = { ...REAL_MAP, enforce: true, checks: { ...REAL_MAP.checks, 'S1-06': { status: 'log-only' }, 'S2-01': { status: 'log-only' }, 'S2-03': { status: 'log-only' } } };

const setup = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-668-'));
  return { dir, env: { ...process.env, SKILL_FLOW_LOG_DIR: dir } };
};
const readJsonl = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const SID = 's668';
const stop = (extra = {}) => ({ session_id: SID, hook_event_name: 'Stop', cwd: '/repo', ...extra });
const activity = (dir, kind, extra = {}) => appendRecord(loadLogPath(dir, SID), { ...baseRecord('activity', stop()), kind, ...extra });

const REGISTRY = [
  '# 證明登記表',
  '',
  '| 使用者要看的證明 | 從哪裡產生 | 什麼時候必須更新 | 怎樣算過期 | 成品的位置 | 更新步驟的位置 |',
  '| -- | -- | -- | -- | -- | -- |',
  '| 專案進度，含「做到哪」 | 票 | 票的狀態一改 | 對不上 | Sheets | `docs/agents/pm-dashboard.md` |',
  '| 高層設計圖 | 決策紀錄 | 決定一改 | 比決定舊 | 設計圖冊 | `docs/design-atlas/README.md` |',
  '| 產品 demo | 程式碼 | Done 時 | 看不到 | Cloud Run | `docs/deployment.md` |',
  '| 出錯紀錄：每次出錯屬於哪一類 | 尚未補齊 | 尚未補齊 | 尚未補齊 | 尚未建立 | 尚未補齊 |',
  '| 查核報告 | 決定查核 | 交給使用者之前 | 改過 | 尚未建立 | 尚未補齊 |',
  '',
  '## 生效狀態',
].join('\n');

const ATLAS = (rows) =>
  ['# rent-poc 設計圖冊', '', '## 目錄', '', '| 編號 | 分類 | 標題 | 回答的問題 | 狀態 | 來源檔 | 依據 |', '| -- | -- | -- | -- | -- | -- | -- |', ...rows, ''].join('\n');
const ROW = (id, basis) => `| ${id} | 工作流程 | 標題 | 問題 | 定案 | \`docs/x\` | ${basis} |`;
const DECISION_ATLAS = { body: ['【定案】照建議。', '圖的答案：畫，放圖冊。使用者原話：「畫，放圖冊」'].join('\n') };

const make = ({ comments = {}, atlas = ATLAS([]), unavailable = false } = {}) => {
  const checks = createProofChecks({
    readRegistry: () => REGISTRY,
    fetchComments: (n) => {
      if (unavailable) throw new GithubUnavailable();
      if (!(n in comments)) throw new GithubUnavailable('沒有假資料');
      return comments[n];
    },
    readAtlas: () => atlas,
    // S2-02（#678）已是 block：注入一份「圖與頁面都新」的假資料，不讀真的 repo
    fresh: { readReadme: () => '## 目錄\n', readPage: () => '（0 張）', diagramTime: () => null, adrTime: () => null, ticketTime: () => null, folderTime: () => null },
  });
  return [checks.s106];
};

// ---------- 登記表 ----------
test('解析登記表：缺「成品的位置」或「更新步驟的位置」的列還沒生效', () => {
  const rows = parseProofRegistry(REGISTRY);
  assert.deepEqual(
    rows.map((r) => [r.name, r.inEffect]),
    [
      ['專案進度，含「做到哪」', true],
      ['高層設計圖', true],
      ['產品 demo', true],
      ['出錯紀錄：每次出錯屬於哪一類', false],
      ['查核報告', false],
    ],
  );
});

test('對照表登記 S1-06 的狀態是 block（試跑 41485 筆，擋下 0 筆）', () => {
  assert.equal(REAL_MAP.checks['S1-06'].status, 'block');
});

test('這個 repo 的證明登記表：目前五列生效（#688）', () => {
  const text = fs.readFileSync(path.join(here, '../../../docs/agents/proof-registry.md'), 'utf8');
  assert.deepEqual(
    parseProofRegistry(text).filter((r) => r.inEffect).map((r) => r.name.slice(0, 4)),
    ['專案進度', '高層設計', '產品 d', '出錯紀錄', '查核報告'],
  );
});

// ---------- 會被擋下的案例 ----------
test('關 #605 時：答「畫，放圖冊」的票，圖不在圖冊的目錄，主控結束回合，擋下', async () => {
  const { dir, env } = setup();
  activity(dir, 'issue-close', { issue: 605 });
  activity(dir, 'progress-update');
  const r = await runStopChecks(stop(), mapBlock, make({ comments: { 605: [DECISION_ATLAS] } }), { env });
  assert.equal(r.block, true);
  assert.match(r.message, /S1-06/);
  assert.match(r.message, /#605/);
  assert.match(r.message, /補法/);
  const d = readJsonl(decisionLogPath(dir, SID));
  assert.equal(d[0].check, 'S1-06');
  assert.equal(d[0].reason, 'not-in-atlas');
  assert.equal(d[0].action, 'block');
});

test('對話合併過 PR、之後沒寫試算表，結束回合：S2-01 還是 log-only 時專案進度列放行（block 的案例在 progress-677.test.mjs）', async () => {
  for (const kind of ['issue-create', 'issue-close', 'decision-comment', 'pr-merge', 'worker-done']) {
    const { dir, env } = setup();
    activity(dir, kind, kind === 'issue-close' ? { issue: 1 } : {});
    const r = await runStopChecks(stop(), mapBlock, make({ comments: { 1: [] } }), { env });
    assert.equal(r.block, false, kind);
    assert.equal(readJsonl(decisionLogPath(dir, SID))[0].reason, 'all-rows-ok');
  }
});

test('圖冊目錄有不在白名單、對不到答案的列，而且這個對話動過那一列的依據，結束回合擋下', async () => {
  const { dir, env } = setup();
  activity(dir, 'decision-comment', { issue: 700 });
  const r = await runStopChecks(stop(), mapBlock, make({ atlas: ATLAS([ROW('D-99', '#700')]), comments: { 700: [] } }), { env });
  assert.equal(r.block, true);
  assert.match(r.message, /D-99/);
  assert.equal(readJsonl(decisionLogPath(dir, SID))[0].reason, 'no-atlas-answer');
});

// ---------- [skip-flow] 與同一回合最多擋 2 次 ----------
// 這個對話送過 #700 的定案留言，所以依據含 #700 的目錄列算相關（#1346：高層設計圖只查這個對話動過的列）
const blockedSetup = () => {
  const s = setup();
  activity(s.dir, 'decision-comment', { issue: 700 });
  return s;
};
// 專案進度列目前沒有條件，擋下的案例用圖冊目錄有一列對不到答案
const blocking = () => make({ atlas: ATLAS([ROW('D-99', '#700')]), comments: { 700: [] } });

test('[skip-flow] 放行一次：使用者寫標記後，下一次被擋下的結束回合放行，再下一次照常擋下', async () => {
  const { dir, env } = blockedSetup();
  const checks = blocking();
  handlePrompt(dir, { session_id: SID, hook_event_name: 'UserPromptSubmit', prompt: '放行 [skip-flow]' });
  const first = await runStopChecks(stop(), mapBlock, checks, { env });
  assert.equal(first.block, false);
  const second = await runStopChecks(stop(), mapBlock, checks, { env });
  assert.equal(second.block, true, '授權用掉了');
  const d = readJsonl(decisionLogPath(dir, SID));
  assert.ok(d.some((x) => x.reason === 'skip-flow-release' && x.action === 'note'));
});

test('同一回合第 3 次放行並留紀錄，原因代號是超過次數的放行；使用者回覆後重新計算', async () => {
  const { dir, env } = blockedSetup();
  const checks = blocking();
  assert.equal((await runStopChecks(stop(), mapBlock, checks, { env })).block, true);
  assert.equal((await runStopChecks(stop(), mapBlock, checks, { env })).block, true);
  const third = await runStopChecks(stop(), mapBlock, checks, { env });
  assert.equal(third.block, false);
  const d = readJsonl(decisionLogPath(dir, SID));
  assert.equal(d.filter((x) => x.reason === 'stop-limit-release').length, 1);
  assert.equal(d.find((x) => x.reason === 'stop-limit-release').action, 'note');
  assert.equal(blocksThisTurn(readJsonl(loadLogPath(dir, SID))), 2);
  activity(dir, 'user-reply');
  assert.equal((await runStopChecks(stop(), mapBlock, checks, { env })).block, true, '新的回合重新計算');
});

// ---------- 照規則做而放行 ----------
test('照規則做：關了答「畫，放圖冊」的票、圖冊目錄有那一列、也更新了專案進度，放行', async () => {
  const { dir, env } = setup();
  activity(dir, 'issue-close', { issue: 605 });
  activity(dir, 'progress-update');
  const r = await runStopChecks(stop(), mapBlock, make({ comments: { 605: [DECISION_ATLAS] }, atlas: ATLAS([ROW('D-13', '#605')]) }), { env });
  assert.equal(r.block, false);
  const d = readJsonl(decisionLogPath(dir, SID));
  assert.equal(d[0].action, 'allow');
  assert.equal(d[0].reason, 'all-rows-ok');
});

test('這個對話什麼都沒做：放行', async () => {
  const { dir, env } = setup();
  assert.equal((await runStopChecks(stop(), mapBlock, make(), { env })).block, false);
  assert.equal(readJsonl(decisionLogPath(dir, SID))[0].action, 'allow');
});

// ---------- 查不到 GitHub、狀態、範圍 ----------
test('查不到 GitHub：放行並留紀錄', async () => {
  const { dir, env } = setup();
  activity(dir, 'issue-close', { issue: 605 });
  activity(dir, 'progress-update');
  const r = await runStopChecks(stop(), mapBlock, make({ unavailable: true }), { env });
  assert.equal(r.block, false);
  const d = readJsonl(decisionLogPath(dir, SID));
  assert.equal(d[0].reason, 'github-unavailable');
  assert.equal(d[0].action, 'note');
});

test('狀態是 log-only：違規只記錄，不擋下', async () => {
  const { dir, env } = blockedSetup();
  const r = await runStopChecks(stop(), mapLog, blocking(), { env });
  assert.equal(r.block, false);
  const d = readJsonl(decisionLogPath(dir, SID));
  assert.equal(d[0].action, 'warn');
  assert.equal(d[0].status, 'log-only');
  assert.equal(blocksThisTurn(readJsonl(loadLogPath(dir, SID))), 0, '只記錄時不算擋下的次數');
});

test('子代理的結束回合與還沒結束的回覆不查', async () => {
  const { dir, env } = blockedSetup();
  assert.equal((await runStopChecks(stop({ agent_id: 'a1' }), mapBlock, blocking(), { env })).block, false);
  assert.equal((await runStopChecks(stop({ turn_end: false }), mapBlock, blocking(), { env })).block, false);
  assert.deepEqual(readJsonl(decisionLogPath(dir, SID)).filter((x) => x.action === 'block'), []);
});

test('關票之前只查每次都查的列，不查專案進度', async () => {
  const { dir, env } = blockedSetup();
  const close = { session_id: SID, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'gh issue close 1' }, cwd: '/repo' };
  const ctx = { records: () => readJsonl(loadLogPath(dir, SID)), env };
  const bad = await make({ atlas: ATLAS([ROW('D-99', '#700')]), comments: { 700: [] } })[0].evaluate(close, ctx);
  assert.equal(bad.violation, true);
  assert.equal(bad.reason, 'no-atlas-answer');
  const ok = await make()[0].evaluate(close, ctx);
  assert.equal(ok.violation, false);
});

test('其他檢查接上同一個入口：次數與 [skip-flow] 共用', async () => {
  const { env } = setup();
  const other = { id: 'R-99', evaluate: () => ({ violation: true, reason: 'demo', message: '另一道檢查擋下。' }) };
  const m = { ...mapBlock, checks: { ...mapBlock.checks, 'R-99': { status: 'block' } } };
  assert.equal((await runStopChecks(stop(), m, [other], { env })).block, true);
  assert.equal((await runStopChecks(stop(), m, [other, ...blocking()], { env })).block, true);
  assert.equal((await runStopChecks(stop(), m, [other], { env })).block, false, '兩道檢查合計最多擋 2 次');
});

// ---------- 活動的偵測 ----------
const bash = (command) => ({ session_id: SID, hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command }, cwd: '/repo' });
const tool = (name) => ({ session_id: SID, hook_event_name: 'PostToolUse', tool_name: name, tool_input: {} });
const kinds = (event) => extractProofActivities(event, REAL_MAP).map((a) => (a.issue ? `${a.kind}:${a.issue}` : a.kind));

test('活動偵測：開票、關票、定案留言、合併 PR、更新進度的工具', () => {
  assert.deepEqual(kinds(bash('gh issue create --title x --body y')), ['issue-create']);
  assert.deepEqual(kinds(bash('gh issue close 605 -R champagne5722/rent-poc')), ['issue-close:605']);
  assert.deepEqual(kinds(bash("gh issue comment 605 --body '【定案】照建議'")), ['comment-issue:605', 'decision-comment:605']);
  assert.deepEqual(kinds(bash("gh issue comment 605 --body '一般留言'")), ['comment-issue:605']);
  // #673：定案留言多記票號（R-04 用）
  assert.deepEqual(kinds(bash('gh pr merge 12 --squash')), ['pr-merge']);
  assert.deepEqual(kinds(bash('ls')), []);
  assert.deepEqual(kinds(tool('ArtifactData')), ['progress-update']);
  assert.deepEqual(kinds(tool('mcp__549ab070-2536-4d52-86cf-73f88fc43b45__update_values')), ['progress-update']);
  assert.deepEqual(kinds(tool('Read')), []);
});

// ---------- 完成檢查的入口 ----------
test('完成檢查的入口：主控的結束回合照 S1-06 查；工人回報完成記一筆 worker-done', async () => {
  const { dir } = setup();
  const store = createFileStore(dir);
  const seen = [];
  const stopChecks = async (e) => {
    seen.push(e.hook_event_name);
    return { block: true, message: '擋下的訊息' };
  };
  const mapPath = path.join(here, 'skill-map.json');
  const r = await decide(stop(), { store, stopChecks, mapPath });
  assert.deepEqual(r, { block: true, message: '擋下的訊息' });
  const sub = await decide({ session_id: SID, hook_event_name: 'SubagentStop', agent_id: 'w1', last_assistant_message: '完成' }, { store, stopChecks, mapPath });
  assert.equal(sub.block, false);
  assert.deepEqual(seen, ['Stop'], '工人的 SubagentStop 不走結束回合的檢查');
  const a = readJsonl(loadLogPath(dir, SID)).filter((x) => x.type === 'activity');
  assert.deepEqual(a.map((x) => [x.kind, x.agent_id]), [['worker-done', null]]);
});
