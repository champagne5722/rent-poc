// 完成檢查表第二批的測試（#308）：wayfinder、implement、pr、retro，各自通過與缺少。
// 縫：checkCompletion（產出物與巢狀 skill 檢查）、decide（事件進、擋或放行出，含載入紀錄與 enforce 開關）、CLI。
// 讀 GitHub 的函式一律用假的，不呼叫真實 API。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  CHECKLISTS,
  checkCompletion,
  extractIssueNumbers,
  fetchCommentsWithGh,
  fetchPrWithGh,
  MAP_SECTIONS,
  RETRO_CATEGORIES,
} from './completion-checks.mjs';
import { createFileStore, decide as realDecide, loadedSkills } from './completion-gate.mjs';
import { assignmentLogPath } from './dispatch-rules.mjs';
import { appendRecord, baseRecord, loadLogPath } from './lib.mjs';

const CLI = fileURLToPath(new URL('./completion-gate.sh', import.meta.url));

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-more-'));
function mapFile(enforce) {
  const f = path.join(tmpDir(), 'skill-map.json');
  fs.writeFileSync(f, JSON.stringify({ enforce, skills: [] }));
  return f;
}
const ON = mapFile(true);
const OFF = mapFile(false);
const readJsonl = (file) => fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));

function issue(number, over = {}) {
  return { number, body: '', state: 'OPEN', labels: [], parent: null, blockedBy: [], blocking: [], ...over };
}
const fakeIssues = (issues) => async (_repo, n) => issues.find((i) => i.number === n) ?? null;
const fakePrs = (prs) => async (_repo, n) => prs.find((p) => p.number === n) ?? null;
const fakeComments = (byIssue) => async (_repo, n) => byIssue[n] ?? null;

// wayfinder

const mapBody = MAP_SECTIONS.map((s) => `## ${s}\n\n內容`).join('\n\n');
const goodMap = issue(50, { body: mapBody, labels: ['wayfinder:map'] });
const goodTicket = (n, type = 'grilling', over = {}) =>
  issue(n, { body: '## Question\n\n要決定什麼', labels: [`wayfinder:${type}`], parent: 50, ...over });

test('wayfinder：地圖、子 issue 與巢狀 skill 都齊全時通過', async () => {
  const r = await checkCompletion({
    skill: 'wayfinder',
    report: '產出物：#50 #51 #52',
    fetchIssue: fakeIssues([goodMap, goodTicket(51), goodTicket(52, 'research')]),
    loaded: ['grilling', 'domain-modeling'],
  });
  assert.deepEqual(r, { ok: true, missing: [] });
});

test('wayfinder：缺地圖章節、票缺標籤與 Question、父層不對、帶分流標籤時列出缺少的項目', async () => {
  const badMap = issue(50, { body: '## Destination\n\nx', labels: ['wayfinder:map', 'ready-for-agent'] });
  const r = await checkCompletion({
    skill: 'wayfinder',
    report: '產出物：#50 #51 #52',
    fetchIssue: fakeIssues([badMap, issue(51, { body: '沒有問題章節', labels: [], parent: 50 }), goodTicket(52, 'task', { parent: 99 })]),
    loaded: ['grilling', 'domain-modeling'],
  });
  assert.equal(r.ok, false);
  assert.deepEqual(r.missing, [
    '地圖 #50 缺少章節「Notes」',
    '地圖 #50 缺少章節「Decisions so far」',
    '地圖 #50 缺少章節「Not yet specified」',
    '地圖 #50 缺少章節「Out of scope」',
    '#50 帶有 wayfinder: 以外的標籤：ready-for-agent',
    '#51 必須帶一個 wayfinder:<type> 標籤（research、prototype、grilling、task）',
    '#51 缺少章節「Question」',
    '#52 不是地圖 #50 的子 issue',
  ]);
});

test('wayfinder：產出物裡沒有地圖，或有兩張地圖時缺少', async () => {
  const none = await checkCompletion({
    skill: 'wayfinder',
    report: '產出物：#51',
    fetchIssue: fakeIssues([goodTicket(51)]),
    loaded: ['grilling', 'domain-modeling'],
  });
  assert.deepEqual(none.missing, ['產出物裡沒有帶標籤 wayfinder:map 的地圖 issue']);
  const two = await checkCompletion({
    skill: 'wayfinder',
    report: '產出物：#50 #53',
    fetchIssue: fakeIssues([goodMap, { ...goodMap, number: 53 }]),
    loaded: ['grilling', 'domain-modeling'],
  });
  assert.match(two.missing[0], /有 2 個帶標籤 wayfinder:map/);
});

test('wayfinder：建圖時沒呼叫 grilling 或 domain-modeling 要求繼續；已有關閉的票（解票模式）不要求', async () => {
  const fetchIssue = fakeIssues([goodMap, goodTicket(51)]);
  const r = await checkCompletion({ skill: 'wayfinder', report: '產出物：#50 #51', fetchIssue, loaded: ['grilling'] });
  assert.deepEqual(r.missing, ['沒有呼叫過 skill「domain-modeling」（用 Skill 工具載入，或讀它的 SKILL.md）']);
  const work = await checkCompletion({
    skill: 'wayfinder',
    report: '產出物：#50 #51',
    fetchIssue: fakeIssues([goodMap, goodTicket(51, 'research', { state: 'CLOSED' })]),
    loaded: [],
  });
  assert.equal(work.ok, true);
});

test('wayfinder：報告沒有編號時缺少', async () => {
  const r = await checkCompletion({ skill: 'wayfinder', report: '做完了', fetchIssue: fakeIssues([]), loaded: ['grilling', 'domain-modeling'] });
  assert.equal(r.ok, false);
  assert.match(r.missing[0], /地圖 issue 與子 issue的編號/);
});

// implement

// #454 起 implement 另查測試、PR 與 pr 的載入。這一組只看 tdd 與 code-review 的載入，其餘條件都先滿足。
const IMPL_OK = {
  skill: 'implement',
  report: '產出物：#500',
  fetchPrState: async (_r, n) => (n === 500 ? 'pr' : 'missing'),
  toolRuns: [{ kind: 'test', scope: 'full', ok: true, ts: '2026-12-03T01:00:00.000Z' }],
  loadTimes: { pr: '2026-12-03T00:00:00.000Z' },
};

test('implement：tdd 與 code-review 都呼叫過時通過', async () => {
  const r = await checkCompletion({ ...IMPL_OK, loaded: ['tdd', 'code-review', 'pr', 'other'] });
  assert.deepEqual(r, { ok: true, missing: [], notes: [] });
});

test('implement：沒呼叫 tdd 或 code-review 時要求繼續', async () => {
  const noTdd = await checkCompletion({ ...IMPL_OK, loaded: ['code-review', 'pr'] });
  assert.deepEqual(noTdd.missing, ['沒有呼叫過 skill「tdd」（用 Skill 工具載入，或讀它的 SKILL.md）']);
  const noReview = await checkCompletion({ ...IMPL_OK, loaded: ['tdd', 'pr'] });
  assert.deepEqual(noReview.missing, ['沒有呼叫過 skill「code-review」（用 Skill 工具載入，或讀它的 SKILL.md）']);
  const none = await checkCompletion({ ...IMPL_OK, loaded: [] });
  assert.equal(none.missing.length, 2);
});

// pr

const goodPr = (n = 70) => ({
  number: n,
  body: [
    'Closes #308',
    '## Summary\n\n圖',
    '## Evidence\n\n- 測試',
    '## 驗收條件對照\n\n- [x] 一項',
    '## Merge Danger\n\n**Door:** two-way\n\n**Blast Radius:** 小',
  ].join('\n\n'),
});

test('pr：本文有範本章節、Door、Blast Radius 與驗收條件對照時通過（報告可寫網址）', async () => {
  const r = await checkCompletion({
    skill: 'pr',
    report: '連結 https://github.com/champagne5722/rent-poc/pull/70',
    source: 308,
    fetchPr: fakePrs([goodPr()]),
  });
  assert.deepEqual(r, { ok: true, missing: [] });
});

test('pr：本文缺驗收條件對照時要求繼續', async () => {
  const pr = goodPr();
  pr.body = pr.body.replace('## 驗收條件對照\n\n- [x] 一項\n\n', '');
  const r = await checkCompletion({ skill: 'pr', report: '產出物：#70', fetchPr: fakePrs([pr]) });
  assert.deepEqual(r.missing, ['PR #70 缺少章節「驗收條件對照」']);
});

test('pr：缺 Matt 範本的章節與欄位時列出', async () => {
  const r = await checkCompletion({
    skill: 'pr',
    report: '產出物：#70',
    fetchPr: fakePrs([{ number: 70, body: '## Summary\n\nx\n\n## 驗收條件對照\n\n- y\n\n## Merge Danger\n\n**Door:** two-way' }]),
  });
  assert.deepEqual(r.missing, ['PR #70 缺少章節「Evidence」', 'PR #70 缺少欄位「Blast Radius」']);
});

test('pr：報告沒有 PR 編號時缺少；讀不到 PR 時丟出 Error', async () => {
  const none = await checkCompletion({ skill: 'pr', report: '開好了', fetchPr: fakePrs([]) });
  assert.equal(none.ok, false);
  await assert.rejects(checkCompletion({ skill: 'pr', report: '產出物：#99', fetchPr: fakePrs([]) }), /讀不到 PR #99/);
});

// retro

// 出錯紀錄（#686，S2-09）：retro 的完成檢查另查出錯紀錄有沒有一筆指到那張票的回顧留言。假的出錯紀錄只有一筆指到 #308。
const LOG_HEAD = '| 日期 | 錯的內容 | 類別 | 處理方式 | 案例的名稱 | 同一類第幾次發生 | 狀態 | 來源的回顧留言 |\n| -- | -- | -- | -- | -- | -- | -- | -- |\n';
const logWith = (source) => `${LOG_HEAD}| 2026-12-06 | 測試：x | 沒用對工具 | 不加，並寫理由：y | 無 | 1 | 開著 | ${source} |\n`;
const readLog308 = () => logWith('#308 留言 7000000001');

test('retro：票上有留言寫出改善類別且呼叫過 writing-for-agents 時通過', async () => {
  const r = await checkCompletion({
    skill: 'retro',
    report: '結論寫在票上',
    source: 308,
    fetchComments: fakeComments({ 308: ['無關', '候選：Automated checks 缺 lint。Tool economy 太貴'] }),
    loaded: ['writing-for-agents'],
    readFile: readLog308,
  });
  assert.deepEqual(r, { ok: true, missing: [] });
});

test('retro：票上沒有留言寫出類別，或沒呼叫 writing-for-agents 時要求繼續', async () => {
  const r = await checkCompletion({
    skill: 'retro',
    report: '產出物：#308',
    fetchComments: fakeComments({ 308: ['只是聊天', '好'] }),
    loaded: [],
    readFile: readLog308,
  });
  assert.deepEqual(r.missing, [
    '沒有呼叫過 skill「writing-for-agents」（用 Skill 工具載入，或讀它的 SKILL.md）',
    `票 #308 沒有留言寫出改善類別（${RETRO_CATEGORIES.join('、')} 其中至少一項）`,
  ]);
});

test('retro：沒有票編號時缺少；讀不到留言時丟出 Error', async () => {
  const none = await checkCompletion({ skill: 'retro', report: '做完了', fetchComments: fakeComments({}), loaded: ['writing-for-agents'], readFile: readLog308 });
  assert.equal(none.ok, false);
  await assert.rejects(
    checkCompletion({ skill: 'retro', report: '產出物：#5', fetchComments: fakeComments({}), loaded: ['writing-for-agents'], readFile: readLog308 }),
    /讀不到 留言所在的 issue #5/,
  );
});

test('每個新 skill 都有檢查表，且 extractIssueNumbers 認得 pull 網址', () => {
  for (const s of ['wayfinder', 'implement', 'pr', 'retro']) assert.ok(CHECKLISTS[s], s);
  assert.deepEqual(extractIssueNumbers('https://github.com/o/r/pull/12 與 #13'), [12, 13]);
});

// decide：載入紀錄、enforce 開關、放行優先

const handback = (message, extra = {}) => ({
  hook_event_name: 'PreToolUse',
  tool_name: 'SubagentHandback',
  tool_input: { message },
  session_id: 's1',
  agent_id: 'w1',
  ...extra,
});
// 完成檢查從指派紀錄讀 skill 與來源票號（#330）。env(skill) 只描述這個測試要派給工人 w1 的指派，
// decide 這層把它寫成指派紀錄，再交給正式的 decide。
const env = (skill) => ({ SKILL_FLOW_SKILL: skill });
let assignmentSeq = 0;
function seedAssignment(dir, { agentId, skill, source = null }) {
  assignmentSeq += 1;
  const id = `as-${assignmentSeq}`;
  appendRecord(assignmentLogPath(dir), { type: 'assignment', session_id: 's1', assignment_id: id, skill, skills: [skill], source });
  appendRecord(assignmentLogPath(dir), { type: 'assignment-bound', assignment_id: id, agent_id: agentId, session_id: 's1' });
}
function decide(event, { env: assigned, ...deps }) {
  const skill = assigned?.SKILL_FLOW_SKILL;
  if (skill) seedAssignment(deps.store.dir, { agentId: 'w1', skill, source: assigned.SKILL_FLOW_SOURCE ? Number(assigned.SKILL_FLOW_SOURCE) : null });
  return realDecide(event, deps);
}
function recordLoad(store, skill, over = {}) {
  appendRecord(loadLogPath(store.dir, 's1'), { ...baseRecord('load', { session_id: 's1', agent_id: 'w1' }), skill, via: 'skill-tool', path: null, ...over });
}
const newStore = () => createFileStore(tmpDir());

test('decide：implement 沒載入 tdd 時，enforce 為 true 擋下、為 false 只記錄', async () => {
  const store = newStore();
  recordLoad(store, 'code-review');
  const on = await decide(handback('完成'), { store, env: env('implement'), mapPath: ON });
  assert.equal(on.block, true);
  assert.match(on.message, /沒有呼叫過 skill「tdd」/);
  const store2 = newStore();
  recordLoad(store2, 'code-review');
  const off = await decide(handback('完成'), { store: store2, env: env('implement'), mapPath: OFF });
  assert.equal(off.block, false);
  const [rec] = readJsonl(path.join(store2.dir, 'completion.jsonl'));
  assert.equal(rec.type, 'only-log');
  assert.ok(rec.missing.includes('沒有呼叫過 skill「tdd」（用 Skill 工具載入，或讀它的 SKILL.md）'));
});

test('decide：implement 兩個 skill 都載入過就放行（enforce 為 true 與 false）', async () => {
  for (const mapPath of [ON, OFF]) {
    const store = newStore();
    recordLoad(store, 'tdd');
    recordLoad(store, 'code-review', { via: 'read', path: '/x/SKILL.md' });
    recordLoad(store, 'pr');
    appendRecord(loadLogPath(store.dir, 's1'), { ...baseRecord('tool-run', { session_id: 's1', agent_id: 'w1' }), kind: 'test', scope: 'full', ok: true });
    const r = await decide(handback('產出物：#500'), { store, env: env('implement'), mapPath, fetchPrState: IMPL_OK.fetchPrState });
    assert.equal(r.block, false);
  }
});

test('decide：載入紀錄只算同一個工人（agent_id），別的工人載入的不算', async () => {
  const store = newStore();
  recordLoad(store, 'tdd', { agent_id: 'other' });
  recordLoad(store, 'code-review', { agent_id: 'other' });
  const r = await decide(handback('完成'), { store, env: env('implement'), mapPath: ON });
  assert.equal(r.block, true);
  assert.deepEqual(loadedSkills(store.dir, handback('x')), []);
  assert.deepEqual(loadedSkills(store.dir, { session_id: 's1' }).sort(), ['code-review', 'tdd']);
});

test('decide：pr 缺驗收條件對照時，enforce 為 true 擋下、為 false 只記錄', async () => {
  const bad = fakePrs([{ number: 70, body: '## Summary\n## Evidence\n## Merge Danger\n**Door:** x\n**Blast Radius:** y' }]);
  const on = await decide(handback('產出物：#70'), { store: newStore(), fetchPr: bad, env: env('pr'), mapPath: ON });
  assert.equal(on.block, true);
  assert.match(on.message, /缺少章節「驗收條件對照」/);
  const off = await decide(handback('產出物：#70'), { store: newStore(), fetchPr: bad, env: env('pr'), mapPath: OFF });
  assert.equal(off.block, false);
});

test('decide：retro 缺留言時擋下；通過時放行', async () => {
  const store = newStore();
  recordLoad(store, 'writing-for-agents');
  const deps = (comments) => ({ store, fetchComments: fakeComments(comments), readFile: readLog308, env: { ...env('retro'), SKILL_FLOW_SOURCE: '308' }, mapPath: ON });
  assert.equal((await decide(handback('完成'), deps({ 308: ['沒類別'] }))).block, true);
  assert.equal((await decide(handback('完成'), deps({ 308: ['Navigation：找檔案花很久'] }))).block, false);
});

test('decide：讀不到資料、gh 失敗、載入紀錄壞掉時一律放行並留 error 紀錄（enforce 為 true）', async () => {
  const boom = async () => {
    throw new Error('gh: exit 1');
  };
  const cases = {
    'wayfinder 讀不到 issue': { skill: 'wayfinder', deps: { fetchIssue: async () => null } },
    'pr gh 失敗': { skill: 'pr', deps: { fetchPr: boom } },
    'retro 逾時': { skill: 'retro', deps: { fetchComments: boom } },
  };
  for (const [name, { skill, deps }] of Object.entries(cases)) {
    const store = newStore();
    recordLoad(store, 'grilling');
    recordLoad(store, 'domain-modeling');
    recordLoad(store, 'writing-for-agents');
    const r = await decide(handback('產出物：#70'), { store, env: { ...env(skill), SKILL_FLOW_SOURCE: '308' }, mapPath: ON, ...deps });
    assert.equal(r.block, false, name);
    const [rec] = readJsonl(path.join(store.dir, 'errors.jsonl'));
    assert.equal(rec.type, 'error', name);
    assert.equal(rec.agent_id, 'w1', name);
  }
  const store = newStore();
  fs.mkdirSync(path.dirname(loadLogPath(store.dir, 's1')), { recursive: true });
  fs.writeFileSync(loadLogPath(store.dir, 's1'), '{壞掉\n');
  const r = await decide(handback('完成'), { store, env: env('implement'), mapPath: ON });
  assert.equal(r.block, false);
  assert.equal(readJsonl(path.join(store.dir, 'errors.jsonl'))[0].type, 'error');
});

test('正式的讀取函式在 gh 不在 PATH 時回傳 null，不丟例外', () => {
  const saved = process.env.PATH;
  process.env.PATH = path.dirname(process.execPath);
  try {
    assert.equal(fetchPrWithGh('o/r', 1), null);
    assert.equal(fetchCommentsWithGh('o/r', 1), null);
  } finally {
    process.env.PATH = saved;
  }
});

test('CLI（completion-gate.sh）：implement 缺 skill 時，commit 的對照表是 enforce true，結束碼 2 並說明缺的 skill', () => {
  const dir = tmpDir();
  const base = { ...process.env };
  for (const k of Object.keys(base)) if (k.startsWith('SKILL_FLOW_')) delete base[k];
  seedAssignment(dir, { agentId: 'w1', skill: 'implement' });
  const r = spawnSync('sh', [CLI], {
    input: JSON.stringify(handback('完成')),
    encoding: 'utf8',
    env: { ...base, SKILL_FLOW_LOG_DIR: dir },
  });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /tdd/);
});
