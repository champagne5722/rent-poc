// #1110 的測試：CI 的流程紀錄檢查與規格與決定查核。
// 流程紀錄檢查擋下（依據 #1110 留言 7886755363）：不合格結束碼 1。規格與決定查核先只記錄，一律結束碼 0。
// 縫：流程紀錄用暫存的 git repo 執行 CLI；規格查核的 fetchPr、fetchTicket、listCommitTitles 換成假的。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { SPEC_SECTIONS } from './completion-checks.mjs';
import { extractTickets, judge, main as auditMain, parentFromBody, parentFromRest, formatReport as auditReport } from './ci-spec-audit.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../../..');
const RECORDS_CLI = path.join(here, 'ci-commit-records.mjs');
const AUDIT_CLI = path.join(here, 'ci-spec-audit.mjs');
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), `skill-flow-1110-${p}-`));

// ---- 流程紀錄 ----

function makeRepo() {
  const repo = tmp('records');
  const sh = (cmd) => spawnSync('bash', ['-c', cmd], { cwd: repo, encoding: 'utf8' });
  const commit = (file, msg) => {
    fs.writeFileSync(path.join(repo, file), file + Math.random());
    sh('git add -A');
    spawnSync('git', ['-c', 'user.email=a@b', '-c', 'user.name=t', 'commit', '-q', '-m', msg], { cwd: repo });
    return sh('git rev-parse HEAD').stdout.trim();
  };
  sh('git init -q -b dev');
  return { repo, sh, commit };
}

test('流程紀錄：沒有 trailer 的 commit 判定不合格並擋下，有的合格，合併 commit 不算，結束碼 1', () => {
  const { repo, sh, commit } = makeRepo();
  const base = commit('base.txt', 'base');
  sh('git checkout -q -b pr');
  commit('a.txt', '#1 有紀錄\n\nSkill-Flow-Record: v1\nSkill-Loaded: implement');
  const bad = commit('b.txt', '#1 沒有紀錄');
  sh('git checkout -q dev && git checkout -q -b side');
  commit('c.txt', '#2 side');
  sh('git checkout -q pr && git -c user.email=a@b -c user.name=t merge -q --no-ff side -m "合併 side"');
  const head = sh('git rev-parse HEAD').stdout.trim();
  const r = spawnSync('node', [RECORDS_CLI], { cwd: repo, encoding: 'utf8', env: { ...process.env, BASE_SHA: base, HEAD_SHA: head } });
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stdout, new RegExp(`::error::commit ${bad.slice(0, 8)} 沒有 Skill-Flow-Record：#1 沒有紀錄`));
  assert.doesNotMatch(r.stdout, /合併 side/);
  assert.doesNotMatch(r.stdout, /#1 有紀錄/);
  assert.match(r.stdout, /3 個非合併 commit 之中，2 個沒有/);
});

test('流程紀錄：全部有 trailer，合格', () => {
  const { repo, sh, commit } = makeRepo();
  const base = commit('base.txt', 'base');
  const head = commit('a.txt', '#1 有\n\nSkill-Flow-Record: v1');
  const r = spawnSync('node', [RECORDS_CLI], { cwd: repo, encoding: 'utf8', env: { ...process.env, BASE_SHA: base, HEAD_SHA: head } });
  assert.equal(r.status, 0);
  assert.match(r.stdout, /合格/);
  assert.doesNotMatch(r.stdout, /::(warning|error)::/);
  void sh;
});

test('流程紀錄：檢查自身出錯（缺環境變數）時結束碼 1 並留 error', () => {
  const env = { ...process.env };
  delete env.BASE_SHA;
  delete env.HEAD_SHA;
  const r = spawnSync('node', [RECORDS_CLI], { cwd: tmp('x'), encoding: 'utf8', env });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /::error::流程紀錄檢查：檢查自身出錯/);
});

// ---- 規格與決定查核 ----

const SPEC_BODY = SPEC_SECTIONS.map((s) => `## ${s}\nx`).join('\n');
const spec = (number, extra = {}) => ({
  type: 'issue', number, body: SPEC_BODY, labels: ['ready-for-agent'], createdAt: '2026-12-20T01:00:00Z', lastEditedAt: '2026-12-20T05:54:23Z', parent: null,
  comments: [{ body: '【決定查核】報告', createdAt: '2026-12-20T05:54:44Z' }], ...extra,
});
const plain = (number, body = '', extra = {}) => ({ type: 'issue', number, body, labels: [], createdAt: '2026-12-01T00:00:00Z', lastEditedAt: null, parent: null, comments: [], ...extra });
const map = (number) => plain(number, '## Destination', { labels: ['wayfinder:map'] });
const fake = (tickets) => (n) => tickets[n] ?? null;
const pr = (extra = {}) => ({ title: 'PR', body: '', labels: [], ...extra });

test('票號來源：標題全部、本文只認 Closes 與「票」「對應」後面、commit 標題只認開頭', () => {
  const r = extractTickets({
    title: '#10 與 #11',
    body: '參考 #99\nCloses #12\nfixes #13, #14\n對應票 #15\n相關：#98',
    commitTitles: ['#16 做事', '合併 #97', '修 #96'],
  });
  assert.deepEqual(r.map((x) => x.number), [10, 11, 12, 13, 14, 15, 16]);
});

test('上層票：本文「## Parent」段的第一個票號', () => {
  assert.equal(parentFromBody('## Parent\n\n#1028 規格\n\n## Other\n#5'), 1028);
  assert.equal(parentFromBody('## Parent\n#845'), 845);
  assert.equal(parentFromBody('沒有'), null);
});

test('票本身是規格且查核晚於本文修改：合格', () => {
  const j = judge({ pr: pr({ title: '#1028 x' }), commitTitles: [], fetchTicket: fake({ 1028: spec(1028) }) });
  assert.equal(j.ok, true);
});

test('上層票是規格：合格；上層票查不到（parent 是 null）時讀「## Parent」', () => {
  const t = { 1103: plain(1103, '## Parent\n\n#1028'), 1028: spec(1028) };
  const j = judge({ pr: pr({ title: '#1103 x' }), commitTitles: [], fetchTicket: fake(t) });
  assert.equal(j.ok, true);
  assert.match(j.results[0].path.join(' '), /#1103.*#1028（規格）/);
  const viaApi = judge({ pr: pr({ title: '#1103 x' }), commitTitles: [], fetchTicket: fake({ 1103: plain(1103, '', { parent: 1028 }), 1028: spec(1028) }) });
  assert.equal(viaApi.ok, true);
});

test('追到地圖：不合格，不把地圖當規格', () => {
  const j = judge({ pr: pr({ title: '#828 x' }), commitTitles: [], fetchTicket: fake({ 828: plain(828, '', { parent: 778 }), 778: map(778) }) });
  assert.equal(j.ok, false);
  assert.match(j.results[0].reason, /地圖 #778/);
});

test('規格沒有【決定查核】留言：不合格', () => {
  const j = judge({ pr: pr({ title: '#1 x' }), commitTitles: [], fetchTicket: fake({ 1: spec(1, { comments: [] }) }) });
  assert.equal(j.ok, false);
  assert.match(j.results[0].reason, /沒有【決定查核】/);
});

test('留言早於本文最後修改：不合格；沒有修改過時用建立時間', () => {
  const stale = spec(1, { comments: [{ body: '【決定查核】x', createdAt: '2026-12-20T05:00:00Z' }] });
  const j = judge({ pr: pr({ title: '#1 x' }), commitTitles: [], fetchTicket: fake({ 1: stale }) });
  assert.equal(j.ok, false);
  assert.match(j.results[0].reason, /過期/);
  const neverEdited = spec(2, { lastEditedAt: null, createdAt: '2026-12-20T01:00:00Z' });
  assert.equal(judge({ pr: pr({ title: '#2 x' }), commitTitles: [], fetchTicket: fake({ 2: neverEdited }) }).ok, true);
});

test('只有「【查核】」開頭的留言不算決定查核', () => {
  const s = spec(1, { comments: [{ body: '【查核】x', createdAt: '2026-12-20T06:00:00Z' }] });
  assert.equal(judge({ pr: pr({ title: '#1 x' }), commitTitles: [], fetchTicket: fake({ 1: s }) }).ok, false);
});

test('豁免標籤 small-fix：合格，不查票', () => {
  const j = judge({ pr: pr({ labels: ['small-fix'] }), commitTitles: [], fetchTicket: fake({}) });
  assert.equal(j.ok, true);
  assert.equal(j.exempt, true);
});

test('取不到票號：不合格', () => {
  const j = judge({ pr: pr({ title: '沒有票號' }), commitTitles: ['修東西'], fetchTicket: fake({}) });
  assert.equal(j.ok, false);
  assert.match(j.reason, /取不到任何票號/);
});

test('編號是 PR：略過；其餘票合格就合格', () => {
  const j = judge({ pr: pr({ title: '#5 與 #1028' }), commitTitles: [], fetchTicket: fake({ 5: { type: 'pr', number: 5 }, 1028: spec(1028) }) });
  assert.equal(j.ok, true);
  assert.equal(j.results.length, 1);
});

test('每張票各自列出路徑：一張合格、一張不合格，整體不合格', () => {
  const t = { 1: spec(1), 2: plain(2, '', { parent: 778 }), 778: map(778) };
  const j = judge({ pr: pr({ title: '#1 #2' }), commitTitles: [], fetchTicket: fake(t) });
  assert.equal(j.ok, false);
  assert.deepEqual(j.results.map((r) => r.ok), [true, false]);
});

test('上層票形成迴圈或超過 5 層：不合格，不會無窮迴圈', () => {
  const loop = { 1: plain(1, '', { parent: 2 }), 2: plain(2, '', { parent: 1 }) };
  assert.match(judge({ pr: pr({ title: '#1' }), commitTitles: [], fetchTicket: fake(loop) }).results[0].reason, /重複/);
  const chain = {};
  for (let i = 1; i <= 9; i++) chain[i] = plain(i, '', { parent: i + 1 });
  assert.match(judge({ pr: pr({ title: '#1' }), commitTitles: [], fetchTicket: fake(chain) }).results[0].reason, /超過 5 層/);
});

test('main：不合格時結束碼 0，輸出 warning；合格時沒有 warning', () => {
  const out = [];
  const env = { BASE_SHA: 'a', HEAD_SHA: 'b', PR_NUMBER: '7' };
  const seams = (tickets) => ({ log: (s) => out.push(s), fetchPr: () => pr({ title: '#828 x' }), listCommitTitles: () => [], fetchTicket: fake(tickets) });
  assert.equal(auditMain(env, seams({ 828: plain(828, '', { parent: 778 }), 778: map(778) })), 0);
  assert.ok(out.some((l) => /^::warning::#828 規格與決定查核不合格/.test(l)));
  out.length = 0;
  assert.equal(auditMain(env, seams({ 828: spec(828) })), 0);
  assert.ok(!out.some((l) => l.startsWith('::warning::')));
});

test('main：檢查自身出錯（讀 GitHub 丟錯、缺 PR_NUMBER）時結束碼 0 並留 warning', () => {
  const out = [];
  const boom = { log: (s) => out.push(s), fetchPr: () => { throw new Error('查不到 GitHub'); } };
  assert.equal(auditMain({ BASE_SHA: 'a', HEAD_SHA: 'b', PR_NUMBER: '7' }, boom), 0);
  assert.ok(out.some((l) => /::warning::規格與決定查核：檢查自身出錯。查不到 GitHub/.test(l)));
  const env = { ...process.env };
  delete env.PR_NUMBER;
  const r = spawnSync('node', [AUDIT_CLI], { cwd: tmp('y'), encoding: 'utf8', env });
  assert.equal(r.status, 0);
  assert.match(r.stdout, /::warning::規格與決定查核：檢查自身出錯/);
});

test('審查修正 1：讀某一張票丟例外，只有那張票不合格，原因寫「讀不到 #n：訊息」，其他票照常列出路徑', () => {
  const t = { 1: spec(1) };
  const fetchTicket = (n) => {
    if (n === 2) throw new Error('GraphQL 失敗');
    return t[n] ?? null;
  };
  const j = judge({ pr: pr({ title: '#1 #2' }), commitTitles: [], fetchTicket });
  assert.deepEqual(j.results.map((r) => r.ok), [true, false]);
  assert.equal(j.results[1].reason, '讀不到 #2：GraphQL 失敗');
  assert.match(auditReport(j), /#1（規格）/);
  const out = [];
  const code = auditMain({ BASE_SHA: 'a', HEAD_SHA: 'b', PR_NUMBER: '7' }, { log: (l) => out.push(l), fetchPr: () => pr({ title: '#1 #2' }), listCommitTitles: () => [], fetchTicket });
  assert.equal(code, 0);
  assert.ok(!out.some((l) => /檢查自身出錯/.test(l)));
  assert.ok(out.some((l) => /^::warning::#2 .*讀不到 #2：GraphQL 失敗/.test(l)));
});

test('審查修正 1：上層票讀不到時，路徑上那張上層票不合格，原因寫讀不到', () => {
  const fetchTicket = (n) => {
    if (n === 9) throw new Error('逾時');
    return plain(1, '', { parent: 9 });
  };
  const j = judge({ pr: pr({ title: '#1' }), commitTitles: [], fetchTicket });
  assert.equal(j.results[0].ok, false);
  assert.match(j.results[0].reason, /讀不到 #9：逾時/);
});

test('審查修正 2：查上層票的 REST，404 是沒有上層，其他失敗要帶錯誤訊息', () => {
  assert.deepEqual(parentFromRest({ status: 0, stdout: '1028\n', stderr: '' }), { parent: 1028, error: null });
  assert.deepEqual(parentFromRest({ status: 1, stdout: '', stderr: 'gh: Not Found (HTTP 404)' }), { parent: null, error: null });
  const e500 = parentFromRest({ status: 1, stdout: '', stderr: 'HTTP 502: Bad Gateway' });
  assert.equal(e500.parent, null);
  assert.match(e500.error, /502/);
  const timeout = parentFromRest({ status: null, stdout: '', stderr: '', error: { code: 'ETIMEDOUT' } });
  assert.match(timeout.error, /ETIMEDOUT/);
});

test('審查修正 2：上層票查詢失敗時，改讀本文「## Parent」，結果加一句「查上層票失敗：訊息，改讀本文」', () => {
  const t = { 1103: plain(1103, '## Parent\n\n#1028', { parentError: 'HTTP 502' }), 1028: spec(1028) };
  const j = judge({ pr: pr({ title: '#1103' }), commitTitles: [], fetchTicket: fake(t) });
  assert.equal(j.results[0].ok, true);
  assert.deepEqual(j.results[0].notes, ['查上層票失敗：HTTP 502，改讀本文']);
  assert.match(auditReport(j), /查上層票失敗：HTTP 502，改讀本文/);
});

test('審查修正 3：COMMIT-RECORDS.md 寫出新的讀取者與擋下的規則', () => {
  const doc = fs.readFileSync(path.join(here, 'COMMIT-RECORDS.md'), 'utf8');
  for (const w of ['ci-commit-records.mjs', '#1110', 'hook 出錯', '結束碼 1']) assert.ok(doc.includes(w), w);
  assert.ok(!doc.includes('先只記錄，不讓 PR 失敗'));
});

// ---- workflow ----

const WF = fs.readFileSync(path.join(repoRoot, '.github/workflows/skill-flow-check.yml'), 'utf8');
const jobOf = (name) => WF.split(new RegExp(`^ {2}${name}:`, 'm'))[1].split(/^ {2}[a-z][\w-]*:\s*$/m)[0];
const runScript = (marker, files, { baseHas = true, env = {} } = {}) => {
  const m = WF.match(new RegExp(`# ${marker}:begin\\n([\\s\\S]*?)# ${marker}:end`));
  assert.ok(m, `workflow 缺少 ${marker} 區段`);
  const script = m[1].replace(/^ {10}/gm, '');
  const repo = tmp('wf');
  const sh = (cmd, e = {}) => spawnSync('bash', ['-c', cmd], { cwd: repo, encoding: 'utf8', env: { ...process.env, ...e } });
  const dir = path.join(repo, 'scripts/hooks/skill-flow');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(repo, 'a.txt'), 'x');
  if (baseHas) for (const [f, v] of Object.entries(files.base)) fs.writeFileSync(path.join(dir, f), v);
  sh('git init -q -b dev && git add -A && git -c user.email=a@b -c user.name=t commit -q -m base');
  const baseSha = sh('git rev-parse HEAD').stdout.trim();
  sh('git checkout -q -b pr');
  for (const [f, v] of Object.entries(files.pr)) fs.writeFileSync(path.join(dir, f), v);
  sh('git add -A && git -c user.email=a@b -c user.name=t commit -q -m pr');
  const headSha = sh('git rev-parse HEAD').stdout.trim();
  return sh(script, { BASE_SHA: baseSha, HEAD_SHA: headSha, RUNNER_TEMP: tmp('runner'), ...env });
};

for (const [job, marker, file, blocks] of [
  ['skill-flow-commit-records', 'trusted-run-records', 'ci-commit-records.mjs', true],
  ['skill-flow-spec-audit', 'trusted-run-audit', 'ci-spec-audit.mjs', false],
]) {
  test(`CI：工作 ${job} 存在，${blocks ? '沒有 continue-on-error（失敗會傳出來）' : '有 continue-on-error'}，不是必要檢查（不在 README 的必要檢查名單）`, () => {
    const body = jobOf(job);
    assert.match(WF, new RegExp(`^ {2}${job}:`, 'm'));
    assert.match(body, new RegExp(`name: ${job}`));
    if (blocks) assert.doesNotMatch(body, /continue-on-error/);
    else assert.match(body, /continue-on-error: true/);
    assert.match(body, new RegExp(file.replace('.', '\\.')));
  });

  test(`CI：${job} 用 base 的版本，PR 改過的版本不執行`, () => {
    const r = runScript(marker, { base: { [file]: "console.log('版本：base');" }, pr: { [file]: "console.log('版本：PR 改過的');" } });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /版本：base/);
    assert.doesNotMatch(r.stdout, /PR 改過的/);
  });

  test(`CI：${job} 在 base 還沒有程式時留 notice 並成功結束，不退回 PR 的版本`, () => {
    const r = runScript(marker, { base: {}, pr: { [file]: "console.log('PR 版本');" } });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /::notice::/);
    assert.doesNotMatch(r.stdout, /PR 版本/);
  });

  test(`CI：${job} 的程式不合格（結束碼 1）時，步驟${blocks ? '擋下，結束碼 1' : '仍成功結束'}`, () => {
    const r = runScript(marker, { base: { [file]: "console.log('::warning::不合格'); process.exit(1);" }, pr: {} });
    assert.equal(r.status, blocks ? 1 : 0, r.stdout + r.stderr);
    assert.match(r.stdout, /::warning::不合格/);
  });
}

test('CI：規格查核工作的權限只有讀取（issues、pull-requests、contents），沒有 secrets', () => {
  const body = jobOf('skill-flow-spec-audit');
  assert.match(body, /permissions:[\s\S]*contents: read[\s\S]*issues: read[\s\S]*pull-requests: read/);
  assert.doesNotMatch(WF, /\$\{\{\s*secrets\./);
  assert.doesNotMatch(WF, /^\s+pull_request_target:/m);
});

test('CI：觸發事件不因標籤變動而增加，既有的 trusted-run 區段仍是第一個', () => {
  assert.doesNotMatch(WF, /labeled/);
  assert.ok(WF.indexOf('# trusted-run:begin') < WF.indexOf('# trusted-run-records:begin'));
});

// ---- 文件 ----

test('文件：triage-labels 登記 small-fix，README 有檢查表列，block-cases 登記：流程紀錄在 CI_BLOCK_JOBS（擋下），規格查核在只記錄的登記', async () => {
  assert.match(fs.readFileSync(path.join(repoRoot, 'docs/agents/triage-labels.md'), 'utf8'), /`small-fix`/);
  const readme = fs.readFileSync(path.join(here, 'README.md'), 'utf8');
  for (const w of ['skill-flow-commit-records', 'skill-flow-spec-audit', 'small-fix', 'CI_LOG_ONLY_JOBS']) assert.ok(readme.includes(w), w);
  const { CI_LOG_ONLY_JOBS, CI_BLOCK_JOBS, testNamesOf } = await import('./block-cases.mjs');
  assert.deepEqual(Object.keys(CI_LOG_ONLY_JOBS), ['skill-flow-spec-audit']);
  assert.deepEqual(Object.keys(CI_BLOCK_JOBS), ['skill-flow-commit-records']);
  for (const c of CI_BLOCK_JOBS['skill-flow-commit-records']) {
    const names = testNamesOf(fs.readFileSync(path.join(here, c.file), 'utf8'));
    assert.ok(names.some((n) => n.includes(c.name) && n.includes('擋')), c.name);
  }
  for (const [job, cases] of Object.entries(CI_LOG_ONLY_JOBS)) {
    assert.ok(cases.length >= 1, job);
    for (const c of cases) {
      const names = testNamesOf(fs.readFileSync(path.join(here, c.file), 'utf8'));
      assert.ok(names.some((n) => n.includes(c.name) && n.includes('不合格')), `${job}：${c.name}`);
    }
  }
});
