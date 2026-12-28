// verify-scope.mjs 與 verify-local.mjs 的測試（#1006）。不依賴這台電腦的狀態：git 用暫存的 repo，指令用假的執行器。
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { MSG_NONE, MSG_UNKNOWN, collectChanges, computeScope, decideScope } from './verify-scope.mjs';
import { nodeTestGlobs, parseNodeTestGlobs } from './node-test-globs.mjs';
import { commandFor, judge, realRun, runVerify, shorten } from './verify-local.mjs';
import { relatedInputs } from './affected.mjs';
import { fileURLToPath } from 'node:url';

const ch = (...paths) => paths.map((p) => (typeof p === 'string' ? { path: p, deleted: false } : p));
// 假的 relatedInputs：回傳「改動的原始檔」加一個固定的守門測試，和 affected.mjs 的行為一致
const related = (changes) => [...changes.filter((c) => !c.deleted && /^src\//.test(c.path)).map((c) => c.path), 'src/guard.guard.test.ts'];
// 假的整組 node 測試清單：真的清單在 package.json 的 test:scripts，下面另有案例對照
const GLOBS = ['scripts/hooks/*.test.mjs', 'scripts/ci/*.test.mjs'];
const decide = (changes, exists = () => false) => decideScope({ changes, related, exists, nodeGlobs: GLOBS });

test('只改文件：不跑畫面測試，但整組 node 測試照跑，不是範圍無法判斷（#1006 審查第 2 輪：不再猜哪些 node 測試有關）', () => {
  const s = decide(ch('docs/agents/implementing.md', 'README.md'));
  assert.equal(s.mode, 'related');
  assert.deepEqual(s.vitestFiles, []);
  assert.deepEqual(s.nodeGlobs, GLOBS);
  assert.equal(s.message, null);
  assert.equal(MSG_NONE, '沒有相關的測試');
});

test('沒有任何改動：沒有相關的測試，也不跑 node 測試', () => {
  const s = decide([]);
  assert.equal(s.mode, 'none');
  assert.equal(s.message, MSG_NONE);
  assert.deepEqual(s.nodeGlobs, []);
});

test('改一般原始檔：vitest 只跑 affected 算出的測試，node 測試整組跑，模式是 related', () => {
  const s = decide(ch('src/lib/foo.ts'));
  assert.equal(s.mode, 'related');
  assert.deepEqual(s.nodeGlobs, GLOBS);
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

test('範圍無法判斷而且沒有改到 vitest 測試檔：不跑任何 vitest 測試（整組 node 測試仍照跑）', () => {
  const s = decide(ch('package.json'));
  assert.equal(s.mode, 'unknown');
  assert.deepEqual(s.vitestFiles, []);
});

test('改到 scripts 的測試檔：用 node --test 跑整組，不交給 vitest', () => {
  const s = decide(ch('scripts/ci/x.test.mjs', 'docs/a.md'));
  assert.equal(s.mode, 'related');
  assert.deepEqual(s.nodeGlobs, GLOBS);
  assert.deepEqual(s.vitestFiles, []);
});

test('改到 scripts 的程式：整組 node 測試照跑；沒有同名測試也不再判成範圍無法判斷（.mjs 的測試都在整組裡）', () => {
  const s = decide(ch('scripts/ci/orphan.mjs'));
  assert.equal(s.mode, 'related');
  assert.deepEqual(s.nodeGlobs, GLOBS);
  assert.deepEqual(s.reasons, []);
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
const related1 = { mode: 'related', vitestFiles: ['src/a.test.ts'], nodeGlobs: GLOBS, shellTests: [], lintFiles: ['src/a.ts'], reasons: [], message: null };

test('runVerify：依序跑型別檢查、改到的測試、改到的檔案的 lint，全部通過時結束碼 0', () => {
  const r = harness({ scope: related1 });
  assert.deepEqual(r.calls, ['typecheck', 'vitest:src/a.test.ts', `node-test:${GLOBS.join(',')}`, 'lint:src/a.ts']);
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
  const r = harness({ scope: { mode: 'none', vitestFiles: [], nodeGlobs: [], shellTests: [], lintFiles: [], reasons: [], message: MSG_NONE } });
  assert.ok(r.out.includes(MSG_NONE));
  assert.deepEqual(r.calls, ['typecheck']);
  assert.equal(r.code, 0);
});

test('runVerify：範圍無法判斷時印出訊息，跑改到的測試檔，並列出原因', () => {
  const r = harness({ scope: { mode: 'unknown', vitestFiles: ['src/a.test.ts'], nodeGlobs: [], shellTests: [], lintFiles: ['src/a.test.ts'], reasons: ['package.json 是共用設定'], message: MSG_UNKNOWN } });
  assert.ok(r.out.includes(MSG_UNKNOWN));
  assert.ok(r.out.some((l) => l.includes('package.json 是共用設定')));
  assert.deepEqual(r.calls, ['typecheck', 'vitest:src/a.test.ts', 'lint:src/a.test.ts']);
  assert.equal(r.code, 0);
});

test('runVerify：範圍無法判斷時，改到的測試失敗仍然結束碼非 0', () => {
  const r = harness({ scope: { mode: 'unknown', vitestFiles: ['src/a.test.ts'], nodeGlobs: [], shellTests: [], lintFiles: [], reasons: [], message: MSG_UNKNOWN }, results: { vitest: 1 } });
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
  const code = runVerify({ full: false, scope: { ...related1, nodeGlobs: [], lintFiles: [] }, run: (s) => ({ status: 0, output: s.name === 'vitest' ? 'No test files found, exiting with code 0' : '' }), log: (l) => out.push(l) });
  assert.equal(code, 0);
  assert.ok(out.includes(MSG_NONE));
});

test('commandFor：有關的測試用 vitest related，lint 只收指定的檔並略過被忽略的檔，完整模式不帶檔案', () => {
  assert.deepEqual(commandFor({ name: 'vitest', files: ['a.ts'] }).args.slice(0, 3), ['vitest', 'related', '--run']);
  assert.ok(commandFor({ name: 'vitest', files: ['a.ts'] }).args.includes('a.ts'));
  const lint = commandFor({ name: 'lint', files: ['a.ts'] }).args;
  assert.ok(!lint.includes('--max-warnings=0') && lint.includes('--no-warn-ignored') && lint.at(-1) === 'a.ts');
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
const decideWith = (changes, { exists = () => false, relatedFn = related } = {}) => decideScope({ changes, related: relatedFn, exists, nodeGlobs: GLOBS });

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
  assert.equal(decideWith(ch({ path: 'docs/old.md', deleted: true })).mode, 'related');
  assert.notEqual(decideWith(ch({ path: 'src/lib/old.test.ts', deleted: true })).mode, 'unknown');
});

test('S2：改到工作習慣環境的檔（skill-map.json、README、.claude、AGENTS.md、docs/agents），整組 node 測試都跑，不靠猜', () => {
  for (const p of ['docs/agents/implementing.md', 'scripts/hooks/skill-flow/skill-map.json', 'AGENTS.md', '.claude/settings.json', 'scripts/hooks/skill-flow/README.md']) {
    const s = decideWith(ch(p));
    assert.equal(s.mode, 'related', p);
    assert.deepEqual(s.nodeGlobs, GLOBS, p);
  }
});

test('S2：改到 scripts 的程式，整組 node 測試都跑', () => {
  const s = decideWith(ch('scripts/ci/plan.mjs'));
  assert.equal(s.mode, 'related');
  assert.deepEqual(s.nodeGlobs, GLOBS);
});

test('shell 測試：改到 .sh 或它的測試時跑對應的那一個；對不到的 .sh 說明要另跑 npm run test:scripts，並判成範圍無法判斷', () => {
  const has = (p) => ['scripts/heavy.test.sh', 'scripts/scratch-data.test.sh', 'scripts/pg-test.test.sh'].includes(p);
  const cases = [
    ['scripts/heavy.sh', 'scripts/heavy.test.sh'],
    ['scripts/heavy.test.sh', 'scripts/heavy.test.sh'],
    ['scripts/lib/scratch-data.sh', 'scripts/scratch-data.test.sh'],
    ['scripts/scratch-data.test.sh', 'scripts/scratch-data.test.sh'],
    ['scripts/pg-test.sh', 'scripts/pg-test.test.sh'],
    ['scripts/lib/pg-test-container.sh', 'scripts/pg-test.test.sh'],
    ['scripts/demo-backfill/rehearse-local.sh', 'scripts/pg-test.test.sh'],
    ['scripts/demo-reset/rehearse-local.sh', 'scripts/pg-test.test.sh'],
  ];
  for (const [file, shell] of cases) {
    const s = decideWith(ch(file), { exists: has });
    assert.deepEqual(s.shellTests, [shell], file);
    assert.equal(s.mode, 'related', file);
  }
  const two = decideWith(ch('scripts/heavy.sh', 'scripts/heavy.test.sh', 'scripts/pg-test.sh'), { exists: has });
  assert.deepEqual([...two.shellTests].sort(), ['scripts/heavy.test.sh', 'scripts/pg-test.test.sh']);
  const orphan = decideWith(ch('scripts/verify.sh'), { exists: has });
  assert.equal(orphan.mode, 'unknown');
  assert.deepEqual(orphan.shellTests, []);
  assert.ok(orphan.reasons.some((r) => r.includes('scripts/verify.sh') && r.includes('npm run test:scripts')));
  assert.deepEqual(orphan.nodeGlobs, GLOBS, '範圍無法判斷時，整組 node 測試仍然照跑');
  const missing = decideWith(ch('scripts/heavy.sh'), { exists: () => false });
  assert.equal(missing.mode, 'unknown', '對應的 shell 測試檔不存在時，不默默通過');
});

test('改到 scripts 以外的 .sh（deploy/smoke-test.sh）：對應 pg-test.test.sh 的清理案例，同樣跑它', () => {
  const s = decideWith(ch('deploy/smoke-test.sh'), { exists: (p) => p === 'scripts/pg-test.test.sh' });
  assert.deepEqual(s.shellTests, ['scripts/pg-test.test.sh']);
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
  assert.ok(decideScope({ changes: lib, related: (c, o) => relatedInputs({ root: REPO, changes: c, ...o }), exists: () => false, nodeGlobs: GLOBS }).vitestFiles.includes(pgTest));
  const ui = ch('src/components/shell/Foo.tsx');
  assert.ok(!decideScope({ changes: ui, related: (c, o) => relatedInputs({ root: REPO, changes: ui, ...o }), exists: () => false, nodeGlobs: GLOBS }).vitestFiles.includes(pgTest));
  assert.ok(!relatedInputs({ root: REPO, changes: lib }).includes(pgTest), 'CI 的 test-related 沒有傳旗標，行為不變');
  assert.ok(relatedInputs({ root: REPO, changes: lib, includeApiPg: true }).includes(pgTest));
});

test('computeScope：暫存 repo 沒有 origin/dev，讀不到改動清單，範圍無法判斷，不默默通過', async () => {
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
  assert.deepEqual(r.calls, ['typecheck', 'vitest:src/a.test.ts', `node-test:${GLOBS.join(',')}`, 'lint-full']);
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

test('runVerify：RESULT 行寫出實際使用的 Node 版本，不是呼叫的人指定的版本（PE-RENT-016）', () => {
  const out = [];
  const scope = { mode: 'none', vitestFiles: [], nodeGlobs: [], shellTests: [], lintFiles: [], reasons: [], message: MSG_NONE };
  runVerify({ full: false, scope, run: () => ({ status: 0, output: '' }), log: (l) => out.push(l), nodeVersion: 'v22.24.0' });
  assert.match(out.at(-1), /^RESULT mode=none .* node=v22\.24\.0 ran=no$/);
  // 沒有指定時取執行 verify 的那個 Node
  const real = [];
  runVerify({ full: false, scope, run: () => ({ status: 0, output: '' }), log: (l) => real.push(l) });
  assert.ok(real.at(-1).includes(` node=${process.version} `));
});

test('runVerify：RESULT 行寫 ran=yes 或 ran=no，完成檢查靠它判斷有沒有跑到測試', () => {
  const none = harness({ scope: { mode: 'none', vitestFiles: [], nodeGlobs: [], shellTests: [], lintFiles: [], reasons: [], message: MSG_NONE } });
  assert.match(none.out.at(-1), /^RESULT mode=none .*ran=no$/);
  assert.match(harness({ scope: related1 }).out.at(-1), /ran=yes$/);
  const empty = [];
  runVerify({ full: false, scope: { ...related1, nodeGlobs: [], lintFiles: [] }, run: (s) => ({ status: 0, output: s.name === 'vitest' ? 'No test files found' : '' }), log: (l) => empty.push(l) });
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

// ---- #1006 審查第 2 輪：整組 node 測試、shell 測試、真的 repo 案例 ----
const REAL_GLOBS = ['scripts/hooks/*.test.mjs', 'scripts/ci/*.test.mjs', 'scripts/demo-reset/*.test.mjs'];

test('整組 node 測試的清單只有一份定義：package.json 的 test:scripts；verify 與 npm run test:scripts 用同一份', () => {
  assert.deepEqual(nodeTestGlobs(REPO), REAL_GLOBS);
  const pkg = JSON.parse(readFileSync(path.join(REPO, 'package.json'), 'utf8'));
  for (const g of REAL_GLOBS) assert.ok(pkg.scripts['test:scripts'].includes(`"${g}"`), g);
  assert.deepEqual(parseNodeTestGlobs(pkg.scripts['test:scripts']), REAL_GLOBS);
  // node --test 的指令列從同一份清單組出來
  assert.deepEqual(commandFor({ name: 'node-test', files: nodeTestGlobs(REPO) }).args, ['--test', ...REAL_GLOBS]);
});

test('parseNodeTestGlobs：取 node --test 到第一個 && 之間的參數，引號內外都認；格式不對時丟出例外', () => {
  assert.deepEqual(parseNodeTestGlobs('node --test "a/*.test.mjs" \'b/*.test.mjs\' c.test.mjs && scripts/x.test.sh'), ['a/*.test.mjs', 'b/*.test.mjs', 'c.test.mjs']);
  assert.throws(() => parseNodeTestGlobs('vitest run'), /test:scripts/);
  assert.throws(() => parseNodeTestGlobs('node --test && echo'), /沒有測試路徑/);
  assert.throws(() => nodeTestGlobs(tmpdir()), /package\.json/);
});

test('真的 repo 案例：改畫面字串、e2e/helpers、docs/deployment.md、node 測試檔、新增根目錄項目，選到的範圍都含整組 node 測試', () => {
  const real = (changes) => decideScope({ changes, related: (c, o) => relatedInputs({ root: REPO, changes: c, ...o }), exists: () => false, nodeGlobs: nodeTestGlobs(REPO) });
  const cases = {
    畫面字串: 'src/components/page/EmptyState.tsx',
    'e2e/helpers': 'e2e/helpers/auth.ts',
    部署文件: 'docs/deployment.md',
    'node 測試檔': 'scripts/ci/plan.test.mjs',
    新增根目錄項目: 'NEW-ROOT-ITEM.md',
  };
  for (const [name, file] of Object.entries(cases)) {
    const s = real(ch(file));
    assert.deepEqual(s.nodeGlobs, REAL_GLOBS, name);
    assert.notEqual(s.mode, 'none', name);
  }
});

test('computeScope 的整條流程（暫存 repo，有 origin/dev）：新增根目錄項目時，範圍含整組 node 測試', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'verify-scope-'));
  try {
    git(dir, 'init', '-q', '-b', 'dev');
    writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts: { 'test:scripts': 'node --test "scripts/*.test.mjs" && scripts/a.test.sh' } }));
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'base');
    git(dir, 'update-ref', 'refs/remotes/origin/dev', 'HEAD');
    git(dir, 'checkout', '-q', '-b', 'work');
    writeFileSync(path.join(dir, 'NEW-ROOT-ITEM.md'), 'x');
    const s = await computeScope(dir);
    assert.deepEqual(s.nodeGlobs, ['scripts/*.test.mjs']);
    assert.equal(s.mode, 'related');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('讀不到整組 node 測試的清單時：範圍無法判斷並寫原因，不默默通過', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'verify-scope-'));
  try {
    git(dir, 'init', '-q', '-b', 'dev');
    writeFileSync(path.join(dir, 'a.txt'), '1');
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'base');
    git(dir, 'update-ref', 'refs/remotes/origin/dev', 'HEAD');
    git(dir, 'checkout', '-q', '-b', 'work');
    writeFileSync(path.join(dir, 'b.txt'), '1');
    const s = await computeScope(dir);
    assert.equal(s.mode, 'unknown');
    assert.ok(s.reasons.some((r) => r.includes('test:scripts')));
    assert.ok(s.reasons.some((r) => r.includes('npm run test:scripts')), '寫出要另跑哪一個指令');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('runVerify：node 測試與 shell 測試各一個步驟，shell 測試失敗時結束碼非 0，其餘項照跑', () => {
  const scope = { ...related1, shellTests: ['scripts/heavy.test.sh', 'scripts/pg-test.test.sh'] };
  const r = harness({ scope });
  assert.deepEqual(r.calls, ['typecheck', 'vitest:src/a.test.ts', `node-test:${GLOBS.join(',')}`, 'shell-test:scripts/heavy.test.sh', 'shell-test:scripts/pg-test.test.sh', 'lint:src/a.ts']);
  const failing = [];
  const code = runVerify({ full: false, scope, run: (st) => (failing.push(st.name), { status: st.name === 'shell-test' ? 1 : 0, output: '' }), log: () => {} });
  assert.notEqual(code, 0);
  assert.equal(failing.length, 6);
});

test('runVerify：範圍無法判斷時，整組 node 測試仍然跑，ran=yes', () => {
  const out = [];
  const calls = [];
  runVerify({ full: false, scope: { mode: 'unknown', vitestFiles: [], nodeGlobs: GLOBS, shellTests: [], lintFiles: [], reasons: ['x'], message: MSG_UNKNOWN }, run: (st) => (calls.push(st.name), { status: 0, output: '' }), log: (l) => out.push(l) });
  assert.ok(calls.includes('node-test'));
  assert.match(out.at(-1), /ran=yes$/);
});

test('commandFor：shell 測試用 bash 跑那一個檔', () => {
  assert.deepEqual(commandFor({ name: 'shell-test', files: ['scripts/heavy.test.sh'] }), { cmd: 'bash', args: ['scripts/heavy.test.sh'], keep: { grep: /^FAIL|通過 \d+，失敗 \d+/ } });
});

test('judge：node 測試結束碼 0 但沒有摘要（# tests 或 ℹ tests）時視為失敗；有摘要時通過', () => {
  const step = { name: 'node-test', files: GLOBS };
  const bad = judge({ step, status: 0, stdout: 'hello', stderr: '' });
  assert.equal(bad.status, 1);
  assert.match(bad.output, /沒有印出測試摘要/);
  assert.equal(judge({ step, status: 0, stdout: 'ℹ tests 12\nℹ pass 12\nℹ fail 0', stderr: '' }).status, 0);
  assert.equal(judge({ step, status: 0, stdout: '# tests 12\n# pass 12\n# fail 0', stderr: '' }).status, 0);
  assert.equal(judge({ step, status: 1, stdout: 'ℹ tests 12\nℹ fail 1', stderr: '' }).status, 1);
});

test('judge：shell 測試結束碼 0 但沒有「通過 N，失敗 M」時視為失敗', () => {
  const step = { name: 'shell-test', files: ['scripts/heavy.test.sh'] };
  assert.equal(judge({ step, status: 0, stdout: '', stderr: '' }).status, 1);
  assert.equal(judge({ step, status: 0, stdout: '通過 68，失敗 0', stderr: '' }).status, 0);
});

test('verify.sh 檔頭寫的是整組 node 測試，不再寫「至少跑改到的測試檔」', () => {
  const head = readFileSync(path.join(REPO, 'scripts', 'verify.sh'), 'utf8').split('\n').slice(0, 8).join('\n');
  assert.ok(head.includes('整組 node 測試'), head);
  assert.ok(!head.includes('至少跑改到的測試檔'), head);
});

// ---- #1006 第 3 輪 ----
test('第 3 輪必改 1：兩個 shell 測試各有自己的結果，第一個失敗、第二個通過時結束碼非 0，RESULT 行各自列出', () => {
  const scope = { ...related1, vitestFiles: [], lintFiles: [], nodeGlobs: [], shellTests: ['scripts/heavy.test.sh', 'scripts/pg-test.test.sh'] };
  const out = [];
  const code = runVerify({ full: false, scope, run: (st) => ({ status: st.files?.[0] === 'scripts/heavy.test.sh' ? 1 : 0, output: '' }), log: (l) => out.push(l) });
  assert.notEqual(code, 0);
  const result = out.at(-1);
  assert.match(result, /shell-test-heavy=1/);
  assert.match(result, /shell-test-pg-test=0/);
  const reversed = runVerify({ full: false, scope, run: (st) => ({ status: st.files?.[0] === 'scripts/pg-test.test.sh' ? 1 : 0, output: '' }), log: () => {} });
  assert.notEqual(reversed, 0);
});

test('第 3 輪建議：heavy-orphans.sh 對應 heavy.test.sh；新增或改到不在對應表的 .test.sh 時列出原因', () => {
  const has = () => true;
  assert.deepEqual(decideWith(ch('scripts/heavy-orphans.sh'), { exists: has }).shellTests, ['scripts/heavy.test.sh']);
  const s = decideWith(ch('scripts/new-thing.test.sh'), { exists: has });
  assert.equal(s.mode, 'unknown');
  assert.ok(s.reasons.some((r) => r.includes('scripts/new-thing.test.sh') && r.includes('npm run test:scripts')));
});

test('第 3 輪必改 2：失敗時先印摘要行，再印最後 20 行（明細很長時摘要不被截掉）', () => {
  const stderr = ['FAIL a.test.ts', ...Array.from({ length: 60 }, (_, i) => `detail ${i}`)].join('\n');
  const r = judge({ step: { name: 'vitest', files: ['a'] }, status: 1, stdout: ' Test Files  1 failed (1)\n      Tests  2 failed (5)', stderr });
  const lines = r.output.split('\n');
  assert.ok(lines.includes(' Test Files  1 failed (1)') || lines.some((l) => l.includes('Test Files  1 failed')));
  assert.ok(lines.some((l) => l.includes('FAIL a.test.ts')), '摘要行含 FAIL');
  assert.ok(lines.includes('detail 59'));
  const tsc = judge({ step: { name: 'typecheck' }, status: 2, stdout: '', stderr: Array.from({ length: 30 }, (_, i) => `err ${i}`).join('\n') });
  assert.ok(tsc.output.includes('err 29'));
});
