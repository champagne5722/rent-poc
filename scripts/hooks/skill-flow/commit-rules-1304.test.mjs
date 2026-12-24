// #1304 第 3 輪：commit 的規則表。每一筆指令斷言一種結果：
//   accept  接受：資料夾算得準，trailer 的位置正確。用真實的 bash 執行一個印出目錄的假 git 當成標準答案，算出來的資料夾必須和實際執行的相同。
//   block   擋下：寫明原因（commit 的 problem、wrapped、unrecognized）。
//   ignore  不處理：不是 commit，沒有任何旗標。
// 範圍：只涵蓋表裡與 commit-corpus-1304.test.mjs 語料裡的寫法。規則見 scripts/hooks/skill-flow/README.md 的「commit 前的檢查看實際提交的資料夾」。
// 測試名稱開頭的 [Rn] 對應 PR 本文的判斷表。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { parseCommitCommand, spliceTrailers } from './commit-ops.mjs';

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rules-1304-')));
const dir = (name) => {
  const d = path.join(root, name);
  fs.mkdirSync(d, { recursive: true });
  return d;
};
const E = dir('event');
const W = dir('wt');
const D = dir('dd');
const O = dir('other');
dir('event/sub');

// 假 git：處理 -C、-c 與其他全域旗標；遇到 commit 印出「COMMIT<tab>目錄<tab>其餘參數」。其他子指令什麼都不做。
const bin = dir('bin');
fs.writeFileSync(
  path.join(bin, 'git'),
  [
    '#!/bin/sh',
    'while [ $# -gt 0 ]; do',
    '  case "$1" in',
    '    -C) cd "$2" || exit 1; shift 2;;',
    '    -c) shift 2;;',
    '    -*) shift;;',
    '    *) break;;',
    '  esac',
    'done',
    'if [ "$1" = commit ]; then shift; printf "COMMIT\\t%s\\t%s\\n" "$(pwd -P)" "$(printf %s "$*" | tr "\\n" " ")" >> "$FAKE_GIT_LOG"; fi',
    'exit 0',
  ].join('\n'),
  { mode: 0o755 },
);

/** 在事件的目錄用真實的 bash 執行，回傳每個 commit 實際執行的資料夾與參數。 */
function run(command) {
  const log = path.join(root, `log-${Math.random().toString(36).slice(2)}`);
  fs.writeFileSync(log, '');
  try {
    execFileSync('bash', ['-c', command], { cwd: E, env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, FAKE_GIT_LOG: log, W, D, O }, stdio: ['ignore', 'ignore', 'ignore'] });
  } catch {
    // 指令本身失敗（例如 exit 1）不影響已經印出的紀錄
  }
  return fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => {
    const [, d, args] = l.split('\t');
    return { dir: d, args };
  });
}
const PATHS = { E, W, D, O };
// {E}、{W}、{D}、{O} 換成真實的路徑；`${W}` 是 shell 的變數寫法，不換
const fill = (s) => s.replace(/(?<!\$)\{([EWDO])\}/g, (_, k) => PATHS[k]);

// ---------- 接受 ----------
const ACCEPT = [
  ['單純 commit，用事件的目錄', 'git commit -q -m x'],
  ['-C 完整路徑', 'git -C {W} commit -q -m x'],
  ['最外層 cd 加 &&', 'cd {W} && git commit -q -m x'],
  ['最外層 cd 加 ;', 'cd {W}; git commit -q -m x'],
  ['最外層 cd 加換行', 'cd {W}\ngit commit -q -m x'],
  ['連續兩個 cd，取最後一個', 'cd {W} && cd {D} && git commit -q -m x'],
  ['cd 之後用 -C，-C 優先', 'cd {W} && git -C {O} commit -q -m x'],
  ['cd 目標是相對的字面路徑', 'cd sub && git commit -q -m x'],
  ['變數 $W 指定過字面值', 'W={W}; git -C $W commit -q -m x'],
  ['變數 ${W}', 'W={W}; git -C ${W} commit -q -m x'],
  ['變數加引號', 'W={W}; git -C "$W" commit -q -m x'],
  ['cd ${D}', 'D={D}; cd ${D} && git commit -q -m x'],
  ['cd $D', 'D={D}; cd $D; git commit -q -m x'],
  ['export 指定變數', 'export W={W}; git -C ${W} commit -q -m x'],
  ['commit 後面接輸出管線', 'git -C {W} commit -q -m x | tail -1'],
  ['commit 後面接 2>&1 與管線', 'git -C {W} commit -q -m x 2>&1 | tail -1'],
  ['管線前面餵內文給 -F -', 'echo msg | git -C {W} commit -q -F -'],
  ['cd 後接 2>&1', 'cd {W} 2>&1; git commit -q -m x'],
  ['commit 之後才被命令替換切斷：資料夾算得準', 'git commit -q -m $(date +%s)'],
  ['-C 完整路徑，commit 之後的命令替換', 'git -C {W} commit -q -m x --author=$(echo a)'],
  ['commit 訊息的 heredoc 裡有獨立一行的 cd、pushd、popd', "git -C {W} commit -q -m \"$(cat <<'EOF'\ncd {O}\npushd {D}\npopd\nmsg\nEOF\n)\""],
  ['cd 之後 commit，訊息的 heredoc 裡有 cd', "cd {W} && git commit -q -m \"$(cat <<'EOF'\ncd {O}\nEOF\n)\""],
  ['-F - 的 heredoc 裡有 cd', "git -C {W} commit -q -F - <<'EOF'\ncd {O}\npushd {D}\nEOF"],
  ['cd 接在別的指令後面，commit 在同一串 &&', 'echo a && cd {W} && git commit -q -m x'],
  ['-C 相對路徑，相對於事件的目錄', 'git -C sub commit -q -m x'],
  ['-C 相對路徑，相對於前面最外層的 cd', 'cd {W} && git -C ../dd commit -q -m x'],
  ['變數指定相對的字面值', 'S=sub; git -C $S commit -q -m x'],
  ['反斜線換行加縮排：cd 後', 'cd {W} && \\\n  git commit -q -m x'],
  ['反斜線換行加縮排：環境變數後', 'FOO=1 \\\n  git commit -q -m x'],
  ['反斜線換行加縮排：-C 後', 'git -C {W} \\\n  commit -q -m x'],
  ['兩個 commit 各用 -C', 'git -C {W} commit -q -m a; git -C {D} commit -q -m b'],
  ['多行訊息', "cd {W} && git commit -q -m \"$(cat <<'EOF'\nmsg\nEOF\n)\""],
  ['行尾註解', 'cd {W}; git commit -q -m x # note'],
  ['env 前綴', 'env X=1 git -C {W} commit -q -m x'],
  ['全域旗標', 'git -c a=b --no-pager -C {W} commit -q -m x'],
  ['兩個 -C，後面的相對於前面的', 'git -C {E} -C sub commit -q -m x'],
  ['cd 在前、無關的指令在後再 commit', 'cd {W}\nls\ngit commit -q -m x'],
  ['事件的目錄就是 commit 的資料夾，前面有無關的括號', '(ls); git commit -q -m x'],
  ['前面有無關的命令替換', 'X=$(date); git commit -q -m x'],
];
for (const [label, template] of ACCEPT) {
  test(`[R1] 接受：${label}`, () => {
    const command = fill(template);
    const parsed = parseCommitCommand(command, { cwd: E });
    const commits = parsed.ops.filter((o) => o.kind === 'commit');
    assert.ok(commits.length > 0, '認得 commit');
    assert.deepEqual(commits.map((o) => o.problem), commits.map(() => null));
    assert.equal(parsed.wrapped, false);
    assert.equal(parsed.unrecognized, false);
    // 標準答案：真實的 bash 實際執行的資料夾
    const actual = run(command);
    assert.deepEqual(commits.map((o) => fs.realpathSync(o.dir)), actual.map((a) => a.dir), '算出來的資料夾和實際執行的相同');
    // trailer 的位置：插入之後，每個 commit 的第一個參數都是 --trailer
    const spliced = spliceTrailers(parsed.source, commits.map((o) => ({ insertAt: o.insertAt, trailers: ['T: 1'] })));
    const after = run(spliced);
    assert.equal(after.length, actual.length);
    for (const a of after) assert.match(a.args, /^--trailer T: 1 /);
    assert.deepEqual(after.map((a) => a.dir), actual.map((a) => a.dir), '改寫後執行的資料夾不變');
  });
}

// ---------- 擋下 ----------
// 每一筆：[說明, 指令, 原因]。原因是 commit 的 problem（nested、cd、dash-c、option、missing），或 wrapped、unrecognized。
const BLOCK = [
  // commit 在不接受的地方
  ['括號裡的 cd 加 commit', '(cd {W} && git commit -q -m x)', 'nested'],
  ['迴圈裡的 commit', 'for i in 1; do git -C {W} commit -q -m x; done', 'nested'],
  ['while 裡的 commit', 'while false; do git -C {W} commit -q -m x; done', 'nested'],
  ['條件裡的 commit', 'if true; then git -C {W} commit -q -m x; fi', 'nested'],
  ['條件的判斷式', 'if git -C {W} commit -q -m x; then ls; fi', 'nested'],
  ['函式裡的 commit', 'f() { git -C {W} commit -q -m x; }; f', 'nested'],
  ['大括號群組', '{ git -C {W} commit -q -m x; }', 'nested'],
  ['背景執行的 commit', 'git -C {W} commit -q -m x &', 'nested'],
  ['整串 && 在背景', 'cd {W} && git -C {W} commit -q -m x &', 'nested'],
  ['不加引號的命令替換裡', 'echo $(git -C {W} commit -q -m x)', 'nested'],
  ['case 裡', 'case x in x) git -C {W} commit -q -m a;; esac', 'nested'],
  // 前面有算不準的 cd，commit 沒有用 -C
  ['括號裡的 cd，後面 commit', '(cd {O} && ls); git commit -q -m x', 'cd'],
  ['命令替換裡的 cd', 'X=$(cd {O} && pwd); git commit -q -m x', 'cd'],
  ['管線裡的 cd', 'cd {O} | cat; git commit -q -m x', 'cd'],
  ['背景的 cd', 'cd {O} & git commit -q -m x', 'cd'],
  ['cd 別處 && 指令 & 再 commit', 'cd {O} && ls & git commit -q -m x', 'cd'],
  ['兩個相鄰的括號', '(cd {O}); (cd {D}); git commit -q -m x', 'cd'],
  ['管線後接括號', 'ls | (cd {O} && cat); git commit -q -m x', 'cd'],
  ['管線的後半', 'echo a | cd {O}; git commit -q -m x', 'cd'],
  ['cd 用 || 串接', 'cd {O} || exit 1; git commit -q -m x', 'cd'],
  ['cd 接在 || 後面', 'false || cd {O}; git commit -q -m x', 'cd'],
  ['cd 接在別的指令後面，這串結束之後才 commit（cd 可能沒執行）', 'echo a && cd {O}; git commit -q -m x', 'cd'],
  ['-C 相對路徑，前面有算不準的 cd', '(cd {O}); git -C sub commit -q -m x', 'dash-c'],
  ['條件裡的 cd', 'if true; then cd {O}; fi; git commit -q -m x', 'cd'],
  ['迴圈裡的 cd', 'for d in {O}; do cd $d; done; git commit -q -m x', 'cd'],
  ['大括號群組裡的 cd', '{ cd {O}; }; git commit -q -m x', 'cd'],
  ['cd -', 'cd {O}; cd -; git commit -q -m x', 'cd'],
  ['cd 的目標是未指定的變數', 'cd $X && git commit -q -m x', 'cd'],
  ['cd 的目標是命令替換', 'cd "$(pwd)" && git commit -q -m x', 'cd'],
  ['cd 的目標是反引號', 'cd `pwd` && git commit -q -m x', 'cd'],
  ['cd 的目標含萬用字元', 'cd {E}/s* && git commit -q -m x', 'cd'],
  ['cd 的目標含問號', 'cd {E}/su? && git commit -q -m x', 'cd'],
  ['cd 的目標含中括號', 'cd {E}/su[a-z] && git commit -q -m x', 'cd'],
  ['cd 的目標含大括號展開', 'cd {E}/{sub,x} && git commit -q -m x', 'cd'],
  ['cd ~名稱', 'cd ~nobody && git commit -q -m x', 'cd'],
  ['cd 的目標是沒加引號的命令替換（陳述被切斷）', 'cd $(git rev-parse --show-toplevel) && git commit -q -m x', 'cd'],
  ['cd 的目標是路徑接命令替換', 'cd {E}/$(basename sub) && git commit -q -m x', 'cd'],
  ['pushd 的目標是命令替換', 'pushd $(pwd) >/dev/null; git commit -q -m x', 'cd'],
  ['pushd', 'pushd {O} >/dev/null; git commit -q -m x', 'cd'],
  ['popd', 'popd; git commit -q -m x', 'cd'],
  ['eval 裡的 cd', 'eval "cd {O}"; git commit -q -m x', 'cd'],
  ['反引號裡的 cd', '`cd {O}`; git commit -q -m x', 'cd'],
  ['雙引號命令替換裡的 cd', 'echo "$(cd {O} && pwd)"; git commit -q -m x', 'cd'],
  ['多個運算元的 cd', 'cd {O} {D}; git commit -q -m x', 'cd'],
  // -C 的路徑
  ['-C 沒指定過的變數', 'git -C $UNSET commit -q -m x', 'dash-c'],
  ['-C 命令替換', 'git -C "$(pwd)" commit -q -m x', 'dash-c'],
  ['-C 萬用字元', 'git -C {E}/s* commit -q -m x', 'dash-c'],
  ['-C 大括號展開', 'git -C {E}/{sub,x} commit -q -m x', 'dash-c'],
  ['-C ~名稱', 'git -C ~nobody commit -q -m x', 'dash-c'],
  ['-C 的變數在括號裡指定', '(W={W}); git -C $W commit -q -m x', 'dash-c'],
  ['-C 的變數在條件裡指定', 'if true; then W={W}; fi; git -C $W commit -q -m x', 'dash-c'],
  ['-C 的變數被命令替換覆寫', 'W={W}; W=$(pwd); git -C $W commit -q -m x', 'dash-c'],
  // 資料夾不存在
  ['-C 不存在', 'git -C {E}/nope commit -q -m x', 'missing'],
  ['cd 不存在', 'cd {E}/nope && git commit -q -m x', 'missing'],
  ['cd 到檔案', 'touch {E}/afile; cd {E}/afile && git commit -q -m x', 'missing'],
  ['引號裡的萬用字元是字面名稱，但資料夾不存在', 'git -C "{E}/s*" commit -q -m x', 'missing'],
  // git 陳述被沒加引號的命令替換切斷，還沒讀到子指令，後面接 commit
  ['-C 的路徑是沒加引號的命令替換', 'git -C $(git rev-parse --show-toplevel) commit -q -m x', 'unrecognized'],
  ['-c 的值是沒加引號的命令替換', 'git -c user.name=$(whoami) commit -q -m x', 'unrecognized'],
  ['-C 的路徑是路徑接命令替換', 'git -C {E}/$(basename sub) commit -q -m x', 'unrecognized'],
  // 選項
  ['--git-dir 與 --work-tree', 'git --git-dir={W}/.git --work-tree={W} commit -q -m x', 'option'],
  ['GIT_DIR', 'GIT_DIR={W}/.git git commit -q -m x', 'option'],
  ['GIT_WORK_TREE', 'GIT_WORK_TREE={W} git commit -q -m x', 'option'],
  // 包裝類
  ['bash -c 帶變數', 'bash -c "cd $W && git commit -q -m x"', 'wrapped'],
  ['bash -c 的 -C 帶變數', "bash -c 'git -C \"$W\" commit -q -m x'", 'wrapped'],
  ['sh -c', 'sh -c "git commit -q -m x"', 'wrapped'],
  ['sh -lc', 'sh -lc "git -C {W} commit -q -m x"', 'wrapped'],
  ['eval', 'eval "git -C {W} commit -q -m x"', 'wrapped'],
  ['xargs', 'echo x | xargs -I{} git -C {W} commit -q -m {}', 'wrapped'],
  ['timeout', 'timeout 5 git commit -q -m x', 'wrapped'],
  ['timeout 加 bash -c', 'timeout 9 bash -c "git commit -q -m x"', 'wrapped'],
  ['env 加 bash -c', 'env X=1 bash -c "git commit -q -m x"', 'wrapped'],
  ['sudo 加 bash -c', "sudo bash -c 'git commit -q -m x'", 'wrapped'],
  ['<< 後面有空格', "bash << 'EOF'\ngit commit -q -m x\nEOF", 'wrapped'],
  ['heredoc', "bash <<'EOF'\ngit -C {W} commit -q -m x\nEOF", 'wrapped'],
  ['heredoc 輸出導到檔案', "bash <<'EOF' > {E}/out.log\ngit commit -q -m x\nEOF", 'wrapped'],
  ['heredoc 輸出導到檔案加 2>&1', "bash <<'EOF' > {E}/out.log 2>&1\ngit commit -q -m x\nEOF", 'wrapped'],
  ['sh 的 heredoc', 'sh <<EOF\ngit commit -q -m x\nEOF', 'wrapped'],
  ['管線前面的 heredoc 餵給 shell', "cat <<'EOF' | sh\ngit -C {W} commit -q -m x\nEOF", 'wrapped'],
  ['here-string', 'bash -s <<< "git -C {W} commit -q -m x"', 'wrapped'],
  ['source /dev/stdin', "source /dev/stdin <<'EOF'\ngit commit -q -m x\nEOF", 'wrapped'],
  ['echo 管線餵給 bash', 'echo "git -C {W} commit -q -m x" | bash', 'wrapped'],
  ['printf 管線餵給 sh', "printf 'git commit -q -m x' | sh", 'wrapped'],
  ['雙引號命令替換', 'out="$(git -C {W} commit -q -m x 2>&1)"', 'wrapped'],
  ['字串裡的命令替換', 'echo "result: $(git commit -q -m x)"', 'wrapped'],
  ['反引號', 'out=`git -C {W} commit -q -m x`', 'wrapped'],
];
for (const [label, template, reason] of BLOCK) {
  test(`[R2] 擋下（${reason}）：${label}`, () => {
    const parsed = parseCommitCommand(fill(template), { cwd: E });
    const problems = parsed.ops.filter((o) => o.kind === 'commit').map((o) => o.problem);
    if (reason === 'wrapped') assert.equal(parsed.wrapped, true, JSON.stringify(parsed.ops));
    else if (reason === 'unrecognized') assert.equal(parsed.unrecognized, true);
    else assert.ok(problems.includes(reason), `原因 ${reason}，實際 ${JSON.stringify(problems)}`);
  });
}

// ---------- 不處理 ----------
const IGNORE = [
  'git log --grep commit',
  'git -C {W} log --grep=commit',
  'git commit-tree HEAD^{tree}',
  'git status',
  'echo "git commit -q -m x"',
  "echo 'git -C {W} commit'",
  'grep -rn "git commit" docs',
  'git config alias.ci commit',
  'git show HEAD # git commit',
  "cat <<'EOF' > {E}/f.sh\ngit commit -q -m x\nEOF",
  "bash <<'EOF'\ngit log --grep commit\nEOF",
  'bash -c "git log --grep commit"',
  'cat <<\'EOF\' | sh\necho hi\nEOF',
  'bash <<< "git log --grep commit"',
  'out="$(git log --grep commit)"',
  'git merge --no-commit dev',
  'printf %s "cd {W} && git commit"',
  'gh issue comment 1 --body "cd {W} && git commit -m x"',
  'git add . # 之後 git commit',
  'cd {W}',
];
for (const template of IGNORE) {
  test(`[R3] 不處理：${template.split('\n')[0]}`, () => {
    const p = parseCommitCommand(fill(template), { cwd: E });
    assert.deepEqual([p.ops.filter((o) => o.kind === 'commit').length, p.wrapped, p.unparsable, p.unrecognized], [0, false, false, false]);
  });
}

// ---------- 保底 ----------
test('[R4] 保底：解析器放棄讀的陳述（巢狀引號太深），基準版的正規式命中：擋下（unparsable 或 unrecognized）', () => {
  // 巢狀的引號太深，解析器放棄讀這個陳述
  let deep = 'x';
  for (let i = 0; i < 80; i += 1) deep = `"$(echo ${deep})"`;
  const command = `git commit -q -m ${deep}`;
  const p = parseCommitCommand(command, { cwd: E });
  assert.ok(p.unparsable || p.unrecognized, '看不懂的指令不放行');
});

test('[R4] 保底：能確定是文字（引號裡、heredoc 內文、註解、寫檔的引數）時不擋', () => {
  for (const command of ['echo "a; git commit -m x"', "cat <<'EOF' > f.txt\ngit commit -m x\nEOF", 'ls # git commit -m x', 'gh issue comment 1 --body "git commit"']) {
    assert.equal(parseCommitCommand(command, { cwd: E }).unrecognized, false, command);
  }
});
