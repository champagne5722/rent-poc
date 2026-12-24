// #1364 的測試：合併前，PR 目前的內容必須有獨立審查的紀錄（S2-10）。
// 縫隙有四個：留言辨識（parseCiReview、parseMasterReview、reviewEvidence）、內容比對（sameOwnContent）、
// 判斷（createReviewCheck 的 evaluate，GitHub 查詢用假的）、檢查點閘門的 CLI（假的 gh 放進 PATH）。不連真實的 GitHub。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { MARKER, renderRetainedReview, renderReview, renderSkip } from '../../ci/pr-review-core.mjs';
import { GithubUnavailable } from './gh-lib.mjs';
import { appendRecord } from './lib.mjs';
import { CHECK_ID, REVIEW_LABEL, createReviewCheck, normalizePatch, parseCiReview, parseMasterReview, reviewEvidence, sameOwnContent } from './review-checks.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const GATE = path.join(here, 'checkpoint-gate.mjs');
const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `skill-flow-${name}-`));
const bash = (command, extra = {}) => ({ session_id: 's1', tool_name: 'Bash', tool_input: { command }, ...extra });
const readJsonl = (file) => fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));

const HEAD = 'a'.repeat(12) + '1'.repeat(28);
const OLD = 'b'.repeat(12) + '2'.repeat(28);
const EMPTY_REVIEW = { standards: { findings: [] }, spec: { note: '', criteria: [], findings: [] }, security: { applicable: false, checks: [] } };
const ciBody = (sha) => renderReview(EMPTY_REVIEW, { model: 'm', effort: 'medium', sha, hasAcceptance: true });
const ci = (body, extra = {}) => ({ author: { login: 'github-actions' }, authorAssociation: 'NONE', body, ...extra });
const master = (body, extra = {}) => ({ author: { login: 'champagne5722' }, authorAssociation: 'OWNER', body, ...extra });
const masterBody = (sha, conclusion = '可以合併') => `【審查】PR 5，兩個面向\n\n審查的 commit：${sha.slice(0, 12)}\n結論：${conclusion}\n`;
const pr = (over = {}) => ({ number: 5, state: 'OPEN', base: 'dev', compareBase: 'dev', headSha: HEAD, labels: [], comments: [], ...over });
const file = (filename, patch, extra = {}) => ({ filename, status: 'modified', patch, sha: `sha-${filename}`, ...extra });

test('常數：檢查編號 S2-10，標籤 ready-to-merge', () => {
  assert.equal(CHECK_ID, 'S2-10');
  assert.equal(REVIEW_LABEL, 'ready-to-merge');
});

test('parseCiReview：審查留言取出審查的 commit；這次沒有審查、人貼的、沒有 commit 行的不算', () => {
  assert.deepEqual(parseCiReview(ciBody(HEAD)), { commit: HEAD.slice(0, 12) });
  assert.equal(parseCiReview(renderSkip({ reason: 'r', detail: '', sha: HEAD })), null, '這次沒有審查');
  assert.equal(parseCiReview('隨便的留言'), null);
  assert.equal(parseCiReview(ciBody(HEAD).replace(/審查的 commit：`[0-9a-f]+`。/, '')), null, '沒有 commit 行');
});

test('parseCiReview：保留舊審查、加了「最近一次沒有審查」的留言，審的是舊 commit', () => {
  const retained = renderRetainedReview(ciBody(OLD), { reason: '用到自己設的花費上限', sha: HEAD });
  assert.deepEqual(parseCiReview(retained), { commit: OLD.slice(0, 12) });
});

test('parseCiReview：取最後一個 commit 行（程式寫的頁尾），模型輸出的同樣文字不算', () => {
  const body = ciBody(HEAD).replace('沒有發現必須修的問題。', `審查的 commit：\`${OLD.slice(0, 12)}\`。`);
  assert.deepEqual(parseCiReview(body), { commit: HEAD.slice(0, 12) });
});

test('parseMasterReview：開頭標記、審查的 commit、結論都要有，結論必須是可以合併或通過', () => {
  assert.deepEqual(parseMasterReview(masterBody(HEAD)), { commit: HEAD.slice(0, 12) });
  assert.deepEqual(parseMasterReview(masterBody(HEAD, '通過，Standards 與 Spec 兩軸都沒有必改')), { commit: HEAD.slice(0, 12) });
  assert.deepEqual(parseMasterReview(`【審查】PR 5 對象 ${HEAD.slice(0, 9)}\n\n結論：可以合併。`), { commit: HEAD.slice(0, 9) }, '慣用寫法：第一行「對象 <commit>」');
  assert.deepEqual(parseMasterReview(`【審查】PR 1320（commit ${HEAD.slice(0, 9)}），獨立審查者一位。結論：可以合併，前提是 CI 全部通過。`), { commit: HEAD.slice(0, 9) }, '既有的寫法：第一行「（commit <hex>）」，結論在同一行');
  assert.deepEqual(parseMasterReview(`【審查】PR 1274（#1268，head ${HEAD.slice(0, 9)}）\n\n結論：通過`), { commit: HEAD.slice(0, 9) }, '第一行「head <hex>」');
  assert.equal(parseMasterReview(`【審查】PR 5（commit ${HEAD.slice(0, 9)}）。結論：不通過`), null);
  assert.equal(parseMasterReview(masterBody(HEAD, '還不能合併。必改 1 項')), null, '結論不是通過');
  assert.equal(parseMasterReview(masterBody(HEAD, '不通過')), null);
  assert.equal(parseMasterReview(`審查 PR 5\n審查的 commit：${HEAD.slice(0, 12)}\n結論：可以合併`), null, '沒有開頭標記');
  assert.equal(parseMasterReview('【審查】PR 5\n結論：可以合併'), null, '沒有 commit');
  assert.equal(parseMasterReview(`【審查】PR 5\n審查的 commit：abc12\n結論：可以合併`), null, 'commit 少於 7 碼');
  assert.equal(parseMasterReview(`說明：【審查】PR 5\n審查的 commit：${HEAD.slice(0, 12)}\n結論：可以合併`), null, '標記必須在內文開頭，句中的不算');
});

test('reviewEvidence：只認 github-actions 機器人與有寫入權限的人；沒有權限的人冒用格式不算', () => {
  const comments = [
    ci(ciBody(HEAD)),
    master(masterBody(OLD)),
    { author: { login: 'stranger' }, authorAssociation: 'NONE', body: ciBody(HEAD) },
    { author: { login: 'stranger' }, authorAssociation: 'NONE', body: masterBody(HEAD) },
    { author: { login: 'visitor' }, authorAssociation: 'CONTRIBUTOR', body: masterBody(HEAD) },
    { author: { login: 'dependabot' }, authorAssociation: 'NONE', body: ciBody(HEAD) },
  ];
  const ev = reviewEvidence(comments);
  assert.deepEqual(ev.map((e) => [e.source, e.commit]), [['ci', HEAD.slice(0, 12)], ['master', OLD.slice(0, 12)]]);
  assert.equal(reviewEvidence([{ author: { login: 'github-actions[bot]' }, body: ciBody(HEAD) }]).length, 1, 'REST 的登入名稱帶 [bot]');
  for (const a of ['MEMBER', 'COLLABORATOR']) assert.equal(reviewEvidence([master(masterBody(HEAD), { authorAssociation: a })]).length, 1);
  assert.deepEqual(reviewEvidence(null), []);
});

test('normalizePatch 與 sameOwnContent：只比新增與刪除的行，行號與前後文不同仍算相同', () => {
  assert.deepEqual(normalizePatch('@@ -1,3 +1,3 @@\n ctx\n-舊\n+新\n ctx\n\\ No newline at end of file'), ['-舊', '+新']);
  const a = [file('a.ts', '@@ -1,3 +1,3 @@\n x\n-舊\n+新'), file('b.ts', '@@ -9 +9 @@\n+b')];
  const b = [file('b.ts', '@@ -40 +41 @@\n y\n+b'), file('a.ts', '@@ -5,3 +5,3 @@\n z\n-舊\n+新')];
  assert.equal(sameOwnContent(a, b), true);
  assert.equal(sameOwnContent(a, [a[0]]), false, '多或少一個檔');
  assert.equal(sameOwnContent(a, [a[0], file('b.ts', '@@ -9 +9 @@\n+c')]), false, '內容不同');
  assert.equal(sameOwnContent(a, [a[0], file('b.ts', '@@ -9 +9 @@\n+b', { status: 'added' })]), false, '狀態不同');
  assert.equal(sameOwnContent([file('x.png', undefined)], [file('x.png', undefined)]), true, '沒有 patch 的檔（圖、太大）：blob 相同才算相同');
  assert.equal(sameOwnContent([file('x.png', undefined)], [file('x.png', undefined, { sha: 'other' })]), false);
  assert.equal(sameOwnContent([], []), false, '沒有任何檔：比不出來，不當成相同');
});

// 判斷：evaluate 用假的 GitHub 查詢。
function make({ prState, compare = () => ({ ok: true, files: [file('a.ts', '@@ -1 +1 @@\n+x')] }) } = {}) {
  const calls = { compare: [] };
  const check = createReviewCheck({
    fetchPr: () => {
      if (prState instanceof Error) throw prState;
      return prState;
    },
    fetchOwnContent: ({ base, commit }) => {
      calls.compare.push([base, commit]);
      return compare({ base, commit });
    },
  });
  return { check, calls };
}
const mergeEvent = (cmd = 'gh pr merge 5 --merge') => bash(cmd);

test('目前的 head 有 CI 的審查：放行', async () => {
  const { check, calls } = make({ prState: pr({ comments: [ci(ciBody(HEAD))] }) });
  assert.deepEqual(await check.evaluate(mergeEvent()), { violation: false, reason: 'review-ok-ci' });
  assert.equal(calls.compare.length, 0, '同一個 commit 不必比對內容');
});

test('目前的 head 有主控的審查留言：放行（CI 沒審也可以合併）', async () => {
  const { check } = make({ prState: pr({ comments: [ci(renderSkip({ reason: '用到自己設的花費上限', sha: HEAD })), master(masterBody(HEAD))] }) });
  assert.deepEqual(await check.evaluate(mergeEvent()), { violation: false, reason: 'review-ok-master' });
});

test('沒有任何審查紀錄：擋下，訊息寫出標籤與留言格式；自動合併同樣擋下', async () => {
  for (const cmd of ['gh pr merge 5 --merge', 'gh pr merge 5 --auto --merge', 'gh api repos/champagne5722/rent-poc/pulls/5/merge -X PUT']) {
    const { check } = make({ prState: pr({ comments: [ci(renderSkip({ reason: '用到自己設的花費上限', sha: HEAD }))] }) });
    const v = await check.evaluate(mergeEvent(cmd));
    assert.equal(v.violation, true, cmd);
    assert.equal(v.reason, 'review-missing');
    assert.match(v.message, /沒有獨立審查的紀錄/);
    assert.match(v.message, /gh pr edit 5 --add-label ready-to-merge/);
    assert.match(v.message, /【審查】/);
    assert.match(v.message, new RegExp(`審查的 commit：${HEAD.slice(0, 12)}`));
    assert.match(v.message, /結論：可以合併/);
    assert.match(v.message, /\[skip-flow\]/);
  }
});

test('審查之後又推送新內容：舊的審查不算，擋下並寫出審的是哪個 commit', async () => {
  const { check } = make({
    prState: pr({ comments: [ci(ciBody(OLD))] }),
    compare: ({ commit }) => ({ ok: true, files: [file('a.ts', commit === HEAD ? '@@ -1 +1 @@\n+新的內容' : '@@ -1 +1 @@\n+舊的內容')] }),
  });
  const v = await check.evaluate(mergeEvent());
  assert.equal(v.violation, true);
  assert.equal(v.reason, 'review-stale');
  assert.match(v.message, new RegExp(OLD.slice(0, 12)));
  assert.match(v.message, new RegExp(HEAD.slice(0, 12)));
  assert.match(v.message, /--remove-label ready-to-merge/, '標籤已經在時，必須先移除再加');
});

test('CI 保留舊審查、只加「最近一次沒有審查」：審的是舊 commit，不算', async () => {
  const retained = renderRetainedReview(ciBody(OLD), { reason: '用到自己設的花費上限', sha: HEAD });
  const { check } = make({ prState: pr({ comments: [ci(retained)] }), compare: ({ commit }) => ({ ok: true, files: [file('a.ts', `@@ -1 +1 @@\n+${commit.slice(0, 3)}`)] }) });
  const v = await check.evaluate(mergeEvent());
  assert.deepEqual([v.violation, v.reason], [true, 'review-stale']);
});

test('只併入最新的 dev、PR 自己的內容沒變：舊的審查繼續算', async () => {
  const { check, calls } = make({ prState: pr({ comments: [ci(ciBody(OLD))] }) });
  assert.deepEqual(await check.evaluate(mergeEvent()), { violation: false, reason: 'review-ok-base-merge' });
  assert.deepEqual(calls.compare, [['dev', HEAD], ['dev', OLD.slice(0, 12)]], '比對目前的 head 與審過的 commit，相對 base');
});

test('比不出來（查不到審過的 commit、檔太多）：要求重審，不放行', async () => {
  const { check } = make({ prState: pr({ comments: [master(masterBody(OLD))] }), compare: ({ commit }) => (commit === HEAD ? { ok: true, files: [file('a.ts', '@@ -1 +1 @@\n+x')] } : { ok: false, reason: 'not-found' }) });
  const v = await check.evaluate(mergeEvent());
  assert.deepEqual([v.violation, v.reason], [true, 'review-stale-uncomparable']);
  const big = make({ prState: pr({ comments: [master(masterBody(OLD))] }), compare: () => ({ ok: false, reason: 'too-many-files' }) });
  assert.equal((await big.check.evaluate(mergeEvent())).reason, 'review-stale-uncomparable');
});

test('多筆審查：任何一筆對得上目前的 head 就放行；只有舊的才比內容', async () => {
  const { check } = make({ prState: pr({ comments: [ci(ciBody(OLD)), master(masterBody(HEAD))] }) });
  assert.equal((await check.evaluate(mergeEvent())).reason, 'review-ok-master');
});

test('base 不是 dev 的 PR：不在這個檢查的範圍，放行', async () => {
  const { check } = make({ prState: pr({ base: 'feature-x' }) });
  assert.deepEqual(await check.evaluate(mergeEvent()), { violation: false, reason: 'base-not-dev' });
});

test('不是合併的指令、不是 Bash：不查', async () => {
  const { check } = make({ prState: new Error('不得查') });
  assert.equal((await check.evaluate(bash('ls'))).reason, 'not-a-merge');
  assert.equal((await check.evaluate({ tool_name: 'Edit', tool_input: {} })).reason, 'not-applicable');
});

test('一個指令合併兩張 PR：有一張沒審就擋下', async () => {
  const prs = { 5: pr({ comments: [ci(ciBody(HEAD))] }), 6: pr({ number: 6, comments: [] }) };
  const check = createReviewCheck({ fetchPr: ({ selector }) => prs[selector], fetchOwnContent: () => ({ ok: true, files: [] }) });
  const v = await check.evaluate(bash('gh pr merge 5 --merge && gh pr merge 6 --merge'));
  assert.deepEqual([v.violation, v.reason], [true, 'review-missing']);
  assert.match(v.message, /PR #6/);
});

// CLI：假的 gh 放進 PATH。
const GREEN_CHECKS = '[{"name":"check","bucket":"pass","state":"SUCCESS"}]';
function fakeGh({ view, compare = '{"files":[],"status":"ahead"}', checks = GREEN_CHECKS }) {
  const viewFile = path.join(tmp('view'), 'view.json');
  fs.writeFileSync(viewFile, JSON.stringify(view));
  const cmpFile = path.join(path.dirname(viewFile), 'compare.json');
  fs.writeFileSync(cmpFile, compare);
  return [
    'case "$*" in',
    `  *"pr checks"*) echo '${checks}';;`,
    `  *"pr view"*) cat ${viewFile};;`,
    `  *"/compare/"*) cat ${cmpFile};;`,
    '  *) exit 1;;',
    'esac',
  ].join('\n');
}
function runGate(event, ghBody, { logDir = tmp('log'), extraEnv = {} } = {}) {
  const bin = tmp('fakegh');
  fs.writeFileSync(path.join(bin, 'gh'), `#!/bin/sh\n${ghBody}\n`, { mode: 0o755 });
  const r = spawnSync(process.execPath, [GATE], {
    input: JSON.stringify(event),
    encoding: 'utf8',
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, SKILL_FLOW_LOG_DIR: logDir, SKILL_FLOW_ROOT: logDir, ...extraEnv },
  });
  const f = path.join(logDir, `${event.session_id}.decisions.jsonl`);
  return { ...r, records: fs.existsSync(f) ? readJsonl(f) : [], logDir };
}
const viewJson = (over = {}) => ({ number: 5, state: 'OPEN', baseRefName: 'dev', headRefOid: HEAD, labels: [], comments: [], mergeCommit: null, ...over });
const reviewRecord = (r) => r.records.find((x) => x.type === `check:${CHECK_ID}`);

test('S2-10 取自 #1364 的 12 張 PR：沒有審查紀錄，合併被擋下，結束碼 2，留一筆 block 紀錄；紀錄不含留言內容與指令', () => {
  for (const cmd of ['gh pr merge 5 --merge', 'gh pr merge 5 --auto --merge']) {
    const r = runGate(bash(cmd), fakeGh({ view: viewJson() }));
    assert.equal(r.status, 2, cmd);
    assert.match(r.stderr, /沒有獨立審查的紀錄/);
    const rec = reviewRecord(r);
    assert.deepEqual([rec.reason, rec.action], ['review-missing', 'block']);
    assert.ok(!JSON.stringify(r.records).includes('gh pr merge'));
  }
});

test('CLI：目前的 head 有 CI 的審查留言：放行並留 allow 紀錄', () => {
  const r = runGate(bash('gh pr merge 5 --merge'), fakeGh({ view: viewJson({ comments: [ci(ciBody(HEAD))] }) }));
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual([reviewRecord(r).reason, reviewRecord(r).action], ['review-ok-ci', 'allow']);
});

test('CLI：審查之後又推送、內容改了：擋下；只併入 dev、內容沒變：放行', () => {
  const view = viewJson({ comments: [ci(ciBody(OLD))] });
  const same = JSON.stringify({ files: [{ filename: 'a.ts', status: 'modified', patch: '@@ -1 +1 @@\n+x', sha: 's' }] });
  const ok = runGate(bash('gh pr merge 5 --merge'), fakeGh({ view, compare: same }));
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(reviewRecord(ok).reason, 'review-ok-base-merge');
  const sh = `case "$*" in *"/compare/"*${HEAD}*) printf '%s\\n' '{"files":[{"filename":"a.ts","status":"modified","patch":"@@ -1 +1 @@\\n+new","sha":"s"}]}';; *"/compare/"*) printf '%s\\n' '{"files":[{"filename":"a.ts","status":"modified","patch":"@@ -1 +1 @@\\n+old","sha":"s"}]}';; *) ${fakeGh({ view })};; esac`;
  const bad = runGate(bash('gh pr merge 5 --merge'), sh);
  assert.equal(bad.status, 2, bad.stderr);
  assert.equal(reviewRecord(bad).reason, 'review-stale');
});

test('CLI：查不到 GitHub（gh 出錯、輸出不是 JSON、逾時）放行並留 github-unavailable', () => {
  for (const body of ['echo boom >&2; exit 1', 'echo not-json', 'sleep 5']) {
    const t0 = Date.now();
    const r = runGate(bash('gh pr merge 5'), body, { extraEnv: { SKILL_FLOW_MERGE_TIMEOUT_MS: '300' } });
    assert.equal(r.status, 0, body);
    assert.equal(reviewRecord(r)?.reason, 'github-unavailable', body);
    assert.equal(reviewRecord(r)?.action, 'note');
    assert.ok(Date.now() - t0 < 6000, `${body} 不得久等`);
  }
});

test('CLI：CI 還沒跑完而被擋下時，不再查審查（只留 CI 的紀錄）', () => {
  const pending = `case "$*" in *"pr checks"*) echo '[{"name":"check","bucket":"pending","state":"QUEUED"}]'; exit 8;; esac; exit 1`;
  const r = runGate(bash('gh pr merge 5 --merge'), pending);
  assert.equal(r.status, 2);
  assert.equal(reviewRecord(r), undefined);
});

test('CLI：使用者的 [skip-flow] 放行一次被審查檢查擋下的合併', () => {
  const logDir = tmp('log');
  appendRecord(path.join(logDir, 's1.skip-flow.jsonl'), { type: 'skip-flow-grant', session_id: 's1', id: 'g1', ts: new Date().toISOString() });
  const r = runGate(bash('gh pr merge 5 --merge'), fakeGh({ view: viewJson() }), { logDir });
  assert.equal(r.status, 0, r.stderr);
  const uses = readJsonl(path.join(logDir, 's1.skip-flow.jsonl')).filter((x) => x.type === 'skip-flow-use');
  assert.equal(uses.length, 1);
});

test('對照表登記 S2-10 為 block，README 的檢查表有這一列', () => {
  const map = JSON.parse(fs.readFileSync(path.join(here, 'skill-map.json'), 'utf8'));
  assert.equal(map.checks['S2-10'].status, 'block');
  const readme = fs.readFileSync(path.join(here, 'README.md'), 'utf8');
  assert.match(readme, /S2-10（#1364/);
  assert.match(readme, /review-checks\.mjs/);
});

test('GithubUnavailable 是 gh-lib 的同一個類別（查不到時放行的路徑）', () => {
  assert.equal(typeof GithubUnavailable, 'function');
});
void MARKER;
