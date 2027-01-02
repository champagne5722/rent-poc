// 工作資料夾清單與「清一個」的測試（#1019）。
// 全部用暫存的 git repo（origin 為 bare repo，主工作目錄是它的 clone），不碰真實 repo。
// 行程查詢（lsof）、docker、gh、殘留行程清單都用替身，CI 是 Linux 不依賴真的 lsof。
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { cleanOne, collect, formatList, isTimeoutError, REBUILDABLE_IGNORED, REMOVE_TIMEOUT_MS } from './worktree-sweep.mjs';
import { buildSummary, runHook } from './worktree-summary-hook.mjs';

const HOOK = fileURLToPath(new URL('./worktree-summary-hook.mjs', import.meta.url));
const SWEEP = fileURLToPath(new URL('./worktree-sweep.mjs', import.meta.url));

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

/** 建一個暫存環境：bare origin、主工作目錄（在 dev）、放工作資料夾的資料夾。 */
function makeEnv() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wt-sweep-')));
  const origin = path.join(root, 'origin.git');
  const main = path.join(root, 'main');
  fs.mkdirSync(origin);
  git(origin, 'init', '--bare', '-b', 'dev');
  git(root, 'clone', '-q', origin, main);
  const cfg = (cwd) => {
    git(cwd, 'config', 'user.email', 't@example.com');
    git(cwd, 'config', 'user.name', 't');
    git(cwd, 'config', 'commit.gpgsign', 'false');
  };
  cfg(main);
  git(main, 'checkout', '-q', '-b', 'dev');
  fs.writeFileSync(path.join(main, 'README.md'), 'x\n');
  git(main, 'add', '.');
  git(main, 'commit', '-q', '-m', 'init');
  git(main, 'push', '-q', '-u', 'origin', 'dev');
  const wts = path.join(root, 'wts');
  fs.mkdirSync(wts);

  const env = {
    root,
    main,
    wts,
    /** 開一個工作資料夾。own：是否有自己的提交；merge：是否以合併提交併入 dev；push：是否推送分支；deleteRemote：併入後刪遠端分支。 */
    addWt(name, { own = true, merge = false, push = false, deleteRemote = false } = {}) {
      const dir = path.join(wts, name);
      const branch = `claude/${name}`;
      git(main, 'worktree', 'add', '-q', '-b', branch, dir, 'origin/dev');
      cfg(dir);
      if (own) {
        fs.writeFileSync(path.join(dir, `${name}.txt`), name);
        git(dir, 'add', '.');
        git(dir, 'commit', '-q', '-m', `work ${name}`);
      }
      if (push || merge) git(dir, 'push', '-q', 'origin', branch);
      if (merge) {
        git(main, 'merge', '-q', '--no-ff', '-m', `merge ${name}`, `origin/${branch}`);
        git(main, 'push', '-q', 'origin', 'dev');
        if (deleteRemote) {
          git(main, 'push', '-q', 'origin', '--delete', branch);
          git(main, 'fetch', '-q', '-p');
        }
      }
      return { dir, branch };
    },
    deps(extra = {}) {
      return {
        cwd: main,
        lsof: () => [],
        keep: [],
        docker: () => null,
        gh: () => null,
        heavyOrphans: () => '沒有符合的殘留行程',
        ...extra,
      };
    },
  };
  return env;
}

function find(data, dir) {
  return data.worktrees.find((w) => w.path === dir);
}

test('已併入、乾淨、有自己提交、無行程、遠端同一個 commit 或沒有遠端：列為可清', () => {
  const e = makeEnv();
  const a = e.addWt('a', { merge: true }); // 遠端還在，同一個 commit
  const b = e.addWt('b', { merge: true, deleteRemote: true }); // 沒有遠端
  const data = collect(e.deps());
  assert.equal(find(data, a.dir).cleanable, true);
  assert.equal(find(data, b.dir).cleanable, true);
});

test('有未提交檔案的留下', () => {
  const e = makeEnv();
  const a = e.addWt('a', { merge: true });
  fs.writeFileSync(path.join(a.dir, 'wip.txt'), 'x');
  const w = find(collect(e.deps()), a.dir);
  assert.equal(w.cleanable, false);
  assert.match(w.reasons.join(), /未提交/);
});

test('已併入但本機與遠端不同 commit 的留下', () => {
  const e = makeEnv();
  const a = e.addWt('a', { merge: true });
  // 合併後又在本機追加一個提交，遠端沒有；再把它併進 dev 讓它仍是 origin/dev 的祖先不成立，所以改成遠端領先
  fs.writeFileSync(path.join(a.dir, 'more.txt'), 'm');
  git(a.dir, 'add', '.');
  git(a.dir, 'commit', '-q', '-m', 'more');
  git(a.dir, 'push', '-q', 'origin', a.branch);
  git(main(e), 'merge', '-q', '--no-ff', '-m', 'merge more', `origin/${a.branch}`);
  git(main(e), 'push', '-q', 'origin', 'dev');
  // 本機分支倒回第一個提交：已併入 dev，但和遠端分支不同 commit
  git(a.dir, 'reset', '-q', '--hard', 'HEAD~1');
  const w = find(collect(e.deps()), a.dir);
  assert.equal(w.cleanable, false);
  assert.match(w.reasons.join(), /遠端/);
});

function main(e) {
  return e.main;
}

test('鎖定的留下', () => {
  const e = makeEnv();
  const a = e.addWt('a', { merge: true });
  git(e.main, 'worktree', 'lock', a.dir);
  const w = find(collect(e.deps()), a.dir);
  assert.equal(w.cleanable, false);
  assert.match(w.reasons.join(), /鎖定/);
});

test('沒合併的分支留下', () => {
  const e = makeEnv();
  const a = e.addWt('a', { push: true });
  const w = find(collect(e.deps()), a.dir);
  assert.equal(w.cleanable, false);
  assert.match(w.reasons.join(), /還沒併入/);
});

test('分支停在 dev 主線上（沒有自己的提交）的留下', () => {
  const e = makeEnv();
  const a = e.addWt('a', { own: false });
  const w = find(collect(e.deps()), a.dir);
  assert.equal(w.cleanable, false);
  assert.match(w.reasons.join(), /主線/);
});

test('有行程在裡面的留下，行程在子資料夾也算', () => {
  const e = makeEnv();
  const a = e.addWt('a', { merge: true });
  fs.mkdirSync(path.join(a.dir, 'sub'));
  const w = find(collect(e.deps({ lsof: () => [path.join(a.dir, 'sub')] })), a.dir);
  assert.equal(w.cleanable, false);
  assert.match(w.reasons.join(), /行程/);
});

test('名稱只是前綴相同的資料夾的行程不算在裡面', () => {
  const e = makeEnv();
  const a = e.addWt('a', { merge: true });
  const w = find(collect(e.deps({ lsof: () => [`${a.dir}-other`] })), a.dir);
  assert.equal(w.cleanable, true);
});

test('查不到行程的留下', () => {
  const e = makeEnv();
  const a = e.addWt('a', { merge: true });
  const w = find(collect(e.deps({ lsof: () => null })), a.dir);
  assert.equal(w.cleanable, false);
  assert.match(w.reasons.join(), /查不到行程/);
});

test('lsof 丟出例外也當成查不到行程', () => {
  const e = makeEnv();
  const a = e.addWt('a', { merge: true });
  const w = find(
    collect(
      e.deps({
        lsof: () => {
          throw new Error('boom');
        },
      }),
    ),
    a.dir,
  );
  assert.equal(w.cleanable, false);
  assert.match(w.reasons.join(), /查不到行程/);
});

test('保留清單裡的留下，並寫出登記的理由', () => {
  const e = makeEnv();
  const a = e.addWt('a', { merge: true });
  const keep = [{ path: path.relative(e.main, a.dir), reason: '2026-12-24 派工指示保留' }];
  const data = collect(e.deps({ keep }));
  const w = find(data, a.dir);
  assert.equal(w.cleanable, false);
  assert.equal(w.registered, true);
  assert.match(w.reasons.join(), /2026-12-24 派工指示保留/);
  assert.match(formatList(data), /登記保留/);
});

test('保留清單的路徑相對於主工作目錄，可寫 ../ 開頭', () => {
  const e = makeEnv();
  const a = e.addWt('a', { merge: true });
  const rel = path.relative(e.main, a.dir);
  assert.ok(rel.startsWith('..'));
  const w = find(collect(e.deps({ keep: [{ path: rel, reason: 'r' }] })), a.dir);
  assert.equal(w.registered, true);
});

test('主工作目錄與 dev 不出現在工作資料夾清單，也不能被清', () => {
  const e = makeEnv();
  const data = collect(e.deps());
  assert.equal(data.worktrees.length, 0);
  const r = cleanOne(e.main, e.deps());
  assert.equal(r.ok, false);
  assert.ok(fs.existsSync(path.join(e.main, '.git')));
  assert.equal(git(e.main, 'rev-parse', '--abbrev-ref', 'HEAD'), 'dev');
});

test('分支是 dev、demo、main 的工作資料夾不動', () => {
  const e = makeEnv();
  for (const name of ['demo', 'main']) {
    git(e.main, 'branch', name, 'origin/dev');
    const dir = path.join(e.wts, name);
    git(e.main, 'worktree', 'add', '-q', dir, name);
    const w = find(collect(e.deps()), dir);
    assert.equal(w.cleanable, false, name);
    assert.match(w.reasons.join(), /不動/);
  }
});

test('分離 HEAD 的留下', () => {
  const e = makeEnv();
  const dir = path.join(e.wts, 'det');
  git(e.main, 'worktree', 'add', '-q', '--detach', dir, 'origin/dev');
  const w = find(collect(e.deps()), dir);
  assert.equal(w.cleanable, false);
});

test('清一個：移除符合的工作資料夾並刪掉它的本機分支，別的不動', () => {
  const e = makeEnv();
  const a = e.addWt('a', { merge: true });
  const b = e.addWt('b', { merge: true });
  const r = cleanOne(a.dir, e.deps());
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(fs.existsSync(a.dir), false);
  assert.throws(() => git(e.main, 'rev-parse', '--verify', `refs/heads/${a.branch}`));
  assert.ok(fs.existsSync(b.dir));
  git(e.main, 'rev-parse', '--verify', `refs/heads/${b.branch}`);
  // 遠端分支不動
  git(e.main, 'rev-parse', '--verify', `refs/remotes/origin/${a.branch}`);
});

test('清一個：相對路徑與相對於 cwd 的路徑都能指定', () => {
  const e = makeEnv();
  const a = e.addWt('a', { merge: true });
  const r = cleanOne(path.relative(e.main, a.dir), e.deps());
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(fs.existsSync(a.dir), false);
});

test('清一個：不符合的目標不動任何東西並回傳原因', () => {
  const e = makeEnv();
  const cases = {
    dirty: (a) => fs.writeFileSync(path.join(a.dir, 'wip.txt'), 'x'),
    locked: (a) => git(e.main, 'worktree', 'lock', a.dir),
  };
  for (const [name, setup] of Object.entries(cases)) {
    const a = e.addWt(name, { merge: true });
    setup(a);
    const before = git(e.main, 'for-each-ref', '--format=%(refname) %(objectname)');
    const r = cleanOne(a.dir, e.deps());
    assert.equal(r.ok, false, name);
    assert.ok(r.reasons.length > 0, name);
    assert.ok(fs.existsSync(a.dir), name);
    assert.equal(git(e.main, 'for-each-ref', '--format=%(refname) %(objectname)'), before, name);
  }
  const unmerged = e.addWt('unmerged', { push: true });
  const rr = cleanOne(unmerged.dir, e.deps());
  assert.equal(rr.ok, false);
  assert.ok(fs.existsSync(unmerged.dir));
  const proc = e.addWt('proc', { merge: true });
  assert.equal(cleanOne(proc.dir, e.deps({ lsof: () => [proc.dir] })).ok, false);
  assert.ok(fs.existsSync(proc.dir));
  assert.equal(cleanOne(proc.dir, e.deps({ lsof: () => null })).ok, false);
  const reg = e.addWt('reg', { merge: true });
  const r3 = cleanOne(reg.dir, e.deps({ keep: [{ path: path.relative(e.main, reg.dir), reason: 'r' }] }));
  assert.equal(r3.ok, false);
  assert.ok(fs.existsSync(reg.dir));
});

test('清一個：不是工作資料夾的路徑回傳原因，不動任何東西', () => {
  const e = makeEnv();
  const a = e.addWt('a', { merge: true });
  const r = cleanOne(path.join(e.root, 'nope'), e.deps());
  assert.equal(r.ok, false);
  assert.ok(fs.existsSync(a.dir));
  const r2 = cleanOne(e.wts, e.deps());
  assert.equal(r2.ok, false);
  assert.ok(fs.existsSync(a.dir));
});

test('清單：本機分支與遠端分支的分類', () => {
  const e = makeEnv();
  e.addWt('merged', { merge: true });
  e.addWt('open', { push: true });
  git(e.main, 'branch', 'plain', 'origin/dev');
  const data = collect(e.deps());
  assert.ok(data.localMerged.some((b) => b.name === 'claude/merged'));
  assert.ok(data.localUnmerged.some((b) => b.name === 'claude/open'));
  assert.ok(!data.localMerged.some((b) => b.name === 'dev'));
  assert.ok(data.localOnMainline.some((b) => b.name === 'plain'));
  assert.ok(data.remoteMerged.some((b) => b.name === 'origin/claude/merged'));
  assert.ok(!data.remoteMerged.some((b) => b.name === 'origin/dev'));
  assert.ok(data.remoteUnmerged.some((b) => b.name === 'origin/claude/open'));
});

test('清單：預設不查 GitHub；給選項才查，PR 已關閉但沒合併的遠端分支列出編號', () => {
  const e = makeEnv();
  e.addWt('closed', { push: true });
  e.addWt('reopened', { push: true });
  let called = 0;
  const gh = () => {
    called += 1;
    return [
      { number: 7, headRefName: 'claude/closed', state: 'CLOSED', mergedAt: null },
      { number: 8, headRefName: 'claude/reopened', state: 'CLOSED', mergedAt: null },
      { number: 9, headRefName: 'claude/reopened', state: 'OPEN', mergedAt: null },
    ];
  };
  const d1 = collect(e.deps({ gh }));
  assert.equal(called, 0);
  assert.equal(d1.closedPrs, null);
  const d2 = collect(e.deps({ gh }), { github: true });
  assert.equal(called, 1);
  assert.deepEqual(
    d2.closedPrs.map((p) => [p.name, p.pr]),
    [['origin/claude/closed', 7]],
  );
});

test('清單：docker 用替身，查不到時略過；殘留行程沿用清單輸出', () => {
  const e = makeEnv();
  const d1 = collect(e.deps({ docker: () => null, heavyOrphans: () => '123 1 50 01:00 孤兒 next dev' }));
  assert.equal(d1.containers, null);
  const text1 = formatList(d1);
  assert.match(text1, /略過/);
  assert.match(text1, /next dev/);
  const d2 = collect(e.deps({ docker: () => ['abc\tpg\tpostgres\tUp 1 hour'] }));
  assert.match(formatList(d2), /postgres/);
});

test('hook 摘要：沒有可清的東西時沒有輸出', () => {
  const e = makeEnv();
  e.addWt('open', { push: true });
  assert.equal(buildSummary(e.deps()), '');
});

test('hook 摘要：有可清的東西時是一行，寫出數量與指令，不放整份清單', () => {
  const e = makeEnv();
  e.addWt('a', { merge: true });
  e.addWt('b', { merge: true });
  const s = buildSummary(e.deps());
  assert.equal(s.split('\n').length, 1);
  assert.match(s, /2/);
  assert.match(s, /worktree:list/);
  assert.ok(!s.includes('claude/a'));
});

test('hook 摘要：不查 GitHub、不問 docker', () => {
  const e = makeEnv();
  e.addWt('a', { merge: true });
  const boom = () => {
    throw new Error('不該被呼叫');
  };
  assert.match(buildSummary(e.deps({ gh: boom, docker: boom })), /1/);
});

test('hook：任何出錯都結束碼 0、不輸出', () => {
  const r = runHook(
    {
      lsof: () => {
        throw new Error('x');
      },
      cwd: os.tmpdir(),
    },
    { write: () => assert.fail('不該輸出') },
  );
  assert.equal(r, 0);
  const out = [];
  const code = runHook({ cwd: path.join(os.tmpdir(), 'no-such-dir-1019') }, { write: (s) => out.push(s) });
  assert.equal(code, 0);
  assert.deepEqual(out, []);
});

test('hook：有可清的東西時輸出 additionalContext 的 JSON', () => {
  const e = makeEnv();
  e.addWt('a', { merge: true });
  const out = [];
  const code = runHook(e.deps(), { write: (s) => out.push(s) });
  assert.equal(code, 0);
  const j = JSON.parse(out.join(''));
  assert.equal(j.hookSpecificOutput.hookEventName, 'SessionStart');
  assert.match(j.hookSpecificOutput.additionalContext, /worktree:list/);
});

test('hook 程式：在不是 git repo 的資料夾執行，結束碼 0、沒有輸出', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-sweep-nogit-'));
  const r = spawnSync('node', [HOOK], { cwd: dir, encoding: 'utf8', env: { ...process.env, GIT_CEILING_DIRECTORIES: path.dirname(dir) } });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, '');
});

test('指令：clean 沒給路徑或給多個路徑時拒絕，沒有「全部」的寫法', () => {
  const e = makeEnv();
  const a = e.addWt('a', { merge: true });
  const b = e.addWt('b', { merge: true });
  const run = (...args) => spawnSync('node', [SWEEP, 'clean', ...args], { cwd: e.main, encoding: 'utf8' });
  assert.notEqual(run().status, 0);
  assert.notEqual(run(a.dir, b.dir).status, 0);
  assert.notEqual(run('--all').status, 0);
  assert.notEqual(run('all').status, 0);
  assert.ok(fs.existsSync(a.dir) && fs.existsSync(b.dir));
});

// ---- 第一輪審查（PR 1509）的修正 ----

test('保留清單：JSON 解析失敗時所有工作資料夾都不能清，原因寫出是哪個檔；摘要不輸出；clean 拒絕', () => {
  const e = makeEnv();
  const a = e.addWt('a', { merge: true });
  const bad = path.join(e.root, 'bad-keep.json');
  fs.writeFileSync(bad, '{ 這不是 JSON');
  const deps = e.deps({ keep: undefined, keepFiles: [bad] });
  const data = collect(deps);
  const w = find(data, a.dir);
  assert.equal(w.cleanable, false);
  assert.match(w.reasons.join(), /保留清單讀不懂/);
  assert.ok(w.reasons.join().includes(bad));
  assert.equal(buildSummary(deps), '');
  const r = cleanOne(a.dir, deps);
  assert.equal(r.ok, false);
  assert.ok(fs.existsSync(a.dir));
});

test('保留清單：keep 不是陣列，或有項目沒有字串的 path，都當成讀不懂', () => {
  const e = makeEnv();
  const a = e.addWt('a', { merge: true });
  const cases = { notArray: '{"keep": {"path": "x"}}', noPath: '{"keep": [{"reason": "r"}]}', numPath: '{"keep": [{"path": 3}]}', nullItem: '{"keep": [null]}', topArray: '[]', missingKey: '{}' };
  for (const [name, text] of Object.entries(cases)) {
    const f = path.join(e.root, `keep-${name}.json`);
    fs.writeFileSync(f, text);
    const w = find(collect(e.deps({ keep: undefined, keepFiles: [f] })), a.dir);
    assert.equal(w.cleanable, false, name);
    assert.match(w.reasons.join(), /保留清單讀不懂/, name);
  }
});

test('保留清單：只有檔案不存在才當成空清單；格式正確的檔案照常運作', () => {
  const e = makeEnv();
  const a = e.addWt('a', { merge: true });
  const missing = path.join(e.root, 'no-such-keep.json');
  assert.equal(find(collect(e.deps({ keep: undefined, keepFiles: [missing] })), a.dir).cleanable, true);
  const good = path.join(e.root, 'good-keep.json');
  fs.writeFileSync(good, JSON.stringify({ keep: [{ path: path.relative(e.main, a.dir), reason: 'r' }] }));
  const w = find(collect(e.deps({ keep: undefined, keepFiles: [good] })), a.dir);
  assert.equal(w.registered, true);
  assert.equal(w.cleanable, false);
});

test('目標裡面有別的工作資料夾時不能清，原因寫出裡面的路徑', () => {
  const e = makeEnv();
  const outer = e.addWt('outer', { merge: true });
  const inner = path.join(outer.dir, 'inner-wt');
  git(e.main, 'worktree', 'add', '-q', '-b', 'claude/inner', inner, 'origin/dev');
  const data = collect(e.deps());
  const w = find(data, outer.dir);
  assert.equal(w.cleanable, false);
  assert.ok(w.reasons.join().includes(inner), w.reasons.join());
  const r = cleanOne(outer.dir, e.deps());
  assert.equal(r.ok, false);
  assert.ok(fs.existsSync(inner));
});

/** 讓暫存 repo 忽略一組檔案（寫在共用的 info/exclude，所有工作資料夾都適用）。 */
function ignoreInRepo(e, patterns) {
  const f = path.join(e.main, '.git', 'info', 'exclude');
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.appendFileSync(f, `${patterns.join('\n')}\n`);
}

function put(dir, rel, text = 'x') {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), text);
}

test('被忽略的檔案：只有可以重建的項目時照常可清', () => {
  const e = makeEnv();
  ignoreInRepo(e, ['node_modules/', '.next/', '.next-e2e-1/', 'out/', 'build/', 'coverage/', 'e2e-results/', '*.tsbuildinfo', 'next-env.d.ts', '.DS_Store', '__pycache__/', 'vitest-report.json', 'npm-debug.log*', 'e2e/screenshots/*.png']);
  const a = e.addWt('a', { merge: true });
  for (const rel of ['node_modules/x/index.js', '.next/cache/a', '.next-e2e-1/a', 'out/a', 'build/a', 'coverage/a', 'e2e-results/a', 'tsconfig.tsbuildinfo', 'next-env.d.ts', '.DS_Store', 'scripts/__pycache__/a.pyc', 'vitest-report.json', 'npm-debug.log.1', 'e2e/screenshots/design-system-a.png']) put(a.dir, rel);
  const w = find(collect(e.deps()), a.dir);
  assert.equal(w.cleanable, true, w.reasons.join());
});

test('被忽略的檔案：有 .scratch/ 時留下，原因含名稱', () => {
  const e = makeEnv();
  ignoreInRepo(e, ['.scratch/', 'node_modules/']);
  const a = e.addWt('a', { merge: true });
  put(a.dir, '.scratch/notes.md');
  put(a.dir, 'node_modules/x/i.js');
  const w = find(collect(e.deps()), a.dir);
  assert.equal(w.cleanable, false);
  assert.match(w.reasons.join(), /\.scratch\//);
  assert.ok(!w.reasons.join().includes('node_modules'));
  assert.equal(cleanOne(a.dir, e.deps()).ok, false);
  assert.ok(fs.existsSync(path.join(a.dir, '.scratch', 'notes.md')));
});

test('被忽略的檔案：認不得的被忽略檔留下；e2e/screenshots 底下不是 png 的也留下', () => {
  const e = makeEnv();
  ignoreInRepo(e, ['.env.local', 'data/', '*.pem', 'secret.key', 'e2e/screenshots/*']);
  for (const [name, rel] of [['env', '.env.local'], ['data', 'data/files/a'], ['pem', 'k.pem'], ['unknown', 'secret.key'], ['shot', 'e2e/screenshots/notes.txt']]) {
    const a = e.addWt(name, { merge: true });
    put(a.dir, rel);
    const w = find(collect(e.deps()), a.dir);
    assert.equal(w.cleanable, false, name);
    assert.match(w.reasons.join(), /被忽略/, name);
  }
  const b = e.addWt('png', { merge: true });
  put(b.dir, 'e2e/screenshots/a.png');
  assert.equal(find(collect(e.deps()), b.dir).cleanable, true);
});

/** 真的 git，但可以攔截特定指令。 */
function wrapGit(e, intercept) {
  return (args, o = {}) => {
    const r = intercept(args, o);
    if (r !== undefined) return r;
    return execFileSync('git', args, { cwd: o.cwd ?? e.main, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: o.timeout });
  };
}

test('移除逾時：逾時是 10 分鐘；逾時與 git 拒絕分開回報；逾時的訊息寫明可能只刪了一部分', () => {
  assert.equal(REMOVE_TIMEOUT_MS, 10 * 60 * 1000);
  const timeoutErr = Object.assign(new Error('spawnSync git ETIMEDOUT'), { code: 'ETIMEDOUT', signal: 'SIGTERM' });
  assert.equal(isTimeoutError(timeoutErr), true);
  assert.equal(isTimeoutError(Object.assign(new Error('x'), { status: 128, stderr: 'fatal' })), false);
  assert.equal(isTimeoutError(null), false);

  const e = makeEnv();
  const a = e.addWt('a', { merge: true });
  let removeTimeout = null;
  const slow = wrapGit(e, (args, o) => {
    if (args[0] === 'worktree' && args[1] === 'remove') {
      removeTimeout = o.timeout;
      throw timeoutErr;
    }
  });
  const r = cleanOne(a.dir, e.deps({ git: slow }));
  assert.equal(removeTimeout, REMOVE_TIMEOUT_MS);
  assert.equal(r.ok, false);
  assert.equal(r.timedOut, true);
  assert.match(r.reasons.join(), /逾時/);
  assert.match(r.reasons.join(), /一部分/);
  assert.ok(!/拒絕/.test(r.reasons.join()));
  assert.ok(fs.existsSync(path.join(e.main, '.git')));
  git(e.main, 'rev-parse', '--verify', `refs/heads/${a.branch}`); // 分支沒有刪

  const refuse = wrapGit(e, (args) => {
    if (args[0] === 'worktree' && args[1] === 'remove') throw Object.assign(new Error('boom'), { status: 128, stderr: 'fatal: contains modified files\n' });
  });
  const r2 = cleanOne(a.dir, e.deps({ git: refuse }));
  assert.equal(r2.ok, false);
  assert.equal(r2.timedOut, false);
  assert.match(r2.reasons.join(), /拒絕/);
  assert.ok(!/逾時/.test(r2.reasons.join()));
});

test('清一個：移除前再查一次行程；那時有行程或查不到行程就不移除', () => {
  const e = makeEnv();
  for (const [name, second] of [['appeared', (dir) => [dir]], ['unknown', () => null], ['throws', () => { throw new Error('x'); }]]) {
    const a = e.addWt(name, { merge: true });
    let calls = 0;
    const lsof = () => {
      calls += 1;
      return calls === 1 ? [] : second(a.dir);
    };
    const r = cleanOne(a.dir, e.deps({ lsof }));
    assert.equal(r.ok, false, name);
    assert.equal(calls, 2, name);
    assert.match(r.reasons.join(), /行程/, name);
    assert.ok(fs.existsSync(a.dir), name);
    git(e.main, 'rev-parse', '--verify', `refs/heads/${a.branch}`);
  }
  const ok = e.addWt('fine', { merge: true });
  assert.equal(cleanOne(ok.dir, e.deps()).ok, true);
});

/** 記錄每個 git 呼叫（參數與逾時）的替身。 */
function recordGit(e) {
  const calls = [];
  const g = wrapGit(e, (args, o) => {
    calls.push({ args, timeout: o.timeout });
  });
  return { calls, git: g };
}

test('所有 git status 都有 --no-optional-locks；程式裡的 origin/dev 都寫成 refs/remotes/origin/dev', () => {
  const e = makeEnv();
  const a = e.addWt('a', { merge: true });
  const rec = recordGit(e);
  collect(e.deps({ git: rec.git }));
  assert.equal(cleanOne(a.dir, e.deps({ git: rec.git })).ok, true);
  const statuses = rec.calls.filter((c) => c.args.includes('status'));
  assert.ok(statuses.length > 0);
  for (const c of statuses) assert.equal(c.args[0], '--no-optional-locks', c.args.join(' '));
  assert.ok(rec.calls.every((c) => !c.args.includes('origin/dev')), '不得有裸的 origin/dev');
  assert.ok(rec.calls.some((c) => c.args.includes('refs/remotes/origin/dev')));
  for (const f of [SWEEP, HOOK]) {
    const src = fs.readFileSync(f, 'utf8');
    for (const m of src.matchAll(/'status'/g)) assert.equal(src.slice(m.index - 23, m.index), "'--no-optional-locks', ", f);
  }
});

/**
 * 不跑真實 git、不靠真實時間的替身環境，用來驗證時間預算與逾時計算。
 * 僅在暫存區建立空資料夾讓 fs.existsSync(wt.path) 為真；git 回應與時鐘都完全受控。
 */
function makeFakeBudgetEnv({ worktrees = ['a'], start = 1_000_000, stepMs = 0, stepByCmd = null } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wt-sweep-fake-')));
  const mainDir = path.join(root, 'main');
  fs.mkdirSync(mainDir);
  const devSha = '1'.repeat(40);
  const baseSha = '0'.repeat(40);
  const wts = worktrees.map((name, i) => {
    const dir = path.join(root, 'wts', name);
    fs.mkdirSync(dir, { recursive: true });
    const sha = String(i + 2).repeat(40).slice(0, 40);
    return { name, dir, branch: `claude/${name}`, sha };
  });

  let t = start;
  const now = () => t;
  const calls = [];

  const wtListText = `${[
    `worktree ${mainDir}\nHEAD ${devSha}\nbranch refs/heads/dev`,
    ...wts.map((w) => `worktree ${w.dir}\nHEAD ${w.sha}\nbranch refs/heads/${w.branch}`),
  ].join('\n\n')}\n`;

  const allRefsText = `${[
    `refs/heads/dev\t${devSha}\t2027-01-01`,
    `refs/remotes/origin/dev\t${devSha}\t2027-01-01`,
    ...wts.flatMap((w) => [
      `refs/heads/${w.branch}\t${w.sha}\t2027-01-01`,
      `refs/remotes/origin/${w.branch}\t${w.sha}\t2027-01-01`,
    ]),
  ].join('\n')}\n`;

  const mergedRefsText = `${[
    'refs/heads/dev',
    'refs/remotes/origin/dev',
    ...wts.flatMap((w) => [`refs/heads/${w.branch}`, `refs/remotes/origin/${w.branch}`]),
  ].join('\n')}\n`;

  const git = (args, o = {}) => {
    const at = t;
    calls.push({ args, cwd: o.cwd, timeout: o.timeout, at });
    const delta = stepByCmd ? stepByCmd(args, o, calls.length) : stepMs;
    t += delta;
    if (args[0] === 'worktree' && args[1] === 'list') return wtListText;
    if (args[0] === 'for-each-ref' && args.includes('--merged')) return mergedRefsText;
    if (args[0] === 'for-each-ref') return allRefsText;
    if (args[0] === 'rev-list') return `${devSha}\n${baseSha}\n`;
    if (args.includes('status')) return '';
    throw new Error(`未預期的假 git 指令：${args.join(' ')}`);
  };

  const deps = (extra = {}) => ({
    cwd: mainDir,
    git,
    now,
    lsof: () => [],
    keep: [],
    docker: () => null,
    gh: () => null,
    heavyOrphans: () => '沒有符合的殘留行程',
    ...extra,
  });

  const cleanup = () => fs.rmSync(root, { recursive: true, force: true });

  return { root, main: mainDir, wts, now, calls, git, deps, cleanup };
}

test('quick 模式：每個 git 指令的逾時都不超過剩餘的時間預算', () => {
  for (const [budget, stepMs] of [[3000, 120], [40, 7]]) {
    const start = 1_000_000;
    const deadline = start + budget;
    const env = makeFakeBudgetEnv({ start, stepMs });
    try {
      const summary = buildSummary(env.deps(), budget);
      assert.match(summary, /1/);
      assert.ok(env.calls.length >= 5, `預期至少 5 次 git 呼叫，實際 ${env.calls.length}`);
      assert.ok(env.calls.some((c) => c.args.includes('status')), '應涵蓋工作資料夾的 git status');
      for (const c of env.calls) {
        const remaining = deadline - c.at;
        assert.equal(typeof c.timeout, 'number', c.args.join(' '));
        assert.ok(remaining > 0, `測試設定有誤：剩餘預算應為正數（實際 ${remaining}）`);
        assert.ok(
          c.timeout >= 1 && c.timeout <= remaining,
          `${c.args.join(' ')} 的逾時 ${c.timeout} 超過剩餘預算 ${remaining}（總預算 ${budget}）`,
        );
      }
      // 隨著時鐘推進，後續指令的逾時必須跟著縮小，不能一直沿用初始總預算。
      assert.ok(env.calls.at(-1).timeout < env.calls[0].timeout);
    } finally {
      env.cleanup();
    }
  }
  // 沒有預算時沿用預設（20 秒），不被改小。
  const env = makeFakeBudgetEnv();
  try {
    collect(env.deps());
    assert.ok(env.calls.length > 0);
    assert.ok(env.calls.every((c) => c.timeout > 3000));
  } finally {
    env.cleanup();
  }
});

test('quick 模式：時間預算用完後停止昂貴檢查，不再跑行程查詢或後續工作資料夾的 git status', () => {
  // 情況 1：前置 git 指令耗盡預算，進入工作資料夾檢查時已逾期，不得呼叫 lsof 或 git status。
  const env1 = makeFakeBudgetEnv({ start: 1_000_000, stepMs: 15 });
  try {
    let lsofCalls = 0;
    const summary = buildSummary(
      env1.deps({
        lsof: () => {
          lsofCalls += 1;
          return [];
        },
      }),
      40,
    );
    assert.equal(lsofCalls, 0, '預算用完後不得再執行行程查詢');
    assert.equal(
      env1.calls.filter((c) => c.args.includes('status')).length,
      0,
      '預算用完後不得再執行 git status',
    );
    assert.equal(summary, '');
    // 前置指令若已超時，逾時下限仍維持 1 毫秒（不得傳 0 或負數）。
    for (const c of env1.calls) {
      const remaining = 1_000_040 - c.at;
      assert.ok(c.timeout >= 1 && c.timeout <= Math.max(1, remaining), `${c.args.join(' ')} 的逾時 ${c.timeout} 不合剩餘預算 ${remaining}`);
    }
  } finally {
    env1.cleanup();
  }

  // 情況 2：檢查完第一個工作資料夾後預算用完，第二個工作資料夾不得再跑 git status，並標成時間不夠。
  const env2 = makeFakeBudgetEnv({
    worktrees: ['a', 'b'],
    start: 1_000_000,
    stepByCmd: (args) => (args.includes('status') ? 25 : 5),
  });
  try {
    const data = collect(env2.deps(), { quick: true, onlyWorktrees: true, deadline: 1_000_040 });
    const statusCalls = env2.calls.filter((c) => c.args.includes('status'));
    assert.equal(statusCalls.length, 1, '預算在第一個工作資料夾用完後，不得再對第二個跑 git status');
    assert.equal(statusCalls[0].cwd, env2.wts[0].dir);
    assert.equal(find(data, env2.wts[0].dir).cleanable, true);
    const second = find(data, env2.wts[1].dir);
    assert.equal(second.cleanable, false);
    assert.match(second.reasons.join(), /時間不夠，沒有檢查完/);
  } finally {
    env2.cleanup();
  }
});

test('--github 查到剛好 500 筆時加一行注意；少於 500 筆不加', () => {
  const e = makeEnv();
  const mk = (n) => Array.from({ length: n }, (_, i) => ({ number: i + 1, headRefName: `x/${i}`, state: 'MERGED', mergedAt: '2026-12-01' }));
  const d1 = collect(e.deps({ gh: () => mk(500) }), { github: true });
  const t1 = formatList(d1);
  assert.match(t1, /注意：.*500/);
  assert.match(t1, /更早/);
  const d2 = collect(e.deps({ gh: () => mk(499) }), { github: true });
  assert.ok(!/注意：.*500/.test(formatList(d2)));
});

test('路徑比對用 realpathSync.native；符號連結的路徑也能指定工作資料夾', () => {
  for (const f of [SWEEP, HOOK]) assert.ok(!/realpathSync\(/.test(fs.readFileSync(f, 'utf8')), f);
  const e = makeEnv();
  const a = e.addWt('a', { merge: true });
  const link = path.join(e.root, 'link-to-a');
  fs.symlinkSync(a.dir, link);
  const r = cleanOne(link, e.deps());
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(fs.existsSync(a.dir), false);
});

// ---- PR 1509 審查後續（A 到 D） ----

test('A：開對話的摘要寫明清理指令在使用那個工作資料夾的對話結束後，從主工作目錄執行', () => {
  const e = makeEnv();
  e.addWt('a', { merge: true });
  const s = buildSummary(e.deps());
  assert.match(s, /對話結束後/);
  assert.match(s, /主工作目錄/);
  assert.match(s, /npm run worktree:clean -- <路徑>/);
});

test('B：白名單不含 .vercel 與 .vercel/；有 .vercel/ 的工作資料夾不能清，原因含名稱', () => {
  assert.equal(REBUILDABLE_IGNORED.exact.has('.vercel'), false);
  assert.equal(REBUILDABLE_IGNORED.exact.has('.vercel/'), false);
  const e = makeEnv();
  ignoreInRepo(e, ['.vercel/', 'node_modules/']);
  const a = e.addWt('a', { merge: true });
  put(a.dir, '.vercel/project.json', '{"projectId":"x"}');
  put(a.dir, 'node_modules/x/i.js');
  const w = find(collect(e.deps()), a.dir);
  assert.equal(w.cleanable, false);
  assert.match(w.reasons.join(), /\.vercel/);
  assert.equal(cleanOne(a.dir, e.deps()).ok, false);
  assert.ok(fs.existsSync(a.dir));
});

test('C：quick 模式的行程查詢逾時不超過剩餘的時間預算；沒有預算時沿用預設', () => {
  for (const [budget, stepMs] of [[3000, 100], [40, 5]]) {
    const start = 5_000_000;
    const deadline = start + budget;
    const env = makeFakeBudgetEnv({ start, stepMs });
    try {
      const seen = [];
      buildSummary(
        env.deps({
          lsof: (o) => {
            seen.push({ timeout: o?.timeout, remaining: deadline - env.now() });
            return [];
          },
        }),
        budget,
      );
      assert.equal(seen.length, 1);
      assert.equal(typeof seen[0].timeout, 'number');
      assert.ok(seen[0].remaining > 0 && seen[0].remaining < budget);
      assert.ok(seen[0].timeout >= 1 && seen[0].timeout <= seen[0].remaining, `行程查詢的逾時 ${seen[0].timeout} 超過剩餘預算 ${seen[0].remaining}`);
      assert.equal(seen[0].timeout, Math.min(4000, seen[0].remaining));
    } finally {
      env.cleanup();
    }
  }
  const env = makeFakeBudgetEnv();
  try {
    const seen = [];
    collect(env.deps({ lsof: (o) => (seen.push(o?.timeout), []) }));
    assert.equal(seen.length, 1);
    assert.ok(seen[0] > 3000);
  } finally {
    env.cleanup();
  }
});

/** 一個會跳的時鐘：git status 被呼叫之後，時間往前跳 jump 毫秒。 */
function jumpingClock(e, jump) {
  let t = 1_000_000;
  const now = () => t;
  const git = wrapGit(e, (args) => {
    if (args.includes('status')) {
      const out = execFileSync('git', args, { cwd: e.lastStatusCwd, encoding: 'utf8' });
      t += jump;
      return out;
    }
    return undefined;
  });
  return { now, git, start: t };
}

test('C：被忽略資料夾的展開超過期限時停止，工作資料夾判成時間不夠、不能清', () => {
  const e = makeEnv();
  ignoreInRepo(e, ['e2e/screenshots/*.png']);
  const a = e.addWt('a', { merge: true });
  put(a.dir, 'e2e/screenshots/a.png');
  put(a.dir, 'e2e/screenshots/b.png');
  e.lastStatusCwd = a.dir;
  // 沒有逾期：照常可清
  const ok = jumpingClock(e, 0);
  const w1 = find(collect(e.deps({ git: ok.git, now: ok.now }), { quick: true, onlyWorktrees: true, deadline: ok.start + 5000 }), a.dir);
  assert.equal(w1.cleanable, true, w1.reasons.join());
  // git status 之後時間已過期限：展開被忽略資料夾之前就停止
  const late = jumpingClock(e, 10_000);
  const w2 = find(collect(e.deps({ git: late.git, now: late.now }), { quick: true, onlyWorktrees: true, deadline: late.start + 5000 }), a.dir);
  assert.equal(w2.cleanable, false);
  assert.match(w2.reasons.join(), /時間不夠，沒有檢查完/);
  assert.ok(!/不能重建/.test(w2.reasons.join()));
});

test('C：摘要也不把時間不夠的工作資料夾算成可清', () => {
  const e = makeEnv();
  ignoreInRepo(e, ['e2e/screenshots/*.png']);
  const a = e.addWt('a', { merge: true });
  put(a.dir, 'e2e/screenshots/a.png');
  e.lastStatusCwd = a.dir;
  const late = jumpingClock(e, 10_000);
  assert.equal(buildSummary(e.deps({ git: late.git, now: late.now }), 5000), '');
});

test('D：git status 帶 --untracked-files=normal，參數順序固定', () => {
  const e = makeEnv();
  const a = e.addWt('a', { merge: true });
  const rec = recordGit(e);
  collect(e.deps({ git: rec.git }));
  assert.equal(cleanOne(a.dir, e.deps({ git: rec.git })).ok, true);
  const statuses = rec.calls.filter((c) => c.args.includes('status'));
  assert.ok(statuses.length > 0);
  for (const c of statuses) assert.deepEqual(c.args, ['--no-optional-locks', 'status', '--porcelain', '--ignored', '--untracked-files=normal']);
});
