// #1304 的測試：本機的 commit 前檢查，在任何常見寫法下都查「這個 commit 真正提交的那個工作樹」，並把紀錄寫進那個 commit。
// 三次事故（PR 1301、1332、1361）：對話的目錄是主資料夾，指令用 `cd <工作樹的完整路徑> && git commit …` 提交，
// 檢查看到主資料夾的暫存區（空的），判定沒有受保護檔案，CI 才擋下。`git -C <路徑> commit` 連 commit 都認不出。
// 全部用真實的 git 暫存 repo 加 worktree。判斷表在 PR 本文的 Evidence。測試名稱開頭的 [Pn] 對應判斷表的列。
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { appendRecord, loadLogPath } from './lib.mjs';
import { handlePrompt } from './skip-flow.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const GATE = path.join(here, 'protected-gate.mjs');
const REAL_MAP = JSON.parse(fs.readFileSync(path.join(here, 'skill-map.json'), 'utf8'));

const tmp = (name) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `commit-path-${name}-`)));
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' });
const write = (cwd, rel, text = 'x') => {
  fs.mkdirSync(path.dirname(path.join(cwd, rel)), { recursive: true });
  fs.writeFileSync(path.join(cwd, rel), text);
};
const trailersOf = (repo) => git(repo, 'log', '-1', '--format=%(trailers:only,unfold)').trim().split('\n').filter(Boolean);
const headOf = (repo) => git(repo, 'rev-parse', 'HEAD').trim();

/**
 * 主資料夾 main（對話的目錄，什麼都沒暫存），工作樹 wt（暫存 docs/adr/0030-x.md，負責 skill 是 domain-modeling），
 * 另一個工作樹 other（暫存 src/lib/a.ts，沒有受保護檔案）。
 */
function setup({ enforce = true } = {}) {
  const base = tmp('base');
  const main = path.join(base, 'main');
  fs.mkdirSync(main);
  git(main, 'init', '-q', '-b', 'dev');
  git(main, 'config', 'user.email', 't@example.com');
  git(main, 'config', 'user.name', 't');
  git(main, 'config', 'commit.gpgsign', 'false');
  write(main, 'README.md', 'init');
  git(main, 'add', '.');
  git(main, 'commit', '-q', '-m', 'init');
  const wt = path.join(base, 'wt');
  git(main, 'worktree', 'add', '-q', '-b', 'feature', wt);
  write(wt, 'docs/adr/0030-x.md');
  git(wt, 'add', '.');
  const other = path.join(base, 'other');
  git(main, 'worktree', 'add', '-q', '-b', 'plain', other);
  write(other, 'src/lib/a.ts');
  git(other, 'add', '.');
  const logDir = tmp('log');
  const mapFile = path.join(logDir, 'map.json');
  fs.writeFileSync(mapFile, JSON.stringify({ ...REAL_MAP, enforce }));
  const env = { SKILL_FLOW_MAP: mapFile, SKILL_FLOW_LOG_DIR: logDir };
  /** loads：[{ skill, agent_id? }]。對話一律是 s1，事件的目錄一律是主資料夾（子代理每個指令前目錄也會回到主資料夾）。 */
  const run = (command, { agent_id, loads = [], cwd = main } = {}) => {
    for (const l of loads) appendRecord(loadLogPath(logDir, 's1'), { type: 'load', skill: l.skill, agent_id: l.agent_id ?? null });
    const r = spawnSync('node', [GATE], {
      input: JSON.stringify({ session_id: 's1', cwd, tool_name: 'Bash', tool_input: { command }, ...(agent_id ? { agent_id, agent_type: 'general-purpose' } : {}) }),
      encoding: 'utf8',
      env: { ...process.env, ...env },
    });
    return { ...r, out: r.stdout ? JSON.parse(r.stdout).hookSpecificOutput : null };
  };
  const records = () => {
    const f = path.join(logDir, 's1.decisions.jsonl');
    return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [];
  };
  // 把放行後改寫的指令真的在主資料夾執行，證明紀錄寫進正確的 commit
  const exec = (out, cwd = main) => execFileSync('sh', ['-c', out.updatedInput.command], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  return { base, main, wt, other, logDir, run, records, exec };
}
const ADR = /docs\/adr\/0030-x\.md/;
const DM = { skill: 'domain-modeling' };

// ---------- P1：事故的寫法，主對話 ----------
test('[P1] 主對話 `cd <工作樹> && git commit`：工作樹暫存了 ADR、沒載入 domain-modeling，擋下並指出檔案', () => {
  const t = setup();
  const r = t.run(`cd ${t.wt} && git commit -q -m x`);
  assert.equal(r.out.permissionDecision, 'deny', r.stdout);
  assert.match(r.out.permissionDecisionReason, ADR);
  assert.match(r.out.permissionDecisionReason, /domain-modeling/);
  assert.equal(r.out.updatedInput, undefined);
});

test('[P1] 事故 PR 1332 的原樣：`cd <工作樹> && git commit --trailer … -q -F <檔>`，指令自己帶的 trailer 不算載入', () => {
  const t = setup();
  write(t.base, 'msg.txt', 'ADR');
  const command = `cd ${t.wt} && git commit --trailer 'Skill-Flow-Record: v1' --trailer 'Skill-Loaded: backoffice-ui, diagnosing-bugs, domain-modeling, pr, writing-for-agents' -q -F ${path.join(t.base, 'msg.txt')}`;
  assert.equal(t.run(command).out.permissionDecision, 'deny');
});

test('[P2] 主對話載入 domain-modeling：放行，紀錄寫進工作樹的 commit，主資料夾沒有新 commit', () => {
  const t = setup();
  const before = headOf(t.main);
  const r = t.run(`cd ${t.wt} && git commit -q -m x`, { loads: [DM, { skill: 'implement' }] });
  assert.equal(r.out.permissionDecision, undefined, r.stdout);
  t.exec(r.out);
  assert.deepEqual(trailersOf(t.wt), ['Skill-Flow-Record: v1', 'Skill-Loaded: domain-modeling, implement']);
  assert.equal(headOf(t.main), before);
  assert.equal(git(t.wt, 'log', '-1', '--format=%s').trim(), 'x');
});

// ---------- P3：git -C ----------
test('[P3] `git -C <工作樹> commit`：沒載入擋下；載入後放行，紀錄寫進工作樹的 commit', () => {
  const t = setup();
  assert.equal(t.run(`git -C ${t.wt} commit -q -m x`).out.permissionDecision, 'deny');
  const r = t.run(`git -C ${t.wt} commit -q -m x`, { loads: [DM] });
  assert.equal(r.out.permissionDecision, undefined);
  t.exec(r.out);
  assert.deepEqual(trailersOf(t.wt), ['Skill-Flow-Record: v1', 'Skill-Loaded: domain-modeling']);
});

test('[P3] 相對路徑：`cd ../wt && git commit` 與 `git -C ../wt commit` 以對話的目錄為基準', () => {
  const t = setup();
  assert.equal(t.run('cd ../wt && git commit -q -m x').out.permissionDecision, 'deny');
  assert.equal(t.run('git -C ../wt commit -q -m x').out.permissionDecision, 'deny');
  assert.equal(t.run('cd .. && git -C wt commit -q -m x').out.permissionDecision, 'deny');
});

test('[P3] 同一個指令先指定變數再 cd：變數的值算得出來時照那個路徑查', () => {
  const t = setup();
  assert.equal(t.run(`WT=${t.wt}; cd $WT && git commit -q -m x`).out.permissionDecision, 'deny');
  assert.equal(t.run(`WT=${t.wt}; git -C "$WT" commit -q -m x`).out.permissionDecision, 'deny');
});

// ---------- P4：子代理 ----------
test('[P4] 子代理 `cd <工作樹> && git commit` 與 `git -C`：只有主對話載入時，擋下（子代理不能借主對話的載入）', () => {
  const t = setup();
  assert.equal(t.run(`cd ${t.wt} && git commit -q -m x`, { agent_id: 'a1', loads: [DM] }).out.permissionDecision, 'deny');
  assert.equal(t.run(`git -C ${t.wt} commit -q -m x`, { agent_id: 'a1' }).out.permissionDecision, 'deny');
});

test('[P4] 子代理自己載入：放行，Skill-Loaded 只列子代理自己的 skill，寫進工作樹的 commit', () => {
  const t = setup();
  const loads = [{ skill: 'domain-modeling', agent_id: 'a1' }, { skill: 'tdd', agent_id: 'a1' }, { skill: 'grilling' }];
  const r = t.run(`cd ${t.wt} && git commit -q -m x`, { agent_id: 'a1', loads });
  assert.equal(r.out.permissionDecision, undefined, r.stdout);
  t.exec(r.out);
  assert.deepEqual(trailersOf(t.wt), ['Skill-Flow-Record: v1', 'Skill-Loaded: domain-modeling, tdd']);
});

test('[P4] 子代理用 `git -C`，載入算自己的；另一個子代理的載入不算', () => {
  const t = setup();
  assert.equal(t.run(`git -C ${t.wt} commit -q -m x`, { agent_id: 'a1', loads: [{ skill: 'domain-modeling', agent_id: 'a2' }] }).out.permissionDecision, 'deny');
  const ok = t.run(`git -C ${t.wt} commit -q -m x`, { agent_id: 'a1', loads: [{ skill: 'domain-modeling', agent_id: 'a1' }] });
  assert.equal(ok.out.permissionDecision, undefined);
  t.exec(ok.out);
  assert.deepEqual(trailersOf(t.wt), ['Skill-Flow-Record: v1', 'Skill-Loaded: domain-modeling']);
});

test('[P4] 主對話只有子代理載入時，擋下（載入算發出指令的那一個）', () => {
  const t = setup();
  assert.equal(t.run(`cd ${t.wt} && git commit -q -m x`, { loads: [{ skill: 'domain-modeling', agent_id: 'a1' }] }).out.permissionDecision, 'deny');
});

// ---------- P5：看實際提交的資料夾，不看對話的目錄 ----------
test('[P5] 沒有受保護檔案的工作樹：放行，紀錄只有 Skill-Flow-Record；主資料夾暫存的受保護檔案不影響', () => {
  const t = setup();
  write(t.main, 'DESIGN.md');
  git(t.main, 'add', 'DESIGN.md');
  const r = t.run(`cd ${t.other} && git commit -q -m x`);
  assert.equal(r.out.permissionDecision, undefined, r.stdout);
  t.exec(r.out);
  assert.deepEqual(trailersOf(t.other), ['Skill-Flow-Record: v1']);
  assert.equal(git(t.main, 'status', '--short').trim(), 'A  DESIGN.md', '主資料夾的暫存區原封不動');
  // 對照：在主資料夾本身提交，照舊擋下
  assert.equal(t.run('git commit -q -m x').out.permissionDecision, 'deny');
});

test('[P5] 單純 `git commit`（沒有 cd）在主資料夾：照舊看主資料夾的暫存區', () => {
  const t = setup();
  assert.equal(t.run('git commit -q -m x').out.permissionDecision, undefined);
  write(t.main, 'DESIGN.md');
  git(t.main, 'add', 'DESIGN.md');
  assert.equal(t.run('git commit -q -m x').out.permissionDecision, 'deny');
  assert.equal(t.run('git commit -q -m x', { loads: [{ skill: 'impeccable' }] }).out.permissionDecision, undefined);
});

// ---------- P6：一個指令兩個 commit ----------
test('[P6] 一個指令提交兩個工作樹：任一個缺 skill 就擋下，訊息只列缺的那個檔案', () => {
  const t = setup();
  const command = `git -C ${t.other} commit -q -m a && git -C ${t.wt} commit -q -m b`;
  const r = t.run(command);
  assert.equal(r.out.permissionDecision, 'deny');
  assert.match(r.out.permissionDecisionReason, ADR);
  assert.doesNotMatch(r.out.permissionDecisionReason, /a\.ts/);
});

test('[P6] 兩個 commit 都放行：每個 commit 各寫自己的紀錄', () => {
  const t = setup();
  const r = t.run(`git -C ${t.other} commit -q -m a && cd ${t.wt} && git commit -q -m b`, { loads: [DM] });
  assert.equal(r.out.permissionDecision, undefined, r.stdout);
  assert.equal((r.out.updatedInput.command.match(/--trailer 'Skill-Flow-Record: v1'/g) ?? []).length, 2);
  t.exec(r.out);
  assert.deepEqual(trailersOf(t.other), ['Skill-Flow-Record: v1', 'Skill-Loaded: domain-modeling']);
  assert.deepEqual(trailersOf(t.wt), ['Skill-Flow-Record: v1', 'Skill-Loaded: domain-modeling']);
});

test('[P6] 工作樹有受保護檔案、另一個資料夾沒有：Skill-Flow-Pass 只寫進對的那個 commit（總開關 false）', () => {
  const t = setup({ enforce: false });
  const r = t.run(`git -C ${t.other} commit -q -m a && git -C ${t.wt} commit -q -m b`);
  assert.equal(r.out.permissionDecision, undefined, r.stdout);
  t.exec(r.out);
  assert.deepEqual(trailersOf(t.other), ['Skill-Flow-Record: v1']);
  assert.deepEqual(trailersOf(t.wt), ['Skill-Flow-Record: v1', 'Skill-Flow-Pass: enforce-off docs/adr/0030-x.md']);
});

// ---------- P7：路徑認不出來 ----------
const UNKNOWN = [
  ['cd 的路徑是變數', (t) => `cd $WT && git commit -q -m x`],
  ['git -C 的路徑是變數', (t) => `git -C "$WT" commit -q -m x`],
  ['cd 的路徑是命令替換', (t) => `cd "$(git -C ${t.main} worktree list | tail -1 | cut -d' ' -f1)" && git commit -q -m x`],
  ['cd -', (t) => `cd ${t.wt} && cd - && git commit -q -m x`],
  ['cd 在迴圈裡用變數', (t) => `for d in ${t.wt}; do cd $d; git commit -q -m x; done`],
  ['--git-dir 與 --work-tree', (t) => `git --git-dir=${t.wt}/.git --work-tree=${t.wt} commit -q -m x`],
  ['環境變數 GIT_WORK_TREE', (t) => `GIT_WORK_TREE=${t.wt} git commit -q -m x`],
];
for (const [label, build] of UNKNOWN) {
  test(`[P7] 路徑認不出來（${label}）：擋下，要求寫完整路徑，不當成沒有受保護檔案`, () => {
    const t = setup();
    const r = t.run(build(t), { loads: [DM] });
    assert.equal(r.out.permissionDecision, 'deny', r.stdout);
    assert.match(r.out.permissionDecisionReason, /完整路徑/);
    assert.match(r.out.permissionDecisionReason, /cd <完整路徑> && git commit/);
    assert.match(r.out.permissionDecisionReason, /git -C <完整路徑> commit/);
    const rec = t.records().find((x) => x.type === 'commit-gate');
    assert.deepEqual([rec?.action, rec?.reason], ['block', 'commit-path-unknown']);
  });
}

test('[P7] 路徑認不出來：總開關 false 時只記錄，放行；使用者寫 [skip-flow] 時放行一次', () => {
  const off = setup({ enforce: false });
  const w = off.run('cd $WT && git commit -q -m x');
  assert.equal(w.out.permissionDecision, undefined, w.stdout);
  assert.match(w.out.updatedInput.command, /Skill-Flow-Record/);
  assert.deepEqual(off.records().map((x) => [x.action, x.reason]), [['warn', 'commit-path-unknown']]);
  const on = setup();
  handlePrompt(on.logDir, { session_id: 's1', hook_event_name: 'UserPromptSubmit', prompt: '這次放行 [skip-flow]' });
  const skipped = on.run('cd $WT && git commit -q -m x');
  assert.equal(skipped.out.permissionDecision, undefined, skipped.stdout);
  assert.equal(on.run('cd $WT && git commit -q -m x').out.permissionDecision, 'deny', '授權只用一次');
});

test('[P7] 後面的 cd 把路徑改回寫明的完整路徑：恢復判斷', () => {
  const t = setup();
  const r = t.run(`cd $WT; cd ${t.other} && git commit -q -m x`);
  assert.equal(r.out.permissionDecision, undefined, r.stdout);
});

// ---------- P8：不是提交的指令 ----------
const NOT_COMMITS = [
  'git log --grep commit',
  'git -C WT log --grep=commit --oneline',
  'git -C WT status',
  'echo "git commit -m x"',
  "echo 'git -C /x commit'",
  'grep -rn "git commit" docs',
  'git commit-tree HEAD^{tree} -m x',
  'git config alias.ci commit',
  'git log --oneline | grep commit',
  "bash -c 'git log --grep commit'",
  'git show --stat HEAD # git commit',
  'git merge --no-commit origin/dev',
  'git add . # 之後 git commit',
];
for (const command of NOT_COMMITS) {
  test(`[P8] 不是提交，不擋下也不改寫、不產生紀錄：${command}`, () => {
    const t = setup();
    const r = t.run(command.replaceAll('WT', t.wt));
    assert.equal(r.status, 0);
    assert.equal(r.stdout, '', `輸出：${r.stdout}`);
    assert.deepEqual(t.records(), []);
  });
}

// ---------- P9：-a、add 與 commit 同一個指令 ----------
test('[P9] `git -C <工作樹> commit -am`：認得 -a，未暫存的受保護檔案也算', () => {
  const t = setup();
  git(t.other, 'reset', '-q', '--hard');
  write(t.other, 'DESIGN.md', 'a');
  git(t.other, 'add', 'DESIGN.md');
  git(t.other, 'commit', '-q', '--no-verify', '-m', 'design');
  write(t.other, 'DESIGN.md', 'b');
  assert.equal(t.run(`git -C ${t.other} commit -am x`).out.permissionDecision, 'deny');
  assert.equal(t.run(`git -C ${t.other} commit --all -m x`).out.permissionDecision, 'deny');
  assert.equal(t.run(`git -C ${t.other} commit -m x`).out.permissionDecision, undefined);
  assert.equal(t.run(`git -C ${t.other} commit -m "fix -a flag"`).out.permissionDecision, undefined, '訊息裡的 -a 不是旗標');
});

test('[P9] 同一個指令有 git add 與 git commit（含 cd 與 git -C）：擋下，要求分成兩個指令', () => {
  const t = setup();
  for (const command of [`cd ${t.wt} && git add . && git commit -q -m x`, `git -C ${t.wt} add . && git -C ${t.wt} commit -q -m x`]) {
    const r = t.run(command, { loads: [DM] });
    assert.equal(r.out.permissionDecision, 'deny', command);
    assert.match(r.out.permissionDecisionReason, /分成兩個指令/);
  }
});

// ---------- P10：指令的各種外形 ----------
test('[P10] 前一行是註解、註解有單引號：commit 照樣認得（原本被吞進註解）', () => {
  const t = setup();
  assert.equal(t.run(`# don't skip\ngit -C ${t.wt} commit -q -m x`).out.permissionDecision, 'deny');
});

test('[P10] 常見的多行訊息寫法 `-m "$(cat <<\'EOF\' … EOF)"`：認得（訊息有單引號也一樣），放行時紀錄寫進對的 commit，訊息原樣', () => {
  const t = setup();
  const heredoc = (message) => `cd ${t.wt} && git commit -q -m "$(cat <<'EOF'\n${message}EOF\n)"`;
  assert.equal(t.run(heredoc("第一行\n\ndon't 改這一行\n")).out.permissionDecision, 'deny');
  // macOS 的 sh（bash 3.2）讀不了「雙引號裡的 $( ) 的 heredoc 帶單引號」，執行的那一份訊息不放單引號
  const message = '第一行\n\n改這一行\n';
  const r = t.run(heredoc(message), { loads: [DM] });
  assert.equal(r.out.permissionDecision, undefined, r.stdout);
  t.exec(r.out);
  assert.deepEqual(trailersOf(t.wt), ['Skill-Flow-Record: v1', 'Skill-Loaded: domain-modeling']);
  assert.match(git(t.wt, 'log', '-1', '--format=%B'), /改這一行/);
});

test('[P10] 環境變數、time、if 與 then 前綴：認得', () => {
  const t = setup();
  for (const command of [`GIT_EDITOR=true git -C ${t.wt} commit -q -m x`, `env GIT_EDITOR=true git -C ${t.wt} commit -q -m x`, `if true; then git -C ${t.wt} commit -q -m x; fi`, `time cd ${t.wt}; git commit -q -m x`, `(cd ${t.wt} && git commit -q -m x)`, `{ cd ${t.wt} && git commit -q -m x; }`]) {
    assert.equal(t.run(command).out.permissionDecision, 'deny', command);
  }
});

test('[P10] `git -c k=v commit`、`/usr/bin/git`、其他全域旗標：認得', () => {
  const t = setup();
  for (const command of [`git -c user.name=t -C ${t.wt} commit -q -m x`, `git --no-pager -C ${t.wt} commit -q -m x`, `/usr/bin/git -C ${t.wt} commit -q -m x`, `git -C ${t.base} -C wt commit -q -m x`]) {
    assert.equal(t.run(command).out.permissionDecision, 'deny', command);
  }
});

test('[P10] 包在 bash -c、eval、xargs 裡的 commit：看不出路徑也寫不進紀錄，擋下，要求寫成單純的指令', () => {
  const t = setup();
  for (const command of [`bash -c 'cd ${t.wt} && git commit -q -m x'`, `eval "git -C ${t.wt} commit -q -m x"`, `echo x | xargs -I{} git -C ${t.wt} commit -q -m {}`, `sh -lc "git -C ${t.wt} commit -q -m x"`]) {
    const r = t.run(command, { loads: [DM] });
    assert.equal(r.out.permissionDecision, 'deny', command);
    assert.match(r.out.permissionDecisionReason, /單純/);
    assert.equal(t.records().at(-1).reason, 'commit-wrapped');
  }
});

test('[P10] 引號沒配對、看不懂的 commit 指令：擋下，要求修正；沒有 commit 字樣時不管', () => {
  const t = setup();
  const r = t.run(`git -C ${t.wt} commit -q -m "沒有結尾`);
  assert.equal(r.out.permissionDecision, 'deny');
  assert.equal(t.records().at(-1).reason, 'commit-unparsable');
  assert.equal(t.run('echo "沒有結尾').stdout, '');
  assert.equal(t.run('git log --grep "沒有結尾').stdout, '');
});

test('[P10] 現有的行為不變：受保護檔案在主資料夾、對話在主資料夾，單純 git commit 照舊擋下並放行', () => {
  const t = setup();
  write(t.main, 'GLOSSARY.md');
  git(t.main, 'add', 'GLOSSARY.md');
  assert.equal(t.run('git commit -q -m x').out.permissionDecision, 'deny');
  const ok = t.run('git commit -q -m x', { loads: [DM] });
  assert.equal(ok.out.permissionDecision, undefined);
  t.exec(ok.out);
  assert.deepEqual(trailersOf(t.main), ['Skill-Flow-Record: v1', 'Skill-Loaded: domain-modeling']);
});

test('[P10] heredoc 內文與引號裡提到 commit 的文字原樣不動，真的 commit 才插入紀錄（同樣的文字出現兩次也插對位置）', () => {
  const t = setup();
  const cmd = `cat <<'NOTE' > ${t.base}/note.txt\ncd x ; git -C ${t.wt} commit -q -m x\nNOTE\necho "git -C ${t.wt} commit -q -m x"; git -C ${t.wt} commit -q -m x # 備註`;
  const r = t.run(cmd, { loads: [DM] });
  assert.equal(r.out.permissionDecision, undefined, r.stdout);
  const command = r.out.updatedInput.command;
  assert.equal((command.match(/--trailer 'Skill-Flow-Record: v1'/g) ?? []).length, 1, command);
  assert.ok(command.includes(`cd x ; git -C ${t.wt} commit -q -m x\nNOTE`), 'heredoc 內文沒被改');
  assert.ok(command.includes(`echo "git -C ${t.wt} commit -q -m x"`), '引號裡的文字沒被改');
  t.exec(r.out);
  assert.deepEqual(trailersOf(t.wt), ['Skill-Flow-Record: v1', 'Skill-Loaded: domain-modeling']);
  assert.equal(fs.readFileSync(path.join(t.base, 'note.txt'), 'utf8'), `cd x ; git -C ${t.wt} commit -q -m x\n`);
});

test('[P10] 管線、`||`、換行接的 commit 都認得，各自看自己的資料夾', () => {
  const t = setup();
  for (const command of [`true | git -C ${t.wt} commit -q -m x`, `false || git -C ${t.wt} commit -q -m x`, `echo a\ngit -C ${t.wt} commit -q -m x`, `git -C ${t.wt} commit -q -m x 2>&1 | tail -1`]) {
    assert.equal(t.run(command).out.permissionDecision, 'deny', command);
  }
});

// ---------- cd 的目錄推算（command-ops.mjs 的新欄位 cwdKnown 與 start） ----------
import { findOperations } from './command-ops.mjs';
const isC = (t) => (/^git\s+commit\b/.test(t) ? 'commit' : null);
test('[P7] findOperations：cd 目標算不出來時，之後的操作標 cwdKnown: false；後面的絕對路徑 cd 恢復；cd 不帶參數是家目錄', () => {
  const dirs = (command) => findOperations(command, isC, { cwd: '/base' }).map((o) => [o.cwd, o.cwdKnown]);
  assert.deepEqual(dirs('cd /a && git commit'), [['/a', true]]);
  assert.deepEqual(dirs('cd $X && git commit')[0][1], false);
  assert.deepEqual(dirs('cd $X; cd rel; git commit')[0][1], false, '算不出來的目錄底下的相對路徑仍不明');
  assert.deepEqual(dirs('cd $X; cd /abs; git commit'), [['/abs', true]]);
  assert.deepEqual(dirs('cd /a; cd - ; git commit')[0][1], false);
  assert.deepEqual(dirs('cd -- /a; git commit'), [['/a', true]]);
  assert.deepEqual(dirs('cd; git commit'), [[os.homedir(), true]]);
  assert.deepEqual(dirs('if true; then cd /a; git commit; fi'), [['/a', true]]);
  assert.deepEqual(dirs('pushd /a >/dev/null; git commit'), [['/a', true]]);
  assert.deepEqual(dirs('git commit'), [['/base', true]]);
});

test('[P6] 一個指令有兩個 commit，其中一個資料夾不是 repo：那個放行並留錯誤紀錄，另一個照常判斷（不因此整個放行）', () => {
  const t = setup();
  const notRepo = tmp('notrepo');
  const r = t.run(`git -C ${notRepo} commit -q -m a; git -C ${t.wt} commit -q -m b`);
  assert.equal(r.out.permissionDecision, 'deny', r.stdout);
  assert.match(r.out.permissionDecisionReason, ADR);
  assert.match(r.out.permissionDecisionReason, /提交的資料夾/);
  const ok = t.run(`git -C ${notRepo} commit -q -m a; git -C ${t.wt} commit -q -m b`, { loads: [DM] });
  assert.equal((ok.out.updatedInput.command.match(/--trailer 'Skill-Flow-Record: v1'/g) ?? []).length, 1, '只有讀得到的那個 commit 寫紀錄');
});
