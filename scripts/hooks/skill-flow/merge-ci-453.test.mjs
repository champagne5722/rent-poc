// #453 的測試：合併 PR 前確認 CI 全部通過。
// 縫隙有三個：detectCheckpoint 與 parseMergeTarget（指令解析）、summarizeChecks（檢查結果判斷）、
// checkpoint-gate 的 CLI（用假的 gh 放進 PATH）。測試不呼叫真實的 GitHub，紀錄寫進暫存目錄。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { decideCheckpoints, detectCheckpoint } from './checkpoint-lib.mjs';
import { appendRecord } from './lib.mjs';
import { renderReview } from '../../ci/pr-review-core.mjs';
import { parseMergeTarget, summarizeChecks } from './merge-check.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const GATE = path.join(here, 'checkpoint-gate.mjs');
const REAL_MAP = JSON.parse(fs.readFileSync(path.join(here, 'skill-map.json'), 'utf8'));
const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `skill-flow-${name}-`));
const bash = (command, extra = {}) => ({ session_id: 's1', tool_name: 'Bash', tool_input: { command }, ...extra });
const c = (name, bucket) => ({ name, bucket, state: bucket.toUpperCase() });
const readJsonl = (file) => fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));

test('指令偵測：gh pr merge 與 gh api 對 pulls/<n>/merge 的 PUT 算合併，--disable-auto 與唯讀指令不算', () => {
  assert.equal(detectCheckpoint('gh pr merge 5 --squash'), 'merge');
  assert.equal(detectCheckpoint('git push && gh pr merge 5 -R a/b'), 'merge');
  assert.equal(detectCheckpoint('gh api repos/a/b/pulls/5/merge -X PUT'), 'merge');
  assert.equal(detectCheckpoint('gh api repos/a/b/pulls/5/merge'), null, '沒有寫入旗標不算');
  assert.equal(detectCheckpoint('gh pr merge 5 --disable-auto'), null);
  assert.equal(detectCheckpoint('gh pr view 5'), null);
  assert.equal(detectCheckpoint('echo "gh pr merge 5"'), null);
  assert.equal(detectCheckpoint('gh pr create --fill'), 'pr');
});

test('parseMergeTarget：編號、網址、分支、-R、--auto', () => {
  assert.deepEqual(parseMergeTarget('gh pr merge 452 --squash'), { selector: '452', repo: null, auto: false });
  assert.deepEqual(parseMergeTarget('gh pr merge -R a/b 452'), { selector: '452', repo: 'a/b', auto: false });
  assert.deepEqual(parseMergeTarget('gh pr merge --repo=a/b --auto https://github.com/a/b/pull/9'), {
    selector: 'https://github.com/a/b/pull/9',
    repo: 'a/b',
    auto: true,
  });
  assert.deepEqual(parseMergeTarget('gh pr merge --squash -d'), { selector: null, repo: null, auto: false });
  assert.deepEqual(parseMergeTarget('gh pr merge -t "x y" -b body 7'), { selector: '7', repo: null, auto: false });
  assert.deepEqual(parseMergeTarget('gh api repos/a/b/pulls/12/merge -X PUT'), { selector: '12', repo: 'a/b', auto: false });
});

test('summarizeChecks：失敗、排隊、執行中擋下並列名稱，被略過算通過', () => {
  const ok = summarizeChecks([c('a', 'pass'), c('b', 'skipping')]);
  assert.equal(ok.status, 'complete');
  const q = summarizeChecks([c('test', 'pass'), c('check', 'pending'), c('image', 'pass')]);
  assert.equal(q.status, 'incomplete');
  assert.deepEqual(q.pending, ['check']);
  const f = summarizeChecks([c('test', 'fail'), c('check', 'pending'), c('x', 'cancel')]);
  assert.equal(f.status, 'incomplete');
  assert.deepEqual(f.failed, ['test', 'x']);
  assert.deepEqual(f.pending, ['check']);
  assert.equal(summarizeChecks([]).status, 'complete', '沒有任何檢查：沒有東西在跑');
  assert.equal(summarizeChecks(null).status, 'unknown');
  assert.equal(summarizeChecks([{ name: 'x' }]).status, 'unknown', '缺 bucket 欄位');
});

test('decideCheckpoints：合併被擋下、放行、查不到放行並留註記，敘述含檢查名稱', () => {
  const ev = bash('gh pr merge 5 --squash');
  const block = decideCheckpoints(ev, REAL_MAP, { mergeChecks: () => ({ status: 'incomplete', failed: [], pending: ['check'] }) });
  assert.equal(block.length, 1);
  assert.equal(block[0].action, 'block');
  assert.equal(block[0].checkpoint, 'merge');
  assert.equal(block[0].reason, 'ci-incomplete');
  assert.match(block[0].message, /check/);
  assert.match(block[0].message, /`\[skip-flow\]`/);
  const warn = decideCheckpoints(ev, { ...REAL_MAP, enforce: false }, { mergeChecks: () => ({ status: 'incomplete', failed: ['t'], pending: [] }) });
  assert.equal(warn[0].action, 'warn');
  const ok = decideCheckpoints(ev, REAL_MAP, { mergeChecks: () => ({ status: 'complete' }) });
  assert.deepEqual([ok[0].action, ok[0].reason, ok[0].op], ['allow', 'ci-complete', true]);
  const unk = decideCheckpoints(ev, REAL_MAP, { mergeChecks: () => ({ status: 'unknown', error: 'timeout' }) });
  assert.deepEqual([unk[0].action, unk[0].reason], ['note', 'ci-unknown']);
  const none = decideCheckpoints(ev, REAL_MAP, {});
  assert.equal(none[0].action, 'note', '沒有查詢函式：視為查不到');
  const autoCmd = bash('gh pr merge 5 --auto --squash');
  const autoBlock = decideCheckpoints(autoCmd, REAL_MAP, { mergeChecks: () => ({ status: 'incomplete', failed: [], pending: ['check'] }) });
  assert.deepEqual([autoBlock[0].action, autoBlock[0].reason], ['block', 'ci-incomplete'], '--auto 與一般合併同樣擋下');
  assert.match(autoBlock[0].message, /--auto/);
  assert.match(autoBlock[0].message, /check/);
  const autoWait = decideCheckpoints(autoCmd, REAL_MAP, { mergeChecks: () => ({ status: 'incomplete', failed: [], pending: ['check'], required: ['check', 'image'] }) });
  assert.deepEqual([autoWait[0].action, autoWait[0].reason], ['allow', 'auto-waits-required'], '必要檢查含 check：GitHub 會等 CI 跑完');
  const autoFailed = decideCheckpoints(autoCmd, REAL_MAP, { mergeChecks: () => ({ status: 'incomplete', failed: ['test'], pending: ['check'], required: ['check'] }) });
  assert.deepEqual([autoFailed[0].action, autoFailed[0].reason], ['block', 'ci-incomplete'], '已有檢查失敗：擋下');
  const autoNoCheck = decideCheckpoints(autoCmd, REAL_MAP, { mergeChecks: () => ({ status: 'incomplete', failed: [], pending: ['check'], required: ['skill-flow-tests'] }) });
  assert.equal(autoNoCheck[0].action, 'block', '必要檢查沒有 check：擋下');
  const plainWithRequired = decideCheckpoints(ev, REAL_MAP, { mergeChecks: () => ({ status: 'incomplete', failed: [], pending: ['check'], required: ['check'] }) });
  assert.equal(plainWithRequired[0].action, 'block', '一般合併不看必要檢查');
  const autoOk = decideCheckpoints(autoCmd, REAL_MAP, { mergeChecks: () => ({ status: 'complete' }) });
  assert.deepEqual([autoOk[0].action, autoOk[0].reason], ['allow', 'ci-complete']);
  const dis = decideCheckpoints(bash('gh pr merge 5 --disable-auto'), REAL_MAP, { mergeChecks: () => assert.fail('不得查') });
  assert.deepEqual(dis, [{ action: 'allow' }]);
});

test('一個指令含多個操作：合併那一個也被檢查', () => {
  const cmd = 'cd /tmp && gh pr create --fill && gh issue close 3 -R a/b && gh pr merge 5 --squash';
  const r = decideCheckpoints(bash(cmd), REAL_MAP, {
    hasLoaded: () => true,
    mergeChecks: () => ({ status: 'incomplete', failed: [], pending: ['check'] }),
  });
  assert.deepEqual(r.map((x) => x.checkpoint), ['pr', 'close', 'merge']);
  assert.equal(r[2].action, 'block');
});

// CLI 層：假的 gh 放進 PATH。
function runGate(event, ghBody, { logDir = tmp('log'), extraEnv = {} } = {}) {
  const bin = tmp('fakegh');
  // S2-10（#1364）也會查 PR 的審查紀錄。這個檔只測 CI 檢查，所以假的 gh 對 `pr view` 回一張已有 CI 審查的 PR，讓 S2-10 放行。
  const head = 'c'.repeat(40);
  const review = renderReview({ standards: { findings: [] }, spec: { note: '', criteria: [], findings: [] }, security: { applicable: false, checks: [] } }, { model: 'm', effort: 'medium', sha: head, hasAcceptance: true });
  fs.writeFileSync(path.join(bin, 'view.json'), JSON.stringify({ number: 5, state: 'OPEN', baseRefName: 'dev', headRefOid: head, labels: [], comments: [{ author: { login: 'github-actions' }, authorAssociation: 'NONE', body: review }], mergeCommit: null }));
  const prView = `case "$*" in *"pr view"*) cat ${path.join(bin, 'view.json')}; exit 0;; esac`;
  fs.writeFileSync(path.join(bin, 'gh'), `#!/bin/sh\n${prView}\n${ghBody}\n`, { mode: 0o755 });
  const r = spawnSync(process.execPath, [GATE], {
    input: JSON.stringify(event),
    encoding: 'utf8',
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, SKILL_FLOW_LOG_DIR: logDir, SKILL_FLOW_ROOT: logDir, ...extraEnv },
  });
  const file = path.join(logDir, `${event.session_id}.decisions.jsonl`);
  return { ...r, records: fs.existsSync(file) ? readJsonl(file) : [], logDir };
}
const PENDING = `echo '[{"name":"test","bucket":"pass","state":"SUCCESS"},{"name":"check","bucket":"pending","state":"QUEUED"}]'; exit 8`;
const GREEN = `echo '[{"name":"test","bucket":"pass","state":"SUCCESS"},{"name":"deploy","bucket":"skipping","state":"SKIPPED"}]'`;

test('CLI：有檢查在排隊，結束碼 2，訊息列出 check，留一筆 block 紀錄', () => {
  const r = runGate(bash('gh pr merge 5 --squash'), PENDING);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /check/);
  assert.equal(r.records.length, 1);
  const rec = r.records[0];
  assert.deepEqual([rec.type, rec.checkpoint, rec.reason, rec.action], ['checkpoint', 'merge', 'ci-incomplete', 'block']);
  assert.ok(!JSON.stringify(r.records).includes('gh pr merge'), '紀錄不含指令全文');
});

// 假的 gh：graphql 回目標分支的必要檢查，其他回 PR 的檢查。
const protection = (ctx) => `echo '{"data":{"repository":{"pullRequest":{"baseRef":{"branchProtectionRule":{"requiredStatusCheckContexts":${JSON.stringify(ctx)}}}}}}}'; exit 0`;
const AUTO_PENDING = `case "$*" in *graphql*) ${protection(['skill-flow-tests', 'check'])};; esac; ${PENDING}`;
const AUTO_PENDING_NO_CHECK = `case "$*" in *graphql*) ${protection(['skill-flow-tests'])};; esac; ${PENDING}`;

test('CLI：自動合併在必要檢查含 check 時放行，沒有時擋下', () => {
  const ok = runGate(bash('gh pr merge 5 --auto --merge'), AUTO_PENDING);
  assert.equal(ok.status, 0);
  assert.deepEqual([ok.records[0].reason, ok.records[0].action], ['auto-waits-required', 'allow']);
  const no = runGate(bash('gh pr merge 5 --auto --merge'), AUTO_PENDING_NO_CHECK);
  assert.equal(no.status, 2);
  assert.match(no.stderr, /--auto/);
  const plain = runGate(bash('gh pr merge 5 --merge'), AUTO_PENDING);
  assert.equal(plain.status, 2, '一般合併照舊擋下');
  const byBranch = runGate(bash('gh pr merge feature-x --auto --merge'), AUTO_PENDING);
  assert.equal(byBranch.status, 2, '用分支指定 PR 時查不到必要檢查，照一般合併擋下');
});

test('CLI：全部完成放行並留 allow 紀錄', () => {
  const r = runGate(bash('gh pr merge 5 --squash'), GREEN);
  assert.equal(r.status, 0);
  assert.deepEqual([r.records[0].reason, r.records[0].action], ['ci-complete', 'allow']);
});

test('CLI：gh 出錯、輸出不是 JSON、逾時都放行並留 ci-unknown', () => {
  for (const body of ['echo boom >&2; exit 1', 'echo not-json', 'sleep 5']) {
    const t0 = Date.now();
    const r = runGate(bash('gh pr merge 5'), body, { extraEnv: { SKILL_FLOW_MERGE_TIMEOUT_MS: '300' } });
    assert.equal(r.status, 0, body);
    assert.equal(r.records[0].reason, 'ci-unknown', body);
    assert.ok(Date.now() - t0 < 4000, `${body} 不得久等`);
  }
});

test('CLI：使用者的 [skip-flow] 放行一次，並留使用紀錄', () => {
  const logDir = tmp('log');
  appendRecord(path.join(logDir, 's1.skip-flow.jsonl'), { type: 'skip-flow-grant', session_id: 's1', id: 'g1', ts: new Date().toISOString() });
  const r = runGate(bash('gh pr merge 5'), PENDING, { logDir });
  assert.equal(r.status, 0);
  const uses = readJsonl(path.join(logDir, 's1.skip-flow.jsonl')).filter((x) => x.type === 'skip-flow-use');
  assert.equal(uses.length, 1);
  assert.equal(uses[0].gate, 'checkpoint-gate');
  const again = runGate(bash('gh pr merge 5'), PENDING, { logDir });
  assert.equal(again.status, 2, '授權用掉後再擋');
});

test('CLI：不是合併的指令不呼叫 gh', () => {
  const logDir = tmp('log');
  const marker = path.join(logDir, 'called');
  const r = runGate(bash('ls'), `touch ${marker}; echo '[]'`, { logDir });
  assert.equal(r.status, 0);
  assert.equal(fs.existsSync(marker), false);
  assert.equal(r.records.length, 0);
});

test('統計指令算得到合併檢查的判斷', () => {
  const logDir = tmp('log');
  runGate(bash('gh pr merge 5'), PENDING, { logDir });
  runGate(bash('gh pr merge 5'), GREEN, { logDir });
  const r = spawnSync(process.execPath, [path.join(here, 'gate-stats.mjs'), '--json'], { encoding: 'utf8', env: { ...process.env, SKILL_FLOW_LOG_DIR: logDir } });
  const s = JSON.parse(r.stdout);
  assert.ok(s.groups.some((g) => g.gate === 'checkpoint' && g.reason === 'ci-incomplete' && g.block === 1));
  assert.ok(s.groups.some((g) => g.gate === 'checkpoint' && g.reason === 'ci-complete' && g.allow === 1));
});

test('README 寫明限制與緊急出口', () => {
  const readme = fs.readFileSync(path.join(here, 'README.md'), 'utf8');
  assert.match(readme, /### 合併前的 CI 檢查（#453）/);
  assert.match(readme, /本機合併[\s\S]{0,80}推送到 `dev`[\s\S]{0,40}不經過/);
  assert.match(readme, /`\[skip-flow\]`/);
});
