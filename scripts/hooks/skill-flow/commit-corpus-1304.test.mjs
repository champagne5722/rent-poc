// #1304 第 2 輪：語料比對（做法同 #1364 的 [G1]）。
// 基準版 2fa5277d4 的偵測正規式凍結在這裡，用程式產生數百個指令（前綴、換行、串接、子殼層、引號、heredoc、commit 的寫法，
// 以及只是文字的寫法），每一個都標明是不是真的 commit。兩個數字必須是 0：
//   1. 基準版偵測得到的真 commit，現在漏掉。
//   2. 不是 commit 的指令，現在卻處理（偵測成 commit、包裝類或看不懂）。
// 另外要求現在漏掉的真 commit 本身也是 0（比基準版更嚴）。基準版的誤判與漏判數字另外記下，證明語料有鑑別力。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { parseCommitCommand } from './commit-ops.mjs';

// 凍結：2fa5277d4 的 protected-files.mjs 的 COMMIT_SOURCE。不引用現在的程式，也不為別的目的修改。
const BASELINE = /(^|[;&|(\n]\s*)git\s+commit\b/;

const W = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'corpus-1304-')));
const fill = (s) => s.replaceAll('{W}', W);

// 真的 commit。multi：結尾是 heredoc 的結束行，後面只能接換行。wrapped：現在得當成包裝類擋下。
const COMMITS = [
  { t: 'git commit -q -m x' },
  { t: 'git -C {W} commit -q -m x' },
  { t: 'git -c a=b commit -qm x' },
  { t: '/usr/bin/git commit -q -m x' },
  { t: 'git -C {W} \\\n  commit -q -m x' },
  { t: 'git commit -am x' },
  { t: "git commit -q -m 'it'\\''s'" },
  { t: 'git commit -q -m "$(cat <<\'EOF\'\nmsg don\'t\nEOF\n)"', multi: true },
  { t: 'git commit -q -F - <<\'EOF\'\nmsg\nEOF', multi: true },
  { t: 'out="$(git -C {W} commit -q -m x 2>&1)"', wrapped: true },
  { t: 'bash -c "git -C {W} commit -q -m x"', wrapped: true },
  { t: "bash <<'EOF'\ngit commit -q -m x\nEOF", wrapped: true, multi: true },
  { t: 'eval "git commit -q -m x"', wrapped: true },
];

// 不是 commit，只是文字、別的 git 指令或寫檔。
const TEXTS = [
  { t: 'echo "git commit -q -m x"' },
  { t: "echo 'git -C {W} commit'" },
  { t: 'git log --grep commit' },
  { t: 'git -C {W} log --grep=commit' },
  { t: 'git commit-tree HEAD^{tree}' },
  { t: 'grep -rn "git commit" docs' },
  { t: 'git config alias.ci commit' },
  { t: 'git show HEAD # git commit' },
  { t: "cat <<'EOF' > f.sh\ngit commit -q -m x\nEOF", multi: true },
  { t: 'printf %s "cd {W} && git commit"' },
  { t: 'gh issue comment 1 --body "cd {W} && git commit -m x"' },
  { t: 'git merge --no-commit dev' },
  { t: 'echo "$(echo git commit)"' },
  { t: 'bash -c "git log --grep commit"' },
  { t: 'out="$(git log --grep commit)"' },
  { t: "bash <<'EOF'\ngit log --grep commit\nEOF", multi: true },
  { t: 'git status' },
  { t: 'cd {W}' },
  { t: 'echo commit' },
];

// 前綴與對應的結尾。單行的 commit 才能接結尾。
const PREFIXES = [
  ['', ''],
  ['cd {W} && ', ''],
  ['cd {W}; ', ''],
  ['FOO=1 ', ''],
  ['env X=1 ', ''],
  ['time ', ''],
  ['if true; then ', '; fi'],
  ['(', ')'],
  ['{ ', '; }'],
  ['! ', ''],
  ['cd {W} && \\\n  ', ''],
  ['echo a\n', ''],
  ["# it's c\n", ''],
  ['cd {W} &&\n', ''],
  ['true | ', ''],
  ['false || ', ''],
  ['x=1; ', ''],
  ['(cd /tmp && ls); ', ''],
  ['X=$(cd /tmp && pwd); ', ''],
  ['for d in 1; do ', '; done'],
];
const SUFFIXES = ['', ' # note', ' 2>&1', ' | tail -1', '; echo done', ' && echo ok', '\necho next'];

function* generate(templates, truth) {
  for (const tpl of templates) {
    for (const [open, close] of PREFIXES) {
      for (const suffix of SUFFIXES) {
        if (tpl.multi && (close || (suffix && !suffix.startsWith('\n')))) continue; // 多行的結尾不能接這些
        // 前綴是開括號、大括號、if、for 的，結尾後面接的字尾要放在結尾之後
        yield { command: fill(`${open}${tpl.t}${close}${suffix}`), truth, wrapped: Boolean(tpl.wrapped) };
      }
    }
  }
}

const corpus = [...generate(COMMITS, true), ...generate(TEXTS, false)];
const detectsNow = (command) => {
  const p = parseCommitCommand(command, { cwd: W });
  return p.ops.some((o) => o.kind === 'commit') || p.wrapped || p.unparsable;
};

test('[G1] 語料至少數百個，真 commit 與只是文字的各有一批', () => {
  assert.ok(corpus.length >= 500, `語料有 ${corpus.length} 個`);
  assert.ok(corpus.filter((c) => c.truth).length >= 300);
  assert.ok(corpus.filter((c) => !c.truth).length >= 200);
});

test('[G2] 基準版偵測得到的真 commit，現在漏掉：0；現在漏掉的真 commit：0', () => {
  const lostFromBaseline = corpus.filter((c) => c.truth && BASELINE.test(c.command) && !detectsNow(c.command));
  assert.deepEqual(lostFromBaseline.map((c) => c.command), []);
  const lost = corpus.filter((c) => c.truth && !detectsNow(c.command));
  assert.deepEqual(lost.map((c) => c.command), []);
});

test('[G3] 不是 commit 的指令，現在處理（偵測成 commit、包裝類或看不懂）：0', () => {
  const handled = corpus.filter((c) => !c.truth && detectsNow(c.command));
  assert.deepEqual(handled.map((c) => c.command), []);
});

test('[G4] 語料有鑑別力：基準版漏掉不少真 commit，也誤判不少只是文字的指令', () => {
  const baselineMissed = corpus.filter((c) => c.truth && !BASELINE.test(c.command)).length;
  const baselineFalse = corpus.filter((c) => !c.truth && BASELINE.test(c.command)).length;
  assert.ok(baselineMissed >= 100, `基準版漏掉 ${baselineMissed}`);
  assert.ok(baselineFalse >= 20, `基準版誤判 ${baselineFalse}`);
});
