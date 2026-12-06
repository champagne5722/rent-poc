// #685 的測試：S2-07 決定查核的報告與擋下的條件。規格 #658 第二段。
// 接縫：createAuditCheck（交給 runCheck 與 runStopChecks）、parseAuditComment、auditReportActivity、completion-gate 的 decide。
// GitHub 查詢、檔案讀取、圖冊目錄一律注入假的，不連線。紀錄寫進暫存目錄（SKILL_FLOW_LOG_DIR）。
// 案例的出處：#658 第一則留言（真實的查核報告留言，事實上是 #685 之前的做法）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { GithubUnavailable, runCheck } from './check-lib.mjs';
import { createAuditCheck, auditReportActivity, digestOf, outputDigest, parseAuditComment, reportDigest, stripStatus } from './decision-audit-checks.mjs';
import { decide } from './completion-gate.mjs';
import { appendRecord, baseRecord, decisionLogPath, loadLogPath } from './lib.mjs';
import { createStopChecks } from './stop-checks.mjs';
import { runStopChecks } from './stop-lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const REAL_MAP = JSON.parse(fs.readFileSync(path.join(here, 'skill-map.json'), 'utf8'));
const mapBlock = { ...REAL_MAP, enforce: true, checks: { ...REAL_MAP.checks, 'S2-07': { status: 'block' } } };
const mapLog = { ...REAL_MAP, enforce: true, checks: { ...REAL_MAP.checks, 'S2-07': { status: 'log-only' } } };

const SID = 's685';
const setup = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-685-'));
  return { dir, env: { ...process.env, SKILL_FLOW_LOG_DIR: dir } };
};
const readJsonl = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const decisions = (dir) => readJsonl(decisionLogPath(dir, SID)).filter((d) => d.check === 'S2-07');
const bash = (command) => ({ session_id: SID, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, cwd: '/repo' });
const stop = (extra = {}) => ({ session_id: SID, hook_event_name: 'Stop', cwd: '/repo', ...extra });
const activity = (dir, kind, extra = {}) => appendRecord(loadLogPath(dir, SID), { ...baseRecord('activity', stop()), kind, ...extra });

// ---------- 假資料 ----------
// 報告：#658 第一則留言的不符第 11 條與第 12 條，改寫成 decision-auditor 的固定格式
const REPORT = [
  '## 漏了',
  '無',
  '',
  '## 多了',
  '無',
  '',
  '## 不符',
  '### 不符-1',
  '- 產出原文：「決策紀錄：沒有。這些決定管的是協作方式，各票的定案留言都寫明不寫 ADR。」',
  '- 決定原文：#604 與 #607 的【定案】留言沒有「文件」段，也沒有寫不寫 ADR。',
  '- 出處：#604【定案】、#607【定案】',
  '- 判定：確定',
  '### 不符-2',
  '- 產出原文：「#622 回顧的第 11 項」',
  '- 決定原文：#622【回顧】只有 10 項。',
  '- 出處：#622【定案】',
  '- 判定：確定',
].join('\n');
const REPORT_MISSING_ONE = REPORT.replace(/### 不符-2[\s\S]*$/, '').trimEnd();
const ROW_1 = '- 不符-1：已修，改前：各票的定案留言都寫明不寫 ADR，改後：#604 與 #607 的定案留言沒有寫到 ADR';
const ROW_2 = '- 不符-2：我認為不是問題，理由：出處寫錯一處，內容沒有錯';

const SPEC_BODY = ['## Problem Statement', '問題', '## Solution', '做法', '## User Stories', '1. 故事', '## Implementation Decisions', '決定', '## Testing Decisions', '測試', '## Out of Scope', '無', '## Further Notes', '備註', '狀態：草案'].join('\n');
const spec = (body = SPEC_BODY) => ({ number: 658, body, labels: ['ready-for-agent'] });

const auditComment = ({ target = '規格 #658', digest, report = REPORT, rows = [ROW_1, ROW_2], fixed = digest } = {}) =>
  ['【決定查核】', `查的對象：${target}`, `摘要值：${digest}`, '', '## 查核報告（原樣）', '', report, '', '## 處理結果', '', ...rows, fixed ? `修正之後的摘要值：${fixed}` : ''].join('\n');

const DRAFT_HTML = '<html><body><h1>流程</h1><span>草案</span><p>步驟一</p></body></html>';
const DECIDED = (answer) => ({ body: `【定案】照建議。\n圖的答案：${answer}。使用者原話：「畫」\n\n依據：#610` });
const DRAW = '畫，放圖冊';

const makeFs = (files) => () => ({
  list: (rel) => Object.keys(files).filter((f) => f.startsWith(`${rel}/`)).map((f) => f.slice(rel.length + 1)).filter((f) => !f.includes('/')),
  read: (rel) => files[rel] ?? null,
});
const ATLAS = (rows) => ['# 圖冊', '', '## 目錄', '', '| 編號 | 分類 | 標題 | 回答的問題 | 狀態 | 來源檔 | 依據 |', '| -- | -- | -- | -- | -- | -- | -- |', ...rows, ''].join('\n');
const ATLAS_ROW = (id, basis, source = 'docs/design-atlas/diagrams/flow') => `| ${id} | 流程 | 標題 | 問題 | 定案 2026-12-06 | \`${source}\` | ${basis} |`;

const make = ({ comments = {}, issues = {}, files = {}, atlas, headAtlas = null, unavailable = false } = {}) =>
  createAuditCheck({
    fetchComments: (n) => {
      if (unavailable) throw new GithubUnavailable();
      return comments[n] ?? [];
    },
    fetchIssue: (n) => {
      if (unavailable) throw new GithubUnavailable();
      return issues[n] ?? null;
    },
    makeFs: makeFs(files),
    readAtlas: () => atlas ?? null,
    readHeadAtlas: () => headAtlas,
  });

const postAudit = (comment) => bash(`gh issue comment 658 -R champagne5722/rent-poc --body-file - <<'EOF'\n${comment}\nEOF`);
const createSub = () => bash("gh issue create -R champagne5722/rent-poc --title 'S2-07 查核' --body-file - <<'EOF'\n## Parent\n\n#658\n\n## What to build\n做\nEOF");
const finalComment = (n, answer = DRAW) => bash(`gh issue comment ${n} -R champagne5722/rent-poc --body-file - <<'EOF'\n【定案】照建議。\n圖的答案：${answer}。使用者原話：「畫」\nEOF`);
const run = (check, event, env, map = mapBlock) => runCheck(check, event, map, { env });
const specDigest = outputDigest(SPEC_BODY);

// ---------- 摘要值 ----------
test('摘要值：狀態標記改了不變，內容改了就變，空白與空行不影響', () => {
  assert.equal(outputDigest('標題\n狀態：草案\n本文'), outputDigest('標題\n狀態：定案\n本文'));
  assert.equal(outputDigest('<span>草案</span>圖'), outputDigest('<span>定案</span>圖'));
  assert.equal(outputDigest('【草案】流程\n內容'), outputDigest('【定案】流程\n內容'));
  assert.notEqual(outputDigest('每月 1 號收租'), outputDigest('每月 5 號收租'));
  assert.equal(digestOf('a  b\n\n  c  '), digestOf('a b\nc'));
  assert.equal(stripStatus('草案流程').includes('流程'), true);
  assert.match(specDigest, /^[0-9a-f]{12}$/);
});

test('報告的摘要值：程式碼框線不算，刪掉一條就不一樣', () => {
  assert.equal(reportDigest(`\`\`\`report\n${REPORT}\n\`\`\``), reportDigest(REPORT));
  assert.notEqual(reportDigest(REPORT_MISSING_ONE), reportDigest(REPORT));
  assert.equal(reportDigest('沒有報告'), null);
});

// ---------- 子代理回報時記下摘要值 ----------
test('專用子代理回報時，程式記下報告的摘要值；其他子代理不記', async () => {
  const ev = { session_id: SID, hook_event_name: 'SubagentStop', agent_type: 'decision-auditor', agent_id: 'a1', last_assistant_message: REPORT };
  assert.deepEqual(auditReportActivity(ev), { kind: 'audit-report', digest: reportDigest(REPORT) });
  assert.equal(auditReportActivity({ ...ev, agent_type: 'general-purpose' }), null);
  assert.equal(auditReportActivity({ ...ev, hook_event_name: 'Stop' }), null);
  // 經過 completion-gate 的真實入口：記進主控的活動紀錄，不含報告內容
  const { dir } = setup();
  const store = { dir, isPassed: () => false };
  await decide(ev, { store, mapPath: path.join(here, 'skill-map.json') });
  const recs = readJsonl(loadLogPath(dir, SID)).filter((r) => r.kind === 'audit-report');
  assert.equal(recs.length, 1);
  assert.equal(recs[0].digest, reportDigest(REPORT));
  assert.equal(JSON.stringify(recs[0]).includes('不符-1'), false);
});

// ---------- 解析 ----------
test('解析：完整的查核留言沒有格式問題；少處理結果那一列時指出是哪一條', () => {
  const ok = parseAuditComment(auditComment({ digest: specDigest }));
  assert.deepEqual(ok.errors, []);
  assert.equal(ok.reportDigest, reportDigest(REPORT));
  const bad = parseAuditComment(auditComment({ digest: specDigest, rows: [ROW_1] }));
  assert.ok(bad.errors.some((e) => e.includes('不符-2')));
});

// ---------- 擋下的案例 ----------
test('#658 第一則留言的做法：主控刪掉報告的一條再送出，報告原樣算出的值不是子代理回報的值，擋下', async () => {
  const { dir, env } = setup();
  activity(dir, 'audit-report', { digest: reportDigest(REPORT) });
  const check = make();
  const r = await run(check, postAudit(auditComment({ digest: specDigest, report: REPORT_MISSING_ONE, rows: [ROW_1] })), env);
  assert.equal(r.action, 'block');
  assert.equal(r.reason, 'audit-report-altered');
  assert.match(r.message, /子代理回報/);
  assert.match(r.message, /整個指令沒有執行/);
  assert.equal(decisions(dir)[0].action, 'block');
});

test('報告不是專用子代理回報的（這個對話沒有記下任何摘要值）：擋下並寫出缺什麼', async () => {
  const { dir, env } = setup();
  const r = await run(make(), postAudit(auditComment({ digest: specDigest })), env);
  assert.equal(r.action, 'block');
  assert.equal(r.reason, 'audit-report-not-recorded');
  assert.match(r.message, /decision-audit-input\.mjs/);
});

test('處理結果少一列：擋下，訊息指出少的是哪一條', async () => {
  const { dir, env } = setup();
  activity(dir, 'audit-report', { digest: reportDigest(REPORT) });
  const r = await run(make(), postAudit(auditComment({ digest: specDigest, rows: [ROW_1] })), env);
  assert.equal(r.action, 'block');
  assert.equal(r.reason, 'audit-row-missing');
  assert.match(r.message, /不符-2/);
});

test('處理結果的「已修」沒有寫改前與改後：擋下', async () => {
  const { dir, env } = setup();
  activity(dir, 'audit-report', { digest: reportDigest(REPORT) });
  const r = await run(make(), postAudit(auditComment({ digest: specDigest, rows: ['- 不符-1：已修', ROW_2] })), env);
  assert.equal(r.reason, 'audit-row-missing');
  assert.equal(r.action, 'block');
});

test('處理結果沒有修正之後的摘要值：擋下', async () => {
  const { dir, env } = setup();
  activity(dir, 'audit-report', { digest: reportDigest(REPORT) });
  const r = await run(make(), postAudit(auditComment({ digest: specDigest, fixed: '' })), env);
  assert.equal(r.reason, 'audit-no-fixed-digest');
  assert.equal(r.action, 'block');
});

test('產出在查核之後改過：報告過期，規格建子票被擋下，訊息寫出現在的摘要值', async () => {
  const { env } = setup();
  const edited = SPEC_BODY.replace('決定', '改過的決定');
  const check = make({ issues: { 658: spec(edited) }, comments: { 658: [{ body: auditComment({ digest: specDigest }) }] } });
  const r = await run(check, createSub(), env);
  assert.equal(r.action, 'block');
  assert.equal(r.reason, 'audit-stale');
  assert.match(r.message, new RegExp(outputDigest(edited)));
  assert.match(r.message, /過期/);
});

test('規格沒有查核報告：不能建它的子票', async () => {
  const { env } = setup();
  const r = await run(make({ issues: { 658: spec() } }), createSub(), env);
  assert.equal(r.action, 'block');
  assert.equal(r.reason, 'no-audit');
  assert.match(r.message, /#658/);
});

test('規格有查核留言但處理結果不完整：不算報告，擋下', async () => {
  const { env } = setup();
  const check = make({ issues: { 658: spec() }, comments: { 658: [{ body: auditComment({ digest: specDigest, rows: [ROW_1] }) }] } });
  const r = await run(check, createSub(), env);
  assert.equal(r.reason, 'audit-unhandled');
});

test('設計圖沒有查核報告：不能送出答「畫」的定案留言', async () => {
  const { env } = setup();
  const check = make({ files: { 'docs/diagrams/drafts/610/flow.html': DRAFT_HTML } });
  const r = await run(check, finalComment(610), env);
  assert.equal(r.action, 'block');
  assert.equal(r.reason, 'no-audit');
  assert.match(r.message, /#610/);
});

test('設計圖沒有查核報告：不能進圖冊的目錄', async () => {
  const { env } = setup();
  const check = make({
    comments: { 610: [DECIDED(DRAW)] },
    files: { 'docs/design-atlas/diagrams/flow.html': DRAFT_HTML },
    atlas: ATLAS([ATLAS_ROW('D-14', '#610')]),
    headAtlas: ATLAS([]),
  });
  const r = await run(check, bash('git commit -m "加 D-14"'), env);
  assert.equal(r.action, 'block');
  assert.equal(r.reason, 'no-audit');
  assert.match(r.message, /D-14/);
});

test('主控把定案圖的草案交給使用者之前，這張圖沒有不過期的報告：結束回合擋下', async () => {
  const { dir, env } = setup();
  activity(dir, 'diagram-dispatch', { issue: 610, background: false });
  const checks = [make({ files: { 'docs/diagrams/drafts/610/flow.html': DRAFT_HTML } })];
  const r = await runStopChecks(stop(), mapBlock, checks, { env });
  assert.equal(r.block, true);
  assert.match(r.message, /S2-07/);
  assert.equal(decisions(dir)[0].reason, 'no-audit');
});

test('報告過期：草案在查核之後改過，結束回合擋下', async () => {
  const { dir, env } = setup();
  activity(dir, 'diagram-dispatch', { issue: 610, background: false });
  const old = auditComment({ target: '設計圖 #610', digest: outputDigest(DRAFT_HTML) });
  const checks = [make({ comments: { 610: [{ body: old }] }, files: { 'docs/diagrams/drafts/610/flow.html': DRAFT_HTML.replace('步驟一', '步驟二') } })];
  const r = await runStopChecks(stop(), mapBlock, checks, { env });
  assert.equal(r.block, true);
  assert.equal(decisions(dir)[0].reason, 'audit-stale');
});

// ---------- 照規則做而放行的案例 ----------
test('照規則做：報告原樣與子代理回報的值相同、每一條一列、有修正之後的摘要值，放行', async () => {
  const { dir, env } = setup();
  activity(dir, 'audit-report', { digest: reportDigest(REPORT) });
  const r = await run(make(), postAudit(auditComment({ digest: specDigest })), env);
  assert.equal(r.action, 'allow');
  assert.equal(r.reason, 'audit-comment-ok');
});

test('照規則做：規格有不過期的報告與處理結果，建子票放行', async () => {
  const { env } = setup();
  const check = make({ issues: { 658: spec() }, comments: { 658: [{ body: auditComment({ digest: specDigest }) }] } });
  assert.equal((await run(check, createSub(), env)).action, 'allow');
});

test('放行：只把狀態標記「草案」改成「定案」，報告不過期', async () => {
  const { env } = setup();
  const check = make({ issues: { 658: spec(SPEC_BODY.replace('狀態：草案', '狀態：定案')) }, comments: { 658: [{ body: auditComment({ digest: specDigest }) }] } });
  const r = await run(check, createSub(), env);
  assert.equal(r.action, 'allow');
  assert.equal(r.reason, 'audit-fresh');
});

test('放行：改了產出，處理結果寫的「修正之後的摘要值」等於現在的值', async () => {
  const { env } = setup();
  const edited = SPEC_BODY.replace('決定', '改過的決定');
  const check = make({ issues: { 658: spec(edited) }, comments: { 658: [{ body: auditComment({ digest: specDigest, fixed: outputDigest(edited) }) }] } });
  assert.equal((await run(check, createSub(), env)).action, 'allow');
});

test('照規則做：設計圖有不過期的報告，答「畫」的定案留言放行，進圖冊目錄放行', async () => {
  const { env } = setup();
  const audit = { body: auditComment({ target: '設計圖 #610', digest: outputDigest(DRAFT_HTML) }) };
  const comments = { 610: [DECIDED(DRAW), audit] };
  const files = { 'docs/diagrams/drafts/610/flow.html': DRAFT_HTML, 'docs/design-atlas/diagrams/flow.html': DRAFT_HTML.replace('草案', '定案') };
  const check = make({ comments, files, atlas: ATLAS([ATLAS_ROW('D-14', '#610')]), headAtlas: ATLAS([]) });
  assert.equal((await run(check, finalComment(610), env)).action, 'allow');
  assert.equal((await run(check, bash('git commit -m "加 D-14"'), env)).action, 'allow');
});

test('選項圖不查：草案資料夾只有 options- 開頭的檔，結束回合放行', async () => {
  const { dir, env } = setup();
  activity(dir, 'diagram-dispatch', { issue: 610, background: false });
  const checks = [make({ files: { 'docs/diagrams/drafts/610/options-a.html': DRAFT_HTML } })];
  assert.equal((await runStopChecks(stop(), mapBlock, checks, { env })).block, false);
  assert.equal(decisions(dir)[0].reason, 'drafts-ok');
});

test('選項圖與定案圖的草案放在同一個資料夾：只查定案圖的草案', async () => {
  const { dir, env } = setup();
  activity(dir, 'diagram-dispatch', { issue: 610, background: false });
  const audit = { body: auditComment({ target: '設計圖 #610', digest: outputDigest(DRAFT_HTML) }) };
  const files = { 'docs/diagrams/drafts/610/options-a.html': '<p>完全不同的選項</p>', 'docs/diagrams/drafts/610/flow.html': DRAFT_HTML };
  const checks = [make({ comments: { 610: [audit] }, files })];
  assert.equal((await runStopChecks(stop(), mapBlock, checks, { env })).block, false);
});

test('答「不畫」的定案留言、圖冊沒有新增的列、沒有派過畫圖的工人：都不查', async () => {
  const { env } = setup();
  const check = make({ atlas: ATLAS([ATLAS_ROW('D-13', '#622')]), headAtlas: ATLAS([ATLAS_ROW('D-13', '#622')]) });
  assert.equal((await run(check, finalComment(610, '不畫'), env)).reason, 'not-applicable');
  assert.equal((await run(check, bash('git commit -m x'), env)).reason, 'atlas-rows-ok');
  const stopped = await runStopChecks(stop(), mapBlock, [check], { env });
  assert.equal(stopped.block, false);
});

// ---------- 查不到 GitHub、狀態 ----------
test('查不到 GitHub：放行並留 github-unavailable 紀錄，不連線', async () => {
  const { dir, env } = setup();
  const r = await run(make({ unavailable: true, issues: { 658: spec() } }), createSub(), env);
  assert.equal(r.action, 'note');
  assert.equal(r.reason, 'github-unavailable');
  assert.equal(decisions(dir)[0].reason, 'github-unavailable');
});

test('舊分類格式（第一類、第二類、第三類）的查核留言：格式不完整，擋下', async () => {
  const { dir, env } = setup();
  activity(dir, 'audit-report', { digest: reportDigest(REPORT) });
  const old = ['【決定查核】', '查的對象：規格 #699', `摘要值：${specDigest}`, '', '## 查核報告（原樣）', '', '## 第一類', '1. 某條', '## 第二類', '無', '## 第三類', '無', '', '## 處理結果', `修正之後的摘要值：${specDigest}`].join('\n');
  const r = await run(make(), postAudit(old), env);
  assert.equal(r.action, 'block');
  assert.equal(r.reason, 'audit-comment-format');
});

test('狀態是 log-only：違規只記錄（warn），不擋下', async () => {
  const { env } = setup();
  const r = await run(make({ issues: { 658: spec() } }), createSub(), env, mapLog);
  assert.equal(r.action, 'warn');
  assert.equal(r.reason, 'no-audit');
});

test('對照表登記 S2-07 是 block，stop-checks 接上這道檢查', () => {
  assert.equal(REAL_MAP.checks['S2-07'].status, 'block');
  assert.ok(createStopChecks().some((c) => c.id === 'S2-07'));
});

// ---------- #658：交接工具回報的報告 ----------
// 真實事件（2026-12-06 主對話 5e4c2f7d）：
// SubagentStop 沒有 last_assistant_message。
// 事件只有 agent_transcript_path。
// 報告在逐字稿最後的 SubagentHandback 呼叫裡。
const handbackTranscriptText = (message) =>
  [
    { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: '先讀規格' }] } },
    { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', name: 'SubagentHandback', input: { message } }] } },
    { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', content: 'Report delivered to your caller.' }] } },
  ]
    .map((l) => JSON.stringify(l))
    .join('\n') + '\n';
const handbackEvent = (file) => ({ session_id: SID, hook_event_name: 'SubagentStop', agent_type: 'decision-auditor', agent_id: 'a1', agent_transcript_path: file });

test('#658 交接工具回報：事件沒有 last_assistant_message 時，從逐字稿的交接呼叫讀報告，記下原樣的摘要值', async () => {
  const { dir } = setup();
  const file = path.join(dir, 'agent-handback.jsonl');
  fs.writeFileSync(file, handbackTranscriptText(`\`\`\`report\n${REPORT}\n\`\`\``));
  const ev = handbackEvent(file);
  assert.deepEqual(auditReportActivity(ev), { kind: 'audit-report', digest: reportDigest(REPORT) });
  const store = { dir, isPassed: () => false };
  await decide(ev, { store, mapPath: path.join(here, 'skill-map.json') });
  const recs = readJsonl(loadLogPath(dir, SID)).filter((r) => r.kind === 'audit-report');
  assert.equal(recs.length, 1);
  assert.equal(recs[0].digest, reportDigest(REPORT));
});

test('#658 交接工具回報：逐字稿讀不到、沒有報告或不是專用子代理時不記', () => {
  const event = handbackEvent('/fake/agent.jsonl');
  const readFake = (text) => (file) => {
    assert.equal(file, '/fake/agent.jsonl');
    return text;
  };
  const unreadable = () => {
    throw new Error('ENOENT');
  };
  assert.deepEqual(auditReportActivity(event, readFake(handbackTranscriptText(REPORT))), { kind: 'audit-report', digest: reportDigest(REPORT) });
  assert.equal(auditReportActivity(event, unreadable), null);
  assert.equal(auditReportActivity({ ...event, agent_type: 'general-purpose' }, readFake(handbackTranscriptText(REPORT))), null);
  assert.equal(auditReportActivity(event, readFake(handbackTranscriptText('沒有報告'))), null);
});
