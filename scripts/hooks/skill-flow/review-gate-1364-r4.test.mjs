// #1364 第 4 輪的測試：偵測的兩個漏洞（開頭的環境變數指定、註解裡沒配對的引號）與一起修的項目。
// 測試名稱開頭的 [Fn] 對應 PR 本文 Evidence 的第 4 輪表。
// 語料比對：用程式產生數百個前綴、註解、引號、串接、換行的組合，比對基準版（第 2 輪起點 298fb1113）的正規式與現在的偵測。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkMergeForm, legacyMergeDetected } from './merge-form.mjs';
import { createReviewCheck } from './review-checks.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const form = (c) => checkMergeForm(c);
const COPY = /gh pr merge <編號> --auto --merge --subject/;

test('[F1] 開頭的環境變數指定，值含變數或命令替換時，合併照樣看得到', () => {
  for (const c of [
    'PATH=/opt/homebrew/bin:$PATH gh pr merge 5 --auto --merge',
    'GH_TOKEN="$(gh auth token)" gh pr merge 5 --merge',
    'A=$X B=1 gh pr merge 5 --merge',
    'A=`echo 1` gh pr merge 5',
    'cd /x && PATH=$HOME/bin:$PATH gh pr merge 5 --merge 2>&1 | tail -2',
    'export X=1; Y=$X gh pr merge 5',
  ]) {
    const r = form(c);
    assert.equal(r.kind, 'merge', c);
    assert.equal(r.selector, '5', c);
  }
  assert.equal(form('PATH=$PATH gh pr merge $N').reason, 'merge-form-selector', '編號不清楚時照樣擋下');
  assert.equal(form('GH_TOKEN="$(gh auth token)" gh pr merge --merge').reason, 'merge-form-selector');
  assert.equal(form('PATH=$PATH gh pr merge 5 --disable-auto').kind, 'none');
  assert.equal(form('X=$(gh pr merge 5) echo hi').reason, 'merge-form-compound', '賦值的值裡的命令替換有合併');
});

test('[F2] 註解裡有沒配對的引號：後面的合併不被吃掉', () => {
  for (const c of [
    "# Don't wait for CI\ngh pr merge 5 --auto --merge",
    "# it's\n# can't\ngh pr merge 5 --merge",
    "echo hi # don't\ngh pr merge 5 --merge",
    'echo hi # say "hello\ngh pr merge 5 --merge',
    "git push # it's pushed\ngh pr merge 5 --merge",
    "  # indented don't\ngh pr merge 5",
    "cd /x && # don't\ngh pr merge 5",
  ]) {
    const r = form(c);
    assert.equal(r.kind, 'merge', c);
    assert.equal(r.selector, '5');
  }
});

test('[F3] 註解的判斷：只有引號外、位於字首的 # 才是註解', () => {
  assert.equal(form('echo $#; gh pr merge 5').kind, 'merge');
  assert.equal(form('x=a#b gh pr merge 5').kind, 'merge', '字中間的 # 不是註解');
  assert.equal(form('gh pr merge 5 --subject "合併 #1364：x（PR 5）"').selector, '5', '引號裡的 # 不是註解');
  assert.equal(form("gh pr merge 5 --subject '#1 x'").selector, '5');
  assert.equal(form('gh pr merge 5 --subject \\#x').selector, '5', '反斜線跳脫的 # 不是註解');
  assert.equal(form('# gh pr merge 6\ngh pr merge 5').selector, '5', '註解裡提到的合併不算');
  assert.equal(form('# gh pr merge 6').kind, 'none');
  assert.equal(form("cat <<EOF\nit's #1 gh pr merge 6\nEOF\ngh pr merge 5").selector, '5', 'heredoc 內文的引號與 # 不影響');
});

test('[F4] 行尾註解：准許', () => {
  for (const c of ['gh pr merge 5 --merge # 備註', "gh pr merge 5 --merge # don't", 'gh pr merge 5 --auto --merge --subject "x" # 備註 1364', 'gh pr merge 5 #1364 修正', 'gh pr merge 5 --merge #']) {
    const r = form(c);
    assert.equal(r.kind, 'merge', c);
    assert.equal(r.selector, '5', c);
  }
});

test('[F5] 切完之後仍有沒配對的引號：看不懂，改用基準版的正規式，命中就擋下並要求照准許的寫法重寫', () => {
  for (const c of ['echo "unterminated\ngh pr merge 5 --auto --merge', "echo 'unterminated\ngh pr merge 5", 'x="a\nFOO=1 gh pr merge 5']) {
    const r = form(c);
    assert.equal(r.kind, 'violation', c);
    assert.equal(r.reason, 'merge-form-unparsable', c);
    assert.match(r.message, COPY);
    assert.match(r.message, /引號/);
  }
  assert.equal(form('git commit -m "oops don\'t gh pr merge 5').kind, 'none', '正規式也沒命中：不是合併，不擋');
  assert.equal(form('echo "unterminated\necho hi').kind, 'none');
});

test('[F6] 包裝類看被包住的指令實際執行什麼：只是文字提到的不擋', () => {
  for (const c of [
    'xargs grep -n "gh pr merge"',
    "bash -c 'grep \"gh pr merge\" docs'",
    'sh -c "echo gh pr merge 5"',
    'eval "echo gh pr merge 5"',
    'find . -name x -exec grep "gh pr merge" {} \\;',
    'timeout 30 grep "gh pr merge" notes',
    'env FOO=1 grep -r "gh pr merge" docs',
    'echo 5 | xargs echo gh pr merge',
    'bash script.sh "gh pr merge 5"',
    "sudo sh -c 'echo done'",
  ]) assert.equal(form(c).kind, 'none', c);
  for (const c of [
    'echo 5 | xargs -I{} gh pr merge {} --merge',
    'bash -c "gh pr merge 5"',
    "sh -c 'cd x && gh pr merge 5'",
    'eval gh pr merge 5',
    'eval "gh pr merge 5"',
    'xargs -I{} sh -c "gh pr merge {}"',
    'env GH_TOKEN=x gh pr merge 5',
    'find . -exec gh pr merge 5 \\;',
    'timeout 30 gh pr merge 5',
    'sudo bash -c "gh pr merge 5"',
  ]) assert.equal(form(c).reason, 'merge-form-wrapped', c);
});

test('[F7] gh pr -R o/r merge 5：支援，repo 取自 -R；-R 不是字面 repo 擋下', () => {
  const r = form('gh pr -R a/b merge 5 --merge');
  assert.deepEqual([r.kind, r.selector, r.repo], ['merge', '5', 'a/b']);
  assert.equal(form('gh pr --repo=a/b merge 5').repo, 'a/b');
  assert.equal(form('gh pr --repo a/b merge 5').repo, 'a/b');
  assert.equal(form('gh pr -R $R merge 5').reason, 'merge-form-repo');
  assert.equal(form('gh pr -R a/b merge --merge').reason, 'merge-form-selector');
  assert.equal(form('gh pr -R a/b merge 5 --disable-auto').kind, 'none');
  assert.equal(form('gh pr -R a/b view 5').kind, 'none');
});

test('[F8] review-target-unknown 的訊息：目前的目錄不在這個 repo 時寫 -R champagne5722/rent-poc', async () => {
  const { ReviewTargetError } = await import('./review-checks.mjs');
  const check = createReviewCheck({
    fetchPr: () => {
      throw new ReviewTargetError('no pull requests found');
    },
    fetchOwnContent: () => ({ ok: true, files: [] }),
  });
  const v = await check.evaluate({ tool_name: 'Bash', tool_input: { command: 'gh pr merge 5 --merge' } });
  assert.equal(v.reason, 'review-target-unknown');
  assert.match(v.message, /目前的目錄不在這個 repo[^\n]*-R champagne5722\/rent-poc/);
});

test('[F9] CI 審查留言原地更新、順序停在最早位置：訊息說出這個事實，文件寫進限制', async () => {
  const HEAD = 'a'.repeat(40);
  const OLD = 'b'.repeat(40);
  const ci = { author: { login: 'github-actions' }, authorAssociation: 'NONE', body: `<!-- pr-review-bot:mil-215 -->\n沒有退回項\n\n審查的 commit：\`${OLD.slice(0, 12)}\`。` };
  const neg = { author: { login: 'champagne5722' }, authorAssociation: 'OWNER', body: `【審查】x\n審查的 commit：${OLD.slice(0, 12)}\n結論：還不能合併\n` };
  const check = createReviewCheck({ fetchPr: () => ({ number: 5, state: 'OPEN', base: 'dev', compareBase: 'dev', headSha: HEAD, labels: [], comments: [ci, neg] }), fetchOwnContent: () => ({ ok: true, files: [{ filename: 'a', status: 'modified', patch: '@@ -1 +1 @@\n+x', sha: 's' }] }) });
  const v = await check.evaluate({ tool_name: 'Bash', tool_input: { command: 'gh pr merge 5 --merge' } });
  assert.equal(v.reason, 'review-revoked');
  assert.match(v.message, /原地更新/);
  assert.match(v.message, /【審查】/);
  const doc = fs.readFileSync(path.join(here, '../../../docs/agents/pr-review.md'), 'utf8');
  assert.match(doc, /原地更新[^\n]*(順序|最早)/);
});

test('[F10] README 的 S2-06 列：合併 API 在 S2-10 的寫法檢查就擋下', () => {
  const row = fs.readFileSync(path.join(here, 'README.md'), 'utf8').split('\n').find((l) => l.startsWith('| S2-06（#682'));
  assert.match(row, /合併 API[^|]*S2-10[^|]*寫法檢查/);
});

test('[F11] 文件的限制：gh pr -R o/r merge 5 已支援；heredoc 餵給 bash、GraphQL 偵測不到', () => {
  const doc = fs.readFileSync(path.join(here, '../../../docs/agents/pr-review.md'), 'utf8');
  assert.match(doc, /gh pr -R o\/r merge/);
  assert.match(doc, /heredoc[^\n]*bash[^\n]*(偵測不到|看不到)/);
  assert.match(doc, /GraphQL[^\n]*(偵測不到|看不到)/);
});

// ---- 語料比對：基準版的正規式與現在的偵測 ----

const PREFIXES = [
  '',
  'cd /x && ',
  'FOO=1 ',
  'PATH=/opt/homebrew/bin:$PATH ',
  'GH_TOKEN="$(gh auth token)" ',
  'A=$(echo 1) B=2 ',
  'echo hi; ',
  'git push\n',
  "# it's a comment\n",
  "# don't wait for CI\n",
  '# say "hello\n',
  'true && ',
  'ls | tail -1; ',
  'N=5; ',
];
const SUFFIXES = ['', ' # note', " # don't", ' # 備註 "', ' 2>&1 | tail -2', '; echo done', '\necho after', ' && echo ok'];
const MERGES = [
  'gh pr merge 5 --auto --merge',
  'gh pr merge 5 --merge --subject "合併 #1：x（PR 5）"',
  'gh pr merge https://github.com/a/b/pull/5 --merge',
  'gh pr -R a/b merge 5',
  'gh pr merge 5 -R a/b --squash',
  'gh pr merge --subject="x 1364" 5',
];
const TEXTS = [
  'echo "gh pr merge 5"',
  "echo 'gh pr merge 5'",
  'grep -rn "gh pr merge" docs',
  'git commit -m "a\ngh pr merge 5\nb"',
  'cat <<EOF\ngh pr merge 5\nEOF',
  'xargs grep -n "gh pr merge"',
  "bash -c 'grep \"gh pr merge\" docs'",
  'gh pr view 5',
  'gh pr merge 5 --disable-auto',
  '# gh pr merge 5',
  'gh issue comment 5 --body "gh pr merge 5 的規則"',
  'find . -exec grep "gh pr merge" {} \\;',
];
const BLOCKED = ['gh pr merge $N', 'gh pr merge --merge', 'gh pr merge feature-x', 'gh pr merge 5 && gh pr merge 6', 'for n in 5 6; do gh pr merge 5; done', 'echo 5 | xargs gh pr merge', 'bash -c "gh pr merge 5"', 'gh api repos/o/r/pulls/5/merge -X PUT'];

function corpus() {
  const cases = [];
  for (const p of PREFIXES) for (const m of MERGES) for (const s of SUFFIXES) cases.push({ cmd: `${p}${m}${s}`, real: true, allowed: true });
  for (const p of PREFIXES) for (const b of BLOCKED) for (const s of ['', ' # note']) cases.push({ cmd: `${p}${b}${s}`, real: true, allowed: false });
  for (const p of PREFIXES) for (const t of TEXTS) for (const s of SUFFIXES) cases.push({ cmd: `${p}${t}${s}`, real: false });
  return cases;
}

test('[G1] 語料比對：基準版偵測得到、現在漏掉的是 0；不是合併卻擋下的是 0', () => {
  const cases = corpus();
  assert.ok(cases.length >= 600, `語料有 ${cases.length} 個`);
  const missed = []; // 基準版正規式偵測得到、真的是合併，現在偵測不到
  const wronglyBlocked = []; // 不是合併，現在卻擋下或當成合併
  const notAllowed = []; // 准許的寫法卻沒有被准許
  const notBlocked = []; // 不准許的寫法卻沒有擋下
  let legacyHit = 0;
  let legacyFalsePositive = 0;
  for (const c of cases) {
    const now = form(c.cmd);
    const legacy = legacyMergeDetected(c.cmd);
    if (c.real) {
      if (legacy) legacyHit += 1;
      if (legacy && now.kind === 'none') missed.push(c.cmd);
      if (c.allowed && now.kind !== 'merge') notAllowed.push(c.cmd);
      if (!c.allowed && now.kind !== 'violation') notBlocked.push(c.cmd);
    } else {
      if (legacy) legacyFalsePositive += 1;
      if (now.kind !== 'none') wronglyBlocked.push(c.cmd);
    }
  }
  process.stderr.write(`# 語料 ${cases.length} 個（真的合併 ${cases.filter((c) => c.real).length}、只是文字 ${cases.filter((c) => !c.real).length}）：基準版偵測得到 ${legacyHit}、現在漏掉 ${missed.length}；基準版把只是文字的 ${legacyFalsePositive} 個當成合併；現在不是合併卻擋下 ${wronglyBlocked.length}\n`);
  assert.deepEqual(missed, [], '基準版偵測得到、現在漏掉');
  assert.deepEqual(wronglyBlocked, [], '不是合併卻擋下');
  assert.deepEqual(notAllowed, [], '准許的寫法沒有被准許');
  assert.deepEqual(notBlocked, [], '不准許的寫法沒有擋下');
});

test('[G2] 語料裡每一個真的合併，現在都偵測得到（不只基準版偵測得到的）', () => {
  const cases = corpus().filter((c) => c.real);
  const none = cases.filter((c) => form(c.cmd).kind === 'none').map((c) => c.cmd);
  assert.deepEqual(none, []);
});
