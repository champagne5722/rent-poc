// test-tmp-root.mjs 與旗標清單的測試（#1457）。單元案例直接呼叫函式；整合案例啟動真的 `node --test --test-global-setup=...`，
// 把 TMPDIR 與監看的資料夾都指到私有資料夾，結果才固定。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { nodeTestFlags, nodeTestGlobs, parseNodeTestFlags, parseNodeTestGlobs } from './node-test-globs.mjs';
import { ROOT_PREFIX, STALE_MS, addedSince, isStrict, snapshot, sweepStaleRoots, watchDirs } from './test-tmp-root.mjs';
import { commandFor, judge, realRun } from './verify-local.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../..');
const SETUP = 'scripts/ci/test-tmp-root.mjs';
const FIX = (name) => path.join(HERE, 'fixtures-test-tmp-root', `${name}.fixture.mjs`);

const privateDir = (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'test-tmp-root-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const rootsIn = (dir) => readdirSync(dir).filter((n) => n.startsWith(ROOT_PREFIX));

// ---- 旗標與清單：只有 package.json 一處 ----

test('parseNodeTestFlags：把 -- 開頭的參數和測試路徑分開，路徑清單不含旗標', () => {
  const script = 'node --test --test-global-setup=a/b.mjs "x/*.test.mjs" \'y/*.test.mjs\' && echo --not-this';
  assert.deepEqual(parseNodeTestFlags(script), ['--test-global-setup=a/b.mjs']);
  assert.deepEqual(parseNodeTestGlobs(script), ['x/*.test.mjs', 'y/*.test.mjs']);
  assert.deepEqual(parseNodeTestFlags('node --test "x/*.test.mjs"'), []);
  assert.throws(() => parseNodeTestGlobs('node --test --test-global-setup=a.mjs'), /沒有測試路徑/);
  assert.throws(() => parseNodeTestFlags('echo hi'), /node --test/);
});

test('package.json 的 test:scripts 帶全域設定旗標，路徑清單不含旗標', () => {
  assert.deepEqual(nodeTestFlags(REPO), [`--test-global-setup=${SETUP}`]);
  assert.ok(nodeTestGlobs(REPO).every((g) => !g.startsWith('--')));
  assert.ok(existsSync(path.join(REPO, SETUP)));
});

test('verify 組出的 node 測試指令，帶的旗標與 npm run test:scripts 同一組', () => {
  const calls = [];
  const spawnFake = (cmd, args) => (calls.push({ cmd, args }), { status: 0, stdout: 'ℹ tests 1\n', stderr: '' });
  realRun({ name: 'node-test', files: nodeTestGlobs(REPO) }, REPO, spawnFake);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].cmd, 'node');
  // 從 package.json 的指令字串直接取出 node 之後的參數，和 verify 組出的逐項比對
  const pkg = JSON.parse(readFileSync(path.join(REPO, 'package.json'), 'utf8'));
  const fromNpm = pkg.scripts['test:scripts'].split('&&')[0].trim().replace(/^node\s+/, '').match(/"[^"]*"|\S+/g).map((x) => x.replace(/^"|"$/g, ''));
  assert.deepEqual(calls[0].args, fromNpm);
  assert.ok(calls[0].args.includes(`--test-global-setup=${SETUP}`));
});

test('commandFor：沒有給旗標時，指令列和以前相同', () => {
  assert.deepEqual(commandFor({ name: 'node-test', files: ['a.test.mjs'] }).args, ['--test', 'a.test.mjs']);
  assert.deepEqual(commandFor({ name: 'node-test', flags: ['--x=1'], files: ['a.test.mjs'] }).args, ['--test', '--x=1', 'a.test.mjs']);
});

test('verify 的輸出過濾：node 測試通過時，殘留警告的每一行都留得下來', () => {
  const stdout = 'ℹ tests 3\nℹ pass 3\nℹ fail 0\n';
  const stderr = '[test-tmp-root] 測試跑完後暫存多了 1 個項目（共用根目錄以外的殘留）：\n[test-tmp-root]   /x/leak-abc\n[test-tmp-root] 本機預設只警告\n';
  const r = judge({ step: { name: 'node-test', files: [] }, status: 0, stdout, stderr });
  assert.equal(r.status, 0);
  assert.match(r.output, /^\[test-tmp-root\]   \/x\/leak-abc$/m);
  assert.match(r.output, /ℹ tests 3/);
});

test('realRun：讀不到 package.json 的旗標時，照舊執行並在輸出最前面印警告', (t) => {
  const dir = privateDir(t);
  const calls = [];
  const spawnFake = (cmd, args) => (calls.push(args), { status: 0, stdout: 'ℹ tests 1\n', stderr: '' });
  const r = realRun({ name: 'node-test', files: ['a.test.mjs'] }, dir, spawnFake);
  assert.deepEqual(calls[0], ['--test', 'a.test.mjs']);
  assert.equal(r.status, 0);
  assert.match(r.output.split('\n')[0], /^警告：讀不到 package\.json 的 node --test 旗標/);
  const ok = realRun({ name: 'node-test', files: nodeTestGlobs(REPO) }, REPO, spawnFake);
  assert.doesNotMatch(ok.output, /警告/);
});

// ---- 單元：掃舊根目錄、快照、嚴格模式 ----

test('sweepStaleRoots：pid 已不存在的刪掉；pid 還活著而且不到 24 小時的留下；名稱不符的不碰', (t) => {
  const base = privateDir(t);
  const dead = path.join(base, `${ROOT_PREFIX}111-aaaa`);
  const live = path.join(base, `${ROOT_PREFIX}222-bbbb`);
  const other = path.join(base, 'skill-flow-keep-me');
  for (const d of [dead, live, other]) mkdirSync(d);
  writeFileSync(path.join(dead, 'f'), 'x');
  const removed = sweepStaleRoots({ base, alive: (pid) => pid === 222 });
  assert.deepEqual(removed, [path.basename(dead)]);
  assert.ok(!existsSync(dead));
  assert.ok(existsSync(live));
  assert.ok(existsSync(other));
});

test('sweepStaleRoots：pid 還活著但超過 24 小時的也刪（pid 可能被別的行程借用）', (t) => {
  const base = privateDir(t);
  const old = path.join(base, `${ROOT_PREFIX}333-cccc`);
  mkdirSync(old);
  const past = new Date(Date.now() - STALE_MS - 60_000);
  utimesSync(old, past, past);
  assert.deepEqual(sweepStaleRoots({ base, alive: () => true }), [path.basename(old)]);
});

test('sweepStaleRoots：名稱符合但是一般檔案或指向別處的連結，不刪', (t) => {
  const base = privateDir(t);
  const file = path.join(base, `${ROOT_PREFIX}444-file`);
  writeFileSync(file, 'x');
  assert.deepEqual(sweepStaleRoots({ base, alive: () => false }), []);
  assert.ok(existsSync(file));
  assert.deepEqual(sweepStaleRoots({ base: path.join(base, 'not-exist') }), []);
});

test('snapshot 與 addedSince：只列新增的項目，根目錄不算', (t) => {
  const dir = privateDir(t);
  mkdirSync(path.join(dir, 'old'));
  const watched = watchDirs({ env: { TEST_TMP_WATCH_DIRS: dir }, base: '/nonexistent' });
  const before = snapshot(watched);
  mkdirSync(path.join(dir, 'new-1'));
  writeFileSync(path.join(dir, 'new-2'), 'x');
  mkdirSync(path.join(dir, `${ROOT_PREFIX}1-x`));
  const added = addedSince(before, snapshot(watched)).map((p) => path.basename(p));
  assert.deepEqual(added, ['new-1', 'new-2']);
});

test('watchDirs：預設是系統暫存加 /tmp，依真實路徑去重複；環境變數可換掉', (t) => {
  const dir = privateDir(t);
  const dirs = watchDirs({ env: {}, base: dir });
  assert.ok(dirs.includes(realpathSync(dir)));
  assert.ok(dirs.includes(realpathSync('/tmp')));
  assert.equal(new Set(dirs).size, dirs.length);
  assert.deepEqual(watchDirs({ env: {}, base: '/tmp' }), [realpathSync('/tmp')]);
  assert.deepEqual(watchDirs({ env: { TEST_TMP_WATCH_DIRS: [dir, dir, '/nonexistent-dir'].join(path.delimiter) }, base: '/tmp' }), [realpathSync(dir)]);
});

test('isStrict：CI=true 或 TEST_TMP_STRICT=1 才判失敗；TEST_TMP_STRICT=0 在 CI 也關掉', () => {
  assert.equal(isStrict({}), false);
  assert.equal(isStrict({ CI: 'true' }), true);
  assert.equal(isStrict({ TEST_TMP_STRICT: '1' }), true);
  assert.equal(isStrict({ CI: 'true', TEST_TMP_STRICT: '0' }), false);
});

// ---- 整合：真的 node --test --test-global-setup ----

function runNodeTest({ fixture, base, env = {}, detached = false }) {
  const clean = { ...process.env };
  for (const key of ['CI', 'TEST_TMP_STRICT', 'TEST_TMP_WATCH_DIRS', 'NODE_TEST_CONTEXT']) delete clean[key];
  const child = spawn(process.execPath, ['--test', `--test-global-setup=${path.join(REPO, SETUP)}`, FIX(fixture)], {
    cwd: REPO,
    detached,
    // TEST_TMP_SWEEP=0：整組結束時不啟動自動清理（#1019），免得測試替身以外的清理碰到真的暫存；要驗證啟動的案例自己覆蓋它。
    env: { ...clean, TMPDIR: base, TEST_TMP_WATCH_DIRS: base, TEST_TMP_SWEEP: '0', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (out += d));
  const done = new Promise((resolve) => child.on('close', (code, signal) => resolve({ code, signal, out })));
  return { child, done };
}

// slow 測試檔：建好暫存後寫 ready 檔，等 release 檔出現才結束。兩個檔都放在私有資料夾的子層，不會被當成殘留。
const slowEnv = (dir) => {
  const control = path.join(dir, 'control');
  mkdirSync(control, { recursive: true });
  return { ready: path.join(control, 'ready'), release: path.join(control, 'release') };
};

const waitFor = async (fn, ms = 30_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return false;
};

test('整組跑完：根目錄整個刪掉，測試在根目錄裡建的暫存一起消失，外面新增 0 個', async (t) => {
  const base = privateDir(t);
  const { code, out } = await runNodeTest({ fixture: 'clean', base, env: { TEST_TMP_STRICT: '1' } }).done;
  assert.equal(code, 0, out);
  assert.deepEqual(readdirSync(base), []);
});

test('測試失敗：結束碼非 0，根目錄照樣刪掉', async (t) => {
  const base = privateDir(t);
  const { code } = await runNodeTest({ fixture: 'failing', base }).done;
  assert.notEqual(code, 0);
  assert.deepEqual(readdirSync(base), []);
});

test('收到 SIGINT：根目錄刪掉，結束碼非 0', async (t) => {
  const base = privateDir(t);
  const ctl = slowEnv(base);
  const { child, done } = runNodeTest({ fixture: 'slow', base, env: { FIXTURE_READY_FILE: ctl.ready, FIXTURE_RELEASE_FILE: ctl.release }, detached: true });
  t.after(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* 已結束 */ } });
  assert.ok(await waitFor(() => existsSync(ctl.ready)), '測試檔沒有開始');
  const [root] = rootsIn(base);
  assert.ok(await waitFor(() => readdirSync(path.join(base, root)).length > 0), '測試沒有把暫存建在根目錄裡');
  process.kill(-child.pid, 'SIGINT');
  const { code, signal } = await done;
  assert.ok(code !== 0 || signal, `被中斷卻回報成功：code=${code}`);
  assert.deepEqual(rootsIn(base), []);
});

test('被 SIGKILL 收掉：這次的根目錄留著（做不到的情況）；下一次開始時掃掉', async (t) => {
  const base = privateDir(t);
  const ctl = slowEnv(base);
  const { child, done } = runNodeTest({ fixture: 'slow', base, env: { FIXTURE_READY_FILE: ctl.ready, FIXTURE_RELEASE_FILE: ctl.release }, detached: true });
  t.after(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* 已結束 */ } });
  assert.ok(await waitFor(() => existsSync(ctl.ready)), '測試檔沒有開始');
  process.kill(-child.pid, 'SIGKILL');
  await done;
  assert.equal(rootsIn(base).length, 1, 'SIGKILL 收不到訊號，根目錄應該還在');
  const { code, out } = await runNodeTest({ fixture: 'clean', base }).done;
  assert.equal(code, 0, out);
  assert.deepEqual(rootsIn(base), [], '舊根目錄應該被掃掉');
});

test('兩條線同時跑：各自的根目錄互不影響，一條跑完不會刪掉另一條還在用的資料夾', async (t) => {
  const base = privateDir(t);
  const ctl = slowEnv(base);
  const slow = runNodeTest({ fixture: 'slow', base, env: { FIXTURE_READY_FILE: ctl.ready, FIXTURE_RELEASE_FILE: ctl.release } });
  assert.ok(await waitFor(() => existsSync(ctl.ready)), '慢的一條沒有開始');
  // 快的一條在慢的一條還卡著的時候開始、跑完；慢的一條要等這裡的斷言做完才放行，所以先後不靠時間
  const fast = await runNodeTest({ fixture: 'clean', base }).done;
  assert.equal(fast.code, 0, fast.out);
  assert.equal(rootsIn(base).length, 1, '另一條線的根目錄被刪掉了');
  writeFileSync(ctl.release, 'go');
  const slowResult = await slow.done;
  assert.equal(slowResult.code, 0, slowResult.out);
  assert.equal(rootsIn(base).length, 0);
});

test('殘留檢查：測試把暫存建在共用根目錄以外，嚴格模式整組失敗並列出名稱；本機預設只警告', async (t) => {
  const base = privateDir(t);
  const strict = await runNodeTest({ fixture: 'leaky', base, env: { TEST_TMP_STRICT: '1' } }).done;
  assert.notEqual(strict.code, 0, strict.out);
  assert.match(strict.out, /共用根目錄以外的殘留/);
  assert.match(strict.out, /leak-/);
  const ci = await runNodeTest({ fixture: 'leaky', base: privateDir(t), env: { CI: 'true' } }).done;
  assert.notEqual(ci.code, 0, 'CI=true 也要判失敗');
  const local = await runNodeTest({ fixture: 'leaky', base: privateDir(t) }).done;
  assert.equal(local.code, 0, local.out);
  assert.match(local.out, /本機預設只警告/);
  const none = await runNodeTest({ fixture: 'clean', base: privateDir(t), env: { TEST_TMP_STRICT: '1' } }).done;
  assert.equal(none.code, 0, none.out);
});

// ---- 整組結束時啟動自動清理（#1019 E4）----

/** 替身清理腳本：被啟動時把收到的參數與 TMPDIR 寫進標記檔，再睡 3 秒（驗證結束的測試不等它）。 */
function stubSweep(dir) {
  const marker = path.join(dir, 'sweep-marker');
  const script = path.join(dir, 'stub-sweep.mjs');
  writeFileSync(script, `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(marker)}, JSON.stringify({ args: process.argv.slice(2), tmpdir: process.env.TMPDIR })); await new Promise((r) => setTimeout(r, 3000));`);
  return { marker, script };
}

test('整組跑完：啟動獨立的清理行程（參數 --background、TMPDIR 是原本的系統暫存），測試不等它跑完', async (t) => {
  const base = privateDir(t);
  const aux = privateDir(t);
  const stub = stubSweep(aux);
  const t0 = Date.now();
  const { code, out } = await runNodeTest({ fixture: 'clean', base, env: { TEST_TMP_SWEEP: '', TEST_TMP_SWEEP_SCRIPT: stub.script, XDG_STATE_HOME: path.join(aux, 'state') } }).done;
  assert.equal(code, 0, out);
  assert.ok(Date.now() - t0 < 2900, '整組不得等清理行程跑完');
  assert.ok(await waitFor(() => existsSync(stub.marker), 5000), '沒有啟動清理');
  const got = JSON.parse(readFileSync(stub.marker, 'utf8'));
  assert.deepEqual(got.args, ['--background']);
  assert.equal(realpathSync(got.tmpdir), realpathSync(base), '清理要對原本的系統暫存，不是已刪掉的共用根目錄');
});

test('整組跑完：CI=true 或 TEST_TMP_SWEEP=0 時不啟動清理；測試失敗時照樣啟動，結果不變', async (t) => {
  const aux = privateDir(t);
  const stub = stubSweep(aux);
  const env = { TEST_TMP_SWEEP: '', TEST_TMP_SWEEP_SCRIPT: stub.script, XDG_STATE_HOME: path.join(aux, 'state') };
  const ci = await runNodeTest({ fixture: 'clean', base: privateDir(t), env: { ...env, CI: 'true' } }).done;
  assert.equal(ci.code, 0, ci.out);
  const off = await runNodeTest({ fixture: 'clean', base: privateDir(t), env: { ...env, TEST_TMP_SWEEP: '0' } }).done;
  assert.equal(off.code, 0, off.out);
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(existsSync(stub.marker), false);
  const failing = await runNodeTest({ fixture: 'failing', base: privateDir(t), env }).done;
  assert.notEqual(failing.code, 0, '清理不得讓失敗變成通過');
  assert.ok(await waitFor(() => existsSync(stub.marker), 5000));
});

test('整組跑完：清理的腳本不存在或啟動失敗，不影響測試通過與否', async (t) => {
  const aux = privateDir(t);
  const env = { TEST_TMP_SWEEP: '', TEST_TMP_SWEEP_SCRIPT: path.join(aux, 'no-such-script.mjs'), XDG_STATE_HOME: path.join(aux, 'state') };
  const ok = await runNodeTest({ fixture: 'clean', base: privateDir(t), env }).done;
  assert.equal(ok.code, 0, ok.out);
});
