// #1304 第 2 輪審查的必改項目 A 到 D 與一起改的訊息。每個測試先寫，修正前失敗。
// A 反斜線換行、下一行有縮排；B 子殼層、命令替換、管線、背景執行裡的 cd；C 路徑含萬用字元或目錄不存在；D 雙引號命令替換、餵給 shell 的 heredoc。
// 用真實的 git 暫存 repo 加 worktree（commit-path-kit.mjs）。測試名稱開頭的 [An] 到 [Dn] 對應 PR 本文的判斷表。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { ADR, DM, git, setup, tmp, trailersOf, write } from './commit-path-kit.mjs';

const CONT = '\\\n  '; // 反斜線換行，下一行縮排

// ---------- A：反斜線換行 ----------
test('[A1] `cd W && \\⏎  git commit`：認得，擋下；載入後放行，紀錄寫進 W 的 commit', () => {
  const t = setup();
  const command = `cd ${t.wt} && ${CONT}git commit -q -m x`;
  assert.equal(t.run(command).out.permissionDecision, 'deny');
  const r = t.run(command, { loads: [DM] });
  assert.equal(r.out.permissionDecision, undefined, r.stdout);
  t.exec(r.out);
  assert.deepEqual(trailersOf(t.wt), ['Skill-Flow-Record: v1', 'Skill-Loaded: domain-modeling']);
});

test('[A2] `git add -A && \\⏎  git commit`：認得 commit，擋下並要求分成兩個指令', () => {
  const t = setup();
  const r = t.run(`git -C ${t.wt} add -A && ${CONT}git -C ${t.wt} commit -q -m x`, { loads: [DM] });
  assert.equal(r.out.permissionDecision, 'deny');
  assert.match(r.out.permissionDecisionReason, /分成兩個指令/);
});

test('[A3] `FOO=1 \\⏎  git commit`：認得（主資料夾暫存受保護檔案時擋下）', () => {
  const t = setup();
  write(t.main, 'DESIGN.md');
  git(t.main, 'add', 'DESIGN.md');
  assert.equal(t.run(`FOO=1 ${CONT}git commit -q -m x`).out.permissionDecision, 'deny');
  assert.equal(t.run(`${CONT}git commit -q -m x`).out.permissionDecision, 'deny', '指令開頭就是反斜線換行');
});

test('[A4] `git -C W \\⏎  commit`：認得；放行時 trailer 插在 commit 之後，指令照常執行', () => {
  const t = setup();
  const command = `git -C ${t.wt} ${CONT}commit -q -m x`;
  assert.equal(t.run(command).out.permissionDecision, 'deny');
  const r = t.run(command, { loads: [DM] });
  assert.equal(r.out.permissionDecision, undefined, r.stdout);
  assert.match(r.out.updatedInput.command, /commit --trailer 'Skill-Flow-Record: v1'/);
  t.exec(r.out);
  assert.deepEqual(trailersOf(t.wt), ['Skill-Flow-Record: v1', 'Skill-Loaded: domain-modeling']);
});

// ---------- B：子殼層、命令替換、管線、背景執行裡的 cd ----------
function protectedMain(t) {
  write(t.main, 'DESIGN.md');
  git(t.main, 'add', 'DESIGN.md');
}

test('[B1] 子殼層裡的 cd 不影響後面的 commit：`(cd 別處 && ls); git commit` 看主資料夾', () => {
  const t = setup();
  protectedMain(t);
  assert.equal(t.run(`(cd ${t.other} && ls); git commit -q -m x`).out.permissionDecision, 'deny');
  assert.equal(t.run(`(cd ${t.other}; ls)\ngit commit -q -m x`).out.permissionDecision, 'deny');
  assert.equal(t.run(`( cd ${t.other} ) && git commit -q -m x`).out.permissionDecision, 'deny');
});

test('[B2] 命令替換裡的 cd 不影響後面的 commit：`X=$(cd 別處 && pwd); git commit`', () => {
  const t = setup();
  protectedMain(t);
  assert.equal(t.run(`X=$(cd ${t.other} && pwd); git commit -q -m "$X"`).out.permissionDecision, 'deny');
  assert.equal(t.run(`echo "$(cd ${t.other} && pwd)"; git commit -q -m x`).out.permissionDecision, 'deny');
});

test('[B3] 管線與背景執行裡的 cd 不影響後面的 commit', () => {
  const t = setup();
  protectedMain(t);
  assert.equal(t.run(`cd ${t.other} | cat; git commit -q -m x`).out.permissionDecision, 'deny');
  assert.equal(t.run(`cd ${t.other} & git commit -q -m x`).out.permissionDecision, 'deny');
  assert.equal(t.run(`echo a | cd ${t.other}; git commit -q -m x`).out.permissionDecision, 'deny');
});

test('[B4] 對照：子殼層裡的 commit 用子殼層裡的 cd；`2>&1`、`||`、`&&` 不是背景或管線，cd 照常生效', () => {
  const t = setup();
  protectedMain(t);
  assert.equal(t.run(`(cd ${t.wt} && git commit -q -m x)`).out.permissionDecision, 'deny');
  assert.equal(t.run(`cd ${t.other} 2>&1; git commit -q -m x`).out.permissionDecision, undefined, 'cd 照常生效，other 沒有受保護檔案');
  assert.equal(t.run(`cd ${t.wt} || exit 1; git commit -q -m x`).out.permissionDecision, 'deny');
  assert.equal(t.run(`{ cd ${t.wt}; }; git commit -q -m x`).out.permissionDecision, 'deny', '大括號群組在目前的 shell 執行，cd 照常生效');
});

// ---------- C：萬用字元與不存在的目錄 ----------
test('[C1] 路徑含引號外的 * ? [ {：認不出來，擋下', () => {
  const t = setup();
  for (const command of [`cd ${t.base}/w* && git commit -q -m x`, `git -C ${t.base}/w? commit -q -m x`, `git -C ${t.base}/w[t] commit -q -m x`, `cd ${t.base}/{wt,other} && git commit -q -m x`, `cd ~nobody && git commit -q -m x`]) {
    const r = t.run(command, { loads: [DM] });
    assert.equal(r.out.permissionDecision, 'deny', command);
    assert.match(r.out.permissionDecisionReason, /完整路徑/);
    assert.equal(t.records().at(-1).reason, 'commit-path-unknown');
  }
});

test('[C1b] 資料夾真的叫這個名字也一樣：引號外的萬用字元交給 shell 展開，程式算不出來，擋下', () => {
  const t = setup();
  for (const name of ['lit*', 'q?', 'b[1]', 'c{a,b}']) {
    fs.mkdirSync(path.join(t.base, name));
    const r1 = t.run(`git -C ${t.base}/${name} commit -q -m x`, { loads: [DM] });
    assert.equal(r1.out?.permissionDecision, 'deny', name);
    assert.match(r1.out.permissionDecisionReason, /萬用字元/);
    const r2 = t.run(`cd ${t.base}/${name} && git commit -q -m x`, { loads: [DM] });
    assert.equal(r2.out?.permissionDecision, 'deny', name);
    assert.match(r2.out.permissionDecisionReason, /萬用字元/);
  }
});

test('[C2] 算出來的目錄不存在：擋下，訊息寫明不存在', () => {
  const t = setup();
  for (const command of [`cd ${t.base}/nope && git commit -q -m x`, `git -C ${t.base}/nope commit -q -m x`, `git -C "${t.base}/w*" commit -q -m x`, `cd ${t.base}/wt/docs/adr/0030-x.md && git commit -q -m x`]) {
    const r = t.run(command, { loads: [DM] });
    assert.equal(r.out.permissionDecision, 'deny', command);
    assert.match(r.out.permissionDecisionReason, /不存在|不是資料夾/);
  }
});

test('[C3] 路徑含萬用字元或不存在，總開關 false：只記錄，放行', () => {
  const t = setup({ enforce: false });
  const r = t.run(`cd ${t.base}/w* && git commit -q -m x`);
  assert.equal(r.out.permissionDecision, undefined);
  assert.deepEqual(t.records().map((x) => [x.action, x.reason]), [['warn', 'commit-path-unknown']]);
});

test('[C4] 引號裡的萬用字元是字面的名稱：存在的目錄照常判斷', () => {
  const t = setup();
  const odd = path.join(t.base, 'we[ird*dir');
  fs.mkdirSync(odd);
  git(t.main, 'worktree', 'add', '-q', '-b', 'odd', path.join(odd, 'repo'));
  assert.equal(t.run(`git -C "${odd}/repo" commit -q -m x`).out.permissionDecision, undefined);
  assert.equal(t.run(`cd '${odd}/repo' && git commit -q -m x`).out.permissionDecision, undefined);
});

// ---------- D：雙引號命令替換、餵給 shell 的 heredoc ----------
test('[D1] 雙引號命令替換與反引號裡的 commit：當成包裝類擋下', () => {
  const t = setup();
  for (const command of [`out="$(git -C ${t.wt} commit -q -m x 2>&1)"`, `echo "result: $(git commit -q -m x)"`, `out=\`git -C ${t.wt} commit -q -m x\``]) {
    const r = t.run(command, { loads: [DM] });
    assert.equal(r.out.permissionDecision, 'deny', command);
    assert.equal(t.records().at(-1).reason, 'commit-wrapped');
  }
});

test('[D2] 餵給 shell 的 heredoc、here-string、管線裡的 commit：當成包裝類擋下', () => {
  const t = setup();
  for (const command of [
    `bash <<'EOF'\ngit -C ${t.wt} commit -q -m x\nEOF`,
    `sh <<EOF\ncd ${t.wt}\ngit commit -q -m x\nEOF`,
    `cat <<'EOF' | sh\ngit commit -q -m x\nEOF`,
    `bash -s <<< "git -C ${t.wt} commit -q -m x"`,
    `source /dev/stdin <<'EOF'\ngit commit -q -m x\nEOF`,
  ]) {
    const r = t.run(command, { loads: [DM] });
    assert.equal(r.out.permissionDecision, 'deny', command);
    assert.equal(t.records().at(-1).reason, 'commit-wrapped');
  }
});

test('[D3] 對照：命令替換裡只是別的指令、heredoc 寫進檔案或餵給 shell 的內容沒有 commit：不處理', () => {
  const t = setup();
  for (const command of [
    'out="$(git log --grep commit)"',
    `cat <<'EOF' > ${t.base}/f.sh\ngit commit -q -m x\nEOF`,
    `bash <<'EOF'\ngit log --grep commit\nEOF`,
    `cat <<'EOF' | sh\necho hi\nEOF`,
    `bash <<< "git log --grep commit"`,
  ]) {
    const r = t.run(command, { loads: [DM] });
    assert.equal(r.stdout, '', command);
  }
});

// ---------- 擋下訊息 ----------
test('[M1] 缺 skill 的擋下訊息寫明出路：以發出指令的對話為準，主對話先載入，或由載入過的子代理提交', () => {
  const t = setup();
  const r = t.run(`cd ${t.wt} && git commit -q -m x`);
  assert.match(r.out.permissionDecisionReason, ADR);
  assert.match(r.out.permissionDecisionReason, /主對話先載入/);
  assert.match(r.out.permissionDecisionReason, /載入過.*子代理|子代理.*載入過/);
});

test('[M2] --git-dir、--work-tree 一律擋下，訊息要求改用 -C', () => {
  const t = setup();
  const r = t.run(`git --git-dir=${t.wt}/.git --work-tree=${t.wt} commit -q -m x`, { loads: [DM] });
  assert.equal(r.out.permissionDecision, 'deny');
  assert.match(r.out.permissionDecisionReason, /改用 `git -C/);
});

test('[M3] 總開關 false、路徑認不出來：Skill-Loaded 照寫，沒有 Skill-Flow-Pass（程式不知道有哪些檔案）', () => {
  const t = setup({ enforce: false });
  const r = t.run('cd $WT && git commit -q -m x', { loads: [DM] });
  assert.equal(r.out.permissionDecision, undefined);
  assert.match(r.out.updatedInput.command, /Skill-Loaded: domain-modeling/);
  assert.doesNotMatch(r.out.updatedInput.command, /Skill-Flow-Pass/);
});

// ---------- 第 3 輪：只接受簡單、算得準的寫法 ----------
test('[N1] 迴圈、條件、函式、括號、背景裡的 commit：擋下（commit-nested），訊息給可以照抄的寫法', () => {
  const t = setup();
  for (const command of [`for i in 1; do git -C ${t.wt} commit -q -m x; done`, `if true; then git -C ${t.wt} commit -q -m x; fi`, `f() { git -C ${t.wt} commit -q -m x; }; f`, `(git -C ${t.wt} commit -q -m x)`, `git -C ${t.wt} commit -q -m x &`]) {
    const r = t.run(command, { loads: [DM] });
    assert.equal(r.out.permissionDecision, 'deny', command);
    assert.equal(t.records().at(-1).reason, 'commit-nested', command);
    assert.match(r.out.permissionDecisionReason, /git -C <完整路徑> commit …/);
    assert.match(r.out.permissionDecisionReason, /單獨一個指令/);
  }
});

test('[N2] 前面有算不準的 cd：commit 不用 -C 時擋下；用 -C 完整路徑就放行', () => {
  const t = setup();
  const bad = t.run(`(cd ${t.other} && ls); git commit -q -m x`, { loads: [DM] });
  assert.equal(bad.out.permissionDecision, 'deny');
  assert.match(bad.out.permissionDecisionReason, /程式不去算它會不會影響/);
  const ok = t.run(`(cd ${t.other} && ls); git -C ${t.wt} commit -q -m x`, { loads: [DM] });
  assert.equal(ok.out.permissionDecision, undefined, ok.stdout);
  t.exec(ok.out);
  assert.deepEqual(trailersOf(t.wt), ['Skill-Flow-Record: v1', 'Skill-Loaded: domain-modeling']);
});

test('[N3] 包裝類帶變數、heredoc 寫成「<< \'EOF\'」、輸出導到檔案：一律擋下', () => {
  const t = setup();
  for (const command of [`bash -c "cd $W && git -C $W commit -q -m x"`, `bash << 'EOF'\ngit commit -q -m x\nEOF`, `bash <<'EOF' > ${t.base}/out.log 2>&1\ngit -C ${t.wt} commit -q -m x\nEOF`]) {
    const r = t.run(command, { loads: [DM] });
    assert.equal(r.out.permissionDecision, 'deny', command);
    assert.equal(t.records().at(-1).reason, 'commit-wrapped', command);
    assert.match(r.out.permissionDecisionReason, /拿掉 `xargs` 或 `timeout`/);
    assert.match(r.out.permissionDecisionReason, /cd <完整路徑> && git commit …/);
  }
});

test('[N4] 包裝類與看不懂的指令放行（總開關 false）時沒有 commit 可以插入紀錄：原樣放行，不改寫', () => {
  const t = setup({ enforce: false });
  const r = t.run(`bash -c "git -C ${t.wt} commit -q -m x"`);
  assert.equal(r.out.updatedInput, undefined);
  assert.match(r.out.additionalContext, /只記錄/);
  assert.deepEqual(t.records().map((x) => [x.action, x.reason]), [['warn', 'commit-wrapped']]);
});

test('[N5] 算出來的資料夾和事件的目錄不同，而且不是 git repo：擋下，不走「讀不到就放行」', () => {
  const t = setup();
  const notRepo = tmp('notrepo');
  for (const command of [`git -C ${notRepo} commit -q -m a`, `git -C ${notRepo} commit -q -m a; git -C ${t.wt} commit -q -m b`]) {
    const r = t.run(command, { loads: [DM] });
    assert.equal(r.out.permissionDecision, 'deny', command);
    assert.match(r.out.permissionDecisionReason, /不是 git repo/);
    assert.equal(t.records().at(-1).reason, 'commit-path-unknown');
  }
});

test('[N5] repo 裡的子資料夾算 repo：照常查暫存的檔案；事件的目錄本身不是 repo 時維持原本的放行', () => {
  const t = setup();
  assert.equal(t.run(`git -C ${t.wt}/docs/adr commit -q -m x`).out.permissionDecision, 'deny');
  const notRepo = tmp('notrepo');
  const r = t.run('git commit -q -m x', { cwd: notRepo });
  assert.equal(r.stdout, '', '事件的目錄不是 repo：讀不到，放行，原本的行為');
});
