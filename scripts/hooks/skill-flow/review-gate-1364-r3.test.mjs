// #1364 第 3 輪的測試：合併指令只准一種寫法，其他一律擋下（不查 GitHub）。
// 測試名稱開頭的 [A1] 等代號，對應 PR 本文 Evidence 判斷表的列。
// 准許的寫法：一個指令裡剛好一個 `gh pr merge`，編號直接寫數字或 PR 網址，`-R` 沒寫或寫明 owner/repo，前後可以有其他不是合併的指令。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { renderReview } from '../../ci/pr-review-core.mjs';
import { detectCheckpoint, legacyDetectsMerge } from './checkpoint-lib.mjs';
import { ghFetchPr as spreadFetchPr } from './adr-spread-checks.mjs';
import { parseMergeTarget } from './merge-check.mjs';
import { checkMergeForm } from './merge-form.mjs';
import { ReviewTargetError, createReviewCheck, ghFetchOwnContent, ghFetchPr, parseCiReview, parseMasterReview } from './review-checks.mjs';
import { GithubUnavailable } from './gh-lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const GATE = path.join(here, 'checkpoint-gate.mjs');
const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `skill-flow-${name}-`));
const bash = (command, extra = {}) => ({ session_id: 's1', tool_name: 'Bash', tool_input: { command }, ...extra });
const HEAD = 'a'.repeat(12) + '1'.repeat(28);
const B = 'b'.repeat(12) + '2'.repeat(28);
const C = 'c'.repeat(12) + '3'.repeat(28);
const EMPTY = { standards: { findings: [] }, spec: { note: '', criteria: [], findings: [] }, security: { applicable: false, checks: [] } };
const ciBody = (sha) => renderReview(EMPTY, { model: 'm', effort: 'medium', sha, hasAcceptance: true });
const ci = (body) => ({ author: { login: 'github-actions' }, authorAssociation: 'NONE', body });
const master = (body) => ({ author: { login: 'champagne5722' }, authorAssociation: 'OWNER', body });
const mb = (sha, conclusion = '可以合併') => `【審查】PR 5\n\n審查的 commit：${sha.slice(0, 12)}\n結論：${conclusion}\n`;
const pr = (over = {}) => ({ number: 5, state: 'OPEN', base: 'dev', compareBase: 'dev', headSha: HEAD, labels: [], comments: [], ...over });
const file = (filename, patch, extra = {}) => ({ filename, status: 'modified', patch, sha: `sha-${filename}`, ...extra });
const same = { ok: true, files: [file('a.ts', '@@ -1 +1 @@\n+x')] };
const COPY = /gh pr merge <編號> --auto --merge --subject/;

const form = (command) => checkMergeForm(command);
const blocked = (command, reason) => {
  const r = form(command);
  assert.equal(r.kind, 'violation', command);
  assert.equal(r.reason, reason, command);
  assert.match(r.message, COPY, '訊息給出可以直接照抄的寫法');
};

// ---- A：指令寫法 ----

test('[A1] 一個指令裡剛好一個 gh pr merge，編號是數字，前後有其他不是合併的指令：准許', () => {
  for (const c of [
    'gh pr merge 5 --auto --merge --subject "合併 #1：x（PR 5）"',
    'cd /tmp && gh pr merge 5 --merge',
    'echo start; gh pr merge 5 --auto --merge; echo done',
    'git push origin x\ngh pr merge 5 --squash',
    'GH_TOKEN=x gh pr merge 5',
    'gh pr merge 5 --merge 2>&1 | tail -3',
    'gh pr merge 5 --merge > /tmp/out.txt 2>&1',
  ]) {
    const r = form(c);
    assert.equal(r.kind, 'merge', c);
    assert.equal(r.selector, '5', c);
  }
});

test('[A2] 編號寫成 PR 網址：准許，repo 取自網址', () => {
  const r = form('gh pr merge https://github.com/champagne5722/rent-poc/pull/9 --merge');
  assert.deepEqual([r.kind, r.selector, r.repo], ['merge', 'https://github.com/champagne5722/rent-poc/pull/9', 'champagne5722/rent-poc']);
});

test('[A3] -R 沒寫或寫明 owner/repo：准許；寫成變數或不是 owner/repo：擋下', () => {
  assert.deepEqual([form('gh pr merge 5 -R a/b --merge').kind, form('gh pr merge 5 -R a/b --merge').repo], ['merge', 'a/b']);
  assert.equal(form('gh pr merge 5 --repo=a/b').repo, 'a/b');
  assert.equal(form('gh pr merge 5 --merge').repo, null);
  blocked('gh pr merge 5 -R $R --merge', 'merge-form-repo');
  blocked('gh pr merge 5 -R foo --merge', 'merge-form-repo');
  blocked('gh pr merge 5 --repo "$(cat r)"', 'merge-form-repo');
});

test('[A4] 取對編號：--subject 的值裡有數字、-t 與 -b 的值、2>&1、| tail', () => {
  assert.equal(form('gh pr merge --auto --merge --subject="合併 1364 修正" 1365').selector, '1365');
  assert.equal(form('gh pr merge --subject "合併 1364 修正" 1365 --auto').selector, '1365');
  assert.equal(form('gh pr merge -t "x y" -b body 7').selector, '7');
  assert.equal(form('gh pr merge 1365 --merge --subject "合併 #1364：x（PR 1365）" 2>&1 | tail -2').selector, '1365');
  for (const c of ['gh pr merge --subject="合併 1364 修正" 1365', 'gh pr merge -t "x y" -b body 7', 'gh pr merge 5 -R a/b']) {
    const t = parseMergeTarget(c);
    assert.equal(t.selector, form(c).selector, `CI 檢查與 S2-06 用的 parseMergeTarget 取到同一個編號：${c}`);
  }
  assert.equal(parseMergeTarget('gh pr merge --auto --merge --subject="合併 1364 修正" 1365').selector, '1365');
});

test('[A5] 沒寫編號：擋下', () => {
  blocked('gh pr merge --merge', 'merge-form-selector');
  blocked('gh pr merge --auto --merge --subject "x"', 'merge-form-selector');
  blocked('gh pr merge -R a/b --merge', 'merge-form-selector');
  blocked('gh pr merge', 'merge-form-selector');
});

test('[A6] 分支名稱：擋下', () => {
  blocked('gh pr merge feature-x --merge', 'merge-form-selector');
  blocked('gh pr merge claude/dev-flow-review', 'merge-form-selector');
});

test('[A7] 變數（含前面指定過的 N=5）：擋下，沒有變數解析', () => {
  for (const c of ['gh pr merge $N --merge', 'gh pr merge "$N"', 'gh pr merge ${N}', 'N=5; gh pr merge $N --auto --merge', 'N=5\ngh pr merge "$N"', 'export N=5 && gh pr merge $N']) blocked(c, 'merge-form-selector');
});

test('[A8] 命令替換與反引號：擋下', () => {
  for (const c of ['gh pr merge $(cat n) --merge', 'gh pr merge `cat n`', 'n=$(gh pr create --fill); gh pr merge $n --auto']) {
    const r = form(c);
    assert.equal(r.kind, 'violation', c);
    assert.match(r.message, COPY);
  }
  blocked('echo $(gh pr merge 5)', 'merge-form-compound');
  blocked('echo `gh pr merge 5`', 'merge-form-compound');
  assert.equal(form('gh pr merge 5 --subject "$(date)"').kind, 'merge', '編號是數字就准許，subject 的內容不管');
});

test('[A9] gh api …/merge：擋下（含 {owner}/{repo}、變數編號、-X PUT 與 --method PUT）', () => {
  for (const c of ['gh api repos/o/r/pulls/5/merge -X PUT', 'gh api repos/{owner}/{repo}/pulls/5/merge -X PUT', 'gh api repos/o/r/pulls/$N/merge -X PUT', 'gh api -X PUT repos/o/r/pulls/5/merge', 'gh api --method PUT repos/o/r/pulls/5/merge', 'gh api repos/o/r/pulls/5/merge --method=PUT -f merge_method=merge']) blocked(c, 'merge-form-api');
  assert.equal(form('gh api repos/o/r/pulls/5/merge').kind, 'none', '沒有寫入旗標是讀取，不是合併');
});

test('[A10] 一個指令有兩個以上的合併：擋下；--disable-auto 的不算', () => {
  blocked('gh pr merge 5 --merge && gh pr merge 6 --merge', 'merge-form-multiple');
  blocked('gh pr merge 5; gh pr merge 6', 'merge-form-multiple');
  blocked('gh pr merge 5\ngh pr merge 6', 'merge-form-multiple');
  assert.equal(form('gh pr merge 5 --merge && gh pr merge 6 --disable-auto').kind, 'merge');
});

test('[A11] for、while、until、if、case、函式、子殼層、群組裡的合併：擋下', () => {
  const cmds = [
    'for n in 5 6; do gh pr merge $n --merge; done',
    'for n in 5 6; do\n  gh pr merge 5 --merge\ndone',
    'while read n; do gh pr merge 5; done < list',
    'until false; do gh pr merge 5; done',
    'if gh pr view 5; then gh pr merge 5 --merge; fi',
    'if true; then\n  gh pr merge 5 --merge\nfi',
    'case $x in a) gh pr merge 5;; esac',
    'f() { gh pr merge 5 --merge; }; f',
    'function f { gh pr merge 5; }; f',
    '(gh pr merge 5 --merge)',
    '(cd /tmp && gh pr merge 5)',
    '{ gh pr merge 5 --merge; }',
    'true && { gh pr merge 5 --merge; }',
  ];
  for (const c of cmds) blocked(c, 'merge-form-compound');
});

test('[A17] 合併本身不在結構裡：前後有不相關的迴圈、函式、if，仍准許；合併在子殼層或多行函式裡擋下', () => {
  for (const c of [
    'gh pr merge 5 --auto --merge 2>&1 | tail -3; for i in 1 2 3; do gh pr view 5 --json state; sleep 1; done',
    'for p in 1 2; do gh pr checks $p; done; gh pr merge 5 --auto --merge',
    'if gh pr view 5 > /dev/null; then echo ok; fi\ngh pr merge 5 --merge',
    'f() { echo hi; }; f; gh pr merge 5 --merge',
    'while read n; do echo $n; done < list && gh pr merge 5 --merge',
    'case x in x) echo a;; esac; gh pr merge 5',
  ]) {
    const r = form(c);
    assert.equal(r.kind, 'merge', `${c}\n${r.message ?? ''}`);
    assert.equal(r.selector, '5');
  }
  for (const c of ['(gh pr merge 5; echo done)', '(echo a; gh pr merge 5 --merge)', 'f() {\n  gh pr merge 5\n}\nf', 'if true\nthen\n  gh pr merge 5\nfi', 'for n in 1 2\ndo\n  gh pr merge 5\ndone', 'x=$(gh pr merge 5)']) blocked(c, 'merge-form-compound');
});

test('[A12] xargs、bash -c、sh -c、eval 與其他包裝裡的合併：擋下', () => {
  for (const c of ['echo 5 | xargs gh pr merge', 'echo 5 | xargs -I{} gh pr merge {} --merge', 'bash -c "gh pr merge 5"', "sh -c 'gh pr merge 5 --merge'", 'zsh -c "cd /x && gh pr merge 5"', 'eval "gh pr merge 5"', 'eval gh pr merge 5', 'env GH_TOKEN=x gh pr merge 5', 'sudo gh pr merge 5', 'command gh pr merge 5', 'find . -name x -exec gh pr merge 5 \\;', 'timeout 30 gh pr merge 5', 'nohup gh pr merge 5 &']) blocked(c, 'merge-form-wrapped');
});

test('[A13] --disable-auto 不是合併，不檢查', () => {
  assert.equal(form('gh pr merge 5 --disable-auto').kind, 'none');
  assert.equal(form('gh pr merge $N --disable-auto').kind, 'none');
});

test('[A14] 只是文字裡提到合併（echo、grep、多行 commit 訊息、heredoc、單引號、gh pr view）：不是合併，不擋', () => {
  for (const c of [
    'echo "gh pr merge 5"',
    'echo gh pr merge 5',
    "echo 'gh pr merge 5'",
    'grep -rn "gh pr merge" docs',
    'git commit -m "第一行\ngh pr merge 5 之前先審查\n第三行"',
    'git commit -m "x" -m "gh pr merge $N"',
    'cat <<EOF\ngh pr merge 5\nEOF',
    'cat <<"EOF" > notes.md\nfor n in 1 2; do gh pr merge $n; done\nEOF',
    'gh pr view 5',
    'gh pr checks 5',
    'git log --grep "gh pr merge"',
    'for f in a b; do echo "do gh pr merge $f"; done',
    'if grep "gh pr merge" notes; then echo ok; fi',
    'bash script.sh gh pr',
    'gh issue comment 5 --body "gh pr merge 5 的規則"',
  ]) assert.equal(form(c).kind, 'none', c);
});

test('[A15] 原本偵測得到的寫法，不得變成偵測不到：每一條不是准許，就是擋下', () => {
  const corpus = [
    'gh pr merge 5 --squash',
    'git push && gh pr merge 5 -R a/b',
    'gh api repos/a/b/pulls/5/merge -X PUT',
    'FOO=1 gh pr merge 5',
    'gh pr merge 5 --auto',
    'cd /x && gh pr merge 5',
    'for n in 1 2; do gh pr merge $n --merge; done',
    'if gh pr view 5; then gh pr merge 5 --merge; fi',
    'N=5; gh pr merge $N',
    'gh pr merge --merge',
    'gh pr merge https://github.com/a/b/pull/9',
    'gh pr merge feature-x',
    'gh pr merge 5 && gh pr merge 6',
    'gh pr merge 5 --merge --subject "x\ny"',
    'gh pr merge -R a/b 452',
    'gh pr merge --repo=a/b --auto https://github.com/a/b/pull/9',
  ];
  for (const c of corpus) {
    assert.equal(legacyDetectsMerge(c), true, `前提：第 2 輪以前的正規式偵測得到 ${c}`);
    assert.equal(detectCheckpoint(c), 'merge', `閘門的偵測也偵測得到 ${c}`);
    assert.notEqual(form(c).kind, 'none', c);
  }
});

test('[A16] 合併的原因代號互不相同，每個訊息都有可以照抄的寫法', () => {
  const reasons = new Set(['merge-form-selector', 'merge-form-repo', 'merge-form-api', 'merge-form-multiple', 'merge-form-compound', 'merge-form-wrapped']);
  const seen = new Set();
  for (const c of ['gh pr merge', 'gh pr merge 5 -R foo', 'gh api repos/o/r/pulls/5/merge -X PUT', 'gh pr merge 5; gh pr merge 6', '(gh pr merge 5)', 'xargs gh pr merge']) {
    const r = form(c);
    assert.equal(r.kind, 'violation', c);
    seen.add(r.reason);
    assert.match(r.message, /一次一張/);
  }
  assert.deepEqual([...seen].sort(), [...reasons].sort());
});

// ---- CLI：寫法檢查在最前面，不查 GitHub ----

function runGate(event, ghBody, { extraEnv = {}, timeout = 30000, withGh = true } = {}) {
  const bin = tmp('fakegh');
  const logDir = tmp('log');
  const calls = path.join(bin, 'calls.log');
  if (withGh) fs.writeFileSync(path.join(bin, 'gh'), `#!/bin/sh\necho "$@" >> ${calls}\n${ghBody}\n`, { mode: 0o755 });
  const r = spawnSync(process.execPath, [GATE], {
    input: JSON.stringify(event),
    encoding: 'utf8',
    timeout,
    env: { ...process.env, PATH: withGh ? `${bin}:${process.env.PATH}` : bin, SKILL_FLOW_LOG_DIR: logDir, SKILL_FLOW_ROOT: logDir, ...extraEnv },
  });
  const f = path.join(logDir, `${event.session_id}.decisions.jsonl`);
  const records = fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [];
  return { ...r, records, logDir, ghCalls: fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').trim().split('\n') : [] };
}
const viewJson = (comments, head = HEAD) => JSON.stringify({ number: 5, state: 'OPEN', baseRefName: 'dev', headRefOid: head, labels: [], comments, mergeCommit: null });

test('[B1] CLI：寫法不准許的合併擋下，結束碼 2，不呼叫 gh，記 S2-10 的原因代號', () => {
  const cases = [
    ['gh pr merge --merge', 'merge-form-selector'],
    ['gh pr merge feature-x', 'merge-form-selector'],
    ['N=5; gh pr merge $N --auto', 'merge-form-selector'],
    ['gh api repos/o/r/pulls/5/merge -X PUT', 'merge-form-api'],
    ['gh pr merge 5; gh pr merge 6', 'merge-form-multiple'],
    ['for n in 5 6; do gh pr merge 5; done', 'merge-form-compound'],
    ['echo 5 | xargs gh pr merge', 'merge-form-wrapped'],
    ['bash -c "gh pr merge 5"', 'merge-form-wrapped'],
  ];
  for (const [cmd, reason] of cases) {
    const r = runGate(bash(cmd), 'exit 1');
    assert.equal(r.status, 2, `${cmd}\n${r.stderr}`);
    assert.match(r.stderr, COPY);
    assert.deepEqual(r.ghCalls, [], `${cmd}：寫法擋下時不查 GitHub，CI 檢查與 S2-06 也不會拿到看不懂的編號`);
    const rec = r.records.filter((x) => x.type === 'check:S2-10');
    assert.equal(rec.length, 1, '只留一筆紀錄');
    assert.deepEqual([rec[0].reason, rec[0].action], [reason, 'block']);
    assert.ok(!JSON.stringify(r.records).includes('gh pr merge'));
  }
});

test('[B2] CLI：使用者的 [skip-flow] 放行一次寫法不准許的合併', () => {
  const logDir = tmp('log');
  fs.writeFileSync(path.join(logDir, 's1.skip-flow.jsonl'), `${JSON.stringify({ type: 'skip-flow-grant', session_id: 's1', id: 'g1', ts: new Date().toISOString() })}\n`);
  const r = runGate(bash('gh pr merge --merge'), 'exit 1', { extraEnv: { SKILL_FLOW_LOG_DIR: logDir } });
  assert.equal(r.status, 0, r.stderr);
});

test('[B3] CLI：文字裡提到合併的指令不擋、不呼叫 gh', () => {
  for (const cmd of ['echo "gh pr merge 5"', 'git commit -m "第一行\ngh pr merge 5\n第三行"', 'cat <<EOF\ngh pr merge 5\nEOF', 'gh pr merge 5 --disable-auto']) {
    const r = runGate(bash(cmd), 'exit 1');
    assert.equal(r.status, 0, `${cmd}\n${r.stderr}`);
    assert.deepEqual(r.ghCalls, [], cmd);
  }
});

test('[B4] CLI：S2-06 與 CI 檢查拿到的是 --subject 之後的真編號（1365），不是 subject 裡的 1364', () => {
  const r = runGate(bash('gh pr merge --auto --merge --subject="合併 1364 修正" 1365'), 'echo "[]"; exit 0');
  const calls = r.ghCalls.join('\n');
  assert.match(calls, /pr checks 1365/);
  assert.doesNotMatch(calls, /pr (checks|view) 1364/);
});

// ---- 工作目錄與 gh ----

test('[B5] gh 不存在、工作目錄不存在：擋下，原因不是 github-unavailable（ENOENT 不是連線失敗）', () => {
  const noGh = runGate(bash('gh pr merge 5 --merge'), '', { withGh: false });
  assert.equal(noGh.status, 2, noGh.stderr);
  assert.match(noGh.stderr, /gh/);
  assert.equal(noGh.records.find((x) => x.type === 'check:S2-10').reason, 'merge-env-gh-missing');
  const noDir = runGate(bash('gh pr merge 5 --merge', { cwd: '/nonexistent/dir/for/test' }), 'echo "[]"');
  assert.equal(noDir.status, 2, noDir.stderr);
  assert.equal(noDir.records.find((x) => x.type === 'check:S2-10').reason, 'merge-env-cwd-missing');
  assert.deepEqual(noDir.ghCalls, []);
});

test('[B6] 查 GitHub 的工作目錄一律用事件的 cwd，不用指令裡 cd 之後的目錄', () => {
  const dir = tmp('cwd');
  const log = path.join(dir, 'cwds.log');
  const body = `echo "$(pwd) $*" >> ${log}\ncase "$*" in *"pr checks"*) echo '[{"name":"check","bucket":"pass","state":"SUCCESS"}]';; *"pr view"*) echo '${viewJson([ci(ciBody(HEAD))])}';; *) exit 1;; esac`;
  const r = runGate(bash('cd /nonexistent/after/cd && gh pr merge 5 --merge', { cwd: dir }), body);
  assert.equal(r.status, 0, r.stderr);
  const real = fs.realpathSync(dir);
  const lines = fs.readFileSync(log, 'utf8').trim().split('\n');
  const cwdOf = (l) => fs.realpathSync(l.split(' ')[0]);
  assert.ok(lines.every((l) => cwdOf(l) === real), lines.join('\n'));
  assert.ok(lines.some((l) => / pr checks /.test(l)), 'CI 檢查也用事件的 cwd（cd 到不存在的目錄之後不會 ENOENT）');
  assert.ok(lines.some((l) => / pr view /.test(l)));
});

test('[B7] 查詢函式遇到 ENOENT（gh 或目錄不存在）是 ReviewTargetError，不是 GithubUnavailable', () => {
  const env = { ...process.env, PATH: tmp('empty') };
  assert.throws(() => ghFetchPr({ selector: '5', repo: null, cwd: process.cwd(), env }), ReviewTargetError);
  assert.throws(() => ghFetchOwnContent({ base: 'dev', commit: HEAD, cwd: process.cwd(), env }), (e) => !(e instanceof GithubUnavailable));
});

// ---- S2-06：沒有編號時不帶 -R ----

test('[B8] S2-06 的 PR 查詢：沒有編號時不帶 -R；有編號才帶', () => {
  const bin = tmp('fakegh');
  const log = path.join(bin, 'calls.log');
  fs.writeFileSync(path.join(bin, 'gh'), `#!/bin/sh\necho "$@" >> ${log}\ncase "$*" in *"pr view"*) echo '{"number":5,"body":""}';; *) echo '[[]]';; esac\n`, { mode: 0o755 });
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}` };
  spreadFetchPr({ selector: null, repo: undefined, cwd: bin, env });
  spreadFetchPr({ selector: '5', repo: 'a/b', cwd: bin, env });
  const [none, num] = fs.readFileSync(log, 'utf8').trim().split('\n').filter((l) => l.startsWith('pr view'));
  assert.doesNotMatch(none, /-R/);
  assert.match(num, /pr view 5 -R a\/b/);
});

// ---- 留言與比對的補強 ----

test('[B9] 留言用 \\r?\\n 切行：CRLF 的留言照樣認得', () => {
  assert.deepEqual(parseMasterReview(mb(HEAD).replace(/\n/g, '\r\n')), { commit: HEAD.slice(0, 12), pass: true });
  assert.equal(parseMasterReview(mb(HEAD, '還不能合併').replace(/\n/g, '\r\n')).pass, false);
  assert.deepEqual(parseCiReview(ciBody(HEAD).replace(/\n/g, '\r\n')), { commit: HEAD.slice(0, 12) });
});

const run = (cmd, comments, fetchOwn = () => same, head = HEAD) => createReviewCheck({ fetchPr: () => pr({ comments, headSha: head }), fetchOwnContent: fetchOwn }).evaluate(bash(cmd));

test('[C5] 被否定的內容不能靠再併一次 dev 放行：CI 審過 A，併入 dev 成 B，主控否定 B，再併入 dev 成 C，C 必須擋下', async () => {
  const comments = [ci(ciBody(HEAD)), master(mb(B, '還不能合併，必改 1 項'))];
  const v = await run('gh pr merge 5 --merge', comments, () => same, C);
  assert.deepEqual([v.violation, v.reason], [true, 'review-revoked']);
});

test('[C6] 否定之後有較晚的通過，舊的通過才算；通過比否定早，不算', async () => {
  const later = [ci(ciBody(HEAD)), master(mb(B, '還不能合併')), master(mb(B))];
  assert.equal((await run('gh pr merge 5', later, () => same, C)).violation, false, '否定之後，同一內容又有主控的通過');
  const earlier = [master(mb(HEAD)), master(mb(B, '還不能合併'))];
  assert.equal((await run('gh pr merge 5', earlier, () => same, C)).reason, 'review-revoked');
  const afterFix = [ci(ciBody(HEAD)), master(mb(B, '還不能合併')), ci(ciBody(C))];
  assert.equal((await run('gh pr merge 5', afterFix, () => same, C)).violation, false, 'C 自己有較晚的 CI 審查');
});

test('[C7] 兩邊都沒有任何檔：比不出來，原因是 review-stale-uncomparable', async () => {
  const empty = { ok: true, files: [] };
  const v = await run('gh pr merge 5', [ci(ciBody(B))], () => empty);
  assert.deepEqual([v.violation, v.reason], [true, 'review-stale-uncomparable']);
  const half = await run('gh pr merge 5', [ci(ciBody(B))], ({ commit }) => (commit === HEAD ? same : empty));
  assert.equal(half.reason, 'review-stale-uncomparable', '審過的 commit 沒有檔，也比不出來');
  const nowEmpty = await run('gh pr merge 5', [ci(ciBody(B))], ({ commit }) => (commit === HEAD ? empty : same));
  assert.equal(nowEmpty.reason, 'review-stale-uncomparable', '目前的 head 沒有檔，也比不出來');
});

test('[C8] 改名來源不同：不相同，擋下', async () => {
  const renamed = (from) => ({ ok: true, files: [file('new.ts', '@@ -1 +1 @@\n+x', { status: 'renamed', previous_filename: from })] });
  const v = await run('gh pr merge 5', [ci(ciBody(B))], ({ commit }) => (commit === HEAD ? renamed('old-a.ts') : renamed('old-b.ts')));
  assert.deepEqual([v.violation, v.reason], [true, 'review-stale']);
  const ok = await run('gh pr merge 5', [ci(ciBody(B))], () => renamed('old-a.ts'));
  assert.equal(ok.violation, false);
});

// ---- 查詢結果：連線類的失敗放行，其餘擋下 ----

function fakeEnv(script) {
  const dir = tmp('fakegh');
  fs.writeFileSync(path.join(dir, 'gh'), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  return { ...process.env, PATH: `${dir}:${process.env.PATH}`, SKILL_FLOW_MERGE_TIMEOUT_MS: '2000' };
}

test('[D1] dial tcp 與 API rate limit 是連線類的失敗：GithubUnavailable（放行並記 github-unavailable）', () => {
  for (const msg of ['Post "https://api.github.com/graphql": dial tcp: lookup api.github.com: no such host', 'HTTP 403: API rate limit exceeded for user ID 1', 'HTTP 502: Bad Gateway']) {
    const env = fakeEnv(`echo '${msg}' >&2; exit 1`);
    assert.throws(() => ghFetchPr({ selector: '5', repo: null, cwd: process.cwd(), env }), GithubUnavailable, msg);
    assert.throws(() => ghFetchOwnContent({ base: 'dev', commit: HEAD, cwd: process.cwd(), env }), GithubUnavailable, msg);
  }
});

test('[D2] 認證失敗與認不得的失敗不是連線失敗：擋下', () => {
  for (const msg of ['HTTP 401: Bad credentials', 'gh: To use GitHub CLI, run: gh auth login']) {
    const env = fakeEnv(`echo '${msg}' >&2; exit 1`);
    assert.throws(() => ghFetchPr({ selector: '5', repo: null, cwd: process.cwd(), env }), ReviewTargetError, msg);
  }
});
