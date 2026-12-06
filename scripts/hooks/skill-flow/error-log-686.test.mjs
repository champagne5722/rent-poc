// #686 的測試：S2-09 出錯紀錄，以及回顧之後的檢查。接縫是 runStopChecks（結束回合）、extractProofActivities（活動偵測）、checkCompletion（retro 的完成檢查）。
// 另有兩個查出錯紀錄文件本身的測試：欄位與狀態的規則，以及「加一道檢查」寫的案例名稱在測試裡找得到。
// 出錯紀錄的讀取一律注入假的內容，不讀 repo（只有查文件本身的測試讀）。紀錄寫進暫存目錄（SKILL_FLOW_LOG_DIR）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { extractProofActivities } from './activity.mjs';
import { checkCompletion } from './completion-checks.mjs';
import errorLogCheckModule from './error-log-check-s2-09.mjs';
import {
  CATEGORIES,
  COLUMNS,
  HANDLINGS,
  NOT_YET,
  STATUSES,
  createErrorLogCheck,
  entryOf,
  groupOf,
  parseErrorLog,
  pointsTo,
  retroComments,
} from './error-log-checks.mjs';
import { appendRecord, baseRecord, decisionLogPath, loadLogPath } from './lib.mjs';
import { createStopChecks } from './stop-checks.mjs';
import { runStopChecks } from './stop-lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(here, '../../..');
const REAL_MAP = JSON.parse(fs.readFileSync(path.join(here, 'skill-map.json'), 'utf8'));
const mapBlock = { ...REAL_MAP, enforce: true, checks: { ...REAL_MAP.checks, 'S2-09': { status: 'block' } } };
const mapLog = { ...REAL_MAP, enforce: true, checks: { ...REAL_MAP.checks, 'S2-09': { status: 'log-only' } } };

const SID = 's686';
const setup = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-686-'));
  return { dir, env: { ...process.env, SKILL_FLOW_LOG_DIR: dir } };
};
const readJsonl = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const stop = (extra = {}) => ({ session_id: SID, hook_event_name: 'Stop', cwd: '/repo', last_assistant_message: '好。', ...extra });
const lastDecision = (dir) => readJsonl(decisionLogPath(dir, SID)).at(-1);

const HEAD = `| ${COLUMNS.join(' | ')} |\n| ${COLUMNS.map(() => '--').join(' | ')} |\n`;
const row = (source, over = {}) => {
  const c = { date: '2026-12-06', what: '測試：x', category: '沒用對工具', handling: '不加，並寫理由：y', caseName: '無', nth: '1', status: '開著', source, ...over };
  return `| ${[c.date, c.what, c.category, c.handling, c.caseName, c.nth, c.status, c.source].join(' | ')} |\n`;
};
const logOf = (...sources) => `# 出錯紀錄\n\n${HEAD}${sources.map((s) => row(s)).join('')}`;

// 假操作：用 PostToolUse 的事件形狀送出回顧留言，並把活動寫進這個對話的紀錄。回傳記下的活動。
const retroEvent = (issue, { url = null } = {}) => ({
  session_id: SID,
  hook_event_name: 'PostToolUse',
  tool_name: 'Bash',
  cwd: '/repo',
  tool_input: { command: `gh issue comment ${issue} -R champagne5722/rent-poc --body "$(cat <<'EOF'\n【回顧】2026-12-06，對象是解這張票的對話。\n\n## 出了什麼錯\n\n1. 範例\nEOF\n)"` },
  ...(url ? { tool_response: { stdout: `${url}\n` } } : {}),
});
const sendRetro = (dir, issue, opts) => {
  const acts = extractProofActivities(retroEvent(issue, opts), REAL_MAP, '/repo');
  for (const a of acts) appendRecord(loadLogPath(dir, SID), { ...baseRecord('activity', stop()), ...a });
  return acts;
};
const URL_622 = 'https://github.com/champagne5722/rent-poc/issues/622#issuecomment-7441274508';
const checks = (log) => [createErrorLogCheck({ readLog: () => log })];

// ---------- 會被擋下的案例 ----------
test('假操作（最接近 #622 回顧留言 7441274508）：送出回顧留言後結束回合，出錯紀錄沒有一筆指到它，擋下', async () => {
  const { dir, env } = setup();
  sendRetro(dir, 622, { url: URL_622 });
  const r = await runStopChecks(stop(), mapBlock, checks(logOf('#608 留言 7440138519')), { env });
  assert.equal(r.block, true);
  assert.match(r.message, /S2-09/);
  assert.match(r.message, /#622 留言 7441274508/);
  assert.match(r.message, /補法/);
  assert.match(r.message, /docs\/agents\/error-log\.md/);
  assert.match(r.message, /開著/);
  const d = lastDecision(dir);
  assert.equal(d.check, 'S2-09');
  assert.equal(d.reason, 'retro-not-in-error-log');
  assert.equal(d.action, 'block');
});

test('假操作（最接近 #622 回顧留言 7441274508）：同一張票另一則留言的紀錄不算，留言編號必須對上', async () => {
  const { dir, env } = setup();
  sendRetro(dir, 622, { url: URL_622 });
  const r = await runStopChecks(stop(), mapBlock, checks(logOf('#622 留言 7441085493')), { env });
  assert.equal(r.block, true);
  assert.match(r.message, /7441274508/);
});

test('假操作：送出兩則回顧留言，只有一則有紀錄，訊息只列沒有紀錄的那一則', async () => {
  const { dir, env } = setup();
  sendRetro(dir, 608, { url: 'https://github.com/champagne5722/rent-poc/issues/608#issuecomment-7440138519' });
  sendRetro(dir, 622, { url: URL_622 });
  const r = await runStopChecks(stop(), mapBlock, checks(logOf('#608 留言 7440138519')), { env });
  assert.equal(r.block, true);
  assert.match(r.message, /7441274508/);
  assert.doesNotMatch(r.message, /7440138519/);
});

test('假操作：出錯紀錄的檔案不存在，擋下，原因代號 error-log-missing', async () => {
  const { dir, env } = setup();
  sendRetro(dir, 622, { url: URL_622 });
  const gone = createErrorLogCheck({
    readLog: () => {
      throw Object.assign(new Error('no such file'), { code: 'ENOENT' });
    },
  });
  const r = await runStopChecks(stop(), mapBlock, [gone], { env });
  assert.equal(r.block, true);
  assert.equal(lastDecision(dir).reason, 'error-log-missing');
});

test('狀態是 log-only 時，違規只記錄不擋下', async () => {
  const { dir, env } = setup();
  sendRetro(dir, 622, { url: URL_622 });
  const r = await runStopChecks(stop(), mapLog, checks(logOf('#608 留言 7440138519')), { env });
  assert.equal(r.block, false);
  const d = lastDecision(dir);
  assert.equal(d.action, 'warn');
  assert.equal(d.reason, 'retro-not-in-error-log');
});

// ---------- 照規則做而放行的案例 ----------
test('照規則做：出錯紀錄有一筆的來源指到那則留言，放行', async () => {
  const { dir, env } = setup();
  sendRetro(dir, 622, { url: URL_622 });
  const r = await runStopChecks(stop(), mapBlock, checks(logOf('#622 留言 7441274508')), { env });
  assert.equal(r.block, false);
  assert.equal(lastDecision(dir).reason, 'logged');
});

test('照規則做：來源欄寫網址，或多筆合成一筆用全形分號隔開，都對得到', async () => {
  const { dir, env } = setup();
  sendRetro(dir, 622, { url: URL_622 });
  for (const source of [URL_622, '#622 留言 7441085493；#622 留言 7441274508']) {
    const r = await runStopChecks(stop(), mapBlock, checks(logOf(source)), { env });
    assert.equal(r.block, false, source);
  }
});

test('留言編號查不到（輸出沒有網址）：來源欄寫出票號就算，沒寫仍擋下', async () => {
  const { dir, env } = setup();
  const acts = sendRetro(dir, 622);
  assert.deepEqual(acts.filter((a) => a.kind === 'retro-comment'), [{ kind: 'retro-comment', issue: 622 }]);
  assert.equal((await runStopChecks(stop(), mapBlock, checks(logOf('#622 還沒有回顧留言編號')), { env })).block, false);
  assert.equal((await runStopChecks(stop(), mapBlock, checks(logOf('#608 留言 7440138519')), { env })).block, true);
});

test('這個對話沒有送出回顧留言：不適用，出錯紀錄不查', async () => {
  const { dir, env } = setup();
  const boom = createErrorLogCheck({
    readLog: () => {
      throw new Error('不應該讀');
    },
  });
  const r = await runStopChecks(stop(), mapBlock, [boom], { env });
  assert.equal(r.block, false);
  assert.equal(lastDecision(dir).reason, 'no-retro-comment');
});

test('子代理的結束回合與還沒結束的回覆不查', async () => {
  const { dir, env } = setup();
  sendRetro(dir, 622, { url: URL_622 });
  const log = logOf('#608 留言 7440138519');
  assert.equal((await runStopChecks(stop({ agent_id: 'a1' }), mapBlock, checks(log), { env })).block, false);
  assert.equal((await runStopChecks(stop({ turn_end: false }), mapBlock, checks(log), { env })).block, false);
});

test('出錯紀錄讀不到（不是檔案不存在）：放行並留 check-error 紀錄', async () => {
  const { dir, env } = setup();
  sendRetro(dir, 622, { url: URL_622 });
  const broken = createErrorLogCheck({
    readLog: () => {
      throw new Error('EACCES');
    },
  });
  const r = await runStopChecks(stop(), mapBlock, [broken], { env });
  assert.equal(r.block, false);
  assert.equal(lastDecision(dir).reason, 'check-error');
});

test('[skip-flow]：同一個回合最多擋 2 次與使用者放行由共用入口處理，S2-09 在結束回合清單裡', () => {
  assert.ok(createStopChecks().some((c) => c.id === 'S2-09'));
  assert.equal(errorLogCheckModule.id, 'S2-09');
});

// ---------- 活動偵測 ----------
test('活動偵測：以「【回顧】」開頭的留言記一筆 retro-comment，含票號與輸出裡的留言編號', () => {
  const acts = extractProofActivities(retroEvent(622, { url: URL_622 }), REAL_MAP, '/repo');
  assert.deepEqual(acts.filter((a) => a.kind === 'retro-comment'), [{ kind: 'retro-comment', issue: 622, commentId: '7441274508' }]);
  assert.ok(acts.some((a) => a.kind === 'comment-issue' && a.issue === 622));
});

test('活動偵測：不是回顧的留言、句中提到【回顧】的留言，不記 retro-comment', () => {
  const plain = { tool_name: 'Bash', cwd: '/repo', tool_input: { command: 'gh issue comment 622 --body "進度更新"' } };
  const mid = { tool_name: 'Bash', cwd: '/repo', tool_input: { command: 'gh issue comment 622 --body "輸入資料：待會寫【回顧】留言"' } };
  for (const e of [plain, mid]) assert.equal(extractProofActivities(e, REAL_MAP, '/repo').some((a) => a.kind === 'retro-comment'), false);
});

test('retroComments：同一則留言記兩次只算一則', () => {
  const rec = (extra) => ({ type: 'activity', kind: 'retro-comment', ...extra });
  assert.deepEqual(retroComments([rec({ issue: 622, commentId: '1' }), rec({ issue: 622, commentId: '1' }), rec({ issue: 5 })]), [
    { issue: 622, commentId: '1' },
    { issue: 5, commentId: null },
  ]);
});

test('pointsTo：票號 #62 不會對到 #622，留言編號要整串相同', () => {
  const e = (source) => ({ source });
  assert.equal(pointsTo(e('#62 還沒有編號'), { issue: 622, commentId: null }), false);
  assert.equal(pointsTo(e('#622 留言 74412745080'), { issue: 622, commentId: '7441274508' }), false);
  assert.equal(pointsTo(e('#622 留言 7441274508'), { issue: 622, commentId: '7441274508' }), true);
});

// ---------- retro 的完成檢查表 ----------
const fakeComments = (byIssue) => async (_repo, n) => byIssue[n] ?? null;
const retroDone = (readFile) => checkCompletion({ skill: 'retro', report: '產出物：#622', source: 622, fetchComments: fakeComments({ 622: ['Navigation：找檔案花很久'] }), loaded: ['writing-for-agents'], readFile });

test('retro 的完成檢查（假操作，最接近 #622 回顧）：票上有回顧留言，出錯紀錄沒有一筆指到那張票，列出缺少的項目', async () => {
  const r = await retroDone(() => logOf('#608 留言 7440138519'));
  assert.equal(r.ok, false);
  assert.equal(r.missing.length, 1);
  assert.match(r.missing[0], /出錯紀錄 docs\/agents\/error-log\.md 沒有一筆/);
  assert.match(r.missing[0], /#622/);
});

test('retro 的完成檢查：出錯紀錄有一筆指到那張票，通過', async () => {
  const r = await retroDone(() => logOf('#622 留言 7441274508'));
  assert.deepEqual(r, { ok: true, missing: [] });
});

test('retro 的完成檢查：出錯紀錄讀不到，列出缺少的項目', async () => {
  const r = await retroDone(() => {
    throw new Error('ENOENT');
  });
  assert.equal(r.ok, false);
  assert.match(r.missing[0], /讀不到/);
});

// ---------- 出錯紀錄文件本身 ----------
const LOG_TEXT = fs.readFileSync(path.join(REPO, 'docs/agents/error-log.md'), 'utf8');
const ENTRIES = parseErrorLog(LOG_TEXT).rows.map(entryOf);

test('出錯紀錄的文件：欄位名稱與順序照定案，每一筆有八個欄位', () => {
  const { header, rows } = parseErrorLog(LOG_TEXT);
  assert.deepEqual(header, COLUMNS);
  assert.ok(rows.length >= 10);
  for (const r of rows) assert.equal(r.cells.length, 8, `第 ${r.line} 行`);
});

test('出錯紀錄的文件：類別五種、處理方式三種、狀態兩種，日期與次數的格式', () => {
  assert.deepEqual(CATEGORIES, ['沒用對工具', '沒交對證明', '檢查本身的錯', '環境的洞', '不屬於兩種出錯']);
  assert.deepEqual(HANDLINGS, ['加一道檢查', '加一種證明', '不加，並寫理由']);
  assert.deepEqual(STATUSES, ['開著', '結案']);
  for (const e of ENTRIES) {
    const at = `第 ${e.line} 行`;
    assert.match(e.date, /^\d{4}-\d{2}-\d{2}$/, at);
    assert.ok(e.what.includes('：'), `${at} 錯的內容要先寫同一類錯的名稱，接全形冒號`);
    assert.ok(CATEGORIES.includes(e.category), `${at} 類別 ${e.category}`);
    assert.ok(HANDLINGS.some((h) => e.handling.startsWith(h)), `${at} 處理方式 ${e.handling}`);
    assert.ok(STATUSES.includes(e.status), `${at} 狀態 ${e.status}`);
    assert.match(e.nth, /^[1-9]\d*$/, at);
    assert.ok(e.source.length > 0 && /#\d+/.test(e.source), `${at} 來源要寫票號`);
    if (e.handling.startsWith('不加')) assert.ok(e.handling.includes('：') && e.caseName === '無', `${at} 不加檢查時要寫理由，案例寫「無」`);
  }
});

test('出錯紀錄的文件：同一類錯的次數遞增，再發生之後舊的那幾筆是「開著」，「結案」的筆沒有尚未做的案例', () => {
  const groups = new Map();
  for (const e of ENTRIES) groups.set(groupOf(e.what), [...(groups.get(groupOf(e.what)) ?? []), e]);
  for (const [name, list] of groups) {
    list.forEach((e, i) => {
      if (i > 0) assert.ok(Number(e.nth) > Number(list[i - 1].nth), `${name}：次數要遞增（第 ${e.line} 行）`);
      if (i < list.length - 1) assert.equal(e.status, '開著', `${name}：再發生之後，舊的那一筆要改回開著（第 ${e.line} 行）`);
      if (e.status === '結案') assert.ok(!e.caseName.startsWith(NOT_YET) && e.handling.startsWith('加一'), `${name}：結案的筆必須有已寫好的案例（第 ${e.line} 行）`);
    });
  }
});

test('出錯紀錄的文件：每一筆「加一道檢查」寫的案例名稱，在測試檔裡找得到', () => {
  // 搜尋範圍：本目錄的 *.test.mjs（不含本檔），加上 scripts/*.test.sh。
  const scriptsDir = path.join(REPO, 'scripts');
  const tests = [
    ...fs
      .readdirSync(here)
      .filter((f) => f.endsWith('.test.mjs') && f !== path.basename(fileURLToPath(import.meta.url)))
      .map((f) => path.join(here, f)),
    ...fs
      .readdirSync(scriptsDir)
      .filter((f) => f.endsWith('.test.sh'))
      .map((f) => path.join(scriptsDir, f)),
  ]
    .map((f) => fs.readFileSync(f, 'utf8'))
    .join('\n');
  let checked = 0;
  for (const e of ENTRIES.filter((x) => x.handling.startsWith('加一道檢查'))) {
    if (e.caseName.startsWith(NOT_YET)) {
      assert.equal(e.status, '開著', `第 ${e.line} 行：案例還沒做的筆必須是開著`);
      continue;
    }
    for (const name of e.caseName.split('；')) {
      assert.ok(name.trim().length >= 8, `第 ${e.line} 行：案例名稱太短`);
      assert.ok(tests.includes(name.trim()), `第 ${e.line} 行：找不到案例「${name.trim()}」`);
      checked += 1;
    }
  }
  assert.ok(checked >= 8, `只查到 ${checked} 個案例`);
});

test('出錯紀錄的第一版：五則回顧留言與各票「給出錯紀錄」的每一筆都搬進來，重複的合成一筆', () => {
  const pointed = (id) => ENTRIES.some((e) => e.source.includes(id));
  // 回顧留言：#605 的第二則、#608、#609、#622。#605 第一則回顧（資產方向線）沒有「出錯紀錄」一段，沒有可搬的筆。
  for (const id of ['7437701139', '7440138519', '7440736556', '7441274508']) assert.ok(pointed(id), `回顧留言 ${id}`);
  // 給出錯紀錄：#609 關票後的執行結果、#622 的決定查核與定案留言、#622 關票後的變更。這四則的內容和回顧的筆重複，合成同一筆。
  for (const id of ['7440682145', '7441085493', '7441162494', '7441209913']) assert.ok(pointed(id), `給出錯紀錄 ${id}`);
  // 規格 #658 Further Notes 的那一筆
  assert.ok(ENTRIES.some((e) => e.source.includes('#658') && groupOf(e.what) === '提問讓使用者看不懂'));
  // 合成：同一個來源不重複記同一類
  const keys = ENTRIES.map((e) => `${groupOf(e.what)}|${e.nth}`);
  assert.equal(new Set(keys).size, keys.length);
});

test('出錯紀錄的文件：公開的 repo 不放網址、email、token 與家目錄路徑', () => {
  assert.doesNotMatch(LOG_TEXT, /https?:\/\//);
  assert.doesNotMatch(LOG_TEXT, /[\w.-]+@[\w.-]+\.\w+/);
  assert.doesNotMatch(LOG_TEXT, /\/Users\/|ghp_|\bsk-[A-Za-z0-9]{10,}/);
});

// ---------- 登記與說明文件 ----------
test('對照表登記 S2-09，狀態是 block（試跑 40421 筆擋下 37 筆，都來自一個對話，經判斷都是該擋）；結束回合清單有它', () => {
  assert.equal(REAL_MAP.checks['S2-09'].status, 'block');
});

const README = fs.readFileSync(path.join(here, 'README.md'), 'utf8');
const WORKFLOW = fs.readFileSync(path.join(REPO, 'docs/agents/workflow.md'), 'utf8');

test('README 的檢查表有 S2-09 一列，寫出條件、時間點、擋下什麼、限制', () => {
  const line = README.split('\n').find((l) => l.startsWith('| S2-09'));
  assert.ok(line, '沒有 S2-09 的列');
  assert.equal(line.split('|').length - 2, 5);
  for (const word of ['retro-comment', 'error-log.md', 'retro-not-in-error-log', 'error-log-check-s2-09.mjs']) assert.ok(line.includes(word), word);
});

test('流程的說明有一段「出錯之後怎麼記出錯紀錄」，寫出八個欄位、三種處理方式、再發生時舊的改回開著', () => {
  const at = WORKFLOW.indexOf('## 出錯之後怎麼記出錯紀錄');
  assert.ok(at >= 0);
  const section = WORKFLOW.slice(at).split(/\n## /)[0];
  for (const word of ['docs/agents/error-log.md', '來源的回顧留言', '加一道檢查', '加一種證明', '不加，並寫理由', '開著', '結案', '同一類']) assert.ok(section.includes(word), word);
});
