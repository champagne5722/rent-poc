// 測試暫存的自動清理（#1019 驗收條件 E）的測試。
// 全部用私有的暫存資料夾與替身（行程查詢、時間），不依賴真的 lsof，也不碰真的系統暫存。
// 要驗證 os.tmpdir() 樣式的範例文字，用字串組合出來，避免這個檔案本身被當成樣式來源。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { ROOT_PREFIX } from './test-tmp-root.mjs';
import {
  HARD_CAP_MS,
  LOCK_STALE_MS,
  LOG_MAX_LINES,
  MIN_AGE_MS,
  MIN_INTERVAL_MS,
  acquireLock,
  appendLog,
  busyNames,
  cli,
  deriveTmpPatterns,
  formatLine,
  launchSweep,
  logPath,
  matchesAny,
  patternsFromText,
  runSweep,
  REFUSED_SHARED_TMP,
  isSharedTmp,
  stateDir,
  sweepTmp,
  templateToPattern,
} from './test-tmp-sweep.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../..');
const SCRIPT = path.join(HERE, 'test-tmp-sweep.mjs');

const HOUR = 60 * 60 * 1000;
const NOW = 1_800_000_000_000;
const TD = 'os.' + 'tmpdir()'; // 範例文字裡的 os.tmpdir()，拆開寫

const priv = (t, label = 'tts') => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `test-tmp-sweep-${label}-`)));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

/** 在 base 建一個資料夾，裡面一個檔；mtime 設成 now 往前 ageMs。 */
function mk(base, name, { ageMs = 5 * HOUR, now = NOW, inner = 'f.txt' } = {}) {
  const dir = path.join(base, name);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, inner);
  fs.writeFileSync(file, 'x');
  age(dir, ageMs, now);
  return dir;
}
function age(p, ageMs, now = NOW) {
  const d = new Date(now - ageMs);
  for (const f of fs.readdirSync(p, { withFileTypes: true })) if (f.isFile()) fs.utimesSync(path.join(p, f.name), d, d);
  fs.utimesSync(p, d, d);
}

const PATS = [templateToPattern('wt-sweep-'), templateToPattern('skill-flow-${name}-'), templateToPattern('scratch-test.', '[A-Za-z0-9]{6}')];
const MANY = Array.from({ length: 100 }, (_, i) => `/usr/lib/x${i}`);
const base0 = { patterns: PATS, now: () => NOW, uid: process.getuid(), openPaths: () => MANY, minTrusted: 50 };

// ---------------- E2 推導樣式

test('E2 樣式：path.join、字串相加、模板字串三種寫法都推得出；${…} 當成一段英數、_、.、-', () => {
  const src = [
    `mkdtempSync(path.join(${TD}, 'wt-sweep-'))`,
    `mkdtemp(path.join(tmpdir(), \`skill-flow-\${name}-\`))`,
    `mkdtempSync(${TD} + '/plus-case-')`,
    `mkdtempSync(\`\${${TD}}/tpl-case-\${n}-\`)`,
  ].join('\n');
  const names = patternsFromText(src).map((p) => p.source).sort();
  assert.deepEqual(names, ['plus-case-', 'skill-flow-${name}-', 'tpl-case-${n}-', 'wt-sweep-']);
  const p = templateToPattern('skill-flow-${name}-');
  assert.ok(p.re.test('skill-flow-a_b.c-9-Ab12Zz'));
  assert.ok(p.re.test('skill-flow-1110-x-y-Ab12Zz'));
  assert.ok(!p.re.test('skill-flow-a-Ab12Z')); // 尾碼不足 6
  assert.ok(!p.re.test('skill-flow-a-Ab12Zzz')); // 尾碼超過 6
  assert.ok(!p.re.test('other-skill-flow-a-Ab12Zz')); // 要從頭比對
});

test('E2 樣式：巢狀大括號的 ${…} 算一段；固定開頭少於 4 個字元的不納入；多層路徑與變數不納入', () => {
  assert.ok(templateToPattern('abc-'), '固定開頭恰好 4 個字元要納入');
  assert.equal(templateToPattern('abc'), null); // 3 個字元
  assert.equal(templateToPattern('rp-'), null);
  assert.equal(templateToPattern('${x}-long-prefix-'), null); // 固定開頭是空的
  const nested = templateToPattern('case-${a ? `${b}` : c}-');
  assert.ok(nested.re.test('case-abc-Ab12Zz'));
  assert.equal(nested.fixed, 'case-');
  const src = [`path.join(${TD}, 'outer', 'inner-')`, `path.join(${TD}, prefix)`, `path.join(${TD}, 'ab-')`].join('\n');
  assert.deepEqual(patternsFromText(src), []);
});

test('E2 樣式：shell 的 mktemp -d "${TMPDIR:-/tmp}/<名稱>.XXXXXX" 推得出；放在別處的不算', () => {
  const sh = ['TMP=$(mktemp -d "${TMPDIR:-/tmp}/scratch-test.XXXXXX")', 'CASE=$(mktemp -d "$TMP/case.XXXXXX")', 'X=$(mktemp -d "${TMPDIR:-/tmp}/ab.XXXXXX")'].join('\n');
  const got = patternsFromText(sh, { shell: true });
  assert.deepEqual(got.map((p) => p.source), ['scratch-test.']);
  assert.ok(got[0].re.test('scratch-test.Ab12Zz'));
  assert.ok(!got[0].re.test('scratch-testAb12Zz'));
});

test('E2 推導：只讀測試檔與檔名含 kit 的 .mjs、.ts；跳過 node_modules；不另立手寫清單', (t) => {
  const root = priv(t, 'derive');
  const put = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  };
  const line = (n) => `mkdtempSync(path.join(${TD}, '${n}'))`;
  put('a/x.test.mjs', line('from-test-mjs-'));
  put('a/x.test.js', line('from-test-js-'));
  put('a/x.test.ts', line('from-test-ts-'));
  put('a/x.test.tsx', line('from-test-tsx-'));
  put('a/some-kit.mjs', line('from-kit-mjs-'));
  put('a/some-kit.ts', line('from-kit-ts-'));
  put('a/x.test.sh', 'D=$(mktemp -d "${TMPDIR:-/tmp}/from-sh-test.XXXXXX")');
  put('a/not-a-test.mjs', line('from-plain-source-'));
  put('a/kit.md', line('from-md-kit-'));
  put('node_modules/pkg/y.test.mjs', line('from-node-modules-'));
  put('.git/z.test.mjs', line('from-dot-git-'));
  const got = deriveTmpPatterns(root).map((p) => p.source).sort();
  assert.deepEqual(got, ['from-kit-mjs-', 'from-kit-ts-', 'from-sh-test.', 'from-test-js-', 'from-test-mjs-', 'from-test-ts-', 'from-test-tsx-']);
});

test('E2 推導：真的 checkout 推得出樣式，而且每個樣式的固定開頭至少 4 個字元', () => {
  const pats = deriveTmpPatterns(REPO);
  assert.ok(pats.length > 20, `只推出 ${pats.length} 種`);
  assert.ok(pats.every((p) => p.fixed.length >= 4));
  // 已知存在於 repo 測試裡的幾種
  assert.ok(matchesAny('wt-sweep-Ab12Zz', pats));
  assert.ok(matchesAny('verify-scope-Ab12Zz', pats));
  assert.ok(matchesAny('scratch-test.Ab12Zz', pats));
  assert.ok(!matchesAny('com.apple.something', pats));
  assert.ok(!matchesAny('wt-sweep-Ab12Zz.log', pats));
});

// ---------------- E1 條件

test('E1 刪：名稱符合、自己的真資料夾、整棵樹超過 1 小時、沒有行程用 → 刪', (t) => {
  const base = priv(t);
  mk(base, 'wt-sweep-Ab12Zz');
  mk(base, 'skill-flow-case-9-Qq99ZZ');
  mk(base, 'scratch-test.aBcDeF');
  const r = sweepTmp({ ...base0, base });
  assert.deepEqual(r.deleted.sort(), ['scratch-test.aBcDeF', 'skill-flow-case-9-Qq99ZZ', 'wt-sweep-Ab12Zz']);
  assert.deepEqual(fs.readdirSync(base), []);
});

test('E1 名稱不符合樣式的任何東西都不動（含尾碼長度不對、別的程式的資料夾）', (t) => {
  const base = priv(t);
  for (const n of ['wt-sweep-Ab12', 'wt-sweep-Ab12Zzz', 'other-thing', 'com.apple.x', 'mine', 'wt-sweep-']) mk(base, n);
  const r = sweepTmp({ ...base0, base });
  assert.deepEqual(r.deleted, []);
  assert.equal(r.candidates, 0);
  assert.equal(fs.readdirSync(base).length, 6);
});

test('E1 不是真的資料夾：一般檔案與符號連結不刪，連結指向的東西也不動', (t) => {
  const base = priv(t);
  const outside = priv(t, 'outside');
  fs.writeFileSync(path.join(outside, 'keep.txt'), 'k');
  age(outside, 9 * HOUR);
  fs.symlinkSync(outside, path.join(base, 'wt-sweep-LnK123'));
  fs.writeFileSync(path.join(base, 'wt-sweep-FiLe12'), 'x');
  fs.utimesSync(path.join(base, 'wt-sweep-FiLe12'), new Date(NOW - 9 * HOUR), new Date(NOW - 9 * HOUR));
  const r = sweepTmp({ ...base0, base });
  assert.deepEqual(r.deleted, []);
  assert.equal(r.skipped['不是資料夾或是符號連結'], 2);
  assert.ok(fs.existsSync(path.join(outside, 'keep.txt')));
  assert.ok(fs.lstatSync(path.join(base, 'wt-sweep-LnK123')).isSymbolicLink());
});

test('E1 擁有者不是自己：不刪', (t) => {
  const base = priv(t);
  mk(base, 'wt-sweep-Ab12Zz');
  const r = sweepTmp({ ...base0, base, uid: process.getuid() + 1 });
  assert.deepEqual(r.deleted, []);
  assert.equal(r.skipped['擁有者不是自己'], 1);
  assert.equal(fs.readdirSync(base).length, 1);
});

test('E1 修改時間：最上層剛好 1 小時整不刪；整棵樹裡有一個檔案不到 1 小時也不刪', (t) => {
  const base = priv(t);
  mk(base, 'wt-sweep-Edge11', { ageMs: MIN_AGE_MS }); // 剛好 1 小時：不是「超過」
  const deep = mk(base, 'wt-sweep-Deep11', { ageMs: 5 * HOUR });
  fs.mkdirSync(path.join(deep, 'a', 'b'), { recursive: true });
  const fresh = path.join(deep, 'a', 'b', 'fresh.txt');
  fs.writeFileSync(fresh, 'x');
  fs.utimesSync(fresh, new Date(NOW - 10 * 60 * 1000), new Date(NOW - 10 * 60 * 1000));
  // 目錄本身都舊，只有深處的檔案新
  for (const d of [path.join(deep, 'a', 'b'), path.join(deep, 'a'), deep]) fs.utimesSync(d, new Date(NOW - 5 * HOUR), new Date(NOW - 5 * HOUR));
  mk(base, 'wt-sweep-Old111', { ageMs: MIN_AGE_MS + 1000 });
  const r = sweepTmp({ ...base0, base });
  assert.deepEqual(r.deleted, ['wt-sweep-Old111']);
  assert.equal(r.skipped['太新'], 2);
});

test('E1 使用中：有行程開著裡面的檔案，或以它（或它的子層）為工作目錄，不刪；別的資料夾照刪', (t) => {
  const base = priv(t);
  const a = mk(base, 'wt-sweep-OpenFi');
  const b = mk(base, 'wt-sweep-CwdDir');
  mk(base, 'wt-sweep-Free11');
  fs.mkdirSync(path.join(b, 'sub'));
  const open = [...MANY, path.join(a, 'f.txt'), path.join(b, 'sub')];
  const r = sweepTmp({ ...base0, base, openPaths: () => open });
  assert.deepEqual(r.deleted, ['wt-sweep-Free11']);
  assert.equal(r.skipped['使用中'], 2);
  assert.ok(fs.existsSync(a) && fs.existsSync(b));
});

test('E1 使用中：路徑用真實路徑（例如 macOS 的 /private/var）回報時也認得；名稱只差前綴的不誤判', (t) => {
  assert.deepEqual([...busyNames(['/private/var/x/wt-sweep-A/f', '/private/var/x/wt-sweep-AB'], ['/var/x', '/private/var/x'])].sort(), ['wt-sweep-A', 'wt-sweep-AB']);
  assert.deepEqual([...busyNames(['/private/var/xy/wt-sweep-A/f'], ['/private/var/x'])], []);
  const base = priv(t);
  const link = path.join(priv(t, 'alias'), 'alias');
  fs.symlinkSync(base, link);
  const d = mk(base, 'wt-sweep-RealPa');
  const r = sweepTmp({ ...base0, base: link, openPaths: () => [...MANY, path.join(d, 'f.txt')] });
  assert.deepEqual(r.deleted, []);
  assert.equal(r.skipped['使用中'], 1);
});

// ---------------- E3 查不到行程

test('E3 查不到行程（回 null、丟例外、輸出少到不可信）：一個都不刪', (t) => {
  const base = priv(t);
  mk(base, 'wt-sweep-Ab12Zz');
  mk(base, 'wt-sweep-Cd34Yy');
  for (const openPaths of [() => null, () => { throw new Error('沒有 lsof'); }, () => [], () => MANY.slice(0, 49)]) {
    const r = sweepTmp({ ...base0, base, openPaths });
    assert.deepEqual(r.deleted, []);
    assert.equal(r.skipped['查不到行程'], 2);
    assert.equal(fs.readdirSync(base).length, 2);
  }
  assert.equal(sweepTmp({ ...base0, base, openPaths: () => MANY.slice(0, 50) }).deleted.length, 2);
});

// ---------------- E6 不動到的東西

test('E6 rent-poc-test-run-* 根目錄、不符合樣式的東西一律不動，即使名稱剛好符合某個樣式', (t) => {
  const base = priv(t);
  mk(base, `${ROOT_PREFIX}123-Ab12Zz`);
  mk(base, 'unrelated-dir');
  const greedy = [{ source: 'x', fixed: 'rent', re: /^rent-poc-test-run-.*$/ }, ...PATS];
  const r = sweepTmp({ ...base0, base, patterns: greedy });
  assert.deepEqual(r.deleted, []);
  assert.equal(fs.readdirSync(base).length, 2);
  assert.equal(matchesAny(`${ROOT_PREFIX}1-Ab12Zz`, greedy), false);
});

test('E6 只看第一層：樣式資料夾裡面的同名子資料夾不是對象；dry-run 不刪', (t) => {
  const base = priv(t);
  const outer = mk(base, 'unrelated-dir');
  mk(outer, 'wt-sweep-Inner1');
  assert.deepEqual(sweepTmp({ ...base0, base }).deleted, []);
  mk(base, 'wt-sweep-Ab12Zz');
  const dry = sweepTmp({ ...base0, base, dryRun: true });
  assert.deepEqual(dry.wouldDelete, ['wt-sweep-Ab12Zz']);
  assert.deepEqual(dry.deleted, []);
  assert.ok(fs.existsSync(path.join(base, 'wt-sweep-Ab12Zz')));
});

// ---------------- E4 不擋人

test('E4 上限：超過期限就停，剩下的算「超過時間上限」，留到下次', (t) => {
  const base = priv(t);
  for (const n of ['wt-sweep-A11111', 'wt-sweep-B22222', 'wt-sweep-C33333', 'wt-sweep-D44444']) mk(base, n);
  let t0 = NOW;
  const r = sweepTmp({
    ...base0,
    base,
    now: () => t0,
    deadline: NOW + 1000,
    removeTree: (p) => {
      fs.rmSync(p, { recursive: true, force: true });
      t0 += 600; // 每刪一個花 600 毫秒：刪完 2 個就超過期限
    },
  });
  assert.equal(r.deleted.length, 2);
  assert.equal(r.skipped['超過時間上限'], 2);
  assert.equal(r.aborted, true);
  assert.equal(fs.readdirSync(base).length, 2);
});

test('E4 上限是 90 秒、鎖失效是 10 分鐘、間隔是 15 分鐘、年齡是 1 小時', () => {
  assert.equal(HARD_CAP_MS, 90_000);
  assert.equal(LOCK_STALE_MS, 10 * 60_000);
  assert.equal(MIN_INTERVAL_MS, 15 * 60_000);
  assert.equal(MIN_AGE_MS, 60 * 60_000);
});

test('E4 runSweep 用 90 秒當期限傳給掃描', (t) => {
  const base = priv(t);
  const env = { XDG_STATE_HOME: priv(t, 'state') };
  mk(base, 'wt-sweep-Seen11');
  let seen = null;
  runSweep({ env, base, patterns: PATS, now: () => NOW, openPaths: ({ timeout }) => { seen = timeout; return MANY; } });
  assert.equal(seen, 60000); // 90 秒的期限內，行程查詢最多給 60 秒
  mk(base, 'wt-sweep-Ab12Zz');
  mk(base, 'wt-sweep-Ab12Zy');
  let t0 = NOW;
  const env2 = { XDG_STATE_HOME: priv(t, 'state2') };
  const r = runSweep({ env: env2, base, patterns: PATS, now: () => t0, openPaths: () => { t0 += 91_000; return MANY; } });
  assert.equal(r.result.deleted.length, 0);
  assert.equal(r.result.skipped['超過時間上限'], 2);
});

test('E4 鎖：同一時間只有一個；鎖未滿 10 分鐘不能搶，超過 10 分鐘視為失效可以搶；釋放後可再取', (t) => {
  const dir = priv(t, 'lock');
  const T = Date.now(); // 鎖的失效用檔案的真實修改時間比對，所以時鐘要接近真實時間
  const now = () => T;
  const r1 = acquireLock(dir, now);
  assert.equal(typeof r1, 'function');
  assert.equal(acquireLock(dir, now), null);
  const lock = path.join(dir, 'test-tmp-sweep.lock');
  const old = new Date(T - LOCK_STALE_MS + 5000);
  fs.utimesSync(lock, old, old);
  assert.equal(acquireLock(dir, now), null, '9 分 59 秒還不算失效');
  const older = new Date(T - LOCK_STALE_MS - 5000);
  fs.utimesSync(lock, older, older);
  const r2 = acquireLock(dir, now);
  assert.equal(typeof r2, 'function', '超過 10 分鐘的鎖視為失效');
  r2();
  assert.equal(fs.existsSync(lock), false);
  const r3 = acquireLock(dir, now);
  assert.equal(typeof r3, 'function');
  r3();
});

test('E4 間隔：背景啟動時距離上次完成不到 15 分鐘不跑；手動執行不受間隔限制；dry-run 不寫完成時間', (t) => {
  const base = priv(t);
  const env = { XDG_STATE_HOME: priv(t, 'state') };
  let clock = NOW;
  const common = { env, base, patterns: PATS, now: () => clock, openPaths: () => MANY };
  assert.equal(runSweep({ ...common, background: true }).status, 'ran');
  clock += MIN_INTERVAL_MS - 1000;
  assert.equal(runSweep({ ...common, background: true }).status, 'too-soon');
  assert.equal(runSweep({ ...common, background: false }).status, 'ran', '手動不看間隔');
  clock += MIN_INTERVAL_MS - 1000;
  assert.equal(runSweep({ ...common, background: true }).status, 'too-soon', '手動那次也算完成');
  clock += 2000;
  assert.equal(runSweep({ ...common, background: true }).status, 'ran');
  const env2 = { XDG_STATE_HOME: priv(t, 'state2') };
  assert.equal(runSweep({ ...common, env: env2, dryRun: true }).status, 'ran');
  assert.equal(fs.existsSync(path.join(stateDir(env2), 'test-tmp-sweep.last')), false);
});

test('E4 有人持有鎖時背景啟動的不跑，也不丟例外', (t) => {
  const base = priv(t);
  const env = { XDG_STATE_HOME: priv(t, 'state') };
  const release = acquireLock(stateDir(env));
  const r = runSweep({ env, base, patterns: PATS, now: Date.now, openPaths: () => MANY, background: true });
  assert.equal(r.status, 'locked');
  release();
});

test('E4 launchSweep：用 detached、stdio ignore、unref 啟動獨立行程就返回；CI=true 與 TEST_TMP_SWEEP=0 不啟動；錯誤不外洩', (t) => {
  const env0 = { XDG_STATE_HOME: priv(t, 'state') };
  const calls = [];
  const spawn = (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    return { on() {}, unref() { calls.at(-1).unrefed = true; } };
  };
  const r = launchSweep({ env: env0, spawn });
  assert.equal(r.launched, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].cmd, process.execPath);
  assert.deepEqual(calls[0].args, [SCRIPT, '--background']);
  assert.equal(calls[0].opts.detached, true);
  assert.equal(calls[0].opts.stdio, 'ignore');
  assert.equal(calls[0].unrefed, true);
  assert.deepEqual(launchSweep({ env: { ...env0, CI: 'true' }, spawn }), { launched: false, reason: 'ci' });
  assert.deepEqual(launchSweep({ env: { ...env0, TEST_TMP_SWEEP: '0' }, spawn }), { launched: false, reason: 'disabled' });
  assert.equal(calls.length, 1);
  assert.doesNotThrow(() => launchSweep({ env: env0, spawn: () => { throw new Error('spawn 失敗'); } }));
  assert.equal(launchSweep({ env: env0, spawn: () => { throw new Error('x'); } }).launched, false);
  // 距離上次完成不到 15 分鐘不啟動
  fs.mkdirSync(stateDir(env0), { recursive: true });
  fs.writeFileSync(path.join(stateDir(env0), 'test-tmp-sweep.last'), String(NOW));
  assert.deepEqual(launchSweep({ env: env0, spawn, now: () => NOW + 1000 }), { launched: false, reason: 'too-soon' });
});

test('E4 launchSweep 真的啟動時，呼叫端立刻拿到結果，不等清理跑完', (t) => {
  const dir = priv(t, 'real-launch');
  const marker = path.join(dir, 'marker');
  const stub = path.join(dir, 'slow-stub.mjs');
  fs.writeFileSync(stub, `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(marker)}, 'start ' + process.argv.slice(2).join(' ')); await new Promise((r) => setTimeout(r, 3000));`);
  const t0 = Date.now();
  const r = launchSweep({ env: { ...process.env, CI: '', XDG_STATE_HOME: path.join(dir, 'state'), TEST_TMP_SWEEP: '', TEST_TMP_SWEEP_SCRIPT: stub } });
  assert.equal(r.launched, true);
  assert.ok(Date.now() - t0 < 1500, '啟動要立刻返回');
  const end = Date.now() + 5000;
  while (!fs.existsSync(marker) && Date.now() < end) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
  assert.equal(fs.readFileSync(marker, 'utf8'), 'start --background');
});

// ---------------- E5 紀錄

test('E5 紀錄：每次實際執行加一行，含時間、刪了幾個、略過幾個與原因分類、花了幾秒', (t) => {
  const base = priv(t);
  mk(base, 'wt-sweep-Old111');
  mk(base, 'wt-sweep-New111', { ageMs: 60_000 });
  mk(base, 'wt-sweep-Use111');
  const env = { XDG_STATE_HOME: priv(t, 'state') };
  let clock = NOW;
  const r = runSweep({ env, base, patterns: PATS, now: () => clock, openPaths: () => { clock += 1500; return [...MANY, path.join(base, 'wt-sweep-Use111', 'f.txt')]; } });
  assert.equal(r.status, 'ran');
  const log = fs.readFileSync(logPath(stateDir(env)), 'utf8').trimEnd().split('\n');
  assert.equal(log.length, 1);
  assert.match(log[0], /^\d{4}-\d\d-\d\dT[\d:.]+Z 掃 \S+，刪 1 個，略過 2 個（.*太新 1.*）/);
  assert.ok(log[0].includes(` 掃 ${base}，`), '紀錄寫出這次掃的資料夾（真實路徑）');
  assert.match(log[0], /使用中 1/);
  assert.match(log[0], /花 1\.5 秒$/);
  assert.equal(log[0], r.line);
  assert.deepEqual(fs.readdirSync(base).sort(), ['wt-sweep-New111', 'wt-sweep-Use111']);
});

test('E5 紀錄只留最後 200 行', (t) => {
  const dir = priv(t, 'log');
  for (let i = 0; i < LOG_MAX_LINES + 25; i++) appendLog(dir, `line ${i}`);
  const lines = fs.readFileSync(logPath(dir), 'utf8').trimEnd().split('\n');
  assert.equal(lines.length, LOG_MAX_LINES);
  assert.equal(lines[0], 'line 25');
  assert.equal(lines.at(-1), `line ${LOG_MAX_LINES + 24}`);
});

test('E5 紀錄位置：XDG_STATE_HOME 優先，沒有時是 $HOME/.local/state/rent-poc/test-tmp-sweep.log', () => {
  assert.equal(logPath(stateDir({ XDG_STATE_HOME: '/x/state' })), '/x/state/rent-poc/test-tmp-sweep.log');
  assert.equal(logPath(stateDir({ HOME: '/home/user' })), '/home/user/.local/state/rent-poc/test-tmp-sweep.log');
});

test('E5 紀錄寫不進去不影響清理的結果；dry-run 不寫紀錄', (t) => {
  const base = priv(t);
  mk(base, 'wt-sweep-Ab12Zz');
  const blocker = path.join(priv(t, 'blocker'), 'file');
  fs.writeFileSync(blocker, 'x');
  const r = runSweep({ env: { XDG_STATE_HOME: path.join(blocker, 'sub') }, base, patterns: PATS, now: () => NOW, openPaths: () => MANY }).status;
  assert.equal(r === 'ran' || r === 'locked', true);
  const env = { XDG_STATE_HOME: priv(t, 'state') };
  mk(base, 'wt-sweep-Cd34Yy');
  runSweep({ env, base, patterns: PATS, now: () => NOW, openPaths: () => MANY, dryRun: true });
  assert.equal(fs.existsSync(logPath(stateDir(env))), false);
});

test('E5 formatLine：沒有略過時不加括號；dry-run 與提早結束有標示', () => {
  const at = Date.UTC(2026, 11, 25, 1, 2, 3);
  const empty = { deleted: [], wouldDelete: [], skipped: {}, aborted: false };
  assert.equal(formatLine({ at, result: empty, seconds: 0.04 }), '2026-12-25T01:02:03.000Z 刪 0 個，略過 0 個，花 0.0 秒');
  const dry = formatLine({ at, result: { ...empty, wouldDelete: ['a', 'b'], skipped: { 太新: 1 } }, seconds: 2, dryRun: true });
  assert.match(dry, /只列不刪，會刪 2 個，略過 1 個（太新 1）/);
  assert.match(formatLine({ at, result: { ...empty, aborted: true }, seconds: 90 }), /超過時間上限提早結束/);
  assert.equal(
    formatLine({ at, result: { ...empty, base: '/x/y' }, seconds: 1 }),
    '2026-12-25T01:02:03.000Z 掃 /x/y，刪 0 個，略過 0 個，花 1.0 秒',
  );
});

test('R3 背景行程沒有 setTimeout 最後防線（同步執行時不會觸發）', () => {
  const code = fs.readFileSync(SCRIPT, 'utf8').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
  assert.equal(/setTimeout\s*\(/.test(code), false);
});

// ---------------- R1 系統暫存本身不掃（全部用替身，不讀、不刪真的 /tmp）

const SHARED = ['/tmp', '/private/tmp', '/var/tmp', '/private/var/tmp', '/'];

test('R1 isSharedTmp：四個系統暫存路徑與檔案系統根目錄是，其他不是', () => {
  for (const p of SHARED) assert.equal(isSharedTmp(p), true, p);
  for (const p of ['/tmp/x', '/private/tmp/rent-poc', '/var/folders/ab/cd/T', '/Users/user/tmp', '/tmpx']) assert.equal(isSharedTmp(p), false, p);
});

test('R1 base 的真實路徑是系統暫存：沒有讀資料夾、沒有查行程、沒有呼叫刪除，紀錄寫出原因', () => {
  for (const real of SHARED) {
    const calls = [];
    const r = sweepTmp({
      ...base0,
      base: '/some/link-to-tmp', // 原路徑看不出來，靠真實路徑判斷
      realpath: () => real,
      readDir: (p) => { calls.push(['readDir', p]); return ['wt-sweep-Ab12Zz']; },
      openPaths: () => { calls.push(['openPaths']); return MANY; },
      removeTree: (p) => { calls.push(['removeTree', p]); },
    });
    assert.deepEqual(calls, [], real);
    assert.deepEqual(r.deleted, []);
    assert.equal(r.refused, REFUSED_SHARED_TMP);
    assert.equal(r.base, real);
    const line = formatLine({ at: NOW, result: r, seconds: 0 });
    assert.ok(line.includes(` 掃 ${real}，`), line);
    assert.ok(line.includes(REFUSED_SHARED_TMP), line);
  }
});

test('R1 真實路徑查不到時，原路徑本身是系統暫存也擋', () => {
  const calls = [];
  const r = sweepTmp({
    ...base0,
    base: '/tmp',
    realpath: () => { throw new Error('ENOENT'); },
    readDir: (p) => { calls.push(p); return []; },
    removeTree: (p) => { calls.push(p); },
  });
  assert.deepEqual(calls, []);
  assert.equal(r.refused, REFUSED_SHARED_TMP);
});

test('R1 runSweep：base 是系統暫存時照樣寫紀錄與完成時間，但不刪（removeTree 替身沒被呼叫）', (t) => {
  const env = { XDG_STATE_HOME: priv(t, 'state') };
  const calls = [];
  const r = runSweep({
    env,
    base: '/tmp',
    patterns: PATS,
    now: () => NOW,
    uid: process.getuid(),
    openPaths: () => { calls.push('openPaths'); return MANY; },
    removeTree: (p) => { calls.push(p); },
  });
  assert.equal(r.status, 'ran');
  assert.deepEqual(calls, []);
  const log = fs.readFileSync(logPath(stateDir(env)), 'utf8');
  assert.ok(log.includes(REFUSED_SHARED_TMP));
  assert.match(log, / 掃 \/(private\/)?tmp，/);
});

test('R1 base 是真的私有資料夾（不是系統暫存）時照常掃', (t) => {
  const base = priv(t);
  mk(base, 'wt-sweep-Ab12Zz');
  const r = sweepTmp({ ...base0, base });
  assert.equal(r.refused, null);
  assert.deepEqual(r.deleted, ['wt-sweep-Ab12Zz']);
});

// ---------------- E7 手動入口

test('E7 手動入口：package.json 有 test-tmp:sweep；前景執行並印出那一行；--dry-run 只列不刪；不認得的參數拒絕', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO, 'package.json'), 'utf8'));
  assert.equal(pkg.scripts['test-tmp:sweep'], 'node scripts/ci/test-tmp-sweep.mjs');
  const out = [];
  const err = [];
  const io = { out: { write: (s) => out.push(s) }, err: { write: (s) => err.push(s) } };
  const line = '2026-12-25T00:00:00.000Z 刪 0 個，略過 0 個，花 0.0 秒';
  assert.equal(cli([], { ...io, run: (o) => ((assert.equal(o.dryRun, false), assert.equal(o.background, false)), { status: 'ran', line, result: { wouldDelete: [] } }) }), 0);
  assert.deepEqual(out, [`${line}\n`]);
  out.length = 0;
  assert.equal(cli(['--dry-run'], { ...io, run: (o) => (assert.equal(o.dryRun, true), { status: 'ran', line, result: { wouldDelete: ['wt-sweep-Ab12Zz'] } }) }), 0);
  assert.deepEqual(out, [`${line}\n`, '  會刪：wt-sweep-Ab12Zz\n']);
  assert.equal(cli(['--all'], { ...io, run: () => assert.fail('不該執行') }), 2);
  assert.match(err.join(''), /不認得的參數/);
});

test('E7 真的執行指令列（私有的暫存資料夾與狀態資料夾，空的 base 沒東西可刪）：--dry-run 印出一行', (t) => {
  const base = priv(t, 'cli-base');
  const state = priv(t, 'cli-state');
  const r = spawnSync(process.execPath, [SCRIPT, '--dry-run'], { encoding: 'utf8', env: { ...process.env, TMPDIR: base, XDG_STATE_HOME: state, CI: '' } });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /只列不刪，會刪 0 個，略過 0 個，花 \d+\.\d 秒/);
  assert.equal(fs.existsSync(logPath(path.join(state, 'rent-poc'))), false);
});
