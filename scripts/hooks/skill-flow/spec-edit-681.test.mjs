// #681 的測試：S2-05 的兩條補充。
//   一、規格發佈後又改本文，同一個回合結束前必須在那張規格留言（接縫：runStopChecks）。
//   二、to-spec 與 to-tickets 的完成檢查表要求「依據的決定」（接縫：checkCompletion）。
// GitHub 的查詢一律注入假的結果。紀錄寫進暫存目錄。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { extractProofActivities } from './activity.mjs';
import { GithubUnavailable } from './check-lib.mjs';
import { checkCompletion, SPEC_SECTIONS } from './completion-checks.mjs';
import { appendRecord, baseRecord, loadLogPath } from './lib.mjs';
import { createSpecEditCheck, parseEditTarget, uncommentedEdits } from './spec-edit-checks.mjs';
import { runStopChecks } from './stop-lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const REAL_MAP = JSON.parse(fs.readFileSync(path.join(here, 'skill-map.json'), 'utf8'));
const mapBlock = { ...REAL_MAP, enforce: true, checks: { ...REAL_MAP.checks, 'S2-05': { status: 'block' } } };
const mapLog = { ...REAL_MAP, enforce: true, checks: { ...REAL_MAP.checks, 'S2-05': { status: 'log-only' } } };
const SID = 's681';
const setup = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-681b-'));
  return { dir, env: { ...process.env, SKILL_FLOW_LOG_DIR: dir } };
};
const stop = () => ({ session_id: SID, hook_event_name: 'Stop', cwd: '/repo' });
const activity = (dir, kind, extra = {}) => appendRecord(loadLogPath(dir, SID), { ...baseRecord('activity', stop()), kind, ...extra });
const SPEC_BODY = SPEC_SECTIONS.map((s) => `## ${s}\n內容`).join('\n\n');
const fetchIssue = (n) => {
  if (n === 658) return { number: 658, body: SPEC_BODY, labels: ['ready-for-agent'] };
  if (n === 700) return { number: 700, body: '## What to build\n票', labels: ['ready-for-agent'] };
  throw new GithubUnavailable();
};

test('parseEditTarget：只認改本文的 gh issue edit，取出票號', () => {
  assert.equal(parseEditTarget('gh issue edit 658 --body-file /tmp/x.md'), 658);
  assert.equal(parseEditTarget('gh issue edit 658 -R champagne5722/rent-poc --body "x"'), 658);
  assert.equal(parseEditTarget('gh issue edit 658 --add-label bug'), null);
  assert.equal(parseEditTarget('gh issue comment 658 --body x'), null);
});

test('extractProofActivities：gh issue edit --body 記成 issue-edit 含票號', () => {
  const ev = { tool_name: 'Bash', tool_input: { command: 'gh issue edit 658 --body-file /tmp/x.md' } };
  assert.deepEqual(extractProofActivities(ev, REAL_MAP, '/repo'), [{ kind: 'issue-edit', issue: 658 }]);
});

// 試跑誤擋 69ca48cb（2026-12-06 07:40）：同一個指令先改規格 #691 的本文，再用 for 迴圈留言。
// 迴圈裡的陳述以「do 」開頭，原本認不出是留言。
test('試跑誤擋 69ca48cb：同一個指令先改本文、再在 for 迴圈裡留言，兩筆活動依指令內的先後記下', () => {
  const command = 'S=/tmp && gh issue edit 691 -R champagne5722/rent-poc --body-file $S/spec.md\nfor f in c1 c2; do gh issue comment 691 -R champagne5722/rent-poc --body-file $S/$f.md; done';
  const acts = extractProofActivities({ tool_name: 'Bash', tool_input: { command } }, REAL_MAP, '/repo');
  assert.deepEqual(acts.map((a) => [a.kind, a.issue]), [['issue-edit', 691], ['comment-issue', 691]]);
  assert.deepEqual(uncommentedEdits(acts.map((a) => ({ type: 'activity', ...a }))), []);
});

test('相反的情況（db8af553）：先留言再改本文，仍要擋', () => {
  const command = 'gh issue comment 691 -R champagne5722/rent-poc --body "x" && gh issue edit 691 -R champagne5722/rent-poc --body-file /tmp/spec.md';
  const acts = extractProofActivities({ tool_name: 'Bash', tool_input: { command } }, REAL_MAP, '/repo');
  assert.deepEqual(acts.map((a) => a.kind), ['comment-issue', 'issue-edit']);
  assert.deepEqual(uncommentedEdits(acts.map((a) => ({ type: 'activity', ...a }))), [691]);
});

test('uncommentedEdits：改過之後有留言就算補上；使用者新的回覆重新算回合', () => {
  const r = (kind, issue) => ({ type: 'activity', kind, issue });
  assert.deepEqual(uncommentedEdits([r('issue-edit', 658)]), [658]);
  assert.deepEqual(uncommentedEdits([r('issue-edit', 658), r('comment-issue', 658)]), []);
  assert.deepEqual(uncommentedEdits([r('comment-issue', 658), r('issue-edit', 658)]), [658]);
  assert.deepEqual(uncommentedEdits([r('issue-edit', 658), r('user-reply')]), []);
});

// 真實事件：#658 發佈後又改過本文，沒有留言列出新增或改掉的決定。
test('#658 改本文：規格改了本文、回合結束時沒有留言，擋下並寫出缺哪一項與怎麼補', async () => {
  const { dir, env } = setup();
  activity(dir, 'issue-edit', { issue: 658 });
  const r = await runStopChecks(stop(), mapBlock, [createSpecEditCheck({ fetchIssue })], { env });
  assert.equal(r.block, true);
  assert.match(r.message, /S2-05/);
  assert.match(r.message, /#658/);
  assert.match(r.message, /補法/);
});

test('#658 改本文：改完後在同一張規格留言，放行', async () => {
  const { dir, env } = setup();
  activity(dir, 'issue-edit', { issue: 658 });
  activity(dir, 'comment-issue', { issue: 658 });
  const r = await runStopChecks(stop(), mapBlock, [createSpecEditCheck({ fetchIssue })], { env });
  assert.equal(r.block, false);
});

test('改的是一般票（不是規格）：不需要留言', async () => {
  const { dir, env } = setup();
  activity(dir, 'issue-edit', { issue: 700 });
  const r = await runStopChecks(stop(), mapBlock, [createSpecEditCheck({ fetchIssue })], { env });
  assert.equal(r.block, false);
});

test('查不到 GitHub：放行', async () => {
  const { dir, env } = setup();
  activity(dir, 'issue-edit', { issue: 999 });
  const r = await runStopChecks(stop(), mapBlock, [createSpecEditCheck({ fetchIssue })], { env });
  assert.equal(r.block, false);
});

test('狀態 log-only：只記錄不擋下', async () => {
  const { dir, env } = setup();
  activity(dir, 'issue-edit', { issue: 658 });
  const r = await runStopChecks(stop(), mapLog, [createSpecEditCheck({ fetchIssue })], { env });
  assert.equal(r.block, false);
});

// ---- 完成檢查表 ----
const specIssue = (body) => ({ number: 658, body, labels: ['ready-for-agent'], state: 'OPEN', parent: null, blockedBy: [], blocking: [] });
const completion = (skill, issues, basisRequired, source = null) =>
  checkCompletion({ basisRequired, skill, report: `產出物：${issues.map((i) => `#${i.number}`).join(' ')}`, source, fetchIssue: async (_r, n) => issues.find((i) => i.number === n), loaded: [] });

test('完成檢查表 to-spec：要求依據時，本文沒有「依據的決定」不通過，訊息指出缺哪一項', async () => {
  const r = await completion('to-spec', [specIssue(SPEC_BODY)], true);
  assert.equal(r.ok, false);
  assert.match(r.missing.join('\n'), /依據的決定/);
});

test('完成檢查表 to-spec：本文有那一行，通過', async () => {
  const r = await completion('to-spec', [specIssue(`${SPEC_BODY}\n\n依據的決定：#599，ADR-0009`)], true);
  assert.equal(r.ok, true);
});

test('完成檢查表 to-spec：不要求依據（狀態 log-only）時，沒有那一行照樣通過', async () => {
  const r = await completion('to-spec', [specIssue(SPEC_BODY)], false);
  assert.equal(r.ok, true);
});

test('完成檢查表 to-tickets：每張票都要有那一行，來源規格不算票', async () => {
  const spec = specIssue(SPEC_BODY);
  const ticket = { number: 701, body: '## What to build\n票', labels: ['ready-for-agent'], state: 'OPEN', parent: 658, blockedBy: [], blocking: [] };
  const bad = await completion('to-tickets', [spec, ticket], true, 658);
  assert.equal(bad.ok, false);
  assert.match(bad.missing.join('\n'), /#701/);
  assert.doesNotMatch(bad.missing.join('\n'), /#658 本文/);
  const ok = await completion('to-tickets', [spec, { ...ticket, body: `${ticket.body}\n\n依據的決定：沒有` }], true, 658);
  assert.equal(ok.ok, true);
});
