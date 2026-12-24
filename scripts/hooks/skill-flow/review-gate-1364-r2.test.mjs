// #1364 第 2 輪的測試。每一項對應審查的必改項，照 PR 本文 Evidence 的判斷表寫：
// 指令寫法（偵測與目標）、留言狀態、審查後的改動、查詢結果各一組。查詢函式用假的 gh 走真的程式。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { renderReview } from '../../ci/pr-review-core.mjs';
import { detectCheckpoint } from './checkpoint-lib.mjs';
import { GithubUnavailable } from './gh-lib.mjs';
import { ReviewTargetError, createReviewCheck, ghFetchOwnContent, ghFetchPr, normalizePatch, parseMasterReview, resolveTarget, reviewEvidence, sameOwnContent } from './review-checks.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const GATE = path.join(here, 'checkpoint-gate.mjs');
const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `skill-flow-${name}-`));
const bash = (command) => ({ session_id: 's1', tool_name: 'Bash', tool_input: { command } });
const HEAD = 'a'.repeat(12) + '1'.repeat(28);
const OLD = 'b'.repeat(12) + '2'.repeat(28);
const EMPTY = { standards: { findings: [] }, spec: { note: '', criteria: [], findings: [] }, security: { applicable: false, checks: [] } };
const ciBody = (sha) => renderReview(EMPTY, { model: 'm', effort: 'medium', sha, hasAcceptance: true });
const ci = (body) => ({ author: { login: 'github-actions' }, authorAssociation: 'NONE', body });
const master = (body) => ({ author: { login: 'champagne5722' }, authorAssociation: 'OWNER', body });
const mb = (sha, conclusion = '可以合併') => `【審查】PR 5\n\n審查的 commit：${sha.slice(0, 12)}\n結論：${conclusion}\n`;
const pr = (over = {}) => ({ number: 5, state: 'OPEN', base: 'dev', compareBase: 'dev', headSha: HEAD, labels: [], comments: [], ...over });
const file = (filename, patch, extra = {}) => ({ filename, status: 'modified', patch, sha: `sha-${filename}`, ...extra });
const same = { ok: true, files: [file('a.ts', '@@ -1 +1 @@\n+x')] };

// 假的 gh：把每次呼叫的參數記進檔案，輸出與結束碼由呼叫端給。
function fakeGhEnv(script) {
  const dir = tmp('fakegh');
  const log = path.join(dir, 'calls.log');
  fs.writeFileSync(path.join(dir, 'gh'), `#!/bin/sh\necho "$@" >> ${log}\n${script}\n`, { mode: 0o755 });
  return { env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, SKILL_FLOW_MERGE_TIMEOUT_MS: '2000' }, calls: () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : []) };
}

// ---- 必改 2：主控留言的結論與 commit 行，只認行首 ----

test('parseMasterReview：結論那一行只能是「可以合併」或「通過」，後面只接行尾或標點加說明', () => {
  const ok = (c) => assert.deepEqual(parseMasterReview(mb(HEAD, c)), { commit: HEAD.slice(0, 12), pass: true }, c);
  ok('可以合併');
  ok('可以合併。');
  ok('通過');
  ok('通過，Standards 與 Spec 兩軸都沒有必改');
  ok('可以合併：前提是 CI 全部通過');
  ok('可以合併（CI 通過後）');
  const no = (c) => assert.equal(parseMasterReview(mb(HEAD, c))?.pass, false, c);
  no('可以合併前必須先修 2 項');
  no('通過前要補測試');
  no('還不能合併，必改 1 項');
  no('不通過');
  no('可以合併但有條件');
  no('通過了嗎');
});

test('parseMasterReview：任何一行行首的「結論：」不是通過就不算通過（內文引用「結論：可以合併」也不能翻案）', () => {
  const body = `【審查】PR 5\n\n審查的 commit：${HEAD.slice(0, 12)}\n結論：還不能合併，必改 1 項\n\n上一則寫過：\n結論：可以合併\n`;
  assert.equal(parseMasterReview(body).pass, false);
  const quoted = `【審查】PR 5\n\n審查的 commit：${HEAD.slice(0, 12)}\n結論：還不能合併，必改 1 項\n\n上一則寫「結論：可以合併」，現在不同意。`;
  assert.equal(parseMasterReview(quoted).pass, false);
  const reverse = `【審查】PR 5\n\n審查的 commit：${HEAD.slice(0, 12)}\n結論：可以合併\n結論：還不能合併\n`;
  assert.equal(parseMasterReview(reverse).pass, false, '兩行都在行首，其中一行不是通過');
});

test('parseMasterReview：commit 與結論必須在行首；引用、行中、兩個不同的 commit 都不算', () => {
  assert.equal(parseMasterReview(`【審查】PR 5\n> 審查的 commit：${HEAD.slice(0, 12)}\n> 結論：可以合併\n`), null, '引用的行');
  assert.equal(parseMasterReview(`【審查】PR 5\n說明 審查的 commit：${HEAD.slice(0, 12)}\n結論：可以合併\n`), null, 'commit 不在行首');
  assert.equal(parseMasterReview(`【審查】PR 5\n審查的 commit：${HEAD.slice(0, 12)}\n審查的 commit：${OLD.slice(0, 12)}\n結論：可以合併\n`), null, '兩個不同的 commit');
  assert.equal(parseMasterReview(`【審查】PR 5\n審查的 commit：${HEAD.slice(0, 12)}\n`), null, '沒有結論');
  assert.equal(parseMasterReview(`【審查】PR 5\n審查的 commit：abc12\n結論：可以合併\n`), null, '少於 7 碼');
});

test('parseMasterReview：舊寫法（第一行寫 commit 與結論）同樣只認通過，否定與前提不算', () => {
  const legacy = (tail) => parseMasterReview(`【審查】PR 1320（commit ${HEAD.slice(0, 9)}），獨立審查者一位。${tail}`);
  assert.deepEqual(legacy('結論：可以合併，前提是 CI 全部通過。'), { commit: HEAD.slice(0, 9), pass: true });
  assert.equal(legacy('結論：不通過。').pass, false);
  assert.equal(legacy('結論：可以合併前必須先修 2 項。').pass, false);
  assert.equal(legacy('結論：還不能合併。').pass, false);
  assert.equal(legacy('結論：通過前要補測試').pass, false);
  assert.equal(parseMasterReview(`【審查】PR 5（commit ${HEAD.slice(0, 9)}）\n結論：可以合併\n結論：不通過\n`).pass, false, '舊寫法加上後面行首的否定');
  assert.equal(legacy('沒有寫結論'), null);
});

// ---- 必改 3：同一個 commit 較晚的否定結論撤銷先前的通過 ----

test('reviewEvidence：每一筆帶 pass；主控否定也是一筆紀錄', () => {
  const ev = reviewEvidence([ci(ciBody(HEAD)), master(mb(HEAD, '還不能合併，必改 1 項'))]);
  assert.deepEqual(ev.map((e) => [e.source, e.pass]), [['ci', true], ['master', false]]);
});

test('同一個 commit 較晚的主控否定結論撤銷先前的通過（CI 與主控的通過都算）', async () => {
  for (const first of [ci(ciBody(HEAD)), master(mb(HEAD))]) {
    const check = createReviewCheck({ fetchPr: () => pr({ comments: [first, master(mb(HEAD, '還不能合併，必改 1 項'))] }), fetchOwnContent: () => same });
    const v = await check.evaluate(bash('gh pr merge 5 --merge'));
    assert.deepEqual([v.violation, v.reason], [true, 'review-revoked']);
    assert.match(v.message, /否定/);
  }
});

test('否定之後同一個 commit 又有主控的通過：放行；否定在通過之前：放行', async () => {
  const check = createReviewCheck({ fetchPr: () => pr({ comments: [master(mb(HEAD, '還不能合併')), master(mb(HEAD))] }), fetchOwnContent: () => same });
  assert.equal((await check.evaluate(bash('gh pr merge 5'))).violation, false);
});

test('舊 commit 被否定時，不能用「內容沒變」沿用它', async () => {
  const check = createReviewCheck({ fetchPr: () => pr({ comments: [ci(ciBody(OLD)), master(mb(OLD, '還不能合併'))] }), fetchOwnContent: () => same });
  const v = await check.evaluate(bash('gh pr merge 5'));
  assert.equal(v.violation, true);
  assert.equal(v.reason, 'review-revoked');
});

test('commit 縮寫長度不同仍是同一個 commit（7 碼的否定撤銷 12 碼的通過）', async () => {
  const check = createReviewCheck({ fetchPr: () => pr({ comments: [ci(ciBody(HEAD)), master(`【審查】x\n審查的 commit：${HEAD.slice(0, 7)}\n結論：不通過\n`)] }), fetchOwnContent: () => same });
  assert.equal((await check.evaluate(bash('gh pr merge 5'))).reason, 'review-revoked');
});

// ---- 必改 4：偵測與目標 ----

test('偵測：for、while、if、then 區塊裡的合併，以及 API 的變數編號與 {owner}/{repo}，都算合併', () => {
  const yes = [
    'for n in 1 2 3; do gh pr merge $n --merge; done',
    'if gh pr view 5; then gh pr merge 5 --merge; fi',
    'while read n; do gh pr merge "$n" --auto --merge; done < list',
    'gh pr view 5 && gh pr merge 5',
    'gh api repos/{owner}/{repo}/pulls/5/merge -X PUT',
    'gh api repos/o/r/pulls/$N/merge -X PUT',
    'for n in 1 2; do gh api repos/o/r/pulls/$n/merge -X PUT; done',
    'N=5; gh pr merge $N',
  ];
  for (const c of yes) assert.equal(detectCheckpoint(c), 'merge', c);
});

test('偵測：只是文字裡提到合併的指令不算，--disable-auto 與唯讀指令不算', () => {
  const no = [
    'echo "gh pr merge 5"',
    'grep -rn "gh pr merge" docs',
    'git commit -m "gh pr merge 5 之前先審查"',
    'if grep "gh pr merge" notes; then echo ok; fi',
    'for f in a b; do echo "do gh pr merge $f"; done',
    'gh pr merge 5 --disable-auto',
    'gh pr view 5',
    'gh api repos/o/r/pulls/5/merge',
    'cat <<EOF\ngh pr merge 5\nEOF',
  ];
  for (const c of no) assert.equal(detectCheckpoint(c), null, c);
});

test('resolveTarget：編號、網址、分支可以查；沒有編號（目前分支）不帶 -R；變數、萬用字元、-R 沒有編號要擋下', () => {
  assert.deepEqual(resolveTarget('gh pr merge 5 --merge'), { selector: '5', repo: null });
  assert.deepEqual(resolveTarget('gh pr merge 5 -R a/b'), { selector: '5', repo: 'a/b' });
  assert.deepEqual(resolveTarget('gh pr merge https://github.com/a/b/pull/9'), { selector: 'https://github.com/a/b/pull/9', repo: 'a/b' });
  assert.deepEqual(resolveTarget('gh pr merge feature-x'), { selector: 'feature-x', repo: null });
  assert.deepEqual(resolveTarget('gh pr merge --merge'), { selector: null, repo: null }, '沒有編號：不帶 -R，讓 gh 用目前分支找');
  assert.deepEqual(resolveTarget('gh api repos/{owner}/{repo}/pulls/5/merge -X PUT'), { selector: '5', repo: null });
  assert.deepEqual(resolveTarget('gh api repos/o/r/pulls/5/merge -X PUT'), { selector: '5', repo: 'o/r' });
  for (const t of ['gh pr merge $N', 'gh pr merge "$N"', 'gh pr merge $(cat n)', 'gh pr merge `cat n`', 'gh api repos/o/r/pulls/$N/merge -X PUT', 'gh pr merge -R a/b', 'gh pr merge 1*']) {
    assert.ok(resolveTarget(t).problem, t);
  }
});

test('resolveTarget：同一個指令前面用 N=5 指定過的變數，編號算得出來；迴圈變數、算不出來的值、非數字不算', async () => {
  const known = (text) => new Map([['N', { text, unknownAt: -1 }]]);
  assert.deepEqual(resolveTarget('gh pr merge $N --merge', known('1234')), { selector: '1234', repo: null });
  assert.deepEqual(resolveTarget('gh pr merge "${N}" --auto', known('7')), { selector: '7', repo: null });
  assert.ok(resolveTarget('gh pr merge $N', new Map()).problem, '沒有指定過');
  assert.ok(resolveTarget('gh pr merge $N', new Map([['N', { text: '5', unknownAt: 0 }]])).problem, '值算不出來');
  assert.ok(resolveTarget('gh pr merge $N', known('feature-x')).problem, '不是數字');
  assert.ok(resolveTarget('gh pr merge $N', known('5 6')).problem);
  // 經過 findOperations：指定過的變數放行到查詢，迴圈變數與 $(…) 擋下
  const seen = [];
  const check = createReviewCheck({ fetchPr: ({ selector }) => (seen.push(selector), pr({ comments: [ci(ciBody(HEAD))] })), fetchOwnContent: () => same });
  assert.equal((await check.evaluate(bash('N=1234; gh pr merge $N --auto --merge --subject "合併（PR $N）"'))).violation, false);
  assert.deepEqual(seen, ['1234']);
  assert.equal((await check.evaluate(bash('for n in 5 6; do gh pr merge $n; done'))).reason, 'review-target-unknown');
  assert.equal((await check.evaluate(bash('N=$(gh pr list --json number -q .[0].number); gh pr merge $N'))).reason, 'review-target-unknown');
});

test('evaluate：解析不出目標時擋下並要求寫 PR 編號，不查 GitHub', async () => {
  const check = createReviewCheck({
    fetchPr: () => {
      throw new Error('不得查');
    },
    fetchOwnContent: () => same,
  });
  for (const cmd of ['gh pr merge $N --merge', 'for n in 1 2; do gh pr merge $n; done', 'gh api repos/{owner}/{repo}/pulls/$N/merge -X PUT', 'gh pr merge -R a/b --merge']) {
    const v = await check.evaluate(bash(cmd));
    assert.deepEqual([v.violation, v.reason], [true, 'review-target-unknown'], cmd);
    assert.match(v.message, /PR 編號/);
  }
});

test('evaluate：gh 回找不到 PR（ReviewTargetError）擋下；連線失敗（GithubUnavailable）照原樣丟出，由 runCheck 放行', async () => {
  const notFound = createReviewCheck({
    fetchPr: () => {
      throw new ReviewTargetError('no pull requests found for branch');
    },
    fetchOwnContent: () => same,
  });
  const v = await notFound.evaluate(bash('gh pr merge --merge'));
  assert.deepEqual([v.violation, v.reason], [true, 'review-target-unknown']);
  const down = createReviewCheck({
    fetchPr: () => {
      throw new GithubUnavailable('x');
    },
    fetchOwnContent: () => same,
  });
  await assert.rejects(() => down.evaluate(bash('gh pr merge 5')), GithubUnavailable);
});

// ---- 查詢函式走真的程式，gh 用假的 ----

const VIEW = JSON.stringify({ number: 5, state: 'OPEN', baseRefName: 'dev', headRefOid: HEAD, labels: [], comments: [], mergeCommit: null });

test('ghFetchPr：沒有編號時不帶 -R 也不帶編號；有編號帶 -R；網址不帶 -R', () => {
  const g = fakeGhEnv(`echo '${VIEW}'`);
  ghFetchPr({ selector: null, repo: null, env: g.env });
  ghFetchPr({ selector: '5', repo: 'a/b', env: g.env });
  ghFetchPr({ selector: 'https://github.com/a/b/pull/5', repo: 'a/b', env: g.env });
  const [none, num, url] = g.calls();
  assert.doesNotMatch(none, /-R|\b5\b/);
  assert.match(num, /pr view 5 -R a\/b/);
  assert.doesNotMatch(url, /-R/);
});

test('ghFetchPr：找不到 PR 與其他 gh 失敗是 ReviewTargetError；連線失敗、逾時、非 JSON 是 GithubUnavailable', () => {
  const run = (script, extra = {}) => ghFetchPr({ selector: '5', repo: null, env: { ...fakeGhEnv(script).env, ...extra } });
  assert.throws(() => run('echo "no pull requests found for branch" >&2; exit 1'), ReviewTargetError);
  assert.throws(() => run('echo "GraphQL: Could not resolve to a PullRequest with the number of 5." >&2; exit 1'), ReviewTargetError);
  assert.throws(() => run('echo "unknown failure" >&2; exit 1'), ReviewTargetError, '認不得的失敗也擋下，只有連線與逾時放行');
  assert.throws(() => run('echo "error connecting to api.github.com" >&2; exit 1'), GithubUnavailable);
  assert.throws(() => run('echo "HTTP 502: Bad Gateway" >&2; exit 1'), GithubUnavailable);
  assert.throws(() => run('sleep 5', { SKILL_FLOW_MERGE_TIMEOUT_MS: '300' }), GithubUnavailable);
  assert.throws(() => run('echo not-json'), GithubUnavailable);
});

// ---- 必改 5：compare 只取第 1 頁，300 個就要求重審 ----

const filesJson = (n) => JSON.stringify({ files: Array.from({ length: n }, (_, i) => ({ filename: `f${i}.ts`, status: 'modified', patch: '@@ -1 +1 @@\n+x', sha: `s${i}` })) });

test('ghFetchOwnContent：檔案達 300 個時 ok 是 false（compare 只回前 300 個），299 個可以比；只查一次，不翻頁', () => {
  const big = fakeGhEnv(`printf '%s\\n' '${filesJson(300)}'`);
  assert.deepEqual(ghFetchOwnContent({ base: 'dev', commit: HEAD, env: big.env }), { ok: false, reason: 'too-many-files' });
  assert.equal(big.calls().length, 1, '第 2 頁沒有檔案，不翻頁');
  assert.doesNotMatch(big.calls()[0], /page=/);
  const ok = fakeGhEnv(`printf '%s\\n' '${filesJson(299)}'`);
  const r = ghFetchOwnContent({ base: 'dev', commit: HEAD, env: ok.env });
  assert.equal(r.ok, true);
  assert.equal(r.files.length, 299);
  assert.match(ok.calls()[0], /compare\/dev\.\.\.a+1+/);
});

test('ghFetchOwnContent：找不到 commit（404、422）ok 是 false；連線失敗與逾時丟 GithubUnavailable；其他失敗也要求重審', () => {
  const run = (script, extra = {}) => ghFetchOwnContent({ base: 'dev', commit: OLD, env: { ...fakeGhEnv(script).env, ...extra } });
  assert.equal(run('echo "gh: Not Found (HTTP 404)" >&2; exit 1').ok, false);
  assert.equal(run('echo "HTTP 422: No common ancestor" >&2; exit 1').ok, false);
  assert.equal(run('echo weird >&2; exit 1').ok, false);
  assert.throws(() => run('echo "error connecting to api.github.com" >&2; exit 1'), GithubUnavailable);
  assert.throws(() => run('sleep 5', { SKILL_FLOW_MERGE_TIMEOUT_MS: '300' }), GithubUnavailable);
});

test('舊審查的 commit 比對時任何一邊達 300 個檔：要求重審', async () => {
  const check = createReviewCheck({ fetchPr: () => pr({ comments: [ci(ciBody(OLD))] }), fetchOwnContent: ({ commit }) => (commit === HEAD ? { ok: false, reason: 'too-many-files' } : same) });
  assert.equal((await check.evaluate(bash('gh pr merge 5'))).reason, 'review-stale-uncomparable');
});

// ---- 必改 6：內容比對納入前後文 ----

test('normalizePatch：只去掉 @@ 的行號與函式名稱，前後文與 +++、--- 開頭的行都留著', () => {
  assert.deepEqual(normalizePatch('@@ -10,3 +10,4 @@ function foo() {\n ctx\n---x\n+++y\n+new'), ['@@', ' ctx', '---x', '+++y', '+new']);
  assert.deepEqual(normalizePatch('@@ -1 +1 @@\n a'), normalizePatch('@@ -40,2 +41,2 @@ other()\n a'));
});

test('sameOwnContent：行號與 @@ 後的函式名稱不同仍相同', () => {
  const a = [file('a.ts', '@@ -1,3 +1,4 @@ foo\n a\n-b\n+c\n d')];
  const b = [file('a.ts', '@@ -50,3 +51,4 @@ bar\n a\n-b\n+c\n d')];
  assert.equal(sameOwnContent(a, b), true);
});

test('sameOwnContent：同一行移到寫入之後、刪掉一行 ---、新增行首 ++x、前後文不同（dev 改到相鄰行），都不相同', () => {
  const base = [file('a.ts', '@@ -1,4 +1,4 @@\n read()\n+value\n write()\n end()')];
  const moved = [file('a.ts', '@@ -1,4 +1,4 @@\n read()\n write()\n+value\n end()')];
  assert.equal(sameOwnContent(base, moved), false, '同一行移到寫入之後');
  assert.equal(sameOwnContent([file('a.md', '@@ -1,2 +1,1 @@\n a\n---')], [file('a.md', '@@ -1,1 +1,1 @@\n a')]), false, '刪掉一行 --（patch 行是 ---）');
  assert.equal(sameOwnContent([file('a.ts', '@@ -1 +1,2 @@\n a\n+++x')], [file('a.ts', '@@ -1 +1,1 @@\n a')]), false, '新增行首 ++x');
  assert.equal(sameOwnContent([file('a.ts', '@@ -1,3 +1,3 @@\n a\n+x\n b')], [file('a.ts', '@@ -1,3 +1,3 @@\n a\n+x\n B')]), false, 'dev 改到相鄰行：前後文不同，要求重審');
});

// ---- 時間：合併前各項檢查加起來不超過 hook 的 10 秒 ----

function runGate(event, ghBody, { extraEnv = {}, timeout = 30000 } = {}) {
  const bin = tmp('fakegh');
  const logDir = tmp('log');
  fs.writeFileSync(path.join(bin, 'gh'), `#!/bin/sh\n${ghBody}\n`, { mode: 0o755 });
  const t0 = Date.now();
  const r = spawnSync(process.execPath, [GATE], {
    input: JSON.stringify(event),
    encoding: 'utf8',
    timeout,
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, SKILL_FLOW_LOG_DIR: logDir, SKILL_FLOW_ROOT: logDir, ...extraEnv },
  });
  const f = path.join(logDir, `${event.session_id}.decisions.jsonl`);
  const records = fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [];
  return { ...r, records, ms: Date.now() - t0 };
}

test('時間：gh 卡住時，一般合併與 --auto 都在 hook 的 10 秒內結束，S2-10 記 github-unavailable', () => {
  for (const cmd of ['gh pr merge 5 --merge', 'gh pr merge 5 --auto --merge']) {
    const r = runGate(bash(cmd), 'sleep 30');
    process.stderr.write(`# 卡住的 gh：${cmd} 共 ${(r.ms / 1000).toFixed(2)} 秒\n`);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(r.ms < 9800, `${cmd} 用了 ${r.ms} 毫秒`);
    assert.equal(r.records.find((x) => x.type === 'check:S2-10')?.reason, 'github-unavailable');
  }
});

// ---- CLI：迴圈與 if 裡的合併、變數編號 ----

const viewNoReview = JSON.stringify({ number: 5, state: 'OPEN', baseRefName: 'dev', headRefOid: HEAD, labels: [], comments: [], mergeCommit: null });
const ghNoReview = `case "$*" in *"pr checks"*) echo '[{"name":"check","bucket":"pass","state":"SUCCESS"}]';; *"pr view"*) echo '${viewNoReview}';; *) exit 1;; esac`;

test('CLI：for 與 if 裡的合併、變數編號、{owner}/{repo} 的 API 合併，沒有審查紀錄時都擋下', () => {
  const cases = [
    ['for n in 5 6; do gh pr merge $n --merge; done', 'review-target-unknown'],
    ['if true; then gh pr merge 5 --merge; fi', 'review-missing'],
    ['N=5; gh pr merge $N --merge', 'review-missing'],
    ['gh pr merge $N --merge', 'review-target-unknown'],
    ['gh api repos/{owner}/{repo}/pulls/5/merge -X PUT', 'review-missing'],
    ['gh pr merge --merge', 'review-missing'],
  ];
  for (const [cmd, reason] of cases) {
    const r = runGate(bash(cmd), ghNoReview);
    assert.equal(r.status, 2, `${cmd}\n${r.stderr}`);
    assert.equal(r.records.find((x) => x.type === 'check:S2-10')?.reason, reason, cmd);
  }
});

test('CLI：文字裡只是提到合併的指令不擋、不呼叫 gh', () => {
  const bin = tmp('fakegh');
  const marker = path.join(bin, 'called');
  for (const cmd of ['echo "gh pr merge 5"', 'git commit -m "gh pr merge 5 之前先審查"', 'grep -rn "gh pr merge" docs']) {
    const r = runGate(bash(cmd), `touch ${marker}; exit 1`);
    assert.equal(r.status, 0, cmd);
  }
  assert.equal(fs.existsSync(marker), false);
});
