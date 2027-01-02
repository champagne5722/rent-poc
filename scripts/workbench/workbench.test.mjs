import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { buildBoard, questionList, questionTexts } from './board.mjs';
import { readBusiness } from './business.mjs';
import { buildDiagrams } from './diagrams.mjs';
import { buildFacts, capabilityRefs, seedHistory } from './facts.mjs';
import { badOf, emptyHistory, lastLost, readHistory, week, writeHistory } from './history.mjs';
import { findLeaks, LEAKS, leaksMarkdown } from './leaks.mjs';
import { readNote } from './note.mjs';
import { renderBoard } from './page.mjs';
import { readPrd } from './prd.mjs';
import { describeError, cardProject, findTest, mergeNeeds, parseAcceptance, parseWalk, parseWalkExamples, readWalk } from './sources.mjs';
import { explain, gateBrief, gateOf } from './explain.mjs';
import { assertList, capabilityStatus, combine, exampleResult, tallyExamples } from './status.mjs';
import { ENGINEERING, humanize, isPlain, redact } from './text.mjs';

const AT = '2026-12-28T09:00:00.000Z';
const OLD = '2026-12-26T09:00:00.000Z';
const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const prdDraft = JSON.parse(read('./prd-draft.json'));
const drafts = JSON.parse(read('./plain-draft.json'));
const fixed = JSON.parse(read('./fixtures/early-move-out.json'));

const PRODUCT = `## Product Goals

| 編號 | 目標 | 範圍 | 地圖 |
| -- | -- | -- | -- |
| 1 | 「結構處理好」 | 先做房子 | #1 |
`;
const run = (check, required = true) => ({ type: 'demo_run', check, required });
const walk = (check, required = true) => ({ type: 'demo_walk', check, required });
const auto = (check, required = false) => ({ type: 'auto_test', check, required });
const example = (id, over = {}) => ({ id, rev: 1, kind: 'screen', text: `例子 ${id}`, must: true, source: 'spec', evidence: [], ...over });
const cap = (id, over = {}) => ({ id, actor: '屋主', can: `能做 ${id}`, release: '屋主第一版', approved: null, step: '登錄', order: 1, tickets: [1], examples: [example('E01', { evidence: [run('甲')] })], ...over });
const feature = (id, over = {}) => ({ id, goal: '管理資產', name: `功能 ${id}`, phase: 'Phase 1', capabilities: [], designs: [], specs: [], tickets: [], goal_ids: [1], ...over });
const issue = (number, over = {}) => ({ number, title: `票 ${number}`, body: '## 出處\n#1', state: 'open', labels: [], createdAt: OLD, updatedAt: AT, closedAt: null, reason: null, parent: null, blockedCount: 0, blockedBy: [], blockedTotal: 0, unblockedAt: null, assigned: false, ...over });
const pull = (number, over = {}) => ({ number, title: `PR ${number}`, body: '', state: 'open', labels: [], draft: true, createdAt: AT, updatedAt: AT, closedAt: null, mergedAt: null, ...over });
const ok = (data) => ({ ok: true, at: AT, data });
const fail = (error = '連不上網路') => ({ ok: false, at: AT, error });

/** 一份沒有任何漏接的資料；每個測試各弄壞一處。 */
function clean() {
  return {
    version: 3, takenAt: AT,
    sources: {
      fetched: ok(true), cards: ok({ cards: [], unmarked: [] }), branches: ok([]), adrs: ok([]), design: ok({ readme: '', svgs: {} }),
      issues: ok({ issues: [issue(1), issue(2, { labels: ['internal'] })], pulls: [] }),
      deploys: ok([{ sha: 'a', deployed: true, conclusion: 'success', at: AT }]),
      acceptance: ok({ sha: 'a', at: AT, items: [{ name: '甲', result: '通過' }] }),
      walk: ok({ sha: 'old', at: OLD, steps: [{ name: '1. 走', result: '通過' }], changedSince: { old: ['src/lib/a.ts'] } }),
      evidence: ok({ sha: 'a', tests: { 'a.test.ts › 會過': 'found' }, shipped: [] }),
      register: ok({ from: 'dev', register: { items: [{ id: 'S01', content: '要能續約', kind: '原話', status: '已定還沒做', quotes: [], gaps: [{ ticket: 1, what: '還沒做' }] }] } }),
      plan: ok({ from: 'dev', product: PRODUCT, list: { features: [feature('F01', { capabilities: [cap('F01-C01')] })], engineering: { specs: [], tickets: [] } } }),
    },
  };
}
/** 真的功能清單。屋主主線在另一個檔，這裡用固定案例代替。 */
function withRealPlan() {
  const s = clean();
  const list = JSON.parse(read('../../docs/agents/feature-list.json'));
  s.sources.plan.data = { from: 'dev', product: read('../../PRODUCT.md'), list: mergeNeeds(list, { features: [{ id: 'F06', capabilities: [{ ...fixed.capability, step: '退租與終止', order: 1 }] }] }) };
  return s;
}
const caps = (s) => s.sources.plan.data.list.features[0].capabilities;
const only1 = (s) => buildFacts(s).capabilities.get('F01-C01');

// ---- 一個例子怎麼算（規劃 9.4 的每一條） ----
const facts = {
  live: 'a', liveAt: AT, history: { passed: {} },
  acceptance: { sha: 'a', at: AT, items: [{ name: '過', result: '通過' }, { name: '壞', result: '失敗' }, { name: '略', result: '略過' }, { name: '沒驗', result: '這次沒驗' }] },
  walk: { sha: 'old', at: OLD, steps: [{ name: '1. 走', result: '通過' }, { name: '2. 沒走', result: '這次沒有執行' }] }, changedSince: { old: ['src/lib/a.ts'] },
  evidence: { tests: { 測: 'found', 跳過的: 'skipped' } },
};
const result = (over, f = facts, c = {}) => exampleResult(example('E01', over), { id: 'F01-C01', ...c }, f).result;

test('例子：每一條規則各一個案例', () => {
  assert.equal(result({ source: 'undecided', evidence: [run('過')] }), 'undecided');
  assert.equal(result({ evidence: [run('過'), run('壞')] }), 'fail');
  assert.equal(result({ evidence: [run('過')] }), 'pass');
  assert.equal(result({ evidence: [run('過'), walk('檔 › 1. 走')] }), 'stale');
  assert.equal(result({ evidence: [run('略')] }), 'unverified');
  assert.equal(result({ evidence: [run('沒驗')] }), 'unverified');
  assert.equal(result({ evidence: [walk('2. 沒走')] }), 'unverified');
  assert.equal(result({ evidence: [run('沒有這一項'), auto('測')] }), 'built');
  assert.equal(result({ evidence: [] }), 'none');
});
test('例子：有畫面的事只有測試不算通過，測試標成必要也一樣；規則與算數字的測試通過就算', () => {
  assert.equal(result({ evidence: [auto('測', true)] }), 'built');
  assert.equal(result({ kind: 'guard', evidence: [auto('測', true)] }), 'pass');
  assert.equal(result({ kind: 'calc', evidence: [auto('測')] }), 'pass');
});
test('例子：檢查的名字在結果裡找不到，或測試被跳過，是「檢查不見了」', () => {
  assert.equal(result({ evidence: [run('改名了')] }), 'lost');
  assert.equal(result({ kind: 'guard', evidence: [auto('跳過的', true)] }), 'lost');
});
test('例子：文字改過（版次加一）而檢查沒有重新對過，舊證據不算', () => {
  assert.equal(result({ rev: 2, evidence: [run('過')] }), 'none');
  assert.equal(result({ rev: 2, evidence: [{ ...run('過'), rev: 2 }] }), 'pass');
  const rec = { type: 'human_walk', capability: 'F01-C01', example: 'E01', rev: 1, by: 'B', author: 'A', at: AT, sha: 'a', passed: true };
  const f = { ...facts, records: [rec] };
  const ev = { evidence: [{ type: 'human_walk', required: true }] };
  assert.equal(result(ev, f), 'pass');
  assert.equal(result({ ...ev, rev: 2 }, f), 'none');
  assert.equal(result(ev, { ...facts, records: [{ ...rec, by: 'A' }] }), 'none', '自己驗自己的不算');
});
test('例子有沒有驗完看清單寫的 coverage：沒驗完的，檢查通過了也不算通過；沒寫的當成驗完', () => {
  const half = { coverage: 'incomplete', uncovered: '沒有驗金額' };
  const part = (e) => ({ ...e, covers: 'partial' });
  assert.equal(result({ ...half, evidence: [run('過')] }), 'partial');
  assert.equal(result({ coverage: 'complete', evidence: [run('過')] }), 'pass');
  assert.equal(result({ coverage: 'complete', kind: 'calc', evidence: [part(auto('測', true)), part(auto('測', true))] }), 'pass', '兩個檢查各驗一部分，合起來驗完就算');
  assert.equal(result({ ...half, evidence: [run('壞')] }), 'fail', '沒過的還是沒過');
  assert.equal(result({ ...half, evidence: [auto('測')] }), 'built', '後面的檢查驗到全部、只差畫面的，是做好了還沒走過');
  assert.equal(result({ ...half, evidence: [part(auto('測'))] }), 'partial', '後面的檢查只驗到一部分，不能說做好了');
  assert.equal(result({ ...half, rev: 2, evidence: [run('過')] }), 'none', '例子改過而檢查沒寫是對哪一版，照舊不算');
  assert.equal(result({ coverage: 'complete', rev: 2, evidence: [{ ...run('過'), for_rev: 2 }] }), 'pass', '清單寫了是對這一版驗的才算');
  assert.equal(result({ coverage: 'complete', rev: 2, evidence: [{ ...run('過'), for_rev: 2, counts: false }] }), 'none', '清單寫不算數的不算');
  assert.equal(result({ coverage: 'complete', rev: 2, evidence: [{ ...run('過'), for_rev: 1 }] }), 'none');
  assert.equal(result({ evidence: [part(run('過'))] }), 'partial', '舊資料沒寫 coverage，才逐筆看');
  const c = capabilityStatus(cap('F01-C01', { examples: [example('E01', { evidence: [run('過')] }), example('E02', { ...half, evidence: [run('過')] })] }), facts);
  assert.deepEqual([c.state, c.stage], ['part', 'half']);
  const gate = gateOf({ ...c, bugs: [], work: null });
  assert.deepEqual([gate.ok, gate.kind, gate.passed, gate.total, gate.blocks.map((b) => b.text).join()], [false, 'half', 1, 2, '1 條只驗到一部分']);
  assert.match(explain(c.examples[1]).why.join(''), /成功。這些檢查合起來只驗到這一條的一部分：沒有驗金額，所以不算通過/);
});
test('能不能給使用者用：已知的錯優先於通過的檢查；每一種擋住的原因分開數', () => {
  const pass = example('E01', { evidence: [run('過')] });
  const bugged = { ...capabilityStatus(cap('F01-C01', { examples: [pass] }), { ...facts, bugsOf: () => [{ ticket: 9, examples: [], text: '錢會記錯' }] }), work: 'fixing' };
  assert.equal(bugged.examples[0].result, 'pass');
  assert.deepEqual([gateOf(bugged).ok, gateOf(bugged).kind, gateOf(bugged).blocks[0].text, gateBrief(gateOf(bugged))], [false, 'bug', '有已知的錯，正在修：錢會記錯', '有已知的錯']);
  const mixed = { ...capabilityStatus(cap('F01-C01', { examples: [pass, example('E02', { evidence: [auto('測')] }), example('E03'), example('E04', { source: 'undecided' })] }), facts), work: null };
  assert.deepEqual(gateOf(mixed).blocks.map((b) => [b.kind, b.n]), [['missing', 1], ['undecided', 1], ['unwalked', 1]]);
  assert.equal(gateBrief(gateOf(mixed)), '還差 3 條');
  const done = { ...capabilityStatus(cap('F01-C01', { examples: [pass] }), facts), work: null };
  assert.deepEqual([gateOf(done).ok, gateOf(done).kind, gateOf(done).blocks.length], [true, 'can', 0]);
});
test('每條例子：做過的查驗逐筆列出哪一種、哪一版、結果與打得開的紀錄；還欠哪一種各自標，沒有紀錄的不列成查驗', () => {
  const s = clean(); s.sources.acceptance.data.run = 77; s.sources.evidence.data.lines = { 'a.test.ts › 會過': 12 };
  caps(s)[0].examples = [
    example('E01', { evidence: [run('甲'), auto('a.test.ts › 會過')] }),
    example('E02', { kind: 'calc', evidence: [auto('a.test.ts › 沒有這個', true)] }),
    example('E03', { kind: 'legal', evidence: [{ type: 'law_check', required: true }, auto('a.test.ts › 會過')] }),
    example('E04', { evidence: [auto('a.test.ts › 會過')] }),
  ];
  const [e1, e2, e3, e4] = buildBoard(s, { prdDraft }).features[0].abilities[0].examples;
  assert.deepEqual([e1.owes, e1.proofs[0].kind, e1.proofs[0].result, e1.proofs[0].links], [[], '示範站走查（每次更新後程式自動走）', '通過', [{ label: '看那一次走查的執行紀錄', href: 'https://github.com/champagne5722/rent-poc/actions/runs/77' }]]);
  assert.match(e1.proofs[0].version, /更新的那一版（現在這一版）/);
  // 自動檢查的通過是從示範站有更新推出來的：照實寫，不寫哪一天；打開的是檢查的程式，按鈕照實叫
  assert.deepEqual([e1.proofs[1].kind, e1.proofs[1].when, e1.proofs[1].result, e1.proofs[1].basis, e1.proofs[1].links], ['自動檢查', '', '推知通過', '依示範站有更新推知：自動檢查全過才會更新，這裡打開的是檢查的程式，不是那一次的執行紀錄。', [{ label: '看檢查的程式', href: 'https://github.com/champagne5722/rent-poc/blob/a/a.test.ts#L12' }]]);
  // 連得到那一版更新的執行紀錄時直接連過去
  s.sources.deploys.data[0].id = 55;
  const linked = buildBoard(s, { prdDraft }).features[0].abilities[0].examples[0].proofs[1];
  assert.deepEqual([linked.basis, linked.links.map((l) => [l.label, l.href.split('/').slice(-3).join('/')])], ['依示範站有更新推知：自動檢查全過才會更新。', [['看那一版更新的執行紀錄', 'actions/runs/55'], ['看檢查的程式', 'blob/a/a.test.ts#L12']]]);
  assert.deepEqual([e2.owes, e2.lack, e2.proofs.map((x) => [x.result, x.links])], [['自動檢查'], '欠自動檢查（原本的檢查不見了）', [['現在找不到這個檢查', []]]]);
  assert.deepEqual([e3.owes, e3.lack, e3.proofs.length], [['法規核對'], '欠法規核對', 1], '法規核對沒有紀錄，不列成一筆查驗');
  assert.deepEqual([e4.owes, e4.lack], [['示範站走查'], '欠示範站走查（後面做好了）']);
});
test('接下來先做：寫 all 的那一段由資料挑；說法和狀態對不起來的那幾件不列並標出來', () => {
  const s = clean(); caps(s).push(cap('F01-C02', { short: '只差走的', examples: [example('E01', { evidence: [auto('a.test.ts › 會過')] })] }), cap('F01-C03', { short: '還沒做的', examples: [example('E01')] }));
  const f = buildFacts(s).capabilities;
  const note = (next) => readNote({ at: AT, next }, f);
  // 由資料挑：屋主第一版裡每一件只差走一次的
  assert.deepEqual(note([{ do: '把做好的走一遍', why: '走過就算數。', all: '做好了，差走一次' }]).next[0], { do: '把做好的走一遍', why: '走過就算數。', items: ['F01-C02'], warnings: [] });
  // 故意寫錯：說走過就算，底下卻混了還沒做的與已經做得到的
  const wrong = note([{ do: '把做好的走一遍', why: '不用寫新功能，走過就算數。', items: ['F01-C02', 'F01-C03', 'F01-C01'] }]).next[0];
  assert.deepEqual([wrong.items, wrong.warnings], [['F01-C02'], ['這一段說「走過就算數」，但「還沒做的」「能做 F01-C01」不是做好了，差走一次，沒有列在這一段']]);
  assert.match(readNote({ at: AT, next: [{ do: '把做好的走一遍', why: '走過就算數。', items: ['F01-C03'] }] }, f).warnings.join(), /接下來第 1 段：這一段說「走過就算數」/);
  assert.throws(() => note([{ do: '甲', why: '乙', all: '快好了' }]), /不認得的狀態/);
  assert.equal(readNote({ at: AT, principle: '會算錯錢的先。', next: [] }, f).principle, '會算錯錢的先。');
});
test('例子的短標題：版次對得上才用；例子改過而標題沒重寫的，用開頭幾個字頂著並提醒', () => {
  const s = clean(); caps(s)[0].examples = [example('E01', { text: '屋主填好送出，看到一份申請；清單還沒有這間。', evidence: [run('甲')] }), example('E02', { rev: 2, text: '沒填建號就送不出去，也不留資料。', evidence: [] })];
  const titles = { 'F01-C01': { E01: { rev: 1, title: '屋主送出登錄，得到一份申請' }, E02: { rev: 1, title: '沒填建號送不出去' } } };
  const board = buildBoard(s, { prdDraft, titles });
  assert.deepEqual(board.features[0].abilities[0].examples.map((e) => e.title), ['屋主送出登錄，得到一份申請', '沒填建號就送不出去']);
  assert.match(board.problems.join(), /1 條例子沒有短標題/);
  // 真的那一份：每一條都寫了，十五個字上下，沒有工程字
  const real = Object.values(JSON.parse(read('./example-titles.json')).titles).flatMap((c) => Object.values(c));
  assert.deepEqual([real.length > 100, real.filter((t) => t.title.length > 20 || t.title.length < 8 || ENGINEERING.test(t.title))], [true, []]);
});
test('短名用清單寫的；沒寫的用整句前半頂著並提醒', () => {
  const s = clean(); caps(s)[0].short = '登錄房子'; caps(s).push(cap('F01-C02', { can: '屋主能上傳謄本，交給平台核對' }));
  const board = buildBoard(s, { prdDraft });
  assert.deepEqual(board.features[0].abilities.map((a) => a.name), ['登錄房子', '上傳謄本']);
  assert.match(board.problems.join(), /1 件事沒有短名/);
  assert.deepEqual([board.features[0].abilities[0].gate.kind, board.scopes.owner.kinds.can, board.features[0].abilities[0].step], ['can', 2, 1]);
});
test('手動走過的：示範站換版而且盯著的檔案有改才過期，沒寫盯哪裡就一律過期', () => {
  const ev = { evidence: [walk('1. 走')] };
  assert.equal(result(ev, facts, { watch: ['src/lib/'] }), 'stale');
  assert.equal(result(ev, facts, { watch: ['src/app/'] }), 'pass');
  assert.equal(result(ev, facts, {}), 'stale');
  assert.equal(result(ev, { ...facts, walk: { ...facts.walk, sha: 'a' } }), 'pass');
});
test('手動走過的例子對照：通過才算過，失敗算沒過，只做到一部分落做一部分並帶原因，沒有執行維持原樣；讀不到表說讀不到', () => {
  const withExamples = {
    ...facts,
    walk: {
      ...facts.walk,
      examples: [
        { id: 'F01-C04-E01', result: '通過', reason: '' },
        { id: 'F01-C01-E01', result: '只做到一部分', reason: '不動產清單把還沒成立的申請列在「尚未成立」一組（#1776）' },
        { id: 'F01-C03-E03', result: '沒有執行', reason: '不能等 1 個工作日' },
        { id: 'F01-C02-E01', result: '失敗', reason: '送出按鈕沒有回應' },
      ],
    },
  };
  const same = { ...withExamples, walk: { ...withExamples.walk, sha: 'a' } };
  assert.equal(result({ coverage: 'complete', evidence: [walk('e2e/walkthrough/self-rental.walk.ts › 例子 F01-C04-E01')] }, same), 'pass');
  assert.equal(result({ evidence: [walk('例子 F01-C04-E01')] }, same), 'pass');
  assert.equal(result({ evidence: [walk('e2e/walkthrough/self-rental.walk.ts › 例子 F01-C04-E01')] }, withExamples, { watch: ['src/lib/'] }), 'stale');
  assert.equal(result({ evidence: [walk('e2e/walkthrough/self-rental.walk.ts › 例子 F01-C04-E01')] }, withExamples, { watch: ['src/app/'] }), 'pass');
  assert.equal(result({ coverage: 'complete', evidence: [walk('e2e/walkthrough/self-rental.walk.ts › 例子 F01-C02-E01')] }, same), 'fail');
  // 「只做到一部分」：就算 coverage 寫 complete 仍是 partial，整件事落在「做一部分」（half）而非「差走一次」（walk），說明帶第三欄原因且不寫沒走到
  const partEx = exampleResult(example('E01', { coverage: 'complete', evidence: [walk('e2e/walkthrough/self-rental.walk.ts › 例子 F01-C01-E01')] }), { id: 'F01-C01' }, same);
  assert.equal(partEx.result, 'partial');
  assert.equal(partEx.gap, '不動產清單把還沒成立的申請列在「尚未成立」一組（#1776）');
  const partWhy = explain(partEx).why.join('');
  assert.match(partWhy, /只做到一部分/);
  assert.match(partWhy, /不動產清單把還沒成立的申請列在「尚未成立」一組/);
  assert.doesNotMatch(partWhy, /沒有走到|成功/);
  assert.equal(status([example('E01', { coverage: 'complete', evidence: [walk('e2e/walkthrough/self-rental.walk.ts › 例子 F01-C01-E01')] })], same), 'unsure half');
  // 看板層級：整件事 state 是 half，例子的 lack 與查驗結果帶走查給的原因
  const s = clean();
  s.sources.walk = ok({ ...same.walk });
  caps(s)[0].examples = [example('E01', { coverage: 'complete', evidence: [walk('e2e/walkthrough/self-rental.walk.ts › 例子 F01-C01-E01')] })];
  const ab = buildBoard(s, { prdDraft }).features[0].abilities[0];
  assert.equal(ab.state, 'half');
  assert.match(ab.examples[0].lack, /不動產清單把還沒成立的申請列在「尚未成立」一組/);
  assert.match(ab.examples[0].proofs[0].result, /只做到一部分.*不動產清單把還沒成立的申請列在「尚未成立」一組/);
  // 「沒有執行」維持原樣：例子是 unverified，整件事落在「差走一次」（walk）
  assert.equal(result({ coverage: 'complete', evidence: [walk('e2e/walkthrough/self-rental.walk.ts › 例子 F01-C03-E03')] }, same), 'unverified');
  assert.equal(status([example('E01', { coverage: 'complete', evidence: [walk('e2e/walkthrough/self-rental.walk.ts › 例子 F01-C03-E03')] })], same), 'unsure walk');
  assert.equal(result({ evidence: [walk('e2e/walkthrough/self-rental.walk.ts › 例子 F99-C99-E99')] }, same), 'lost');
  // 讀不到例子對照表時，照現在的方式說讀不到，不當成通過
  const noTable = exampleResult(example('E01', { evidence: [walk('e2e/walkthrough/self-rental.walk.ts › 例子 F01-C04-E01')] }), { id: 'F01-C01' }, facts);
  assert.equal(noTable.result, 'unverified');
  assert.match(explain(noTable).why.join(''), /這次讀不到走查的紀錄/);
  // 舊的步驟寫法照舊能用
  assert.equal(result({ evidence: [walk('檔 › 1. 走')] }, same), 'pass');
});
test('讀不到來源時是「這次沒驗」，不是通過，也不是還沒做', () => {
  assert.equal(result({ evidence: [run('過')] }, { ...facts, acceptance: null }), 'unverified');
  assert.equal(result({ evidence: [run('過')] }, { ...facts, acceptance: { ...facts.acceptance, sha: '別版' } }), 'unverified');
  assert.equal(result({ kind: 'guard', evidence: [auto('測', true)] }, { ...facts, evidence: null }), 'unverified');
});

// ---- 一件事怎麼算 ----
const status = (examples, f = facts, bugs = []) => { const { state, stage } = capabilityStatus(cap('F01-C01', { examples }), { ...f, bugsOf: () => bugs }); return `${state} ${stage}`; };
const E = (id, ...evidence) => example(id, { evidence });
test('一件事：五種狀態與看板上的五種說法', () => {
  assert.equal(status([E('E01', run('過')), E('E02', run('過'))]), 'can can');
  assert.equal(status([E('E01', run('過')), E('E02', run('沒有'), auto('測'))]), 'part walk');
  assert.equal(status([E('E01', run('過')), E('E02')]), 'part half');
  assert.equal(status([E('E01', walk('1. 走'))]), 'unsure walk');
  assert.equal(status([E('E01', run('沒有'), auto('測'))]), 'cannot walk');
  assert.equal(status([E('E01', run('沒有'), auto('測')), E('E02')]), 'cannot half');
  assert.equal(status([E('E01'), example('E02', { source: 'undecided' })]), 'cannot todo');
  assert.equal(status([E('E01', run('過')), example('E02', { must: false })]), 'can can', '不是必要的例子不影響');
  assert.equal(status([example('E01', { kind: 'guard', evidence: [auto('測', true)] })]), 'can walk', '全是規則、沒從畫面走過的，不進大數字');
});
test('一件事：以前通過、現在沒過才是壞了；有開著的錯最多是做一部分', () => {
  const before = { ...facts, history: { passed: { 'F01-C01/E01': { rev: 1, at: OLD } } } };
  assert.equal(status([E('E01', run('壞')), E('E02', run('過'))], before), 'broken broken');
  assert.equal(status([E('E01', run('壞')), E('E02', run('過'))]), 'part half', '第一次算沒有歷史，不寫壞了');
  assert.equal(status([E('E01', run('過'))], facts, [{ ticket: 9, examples: [] }]), 'part half');
});
test('幾件事合起來', () => {
  assert.deepEqual([['can', 'can'], ['can', 'walk'], ['walk', 'half'], ['todo', 'todo'], ['todo', 'walk'], ['can', 'broken'], []].map(combine), ['can', 'walk', 'half', 'todo', 'half', 'broken', 'todo']);
});
test('固定案例：提早搬走，12 條裡 5 條通過、1 條有已知的錯、1 條還沒定、5 條還不能', () => {
  const s = clean();
  s.sources.deploys = ok([{ sha: fixed.acceptance.sha, deployed: true, conclusion: 'success', at: fixed.acceptance.at }]);
  s.sources.acceptance = ok(fixed.acceptance);
  s.sources.evidence.data.tests = Object.fromEntries(fixed.tests.map((t) => [t, 'found']));
  s.sources.issues.data.issues.push(issue(1721, { labels: ['bug'] }));
  Object.assign(s.sources.plan.data.list, { features: [feature('F06', { capabilities: [fixed.capability] })], bugs: fixed.bugs });
  const c = buildFacts(s).capabilities.get('F06-C03');
  assert.deepEqual({ state: c.state, stage: c.stage, tally: tallyExamples(c.examples) }, fixed.expected);
});

// ---- 故意弄壞 ----
const history = (s) => writeHistory(emptyHistory(), OLD, [...buildFacts({ ...s, takenAt: OLD }).capabilities.values()]);
test('弄壞一項驗收：那件事變壞了，總覽的退回加一；修好後恢復', () => {
  const s = withRealPlan();
  s.sources.plan.data.list.features[0].capabilities.unshift(cap('F01-C01'));
  s.history = history(s);
  assert.equal(buildBoard(s, { prdDraft }).scopes.owner.week.lost.length, 0);
  s.sources.acceptance.data.items[0].result = '失敗';
  const board = buildBoard(s, { prdDraft });
  assert.equal(only1(s).stage, 'broken');
  assert.deepEqual(board.scopes.owner.week.lost, ['F01-C01']);
  assert.equal(board.scopes.owner.broken, 1);
  s.sources.acceptance.data.items[0].result = '通過';
  assert.equal(only1(s).stage, 'can');
});
test('某一項改成略過：不算通過', () => {
  const s = clean(); s.sources.acceptance.data.items[0].result = '略過';
  assert.equal(only1(s).examples[0].result, 'unverified');
  assert.notEqual(only1(s).stage, 'can');
});
test('錯誤票寫了能力編號而且開著：最多做一部分；關了或不是錯誤票就不影響', () => {
  const s = clean();
  const at = (over) => { s.sources.issues.data.issues[1] = issue(2, { labels: ['bug'], body: '能力：F01-C01/E01\n', ...over }); return only1(s); };
  assert.equal(at({}).stage, 'half');
  assert.equal(at({}).examples[0].flawed, true);
  assert.equal(at({ state: 'closed', closedAt: OLD }).stage, 'can');
  assert.equal(at({ labels: ['internal'] }).stage, 'can');
  assert.deepEqual(capabilityRefs('x\n- 能力：F06-C03、F07-C01/E02\n能力不足'), [{ id: 'F06-C03', example: null }, { id: 'F07-C01', example: 'E02' }]);
});
test('正在做：開著的改動對到錯誤票是正在修，對到自己的票或依據是正在做；對不到的另外數，不說沒有', () => {
  const s = clean();
  caps(s).push(cap('F01-C02', { tickets: [], basis: [{ kind: 'spec', ref: '#5、#6' }] }), cap('F01-C03', { tickets: [] }));
  s.sources.issues.data.issues.push(issue(5), issue(6), issue(7, { labels: ['bug'] }));
  s.sources.plan.data.list.bugs = [{ ticket: 7, capability: 'F01-C01', examples: [], text: '算錯' }];
  s.sources.issues.data.pulls = [pull(20, { title: '#6 做' }), pull(21, { title: '#7 修' }), pull(22, { title: '沒寫票號' }), pull(23, { title: '#2 工程內務' }), pull(24, { title: '#6', state: 'closed' })];
  const f = buildFacts(s);
  assert.deepEqual(['F01-C01', 'F01-C02', 'F01-C03'].map((id) => f.capabilities.get(id).work), ['fixing', 'building', null]);
  assert.deepEqual(f.strayPulls.map((p) => p.number), [22]);
});
test('開著的改動在做哪幾件事：看它與它處理的票寫到的編號，或清單指定的；工程內務不算對不到', () => {
  const s = clean(); caps(s).push(cap('F01-C02', { tickets: [] }), cap('F01-C03', { tickets: [] }));
  s.sources.issues.data.issues.push(issue(7, { body: '要補 F01-C03 的例子' }));
  s.sources.issues.data.pulls = [pull(20, { body: '需求例子 F01-C02' }), pull(21, { title: '驗收 #7' }), pull(22, { title: '修排程' }), pull(23, { title: '個資修正' }), pull(24, { title: '沒寫的' })];
  Object.assign(s.sources.plan.data.list, { pulls: [{ pull: 23, capabilities: ['F01-C02'] }] }); s.sources.plan.data.list.engineering.pulls = [22];
  const f = buildFacts(s);
  assert.deepEqual([f.capabilities.get('F01-C02').work, f.capabilities.get('F01-C03').work, f.strayPulls.map((p) => p.number)], ['building', 'building', [24]]);
});
test('證明不了這件事的檢查不算通過；只影響寫到的那一件', () => {
  const s = clean(); caps(s).push(cap('F01-C02'));
  s.sources.plan.data.list.weakChecks = [{ check: '甲', capability: 'F01-C02', why: '走的是別人的帳號。' }];
  const f = buildFacts(s);
  assert.equal(f.capabilities.get('F01-C01').stage, 'can');
  assert.equal(f.capabilities.get('F01-C02').stage, 'todo');
});
test('功能清單出現狀態欄位就整份拒絕', () => {
  for (const key of ['status', 'passes', 'done', 'progress', 'state', '完成']) {
    const s = clean(); caps(s)[0].examples[0][key] = 'x';
    assert.throws(() => buildFacts(s), /狀態只能由程式從檢查的結果算/, key);
  }
  assertList(JSON.parse(read('../../docs/agents/feature-list.json')));
  const twice = clean(); caps(twice).push(cap('F01-C01'));
  assert.throws(() => buildFacts(twice), /有兩個/);
});

// ---- 歷史 ----
test('歷史：同一份快照算兩次結果相同，只看更早的紀錄；多了、退回、恢復分得開', () => {
  const c = (stage) => [{ id: 'X', stage, examples: [{ id: 'E01', rev: 1, result: stage === 'can' ? 'pass' : 'fail' }] }];
  let h = emptyHistory();
  for (const [day, stage] of [['24', 'can'], ['25', 'broken'], ['26', 'can']]) h = writeHistory(h, `2026-12-${day}T09:00:00.000Z`, c(stage));
  const now = readHistory(h, AT);
  assert.equal(now.passed['X/E01'].at, '2026-12-24T09:00:00.000Z');
  const w = week(now, c('half'));
  assert.deepEqual(w.events.map((e) => [e.day, e.move]), [['2026-12-28', 'lost'], ['2026-12-26', 'back'], ['2026-12-25', 'lost']]);
  assert.deepEqual([w.gained, w.lost], [[], ['X']]);
  const once = writeHistory(h, AT, c('half'));
  assert.deepEqual(readHistory(once, AT), now);
  assert.deepEqual(writeHistory(once, AT, c('half')), once);
  assert.equal(week(readHistory(emptyHistory(), AT), c('can')), null);
});
test('歷史：清單改過標準的那一件不拿來比，不算退回也不算多了', () => {
  const c = (stage, def) => [{ id: 'X', stage, def, examples: [] }];
  const h = writeHistory(emptyHistory(), OLD, c('can', 'a'));
  assert.deepEqual(week(readHistory(h, AT), c('walk', 'b')), { reset: ['X'], blind: ['X'], starts: {}, since: '2026-12-26', events: [], gained: [], lost: [] }, '標準改過的另外列，而且說沒有可比資料，不寫成 0 件');
  // 標準改過之後又過了一天：從改的那天起可以比，更早的不能比；留著的紀錄仍查得到最近一次退回、當時記下的原因，並標明那次標準也換了
  const NEXT = '2026-12-29T09:00:00.000Z';
  const h2 = writeHistory(h, AT, c('walk', 'b'), null, () => '有已知的錯：會記錯');
  const w = week(readHistory(h2, NEXT), c('can', 'b'));
  assert.deepEqual([w.blind, w.starts, w.gained, w.lost], [[], { X: '2026-12-28' }, ['X'], []]);
  assert.deepEqual(lastLost(readHistory(h2, NEXT), c('can', 'b')), [{ id: 'X', day: '2026-12-28', to: 'walk', same: false, why: '有已知的錯：會記錯' }]);
  assert.deepEqual(lastLost(readHistory(h, AT), c('can', 'a')), []);
  assert.deepEqual([week(readHistory(h, AT), c('walk', 'a')).lost, week(readHistory(h, AT), c('walk', 'a')).reset], [['X'], []]);
});
test('第一次算：用前幾天示範站實際的結果回頭算，所以馬上看得出壞了', () => {
  const s = clean();
  s.past = [{ at: OLD, sha: 'z', acceptance: { sha: 'z', at: OLD, items: [{ name: '甲', result: '通過' }] }, evidence: { tests: {} }, changedSince: {} }];
  s.sources.acceptance.data.items[0].result = '失敗';
  s.history = seedHistory(s);
  assert.equal(only1(s).stage, 'broken');
});

// ---- 現在的狀況 ----
const three = () => new Map([['F01-C01', { id: 'F01-C01', stage: 'half' }], ['F01-C02', { id: 'F01-C02', stage: 'can' }], ['F01-C03', { id: 'F01-C03', stage: 'broken' }]]);
test('現在的狀況：一段話拿掉記號讀得順；和算出來的不同、寫了數字、沒附憑據、漏提壞了的，都標出來', () => {
  const n = readNote({ at: AT, stuck: '登錄卡住{F01-C01=做得到}。', added: '完成 3 件{F01-C02=做得到}。', means: '還不錯。', next: [{ do: '修', why: '急', items: ['F01-C01'] }] }, three());
  assert.equal(n.text, '登錄卡住。完成 3 件。還不錯。');
  assert.deepEqual(n.refs, [{ id: 'F01-C01', wrote: '做得到' }, { id: 'F01-C02', wrote: null }]);
  assert.deepEqual(n.general, ['句子裡的數字是人寫的，以算出來的為準', '有一句沒有附憑據，點不到是哪一件事', '有 1 件壞了，這一段沒有提到']);
  assert.ok(n.warnings.includes('F01-C01 寫的時候是「做得到」，現在算出來是「做一部分」'));
  assert.equal(readNote(null, three()), null);
  assert.throws(() => readNote({ at: AT, stuck: '{F01-C01=完成}' }, three()), /不認得的狀態/);
  assert.equal(readNote({ at: AT, stuck: '照 ADR 做' }, new Map()).text, '');
});
test('接下來先做：沒寫為什麼、寫了日期、已經做完的都標出來；寫完之後又退回也標', () => {
  const n = readNote({ at: OLD, next: [{ do: '下週修', items: ['F01-C02'] }] }, three(), { events: [{ id: 'F01-C01', move: 'lost', day: '2026-12-28' }] });
  assert.deepEqual(n.next[0].warnings, ['沒有寫為什麼先做這一段', '不寫日期：沒有可靠的完成日', '這一段每一件都做得到了，可以拿掉']);
  assert.ok(n.general.includes('寫完之後又有 1 件退回，這一段還沒有更新'));
});
test('壞了的有期限：從退回那天起算，超過三天是過期；只差重走的不算壞', () => {
  const c = [{ id: 'A', stage: 'broken' }, { id: 'B', stage: 'half' }, { id: 'C', stage: 'walk' }];
  const recent = { lost: ['A', 'B', 'C'], events: [{ id: 'A', move: 'lost', day: '2026-12-24' }, { id: 'B', move: 'lost', day: '2026-12-26' }, { id: 'C', move: 'lost', day: '2026-12-20' }] };
  assert.deepEqual(badOf(recent, c, '2026-12-28', 3).map((b) => [b.id, b.days, b.late]), [['A', 4, true], ['B', 2, false]]);  const days = [{ day: '2026-12-23', states: { A: 'can' } }, { day: '2026-12-24', states: { A: 'broken' } }, { day: '2026-12-27', states: { A: 'broken' } }];
  assert.deepEqual(badOf({ lost: ['A'], events: [] }, c.slice(0, 1), '2026-12-28', 3, days).map((b) => [b.since, b.days, b.late]), [['2026-12-24', 4, true]], '查不到退回那天時，從連續壞了的第一天起算');
});
test('你說過的事：現在在哪由對到的那幾件事算，不看表上人填的狀態', () => {
  const s = withRealPlan();
  s.sources.plan.data.list.features[0].capabilities.unshift(cap('F01-C01', { basis: [{ kind: 'decision', ref: '已定事項 S01' }] }));
  s.sources.register.data.register.items.push({ id: 'S02', content: '要能賣掉', kind: '原話', status: '已做到', quotes: [], gaps: [] }, { id: 'S03', content: '先給原型', kind: '原話', status: '照舊', quotes: [], gaps: [] });
  assert.deepEqual(buildBoard(s, { prdDraft }).decisions.map((d) => d.state), ['can', 'none', 'keep']);
});

// ---- 漏接 ----
const leaksOf = (change) => { const s = clean(); change(s.sources, s); return findLeaks(s, prdDraft); };
const only = (r, key) => assert.deepEqual(Object.entries(r.counts).filter(([, n]) => n).map(([k]) => k), key ? [key].flat() : []);
const list = (s) => s.plan.data.list;
test('漏接：乾淨的資料一類都不報', () => only(leaksOf(() => {}), null));
test('漏接 1：票對不到功能，也沒標工程內務', () => {
  const r = leaksOf((s) => s.issues.data.issues.push(issue(7)));
  only(r, 'unmapped');
  assert.equal(r.leaks.unmapped[0].ticket, 7);
});
test('漏接 2：還沒做得到的事沒有開著的票', () => {
  const r = leaksOf((s) => { list(s).features[0].capabilities.push(cap('F01-C02', { tickets: [8], examples: [E('E01', walk('1. 走'))] })); });
  only(r, 'undoneWithoutTicket');
  assert.deepEqual(r.leaks.undoneWithoutTicket[0].closed, [8]);
});
test('漏接 3：開工超過一天沒動靜的 PR 與分支；有動靜的、PR 已關的不報', () => {
  const r = leaksOf((s) => {
    s.issues.data.pulls = [pull(20, { title: '#1 做', updatedAt: OLD }), pull(21, { title: '#1 做' })];
    s.branches.data = [{ name: 'old', at: OLD, pull: null }, { name: 'new', at: AT, pull: null }, { name: 'dropped', at: OLD, pull: { number: 5, state: 'closed' } }];
  });
  only(r, 'idle');
  assert.deepEqual(r.leaks.idle.map((x) => x.number || x.name), [20, 'old']);
});
test('漏接 4：前面的票都關了但沒人接；有 PR 或有人認領的不報', () => {
  const r = leaksOf((s) => {
    const free = { blockedTotal: 1, unblockedAt: OLD, parent: 1 };
    s.issues.data.issues = [issue(1), issue(3, free), issue(4, free), issue(5, { ...free, assigned: true }), issue(6, { ...free, blockedBy: [3] })];
    s.issues.data.pulls = [pull(20, { title: '#4 做' })];
    list(s).features[0].specs = [1];
  });
  only(r, ['unpicked', 'pullWithoutNeed']);
  assert.deepEqual(r.leaks.unpicked.map((x) => x.ticket), [3]);
});
test('漏接 5：功能沒有任何票也沒有檢查', () => only(leaksOf((s) => list(s).features.push(feature('F02', { phase: 'Phase 2' }))), 'emptyFeature'));
test('漏接 6：寫了檢查但結果裡沒有，或這次沒過', () => {
  const a = leaksOf((s) => { s.acceptance.data.items[0].result = '失敗'; });
  assert.deepEqual(a.leaks.brokenEvidence[0].evidence, ['甲']);
  const b = leaksOf((s) => { list(s).features[0].capabilities[0].examples[0].evidence.push(auto('改名了')); });
  only(b, 'brokenEvidence');
});
test('漏接 7：PRD 的目標沒有功能、已定的事沒有工作', () => {
  only(leaksOf((s) => { list(s).features[0].goal_ids = []; }), 'prdWithoutWork');
  const r = leaksOf((s) => { s.register.data.register.items.push({ id: 'S02', content: '要能賣掉', kind: '原話', status: '做了一部分', gaps: [{ ticket: 99, what: 'x' }] }); });
  only(r, 'prdWithoutWork');
  assert.equal(r.leaks.prdWithoutWork[0].id, 'S02');
});
test('漏接 8：有工作，但沒有寫依據，PRD 也沒有提到', () => {
  only(leaksOf((s) => { s.issues.data.issues.push(issue(9, { body: '沒寫' })); list(s).features[0].tickets = [9]; }), 'workWithoutBasis');
});
test('漏接 9：例子沒有寫任何檢查，也沒有開著的票要補', () => {
  only(leaksOf((s) => { list(s).features[0].capabilities.push(cap('F01-C02', { tickets: [], examples: [E('E01')] })); }), ['undoneWithoutTicket', 'exampleWithoutCheck']);
});
test('漏接 10：示範站有走，但沒有例子引用', () => {
  const r = leaksOf((s) => s.acceptance.data.items.push({ name: '乙', result: '通過' }));
  only(r, 'checkWithoutExample');
  assert.equal(r.leaks.checkWithoutExample[0].check, '乙');
});
test('漏接 11：做得到的事退回了，沒有開著的票', () => {
  const r = leaksOf((s, all) => { list(s).features[0].capabilities[0].tickets = []; all.history = history(all); s.acceptance.data.items[0].result = '失敗'; });
  assert.deepEqual(r.leaks.regressedWithoutTicket.map((x) => x.capability), ['F01-C01']);
});
test('漏接 12：手動走過的過期超過 7 天沒有人重走', () => {
  const stale = (at) => leaksOf((s) => { s.walk.data.at = at; list(s).features[0].capabilities[0].examples = [E('E01', run('甲')), E('E02', walk('1. 走'))]; });
  only(stale('2026-12-10T00:00:00.000Z'), 'staleManual');
  only(stale(OLD), null);
});
test('漏接 13：壞了超過三天沒修也沒說明；說明過就不報', () => {
  const run3 = (note) => leaksOf((s, all) => {
    all.history = writeHistory(writeHistory(emptyHistory(), '2026-12-20T09:00:00.000Z', [...buildFacts(all).capabilities.values()]), '2026-12-23T09:00:00.000Z', [{ id: 'F01-C01', stage: 'broken', examples: [] }]);
    s.acceptance.data.items[0].result = '失敗'; all.note = note;
  }).leaks.overdueBroken;
  assert.deepEqual(run3(null).map((x) => [x.capability, x.days]), [['F01-C01', 5]]);
  assert.deepEqual(run3({ explained: { 'F01-C01': '等對方' } }), []);
});
test('漏接 14：票上有使用者的原話，對照表查不到；登記過的不報', () => {
  const body = '## 出處\n使用者 2026-12-28 說「押金要讓我看得到還剩多少」';
  const r = leaksOf((s) => { s.issues.data.issues[0].body = body; });
  only(r, 'quoteNotRegistered');
  only(leaksOf((s) => { s.issues.data.issues[0].body = body; s.register.data.register.items[0].quotes = [{ text: '押金，要讓我看得到還剩多少。' }]; }), null);
});
test('漏接 15：使用者定過的事沒有對到任何一件事', () => {
  const r = leaksOf((s) => { list(s).features[0].capabilities[0].basis = [{ kind: 'decision', ref: '已定事項 S09' }]; });
  only(r, 'decisionWithoutNeed');
});
test('漏接 16：排在最前面的那一段有事情沒人接；有 PR 就不報', () => {
  const at = (pulls) => leaksOf((s, all) => { list(s).features[0].capabilities.push(cap('F01-C02', { examples: [E('E01', walk('1. 走'))] })); s.issues.data.pulls = pulls; all.note = { at: AT, next: [{ do: '走', why: '快', items: ['F01-C02'] }] }; });
  only(at([]), 'nextWithoutWorker');
  only(at([pull(20, { title: '#1 做' })]), null);
});
test('漏接 17、18：PR 對不到任何一件事；追蹤卡沒寫專案', () => {
  only(leaksOf((s) => { s.issues.data.pulls = [pull(20, { title: '沒寫票號' })]; }), 'pullWithoutNeed');
  only(leaksOf((s) => { s.cards.data.unmarked = [{ bot: '甲', number: 5, status: 'waiting' }]; }), 'cardWithoutProject');
});
test('漏接的文字版：每一類都有一段，讀不到的來源寫在最前面', () => {
  const md = leaksMarkdown(leaksOf((s) => { s.branches = fail('原因甲'); }));
  assert.equal(md.match(/^## /gm).length, Object.keys(LEAKS).length);
  assert.match(md, /branches：原因甲/);
});

// ---- 給使用者看的文字 ----
/** 使用者看得到的每一句字串。原話照抄，不檢查；代號與圖檔不算。 */
function strings(o, key = '') {
  if (typeof o === 'string') return ['id', 'svg', 'slug', 'state', 'key', 'at', 'takenAt', 'lastUpdate', 'demo', 'scope', 'move', 'from', 'to', 'day', 'since', 'href', 'fromAt'].includes(key) ? [] : [o];
  if (Array.isArray(o)) return ['features', 'abilities', 'designs', 'decisions', 'gained', 'lost'].includes(key) && typeof o[0] === 'string' ? [] : o.flatMap((x) => strings(x, key));
  return o && typeof o === 'object' ? Object.entries(o).filter(([k]) => k !== 'quote').flatMap(([k, v]) => strings(v, k)) : [];
}
test('看板的每一句都沒有工程字，也不帶檢查的原名、票號與狀態以外的欄位', () => {
  const s = withRealPlan();
  s.sources.issues.data.issues.push(...drafts.map((d) => issue(d.number, { title: d.title, state: 'closed', reason: 'completed', closedAt: AT })));
  s.sources.evidence.data.shipped = drafts.map((d) => d.number);
  s.note = JSON.parse(read('./note.example.json'));
  const board = buildBoard(s, { drafts, prdDraft });
  assert.equal(board.shipped.length, drafts.length);
  assert.deepEqual(strings(board).filter((t) => ENGINEERING.test(t)), []);
  assert.deepEqual(board.diagrams.flatMap((d) => [...d.svg.matchAll(/<text[^>]*>([^<]+)</g)].map((m) => m[1])).filter((t) => ENGINEERING.test(t)), []);
  // 連到紀錄的網址不是畫面上的字，另外看：只准連到這個程式庫的執行紀錄與檔案
  assert.equal(JSON.stringify(board, (k, v) => (k === 'href' ? undefined : v)).match(/"tickets"|"evidence"|"check"|\.test\.ts|案件生命週期：/), null);
  const hrefs = []; JSON.stringify(board, (k, v) => { if (k === 'href' && v) hrefs.push(v); return v; });
  assert.deepEqual(hrefs.filter((h) => !/^https:\/\/github\.com\/champagne5722\/rent-poc\/(?:actions\/runs\/\d+|blob\/[0-9a-f]+\/.+)$/.test(h)), []);
});
test('清單裡帶工程字的句子換成提醒，件數不變', () => {
  const s = clean(); caps(s)[0].can = '照 ADR 做';
  s.sources.plan.data.list.features.push(...withRealPlan().sources.plan.data.list.features.slice(1));
  const board = buildBoard(s, { prdDraft });
  assert.equal(board.features[0].abilities[0].text, '（這一句還要改成白話）');
  assert.match(board.problems.join(), /1 句還要改成白話/);
});
test('來自對照表的文字帶工程字就不放，並算有幾條', () => {
  const s = withRealPlan();
  s.sources.register.data.register.items.push({ id: 'S03', content: '照 ADR 的規格做', kind: '原話', status: '照舊', gaps: [] });
  const board = buildBoard(s, { prdDraft });
  assert.deepEqual(board.decisions.map((d) => d.id), ['S01']);
  assert.equal(board.hidden, 1);
});
test('等你決定只看追蹤卡；別的專案的卡不收；讀不到時不說沒有', () => {
  const s = withRealPlan();
  s.sources.cards = ok({ unmarked: [{ bot: '甲', number: 5, status: 'needs_you' }], cards: [{ title: '要不要付費', status: 'needs_you', question: [{ text: '現在就選嗎？', options: [{ label: '現在', detail: '要付費' }, '之後'], recommended: 2 }] }, { title: '別的', status: 'in_progress' }] });
  assert.equal(buildBoard(s, { prdDraft }).cardsUnmarked, 1);
  assert.deepEqual(buildBoard(s, { prdDraft }).needsYou, [{ title: '要不要付費', goal: '', questions: [{ text: '現在就選嗎？', context: [], options: ['現在：要付費', '之後'], recommended: '之後' }] }]);
  s.sources.cards = fail();
  assert.equal(buildBoard(s, { prdDraft }).cardsRead, false);
  assert.deepEqual(questionTexts({ questions: [{ question: '一？' }, '二？'] }), ['一？', '二？']);
  const kind = (title, description = '', bot = '甲') => cardProject({ title, description }, bot);
  assert.deepEqual([kind('other-app 換流程', '資產管理系統也用'), kind('rent-poc 換流程'), kind('第一版屋主流程'), kind('報告', '給資產管理系統'), kind('報告', '', '資產管理系統 PM')], ['other', 'ours', 'unmarked', 'ours', 'ours']);
  const asked = { text: '可以看了。\n- 這是原型\n順嗎？\n- 順\n- 不順', decisions: [{ question: '順嗎？', replies: [{ label: '順', recommended: true }, { label: '不順' }] }] };
  assert.deepEqual(questionList(asked), [{ text: '順嗎？', context: ['可以看了。', '這是原型'], options: ['順', '不順'], recommended: '順' }]);
});
test('每一個來源失敗都列出來，而且不會因此變成做得到', () => {
  for (const key of ['fetched', 'issues', 'cards', 'deploys', 'acceptance', 'walk', 'design', 'adrs', 'register', 'plan', 'evidence']) {
    const s = withRealPlan();
    const before = buildBoard(s, { prdDraft }).scopes;
    s.sources[key] = fail('原因甲');
    const board = buildBoard(s, { prdDraft });
    assert.deepEqual(board.broken.map((b) => b.error), ['原因甲'], key);
    for (const k of Object.keys(before)) assert.ok(board.scopes[k].can <= before[k].can, `${key} 讀不到，${k} 的做得到反而變多`);
  }
});
test('一間房子的一生：每一塊的狀態跟著算；清單少了圖上寫的事，圖照畫，另外提醒', () => {
  const s = clean();
  const spec = { life: { title: '一生', desc: '', events: [{ name: '登錄', needs: ['步驟:登錄'] }, { name: '賣掉', needs: ['F99-C01'] }], lanes: [{ name: '持有', sub: '誰的', bars: [{ from: 1, to: 3, label: '陳先生' }] }], notes: ['賣掉那天換人'] } };
  const life = () => buildDiagrams(buildFacts(s), spec)[0];
  assert.deepEqual([life().slug, life().svg.match(/dg-node dg-can/g).length, life().nodes.map((n) => n.abilities)], ['product-life', 1, [['F01-C01'], []]]);
  s.sources.acceptance.data.items[0].result = '略過';
  assert.equal(life().svg.match(/dg-node dg-can/g), null);
  assert.ok(buildDiagrams(buildFacts(s), spec).missing.length > 0);
  assert.deepEqual(buildDiagrams(buildFacts(s), null).length, 0);
  // 有已知的錯的那一塊換成驚嘆號，圖例也有這一種
  const bugged = clean(); bugged.sources.plan.data.list.bugs = [{ ticket: 1, capability: 'F01-C01', examples: [], text: '會記錯' }];
  const svg = buildDiagrams(buildFacts(bugged), spec)[0].svg;
  assert.deepEqual([svg.match(/dg-node dg-bug/g).length, svg.match(/有已知的錯/g).length], [1, 2]);
  // 責任鏈：內容照商業設計畫，沒有可以點的塊，也不放狀態的圖例
  const draft = JSON.parse(read('./business-draft.json'));
  const chain = buildDiagrams(buildFacts(s), draft).find((d) => d.slug === 'product-chain');
  assert.deepEqual([chain.nodes.length, /dg-node/.test(chain.svg), /做得到/.test(chain.svg)], [0, false, false]);
  for (const t of ['自己出租', '委託代管', '包租', '租約：出租人還是屋主', '委託管理契約', '替屋主處理', '轉租', '次承租人', '業者走了', '屋主和住的人之間沒有合約']) assert.ok(chain.svg.includes(t), t);
});
test('商業設計只從一處讀：產品說明有那一節就用它，沒有才用草稿；讀不懂就照舊用草稿並提醒；帶工程字的句子不放', () => {
  const draft = JSON.parse(read('./business-draft.json'));
  assert.deepEqual([readBusiness('# 產品', draft).from, readBusiness('# 產品', draft).warning, readBusiness('# 產品', draft).說明], ['draft', null, undefined]);
  const own = { ...draft, title: '寫進產品說明的版本' };
  const md = (body) => `# 產品\n\n## 商業設計\n\n\`\`\`json\n${body}\n\`\`\`\n\n## 別的\n`;
  assert.deepEqual([readBusiness(md(JSON.stringify(own)), draft).from, readBusiness(md(JSON.stringify(own)), draft).title], ['product', '寫進產品說明的版本']);
  const { gaps, platform, sourceNotes, notDoing, ...must } = own;
  assert.deepEqual([gaps && platform && notDoing && sourceNotes.length > 0, readBusiness(md(JSON.stringify(must)), draft).from, readBusiness(md(JSON.stringify(must)), draft).sourceNotes], [true, 'product', []], '選填的沒寫也讀得進來');
  assert.deepEqual([readBusiness(md('{"title":"少了欄位"}'), draft).from, readBusiness(md('壞掉'), draft).warning], ['draft', '產品說明裡的商業設計讀不懂，先用草稿']);
  const s = withRealPlan();
  const board = buildBoard(s, { prdDraft, businessDraft: { ...draft, core: '照 ADR 做' } });
  assert.deepEqual([board.business.from, board.business.core, board.business.cases.rows.length, board.diagrams[0].slug, 'life' in board.business], ['draft', '（這一句還要改成白話）', 6, 'product-life', false]);
  assert.deepEqual(strings(buildBoard(withRealPlan(), { prdDraft, businessDraft: draft }).business).filter((t) => ENGINEERING.test(t)), []);
  assert.equal(buildBoard(withRealPlan(), { prdDraft }).business, null);
});

// ---- 讀來源 ----
test('驗收與走查紀錄只認完整的一列，「這次沒驗」也讀得到', () => {
  const log = '2026-12-28T06:51:38.1Z | 入住點交 | 通過 | 4.1 | 已確認 |\n2026-12-28T06:51:38.1Z | 重寄 | 略過 | 4 | 說明 |\n2026-12-28T06:51:38.1Z | 簽完 | 這次沒驗 | 0.0 | 額度用完 |\n| 假的 | 通過 |\n';
  assert.deepEqual(parseAcceptance(log), [{ name: '入住點交', result: '通過' }, { name: '重寄', result: '略過' }, { name: '簽完', result: '這次沒驗' }]);
  assert.deepEqual(parseWalk('2026-12-24T14:53:25.3Z | 屋主自租 | 3. 1. 按「送出」 | 畫面 | 通過 | a.png | 41d |\n2026-12-24T14:53:25.3Z | 屋主自租 | 26. 7. 送簽 | 畫面 | 這次沒有執行 |  |  |'), [{ name: '1. 按「送出」', result: '通過' }, { name: '7. 送簽', result: '這次沒有執行' }]);
  // 樣本剪自示範站執行 53260060464 的紀錄，加上一列失敗案例
  const walkLog = [
    '2027-01-02T06:38:18.3250217Z ### 例子對照',
    '2027-01-02T06:38:18.3250434Z | 例子 | 結果 | 原因 | 步驟 |',
    '2027-01-02T06:38:18.3250645Z |---|---|---|---|',
    '2027-01-02T06:38:18.3251140Z | F01-C01-E01 | 只做到一部分 | 不動產清單把還沒成立的申請列在「尚未成立」一組（#1776） | 規則與紙本簽 5. 登錄申請清單有這間，狀態是「待交謄本」；規則與紙本簽 6. 還沒成立時，不動產清單沒有這間 |',
    '2027-01-02T06:38:18.3251769Z | F01-C01-E02 | 通過 |  | 規則與紙本簽 1. 登錄：沒填建號送不出去，寫明建號必填，不會多一筆申請 |',
    '2027-01-02T06:38:18.3256361Z | F01-C03-E03 | 沒有執行 | 示範站與本機都不能等 1 個工作日，也不能改時間。現有證據只有單元測試 src/lib/ownership/business-days.test.ts | 規則與紙本簽 17. 核對逾時（收件 1 個工作日沒有結論） |',
    '2027-01-02T06:38:18.3256931Z | F01-C04-E01 | 通過 |  | 規則與紙本簽 18. 新增分租單位：填房號 301 得到 0001，再加一間得到 0002 |',
    '2027-01-02T06:38:18.3257000Z | F01-C02-E01 | 失敗 | 送出按鈕沒有回應 | 規則與紙本簽 10. 送出謄本 |',
    '2027-01-02T06:38:18.3272568Z ### 目前用 API 代替、還沒走畫面的步驟',
    '2027-01-02T06:38:18.3272891Z | F99-C99-E99 | 通過 | 不在例子對照表裡 | 略過 |',
  ].join('\n');
  assert.deepEqual(parseWalkExamples(walkLog), [
    { id: 'F01-C01-E01', result: '只做到一部分', reason: '不動產清單把還沒成立的申請列在「尚未成立」一組（#1776）' },
    { id: 'F01-C01-E02', result: '通過', reason: '' },
    { id: 'F01-C03-E03', result: '沒有執行', reason: '示範站與本機都不能等 1 個工作日，也不能改時間。現有證據只有單元測試 src/lib/ownership/business-days.test.ts' },
    { id: 'F01-C04-E01', result: '通過', reason: '' },
    { id: 'F01-C02-E01', result: '失敗', reason: '送出按鈕沒有回應' },
  ]);
  assert.deepEqual(parseWalkExamples('2027-01-02T06:38:18.3251769Z | F01-C01-E02 | 通過 |  | 沒有標題 |'), []);
  // 編號重複或出現第二張表時，取較差的結果（失敗 > 只做到一部分 > 沒有執行 > 通過）
  const dupLog = [
    '2027-01-02T06:38:18.1Z ### 例子對照',
    '2027-01-02T06:38:18.2Z | F01-C01-E01 | 通過 |  | 步驟 1 |',
    '2027-01-02T06:38:18.3Z | F01-C01-E01 | 失敗 | 第二次送出壞了 | 步驟 2 |',
    '2027-01-02T06:38:18.4Z | F01-C01-E02 | 失敗 | 第一次就壞了 | 步驟 1 |',
    '2027-01-02T06:38:18.5Z | F01-C01-E02 | 通過 |  | 步驟 2 |',
    '2027-01-02T06:38:18.6Z | F01-C01-E03 | 通過 |  | 步驟 1 |',
    '2027-01-02T06:38:18.7Z ### 說明',
    '2027-01-02T06:38:18.8Z ### 例子對照',
    '2027-01-02T06:38:18.9Z | F01-C01-E03 | 只做到一部分 | 缺欄位 | 步驟 3 |',
    '2027-01-02T06:38:19.0Z | F01-C01-E04 | 沒有執行 | 略過 | 步驟 4 |',
    '2027-01-02T06:38:19.1Z | F01-C01-E04 | 通過 |  | 步驟 5 |',
  ].join('\n');
  assert.deepEqual(parseWalkExamples(dupLog), [
    { id: 'F01-C01-E01', result: '失敗', reason: '第二次送出壞了' },
    { id: 'F01-C01-E02', result: '失敗', reason: '第一次就壞了' },
    { id: 'F01-C01-E03', result: '只做到一部分', reason: '缺欄位' },
    { id: 'F01-C01-E04', result: '沒有執行', reason: '略過' },
  ]);
});
test('readWalk：失敗的那一次也要讀，跳過被拒絕與沒有例子對照表的執行，最多往前看 10 次；同一版先成功後失敗要顯示失敗', async () => {
  const tableOf = (res, reason = '') => `2027-01-02T06:38:18.1Z ### 例子對照\n2027-01-02T06:38:18.2Z | F01-C04-E01 | ${res} | ${reason} | 步驟 1 |\n`;
  const mockApi = (runs, jobsByRun, logsByJob) => async (args) => {
    const url = args[1];
    if (url.includes('/runs?')) {
      assert.match(url, /status=completed/);
      assert.match(url, /per_page=10/);
      return JSON.stringify({ workflow_runs: runs });
    }
    const runId = Number(url.match(/\/runs\/(\d+)\/jobs/)?.[1]);
    if (runId) return JSON.stringify({ jobs: jobsByRun[runId] || [] });
    const jobId = Number(url.match(/\/jobs\/(\d+)\/logs/)?.[1]);
    if (jobId) return logsByJob[jobId] ?? '';
    throw new Error(`unexpected url: ${url}`);
  };
  // 最新 #104 被拒絕（只有 refuse）、#103 失敗且沒印表、#102 同一版失敗且有表、#101 同一版先前成功
  const runs = [
    { id: 104, head_sha: 'a', conclusion: 'failure' },
    { id: 103, head_sha: 'a', conclusion: 'failure' },
    { id: 102, head_sha: 'a', conclusion: 'failure' },
    { id: 101, head_sha: 'a', conclusion: 'success' },
  ];
  const jobs = {
    104: [{ id: 1041, name: 'refuse', conclusion: 'failure' }, { id: 1042, name: 'walk', conclusion: 'skipped' }],
    103: [{ id: 1031, name: 'walk', conclusion: 'failure', completed_at: AT }],
    102: [{ id: 1021, name: 'walk', conclusion: 'failure', completed_at: AT }],
    101: [{ id: 1011, name: 'walk', conclusion: 'success', completed_at: OLD }],
  };
  const logs = {
    1031: '2027-01-02T06:38:18.1Z 還沒印出表就逾時了\n',
    1021: tableOf('失敗', '送出沒反應'),
    1011: tableOf('通過'),
  };
  const got = await readWalk('a', { api: mockApi(runs, jobs, logs), diff: async () => '' });
  assert.equal(got.run, 102);
  assert.deepEqual(got.examples, [{ id: 'F01-C04-E01', result: '失敗', reason: '送出沒反應' }]);
  // 同一版先成功後失敗，進狀態計算要顯示失敗
  assert.equal(result({ coverage: 'complete', evidence: [walk('e2e/walkthrough/self-rental.walk.ts › 例子 F01-C04-E01')] }, { ...facts, walk: got }), 'fail');
  // 最多看最近 10 次：前 10 次都沒有例子對照表，就算第 11 次有也不讀、回報讀不到
  const eleven = Array.from({ length: 11 }, (_, i) => ({ id: 200 - i, head_sha: 'a', conclusion: 'failure' }));
  const elevenJobs = Object.fromEntries(eleven.map((r) => [r.id, [{ id: r.id * 10, name: 'walk', conclusion: 'failure', completed_at: AT }]]));
  const elevenLogs = { [1900]: tableOf('通過') };
  await assert.rejects(() => readWalk('a', { api: mockApi(eleven, elevenJobs, elevenLogs), diff: async () => '' }), /例子對照表/);
});
test('測試的標題：寫在註解裡不算，被跳過不算', () => {
  assert.equal(findTest("// it('會過', () => {})\n/* it('會過', */", '會過'), 'missing');
  assert.equal(findTest("  it('會過', async () => {", '會過'), 'found');
  assert.equal(findTest("  ])('終止日%s：400', async () => {", '終止日%s：400'), 'found');
  assert.equal(findTest("  it.each(['a'] as const)('%s 案件：結案', async () => {", '%s 案件：結案'), 'found');
  assert.equal(findTest("  it.skip('會過', () => {", '會過'), 'skipped');
  assert.equal(findTest(null, ''), 'missing');
});
test('PRD：目標從產品說明讀，讀不出來時漏接會報', () => {
  assert.deepEqual(readPrd(PRODUCT, prdDraft).goals, [{ id: 1, quote: '結構處理好', scope: '先做房子' }]);
  only(leaksOf((s) => { s.plan.data.product = '改版了'; }), 'prdWithoutWork');
  assert.equal(readPrd(read('../../PRODUCT.md'), prdDraft).goals.length, 6);
  // 草稿的每一句都要有出處，沒有使用者定過的要標出來。
  for (const x of [prdDraft.promise, ...prdDraft.who, ...prdDraft.notDoing]) assert.ok(x.basis.length && typeof x.decided === 'boolean');
});
test('文字：拿掉票號與路徑，個資一律遮掉，錯誤訊息不帶指令', () => {
  assert.equal(humanize('資產的狀態仍由合約推導（src/lib/flow.ts）'), '資產的狀態仍由合約推導');
  assert.ok(!isPlain('等 PR 1715 合併') && isPlain('押金直接轉過去'));
  const { text, found } = redact(`a.b@example.com /Users/someone/x ghp_${'a'.repeat(30)} 0912-345-678 A123456789`);
  assert.doesNotMatch(text, /@|Users|ghp_|0912|A123456789/);
  assert.equal(Object.keys(found).length, 5);
  assert.equal(describeError(Object.assign(new Error('spawn /Users/x/gh'), { code: 'ENOENT' })), '這台電腦找不到讀取它的程式');
});
// 畫頁面要用打包工具。CI 的 script-tests 不裝套件，那裡略過；本機 npm run verify 會跑，每次更新看板也會真的打開頁面檢查。
const installed = existsSync(new URL('../../node_modules/vite', import.meta.url));
test('同一份資料畫兩次，檔案逐字相同，而且不連外部檔案', { skip: !installed && '這裡沒有安裝套件' }, async () => {
  const board = buildBoard(withRealPlan(), { prdDraft });
  const [a, b] = [await renderBoard(board), await renderBoard(structuredClone(board))];
  assert.ok(a.html === b.html, '兩次不同');
  assert.ok(a.html.includes('.bg-background'), '少了樣式');
  assert.ok(!/<(?:link|script|img)[^>]+(?:src|href)=["']?https?:/.test(a.html), '連了外部檔案');
  assert.ok(!/url\((?!["']?data:)[^)]*woff/.test(a.html), '字型沒有放進檔案');
});

test('分頁一直開著：變過期會自己重讀，更新中間壞過、之後恢復，也會換成新的', { skip: !installed && '這裡沒有安裝套件' }, async (t) => {
  const { chromium } = await import('@playwright/test');
  const browser = await chromium.launch();
  const dir = mkdtempSync(path.join(tmpdir(), 'page-'));
  t.after(async () => { await browser.close(); rmSync(dir, { recursive: true, force: true }); });
  const file = path.join(dir, 'board.html');
  const write = async (takenAt) => writeFileSync(file, (await renderBoard({ ...buildBoard(withRealPlan(), { prdDraft }), takenAt })).html);
  const start = Date.parse(AT);
  const at = (hours) => new Date(start + hours * 36e5).toISOString();
  await write(at(0));
  const page = await browser.newPage();
  let loads = 0;
  page.on('load', () => { loads += 1; });
  await page.clock.install({ time: new Date(start + 36e5) });
  await page.goto(pathToFileURL(file).href);
  const old = page.getByText(/這一頁已經 .+沒有更新/);
  const pass = async (minutes) => { await page.clock.runFor(minutes * 60_000); await page.waitForLoadState(); await page.locator('main h1').first().waitFor(); };
  assert.equal(await old.count(), 0);
  await pass(125);
  await old.waitFor();
  assert.equal(loads, 2, '變過期的那一刻重讀一次');
  await pass(5);
  assert.equal(loads, 2, '還是舊的也不會一直重讀');
  await pass(25);
  await old.waitFor();
  assert.ok(loads >= 3, '還是過期就隔一陣子再讀');
  await write(at(3.5));
  await pass(11);
  await old.waitFor({ state: 'detached' });
  await page.getByText('資料時間').waitFor();
});
