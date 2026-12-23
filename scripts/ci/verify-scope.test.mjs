// verify-scope.mjs 與 verify-local.mjs 的測試（#1006）。不依賴這台電腦的狀態：git 用暫存的 repo，指令用假的執行器。
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { MSG_NONE, MSG_UNKNOWN, collectChanges, computeScope, decideScope } from './verify-scope.mjs';
import { commandFor, judge, realRun, runVerify, shorten } from './verify-local.mjs';
import { relatedInputs } from './affected.mjs';
import { fileURLToPath } from 'node:url';

const ch = (...paths) => paths.map((p) => (typeof p === 'string' ? { path: p, deleted: false } : p));
// 假的 relatedInputs：回傳「改動的原始檔」加一個固定的守門測試，和 affected.mjs 的行為一致
const related = (changes) => [...changes.filter((c) => !c.deleted && /^src\//.test(c.path)).map((c) => c.path), 'src/guard.guard.test.ts'];
const decide = (changes, exists = () => false) => decideScope({ changes, related, exists });

test('只改文件：沒有相關的測試，不是範圍無法判斷', () => {
  const s = decide(ch('docs/agents/implementing.md', 'README.md'));
  assert.equal(s.mode, 'none');
  assert.deepEqual(s.vitestFiles, []);
  assert.deepEqual(s.nodeTests, []);
  assert.equal(s.message, MSG_NONE);
  assert.equal(MSG_NONE, '沒有相關的測試');
});

test('沒有任何改動：沒有相關的測試', () => {
  assert.equal(decide([]).mode, 'none');
});

test('改一般原始檔：只跑 affected 算出的測試，模式是 related', () => {
  const s = decide(ch('src/lib/foo.ts'));
  assert.equal(s.mode, 'related');
  assert.deepEqual(s.vitestFiles, ['src/lib/foo.ts', 'src/guard.guard.test.ts']);
  assert.equal(s.message, null);
});

test('共用設定、資料庫結構、測試環境：範圍無法判斷，並至少跑改到的測試檔', () => {
  for (const p of ['package.json', 'package-lock.json', 'tsconfig.json', 'vitest.config.ts', 'vitest.setup.ts', 'eslint.config.mjs', 'next.config.ts', 'db/migrations/0300_x.sql', 'src/lib/pg/test-harness.ts', '.github/workflows/ci-deploy.yml']) {
    const s = decide(ch(p, 'src/lib/a.test.ts'));
    assert.equal(s.mode, 'unknown', p);
    assert.equal(s.message, MSG_UNKNOWN, p);
    assert.deepEqual(s.vitestFiles, ['src/lib/a.test.ts', 'src/guard.guard.test.ts'], p); // 改到測試檔時守門測試也跑（S4）
    assert.ok(s.reasons.some((r) => r.includes(p)), p);
  }
  assert.equal(MSG_UNKNOWN, '範圍無法判斷，完整測試交給合併前檢查');
});

test('範圍無法判斷而且沒有改到測試檔：不跑任何測試', () => {
  const s = decide(ch('package.json'));
  assert.equal(s.mode, 'unknown');
  assert.deepEqual(s.vitestFiles, []);
});

test('改到 scripts 的測試檔：用 node --test 跑，不交給 vitest', () => {
  const s = decide(ch('scripts/ci/x.test.mjs', 'docs/a.md'));
  assert.equal(s.mode, 'related');
  assert.deepEqual(s.nodeTests, ['scripts/ci/x.test.mjs']);
  assert.deepEqual(s.vitestFiles, []);
});

test('改到 scripts 的程式：有同名的測試就跑它，沒有就範圍無法判斷', () => {
  const withTest = decideScope({ changes: ch('scripts/ci/x.mjs'), related, exists: (p) => p === 'scripts/ci/x.test.mjs' });
  assert.equal(withTest.mode, 'related');
  assert.deepEqual(withTest.nodeTests, ['scripts/ci/x.test.mjs']);
  const without = decide(ch('scripts/verify.sh'));
  assert.equal(without.mode, 'unknown');
  assert.ok(without.reasons.some((r) => r.includes('scripts/verify.sh')));
});

test('刪掉的檔不進測試與 lint 清單', () => {
  const s = decide(ch({ path: 'src/lib/gone.test.ts', deleted: true }, 'src/lib/b.ts'));
  assert.ok(!s.vitestFiles.includes('src/lib/gone.test.ts'));
  assert.ok(!s.lintFiles.includes('src/lib/gone.test.ts'));
});

test('lint 只列改到而且存在的程式檔', () => {
  const s = decide(ch('src/a.ts', 'src/b.tsx', 'scripts/c.mjs', 'docs/d.md', 'package.json', 'public/e.svg', { path: 'src/f.ts', deleted: true }));
  assert.deepEqual(s.lintFiles.sort(), ['scripts/c.mjs', 'src/a.ts', 'src/b.tsx']);
});

test('affected 丟出例外：範圍無法判斷，不默默通過', () => {
  const s = decideScope({ changes: ch('src/a.ts'), related: () => { throw new Error('boom'); }, exists: () => false });
  assert.equal(s.mode, 'unknown');
  assert.equal(s.message, MSG_UNKNOWN);
  assert.ok(s.reasons.some((r) => r.includes('boom')));
});

// ---- collectChanges：用暫存的 git repo ----
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd, encoding: 'utf8' });

test('collectChanges：包含已提交、已暫存、未暫存與未追蹤的改動，不含 base 之前的', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'verify-scope-'));
  try {
    git(dir, 'init', '-q', '-b', 'dev');
    writeFileSync(path.join(dir, 'old.txt'), '1');
    writeFileSync(path.join(dir, 'del.txt'), '1');
    writeFileSync(path.join(dir, 'unstaged.txt'), '1');
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'base');
    git(dir, 'update-ref', 'refs/remotes/origin/dev', 'HEAD');
    git(dir, 'checkout', '-q', '-b', 'work');
    mkdirSync(path.join(dir, 'sub'));
    writeFileSync(path.join(dir, 'sub', 'committed.txt'), '1');
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'c1');
    git(dir, 'rm', '-q', 'del.txt');
    writeFileSync(path.join(dir, 'staged.txt'), '1');
    git(dir, 'add', 'staged.txt');
    writeFileSync(path.join(dir, 'unstaged.txt'), '2');
    writeFileSync(path.join(dir, 'untracked.txt'), '1');
    const got = collectChanges(dir);
    assert.equal(got.ok, true);
    const by = Object.fromEntries(got.changes.map((c) => [c.path, c.deleted]));
    assert.deepEqual(Object.keys(by).sort(), ['del.txt', 'staged.txt', 'sub/committed.txt', 'unstaged.txt', 'untracked.txt']);
    assert.equal(by['del.txt'], true);
    assert.equal(by['staged.txt'], false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('collectChanges：找不到 origin/dev 時回報 ok=false，由呼叫端判成範圍無法判斷', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'verify-scope-'));
  try {
    git(dir, 'init', '-q', '-b', 'work');
    writeFileSync(path.join(dir, 'a.txt'), '1');
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'x');
    const got = collectChanges(dir);
    assert.equal(got.ok, false);
    assert.ok(got.reason.length > 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---- runVerify：用假的執行器 ----
function harness({ scope, results = {}, full = false }) {
  const calls = [];
  const out = [];
  const run = (step) => {
    calls.push(step.name + (step.files ? `:${step.files.join(',')}` : ''));
    return { status: results[step.name] ?? 0, output: '' };
  };
  const code = runVerify({ full, scope, run, log: (l) => out.push(l) });
  return { code, calls, out };
}
const related1 = { mode: 'related', vitestFiles: ['src/a.test.ts'], nodeTests: ['scripts/x.test.mjs'], lintFiles: ['src/a.ts'], reasons: [], message: null };

test('runVerify：依序跑型別檢查、改到的測試、改到的檔案的 lint，全部通過時結束碼 0', () => {
  const r = harness({ scope: related1 });
  assert.deepEqual(r.calls, ['typecheck', 'vitest:src/a.test.ts', 'node-test:scripts/x.test.mjs', 'lint:src/a.ts']);
  assert.equal(r.code, 0);
});

test('runVerify：任何一項失敗，結束碼非 0，而且其他項仍然執行', () => {
  for (const failing of ['typecheck', 'vitest', 'node-test', 'lint']) {
    const r = harness({ scope: related1, results: { [failing]: 1 } });
    assert.notEqual(r.code, 0, failing);
    assert.equal(r.calls.length, 4, failing);
  }
});

test('runVerify：沒有相關的測試時印出訊息、不跑測試、結束碼 0', () => {
  const r = harness({ scope: { mode: 'none', vitestFiles: [], nodeTests: [], lintFiles: [], reasons: [], message: MSG_NONE } });
  assert.ok(r.out.includes(MSG_NONE));
  assert.deepEqual(r.calls, ['typecheck']);
  assert.equal(r.code, 0);
});

test('runVerify：範圍無法判斷時印出訊息，跑改到的測試檔，並列出原因', () => {
  const r = harness({ scope: { mode: 'unknown', vitestFiles: ['src/a.test.ts'], nodeTests: [], lintFiles: ['src/a.test.ts'], reasons: ['package.json 是共用設定'], message: MSG_UNKNOWN } });
  assert.ok(r.out.includes(MSG_UNKNOWN));
  assert.ok(r.out.some((l) => l.includes('package.json 是共用設定')));
  assert.deepEqual(r.calls, ['typecheck', 'vitest:src/a.test.ts', 'lint:src/a.test.ts']);
  assert.equal(r.code, 0);
});

test('runVerify：範圍無法判斷時，改到的測試失敗仍然結束碼非 0', () => {
  const r = harness({ scope: { mode: 'unknown', vitestFiles: ['src/a.test.ts'], nodeTests: [], lintFiles: [], reasons: [], message: MSG_UNKNOWN }, results: { vitest: 1 } });
  assert.notEqual(r.code, 0);
});

test('runVerify：完整模式跑完整測試與完整 lint，不看範圍', () => {
  const r = harness({ full: true, scope: null });
  assert.deepEqual(r.calls, ['typecheck', 'test-full', 'lint-full']);
  assert.equal(r.code, 0);
  assert.notEqual(harness({ full: true, scope: null, results: { 'lint-full': 1 } }).code, 0);
});

test('runVerify：vitest 找不到測試檔但沒有失敗時，印出沒有相關的測試，結束碼 0', () => {
  const out = [];
  const code = runVerify({ full: false, scope: { ...related1, nodeTests: [], lintFiles: [] }, run: (s) => ({ status: 0, output: s.name === 'vitest' ? 'No test files found, exiting with code 0' : '' }), log: (l) => out.push(l) });
  assert.equal(code, 0);
  assert.ok(out.includes(MSG_NONE));
});

test('commandFor：有關的測試用 vitest related，lint 只收指定的檔並略過被忽略的檔，完整模式不帶檔案', () => {
  assert.deepEqual(commandFor({ name: 'vitest', files: ['a.ts'] }).args.slice(0, 3), ['vitest', 'related', '--run']);
  assert.ok(commandFor({ name: 'vitest', files: ['a.ts'] }).args.includes('a.ts'));
  const lint = commandFor({ name: 'lint', files: ['a.ts'] }).args;
  assert.ok(lint.includes('--max-warnings=0') && lint.includes('--no-warn-ignored') && lint.at(-1) === 'a.ts');
  assert.ok(!commandFor({ name: 'lint-full' }).args.includes('--no-warn-ignored'));
  assert.deepEqual(commandFor({ name: 'test-full' }).args.slice(0, 2), ['test', '--silent']);
  assert.throws(() => commandFor({ name: 'x' }));
});

test('shorten：只留摘要行或最後幾行', () => {
  assert.deepEqual(shorten('a\nTests  1 passed\nb', { grep: /Tests / }), ['Tests  1 passed']);
  assert.deepEqual(shorten('a\nb\nc\n', { tail: 2 }), ['b', 'c']);
});

test('collectChanges：指定 ref 時以它為基準，只算那之後的改動', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'verify-scope-'));
  try {
    git(dir, 'init', '-q', '-b', 'work');
    writeFileSync(path.join(dir, 'a.txt'), '1');
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'x');
    writeFileSync(path.join(dir, 'b.txt'), '1');
    const got = collectChanges(dir, 'HEAD');
    assert.equal(got.ok, true);
    assert.deepEqual(got.changes.map((c) => c.path), ['b.txt']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});


// ---- #1006 審查修正：範圍判斷 ----
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const decideWith = (changes, { readers = () => [], exists = () => false, relatedFn = related } = {}) => decideScope({ changes, related: relatedFn, exists, nodeReaders: readers });

test('S1：刪掉程式類的檔，判成範圍無法判斷並寫原因（只刪檔也一樣）', () => {
  for (const p of ['src/components/AccountBar.module.css', 'src/lib/gone.ts', 'scripts/hooks/skill-flow/shell-text.mjs', 'e2e/flows/a.e2e.ts']) {
    const s = decideWith(ch({ path: p, deleted: true }));
    assert.equal(s.mode, 'unknown', p);
    assert.ok(s.reasons.some((r) => r.includes(p) && r.includes('刪')), p);
    assert.equal(s.message, MSG_UNKNOWN, p);
  }
});

test('S1：從 src 改名出去（刪掉舊路徑）也是範圍無法判斷；刪文件或刪測試檔不是', () => {
  assert.equal(decideWith(ch({ path: 'src/lib/old.ts', deleted: true }, 'docs/new.md')).mode, 'unknown');
  assert.equal(decideWith(ch({ path: 'docs/old.md', deleted: true })).mode, 'none');
  assert.notEqual(decideWith(ch({ path: 'src/lib/old.test.ts', deleted: true })).mode, 'unknown');
});

test('S2：改到工作習慣環境的檔，跑會讀到或匯入它的 node 測試', () => {
  const readers = (file) => (file === 'docs/agents/implementing.md' ? ['scripts/hooks/skill-flow/answer-675.test.mjs'] : file === 'scripts/hooks/skill-flow/skill-map.json' ? ['scripts/hooks/skill-flow/checkpoint-gate.test.mjs'] : []);
  for (const [p, test] of [['docs/agents/implementing.md', 'answer-675'], ['scripts/hooks/skill-flow/skill-map.json', 'checkpoint-gate']]) {
    const s = decideWith(ch(p), { readers });
    assert.equal(s.mode, 'related', p);
    assert.deepEqual(s.nodeTests, [`scripts/hooks/skill-flow/${test}.test.mjs`], p);
  }
  for (const p of ['AGENTS.md', '.claude/settings.json', 'scripts/hooks/skill-flow/README.md']) {
    assert.equal(decideWith(ch(p)).mode, 'none', `${p}：沒有測試讀它`);
    assert.deepEqual(decideWith(ch(p), { readers: () => ['scripts/hooks/x.test.mjs'] }).nodeTests, ['scripts/hooks/x.test.mjs'], p);
  }
});

test('S2：改到 scripts 的程式，同名測試加上匯入它的測試都跑', () => {
  const s = decideWith(ch('scripts/ci/plan.mjs'), { exists: (p) => p === 'scripts/ci/plan.test.mjs', readers: () => ['scripts/ci/affected.test.mjs', 'scripts/ci/verify-scope.test.mjs'] });
  assert.equal(s.mode, 'related');
  assert.deepEqual([...s.nodeTests].sort(), ['scripts/ci/affected.test.mjs', 'scripts/ci/plan.test.mjs', 'scripts/ci/verify-scope.test.mjs']);
});

test('S2：掃描讀檔的程式丟出例外，或 scripts 的程式沒有任何測試碰到它：範圍無法判斷', () => {
  const boom = decideWith(ch('docs/agents/a.md'), { readers: () => { throw new Error('掃不了'); } });
  assert.equal(boom.mode, 'unknown');
  assert.ok(boom.reasons.some((r) => r.includes('掃不了')));
  assert.equal(decideWith(ch('scripts/ci/orphan.mjs')).mode, 'unknown');
});

test('S2：scripts 的程式有 shell 測試時，說明 verify 不跑它，範圍無法判斷', () => {
  const s = decideWith(ch('scripts/heavy.sh'), { exists: (p) => p === 'scripts/heavy.test.sh', readers: () => ['scripts/hooks/a.test.mjs'] });
  assert.equal(s.mode, 'unknown');
  assert.ok(s.reasons.some((r) => r.includes('heavy.test.sh')));
  assert.deepEqual(s.nodeTests, ['scripts/hooks/a.test.mjs']);
});

test('S3：不只改畫面時，relatedInputs 要收 src/app/api 與 src/lib/pg 的讀檔測試；只改畫面時不收', () => {
  const calls = [];
  const spy = (changes, opts) => { calls.push(opts); return []; };
  decideWith(ch('src/lib/foo.ts'), { relatedFn: spy });
  decideWith(ch('src/components/shell/Foo.tsx'), { relatedFn: spy });
  assert.deepEqual(calls, [{ includeApiPg: true }, { includeApiPg: false }]);
});

test('S3：用真的 relatedInputs：src/lib 的改動會選到 pg 目錄的讀檔測試，只改畫面不會，CI 預設不變', () => {
  const pgTest = 'src/lib/pg/demo-seeder-absent.test.ts';
  const lib = ch('src/lib/foo.ts');
  assert.ok(decideScope({ changes: lib, related: (c, o) => relatedInputs({ root: REPO, changes: c, ...o }), exists: () => false, nodeReaders: () => [] }).vitestFiles.includes(pgTest));
  const ui = ch('src/components/shell/Foo.tsx');
  assert.ok(!decideScope({ changes: ui, related: (c, o) => relatedInputs({ root: REPO, changes: ui, ...o }), exists: () => false, nodeReaders: () => [] }).vitestFiles.includes(pgTest));
  assert.ok(!relatedInputs({ root: REPO, changes: lib }).includes(pgTest), 'CI 的 test-related 沒有傳旗標，行為不變');
  assert.ok(relatedInputs({ root: REPO, changes: lib, includeApiPg: true }).includes(pgTest));
});

test('S3：用真的 computeScope 的流程（暫存 repo 無法算 affected 時範圍無法判斷）不默默通過', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'verify-scope-'));
  try {
    git(dir, 'init', '-q', '-b', 'work');
    writeFileSync(path.join(dir, 'a.txt'), '1');
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'x');
    const s = await computeScope(dir);
    assert.equal(s.mode, 'unknown');
    assert.ok(s.reasons.length > 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('S4：只改 src 或 eslint-rules 的測試檔，也要跑守門測試', () => {
  for (const p of ['src/lib/a.test.ts', 'eslint-rules/x.test.ts']) {
    const s = decideWith(ch(p));
    assert.ok(s.vitestFiles.includes('src/guard.guard.test.ts'), p);
    assert.ok(s.vitestFiles.includes(p), p);
  }
});

test('S5：改到 eslint-rules 或 eslint.config.mjs 時跑完整 lint；其他只 lint 改到的檔', () => {
  assert.equal(decideWith(ch('eslint-rules/custom.js')).lintAll, true);
  assert.equal(decideWith(ch('eslint.config.mjs')).lintAll, true);
  assert.equal(decideWith(ch({ path: 'eslint-rules/old.js', deleted: true })).lintAll, true);
  assert.equal(decideWith(ch('src/lib/a.ts')).lintAll, false);
  const scope = { ...related1, lintAll: true };
  const r = harness({ scope });
  assert.deepEqual(r.calls, ['typecheck', 'vitest:src/a.test.ts', 'node-test:scripts/x.test.mjs', 'lint-full']);
});

test('建議 1：範圍無法判斷時，仍跑已經算得出的有關測試', () => {
  const s = decideWith(ch('package.json', 'src/lib/foo.ts'));
  assert.equal(s.mode, 'unknown');
  assert.deepEqual(s.vitestFiles, ['src/lib/foo.ts', 'src/guard.guard.test.ts']);
});

test('建議 4：lint 的副檔名含 .mts 與 .cts', () => {
  assert.deepEqual(decideWith(ch('scripts/a.mts', 'scripts/b.cts')).lintFiles.sort(), ['scripts/a.mts', 'scripts/b.cts']);
});

// ---- collectChanges：空白檔名、改名、未追蹤 ----
function withRepo(fn) {
  const dir = mkdtempSync(path.join(tmpdir(), 'verify-scope-'));
  try {
    git(dir, 'init', '-q', '-b', 'dev');
    mkdirSync(path.join(dir, 'src'));
    writeFileSync(path.join(dir, 'src', 'a b.ts'), '1');
    writeFileSync(path.join(dir, 'src', 'old.ts'), '1');
    writeFileSync(path.join(dir, 'keep.txt'), '1');
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'base');
    git(dir, 'update-ref', 'refs/remotes/origin/dev', 'HEAD');
    git(dir, 'checkout', '-q', '-b', 'work');
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('collectChanges：檔名有空白也照原樣回報', () => {
  withRepo((dir) => {
    writeFileSync(path.join(dir, 'src', 'a b.ts'), '2');
    writeFileSync(path.join(dir, 'src', 'new file.ts'), '1');
    const paths = collectChanges(dir).changes.map((c) => c.path).sort();
    assert.deepEqual(paths, ['src/a b.ts', 'src/new file.ts']);
  });
});

test('collectChanges：改名算「舊路徑刪掉、新路徑新增」，改名出 src 因此範圍無法判斷', () => {
  withRepo((dir) => {
    mkdirSync(path.join(dir, 'docs'));
    git(dir, 'mv', 'src/old.ts', 'docs/old.ts');
    const got = collectChanges(dir);
    const by = Object.fromEntries(got.changes.map((c) => [c.path, c.deleted]));
    assert.equal(by['src/old.ts'], true);
    assert.equal(by['docs/old.ts'], false);
    assert.equal(decideWith(got.changes).mode, 'unknown');
  });
});

test('建議 4：檔案還在、只是從版控取消追蹤時，不當成刪除', () => {
  withRepo((dir) => {
    git(dir, 'rm', '-q', '--cached', 'src/old.ts');
    const by = Object.fromEntries(collectChanges(dir).changes.map((c) => [c.path, c.deleted]));
    assert.equal(by['src/old.ts'], false);
  });
});

test('建議 2：不再有 VERIFY_BASE_REF：環境變數不能改基準，程式與文件也不再提它', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'verify-scope-'));
  try {
    git(dir, 'init', '-q', '-b', 'dev');
    writeFileSync(path.join(dir, 'a.txt'), '1');
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'base');
    git(dir, 'update-ref', 'refs/remotes/origin/dev', 'HEAD');
    git(dir, 'checkout', '-q', '-b', 'work');
    writeFileSync(path.join(dir, 'b.txt'), '1');
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'c1');
    process.env.VERIFY_BASE_REF = 'HEAD';
    try {
      // 若環境變數有效，基準變成 HEAD，已提交的 b.txt 不會出現；現在它一定要出現
      assert.ok(collectChanges(dir).changes.some((c) => c.path === 'b.txt'));
    } finally {
      delete process.env.VERIFY_BASE_REF;
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  const here = path.dirname(fileURLToPath(import.meta.url));
  for (const f of ['verify-scope.mjs', 'verify-local.mjs', '../verify.sh', '../../docs/agents/implementing.md']) {
    assert.ok(!readFileSync(path.join(here, f), 'utf8').includes('VERIFY_BASE_REF'), f);
  }
});

// ---- verify-local：失敗輸出、中止、找不到指令 ----
const fakeSpawn = (r) => () => r;

test('建議 3：失敗時印原始輸出的最後 20 行', () => {
  const stdout = Array.from({ length: 50 }, (_, i) => `line ${i + 1}`).join('\n');
  const r = realRun({ name: 'vitest', files: ['a.ts'] }, '/x', fakeSpawn({ status: 1, stdout, stderr: '' }));
  assert.equal(r.status, 1);
  const lines = r.output.split('\n');
  assert.ok(lines.includes('line 50') && lines.includes('line 31'));
  assert.ok(!lines.includes('line 30'));
});

test('建議 3：vitest 結束碼 0 但沒有 Test Files 也沒有 No test files，視為失敗', () => {
  const bad = realRun({ name: 'vitest', files: ['a.ts'] }, '/x', fakeSpawn({ status: 0, stdout: 'something odd', stderr: '' }));
  assert.equal(bad.status, 1);
  assert.match(bad.output, /沒有印出測試摘要/);
  assert.equal(realRun({ name: 'vitest', files: ['a.ts'] }, '/x', fakeSpawn({ status: 0, stdout: ' Test Files  1 passed (1)', stderr: '' })).status, 0);
  assert.equal(realRun({ name: 'vitest', files: ['a.ts'] }, '/x', fakeSpawn({ status: 0, stdout: 'No test files found, exiting with code 0', stderr: '' })).status, 0);
  assert.equal(judge({ step: { name: 'lint', files: [] }, status: 0, stdout: 'ok', stderr: '' }).status, 0);
});

test('realRun：子行程被訊號中止時回傳非 0 並寫出訊號', () => {
  const r = realRun({ name: 'node-test', files: ['a.test.mjs'] }, '/x', fakeSpawn({ status: null, signal: 'SIGKILL', stdout: '', stderr: '' }));
  assert.equal(r.status, 1);
  assert.match(r.output, /SIGKILL/);
});

test('realRun：找不到指令時回傳非 0 並寫出原因', () => {
  const r = realRun({ name: 'typecheck' }, '/x', fakeSpawn({ status: null, error: new Error('spawn npm ENOENT'), stdout: null, stderr: null }));
  assert.equal(r.status, 1);
  assert.match(r.output, /ENOENT/);
});

test('realRun：用真的 spawn 跑不存在的指令也回傳非 0', () => {
  const r = realRun({ name: 'node-test', files: ['no-such-file.test.mjs'] }, tmpdir());
  assert.notEqual(r.status, 0);
});

test('runVerify：RESULT 行寫 ran=yes 或 ran=no，完成檢查靠它判斷有沒有跑到測試', () => {
  const none = harness({ scope: { mode: 'none', vitestFiles: [], nodeTests: [], lintFiles: [], reasons: [], message: MSG_NONE } });
  assert.match(none.out.at(-1), /^RESULT mode=none .*ran=no$/);
  assert.match(harness({ scope: related1 }).out.at(-1), /ran=yes$/);
  const empty = [];
  runVerify({ full: false, scope: { ...related1, nodeTests: [], lintFiles: [] }, run: (s) => ({ status: 0, output: s.name === 'vitest' ? 'No test files found' : '' }), log: (l) => empty.push(l) });
  assert.match(empty.at(-1), /ran=no$/);
  assert.match(harness({ full: true, scope: null }).out.at(-1), /ran=yes$/);
});

// ---- verify.sh：傳遞 --full 與合併結束碼（用假的執行器，不跑完整測試）----
function verifyShRun({ args = [], fakeRc = 0, ignoredFile = false }) {
  const dir = mkdtempSync(path.join(tmpdir(), 'verify-sh-'));
  try {
    mkdirSync(path.join(dir, 'scripts', 'ci'), { recursive: true });
    mkdirSync(path.join(dir, 'src'));
    writeFileSync(path.join(dir, 'scripts', 'verify.sh'), readFileSync(path.join(REPO, 'scripts', 'verify.sh'), 'utf8'), { mode: 0o755 });
    writeFileSync(path.join(dir, 'scripts', 'ci', 'verify-local.mjs'), `console.log('ARGS ' + process.argv.slice(2).join(' ')); process.exit(Number(process.env.FAKE_RC));`);
    git(dir, 'init', '-q', '-b', 'work');
    writeFileSync(path.join(dir, '.gitignore'), 'src/ignored.txt\n');
    if (ignoredFile) writeFileSync(path.join(dir, 'src', 'ignored.txt'), 'x');
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'x');
    const r = spawnSync('bash', [path.join(dir, 'scripts', 'verify.sh'), ...args], { cwd: dir, encoding: 'utf8', env: { ...process.env, CI: 'true', FAKE_RC: String(fakeRc) } });
    return { status: r.status, out: r.stdout };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('verify.sh：把 --full 傳給 verify-local.mjs，沒有帶就不傳', () => {
  assert.match(verifyShRun({ args: ['--full'] }).out, /ARGS --full/);
  assert.match(verifyShRun({}).out, /ARGS \n/);
});

test('verify.sh：結束碼是執行結果與被忽略檔案檢查的合併，任何一個失敗就非 0', () => {
  assert.equal(verifyShRun({}).status, 0);
  assert.equal(verifyShRun({ fakeRc: 1 }).status, 1);
  assert.notEqual(verifyShRun({ ignoredFile: true }).status, 0);
  assert.notEqual(verifyShRun({ args: ['--full'], fakeRc: 3, ignoredFile: true }).status, 0);
});
