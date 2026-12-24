// #1304：語料產生器。前綴、結尾、真的 commit 的寫法、只是文字的寫法，組出數千個指令。commit-corpus-1304.test.mjs 與
// 現在只有 commit-corpus-1304.test.mjs 用（第 4 輪刪掉了共用函式的一次性比對測試）。每個指令標明是不是真的 commit（truth）與是不是包裝類（wrapped）。
// 真的 commit。multi：結尾是 heredoc 的結束行，後面只能接換行。wrapped：現在得當成包裝類擋下。
export const COMMITS = [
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
  { t: 'bash -c "cd $W && git -C $W commit -q -m x"', wrapped: true },
  { t: "bash << 'EOF'\ngit commit -q -m x\nEOF", wrapped: true, multi: true },
  { t: "bash <<'EOF' > {W}/out.log 2>&1\ngit -C {W} commit -q -m x\nEOF", wrapped: true, multi: true },
  { t: "cat <<'EOF' | sh\ngit -C {W} commit -q -m x\nEOF", wrapped: true, multi: true },
  { t: 'bash <<< "git commit -q -m x"', wrapped: true },
  { t: 'echo "git -C {W} commit -q -m x" | bash', wrapped: true },
  { t: 'timeout 5 git commit -q -m x', wrapped: true },
  { t: 'cd {W} && ls & git commit -q -m x' },
  { t: '(cd {W}); git commit -q -m x' },
  { t: 'ls | (cd {W} && cat); git commit -q -m x' },
  { t: 'D={W}; cd ${D} && git commit -q -m x' },
  { t: 'W2={W}; git -C ${W2} commit -q -m x' },
  { t: 'for i in 1; do git -C {W} commit -q -m x; done' },
  { t: 'cd $(git rev-parse --show-toplevel) && git commit -q -m x' },
  { t: 'cd {W}/$(basename x) && git commit -q -m x' },
  { t: 'git -C $(git rev-parse --show-toplevel) commit -q -m x' },
  { t: 'git -c user.name=$(whoami) commit -q -m x' },
  { t: 'git commit -q -m $(date +%s)' },
];

// 不是 commit，只是文字、別的 git 指令或寫檔。
export const TEXTS = [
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
  { t: 'bash -c "git log --grep commit"' },
  { t: 'out="$(git log --grep commit)"' },
  { t: "bash <<'EOF'\ngit log --grep commit\nEOF", multi: true },
  { t: 'git status' },
  { t: 'cd {W}' },
  { t: 'echo commit' },
];

// 前綴與對應的結尾。單行的 commit 才能接結尾。
export const PREFIXES = [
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
export const SUFFIXES = ['', ' # note', ' 2>&1', ' | tail -1', '; echo done', ' && echo ok', '\necho next'];

export function* generate(templates, truth, fill) {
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


export const buildCorpus = (W) => {
  const fill = (s) => s.replaceAll('{W}', W);
  return [...generate(COMMITS, true, fill), ...generate(TEXTS, false, fill)];
};
