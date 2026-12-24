// 開對話的掛鉤啟動測試暫存清理的測試（#1019 E4）。替身腳本代替真的清理，不碰真的系統暫存。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { runHook } from './test-tmp-sweep-hook.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HOOK = path.join(HERE, 'test-tmp-sweep-hook.mjs');
const REPO = path.resolve(HERE, '../..');

const priv = (t) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tmp-sweep-hook-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test('掛鉤：呼叫啟動函式一次，結束碼 0；啟動函式丟例外也是 0', () => {
  let n = 0;
  assert.equal(runHook(() => { n++; }), 0);
  assert.equal(n, 1);
  assert.equal(runHook(() => { throw new Error('x'); }), 0);
});

test('掛鉤：真的執行時啟動清理行程（--background）、立刻返回、沒有輸出', (t) => {
  const dir = priv(t);
  const marker = path.join(dir, 'marker');
  const stub = path.join(dir, 'stub.mjs');
  fs.writeFileSync(stub, `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(marker)}, process.argv.slice(2).join(' ')); await new Promise((r) => setTimeout(r, 3000));`);
  const env = { ...process.env, CI: '', TEST_TMP_SWEEP: '', TEST_TMP_SWEEP_SCRIPT: stub, XDG_STATE_HOME: path.join(dir, 'state') };
  const t0 = Date.now();
  const r = spawnSync(process.execPath, [HOOK], { encoding: 'utf8', env });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, '');
  assert.ok(Date.now() - t0 < 2500, '掛鉤不得等清理跑完');
  const end = Date.now() + 5000;
  while (!fs.existsSync(marker) && Date.now() < end) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
  assert.equal(fs.readFileSync(marker, 'utf8'), '--background');
});

test('掛鉤：CI=true 或 TEST_TMP_SWEEP=0 不啟動', (t) => {
  const dir = priv(t);
  const marker = path.join(dir, 'marker');
  const stub = path.join(dir, 'stub.mjs');
  fs.writeFileSync(stub, `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(marker)}, 'x');`);
  for (const extra of [{ CI: 'true' }, { TEST_TMP_SWEEP: '0' }]) {
    const env = { ...process.env, CI: '', TEST_TMP_SWEEP: '', TEST_TMP_SWEEP_SCRIPT: stub, XDG_STATE_HOME: path.join(dir, 'state'), ...extra };
    assert.equal(spawnSync(process.execPath, [HOOK], { encoding: 'utf8', env }).status, 0);
  }
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 400);
  assert.equal(fs.existsSync(marker), false);
});

test('settings.json：SessionStart 有這支掛鉤，逾時不超過 10 秒，指令在檔案不存在或沒有 node 時直接結束碼 0', () => {
  const j = JSON.parse(fs.readFileSync(path.join(REPO, '.claude', 'settings.json'), 'utf8'));
  const hooks = j.hooks.SessionStart.flatMap((g) => g.hooks).filter((h) => h.command.includes('test-tmp-sweep-hook.mjs'));
  assert.equal(hooks.length, 1);
  assert.ok(hooks[0].timeout <= 10);
  assert.match(hooks[0].command, /\[ -f "\$root\/scripts\/hooks\/test-tmp-sweep-hook\.mjs" \] \|\| exit 0/);
  assert.match(hooks[0].command, /command -v node >\/dev\/null 2>&1 \|\| exit 0/);
  assert.match(hooks[0].command, /exit 0$/);
});
