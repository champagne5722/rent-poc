// 補示範資料步驟的輸出（#1414）：失敗時紀錄也要看得到失敗的類別與錯誤碼，而且不含密碼、連線字串或金鑰。
// 測試實際用 `bash -e` 執行 workflow 步驟裡的指令（GitHub 預設用 bash -e），npm 換成假的。測試用的值一看就知道是假的。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const yml = readFileSync(path.join(ROOT, '.github/workflows/demo-backfill.yml'), 'utf8');

/** 「補示範資料」步驟的 run 內容（縮排 10 格）。 */
function stepRun() {
  const lines = yml.split('\n');
  const start = lines.findIndex((l) => l.trim() === '- name: 補示範資料');
  assert.ok(start >= 0, '找不到「補示範資料」步驟');
  const runAt = lines.findIndex((l, i) => i > start && l.trim() === 'run: |');
  const body = [];
  for (const l of lines.slice(runAt + 1)) {
    if (l.trim() !== '' && !l.startsWith('          ')) break;
    body.push(l.slice(10));
  }
  return body.join('\n');
}

/** 假的 npm：印出 fakeOut 後以 code 結束。 */
function runStep({ fakeOut, code, env = {} }) {
  const dir = mkdtempSync(path.join(tmpdir(), 'bf-step-'));
  const bin = path.join(dir, 'bin');
  spawnSync('mkdir', ['-p', bin]);
  writeFileSync(path.join(bin, 'npm'), `#!/bin/sh\nprintf '%s' "$FAKE_OUT"\nexit ${code}\n`);
  chmodSync(path.join(bin, 'npm'), 0o755);
  const summary = path.join(dir, 'summary.md');
  writeFileSync(summary, '');
  const r = spawnSync('bash', ['-e', '-c', stepRun()], {
    cwd: ROOT,
    encoding: 'utf8',
    env: {
      PATH: `${bin}:${process.env.PATH}`,
      HOME: process.env.HOME,
      RUNNER_TEMP: dir,
      GITHUB_STEP_SUMMARY: summary,
      FAKE_OUT: fakeOut,
      GUARD_SECRET_ENV: 'FAKE_SECRET',
      ...env,
    },
  });
  return { status: r.status, out: `${r.stdout}${r.stderr}`, summary: readFileSync(summary, 'utf8') };
}

test('bash -e 下補資料回傳 1：輸出與摘要都印得出來，結束碼仍是 1', () => {
  const r = runStep({ fakeOut: '補示範資料失敗：Error（錯誤碼 ECONNREFUSED）\n', code: 1 });
  assert.equal(r.status, 1);
  assert.match(r.out, /補示範資料失敗：Error（錯誤碼 ECONNREFUSED）/);
  assert.match(r.summary, /### 補示範資料\n```\n補示範資料失敗：Error（錯誤碼 ECONNREFUSED）\n\n?```/);
});

test('bash -e 下補資料回傳其他結束碼：照原結束碼結束', () => {
  const r = runStep({ fakeOut: '補示範資料失敗：Error\n', code: 7 });
  assert.equal(r.status, 7);
});

test('補資料成功：輸出原樣、結束碼 0、摘要格式與修正前相同', () => {
  const text = '補示範資料：新增 12 筆\n';
  const r = runStep({ fakeOut: text, code: 0 });
  assert.equal(r.status, 0);
  assert.equal(r.out, text);
  assert.equal(r.summary, `### 補示範資料\n\`\`\`\n${text}\`\`\`\n`);
});

test('輸出含帶密碼的連線字串：不印原文（紀錄與摘要都沒有），步驟失敗；補資料原本成功也失敗', () => {
  for (const code of [0, 1]) {
    const r = runStep({ fakeOut: 'x postgres://fake_user:fake-pw@127.0.0.1:1/fakedb y\n', code });
    assert.equal(r.status, 1, `code=${code}`);
    assert.doesNotMatch(r.out + r.summary, /fake-pw|fake_user|127\.0\.0\.1|postgres:/);
    assert.match(r.out, /輸出含連線資訊，已隱藏/);
    assert.match(r.summary, /輸出含連線資訊，已隱藏/);
  }
});

test('輸出含這個步驟拿到的金鑰值：不印原文，步驟失敗', () => {
  const r = runStep({ fakeOut: 'oops fake-secret-value-0001 oops\n', code: 0, env: { FAKE_SECRET: 'fake-secret-value-0001' } });
  assert.equal(r.status, 1);
  assert.doesNotMatch(r.out + r.summary, /fake-secret-value-0001/);
  assert.match(r.out, /輸出含連線資訊，已隱藏/);
});

test('輸出含 email：不印原文，步驟失敗', () => {
  const r = runStep({ fakeOut: '寄給 fake.person@example.invalid\n', code: 1 });
  assert.equal(r.status, 1);
  assert.doesNotMatch(r.out + r.summary, /fake\.person|example\.invalid/);
});

test('檢查程式自己出錯（讀不到輸出檔）：不印原文，步驟失敗', () => {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts/ci/guard-step-output.mjs'), '/nonexistent/fake-secret-path.txt', '--rc', '0', '--title', 'x'], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH, GITHUB_STEP_SUMMARY: path.join(tmpdir(), 'bf-guard-summary.md') },
  });
  assert.equal(r.status, 1);
  assert.doesNotMatch(r.stdout + r.stderr, /fake-secret-path|ENOENT|\bat /);
  assert.match(r.stdout + r.stderr, /輸出檢查程式自己出錯，已隱藏輸出/);
});

test('步驟不再把輸出導到會被 bash -e 提早結束的位置：rc 用 || 接住', () => {
  assert.match(stepRun(), /\|\| rc=\$\?/);
});

// 沒接住的例外（#1414）：Node 預設會印完整訊息與呼叫堆疊。
const LAST_RESORT = path.join(ROOT, 'scripts/demo-backfill/last-resort.mjs');
function runThrowing(body) {
  const dir = mkdtempSync(path.join(tmpdir(), 'bf-lr-'));
  const file = path.join(dir, 'main.mjs');
  writeFileSync(file, `import ${JSON.stringify(LAST_RESORT)};\n${body}\n`);
  const r = spawnSync(process.execPath, [file], { encoding: 'utf8' });
  return { status: r.status, text: `${r.stdout}${r.stderr}` };
}
const LEAK = 'postgres://fake_user:fake-pw@127.0.0.1:1/fakedb fake.person@example.invalid';

test('沒接住的同步例外：只印類別與錯誤碼，不含訊息與堆疊', () => {
  const r = runThrowing(`throw Object.assign(new TypeError(${JSON.stringify(LEAK)}), { code: 'ECONNREFUSED' });`);
  assert.equal(r.status, 1);
  assert.match(r.text, /補示範資料失敗：TypeError（錯誤碼 ECONNREFUSED）/);
  assert.doesNotMatch(r.text, /fake-pw|fake_user|example\.invalid|127\.0\.0\.1|\bat |main\.mjs/);
});

test('沒接住的 promise 拒絕：只印類別與錯誤碼', () => {
  const r = runThrowing(`Promise.reject(Object.assign(new RangeError(${JSON.stringify(LEAK)}), { code: '28P01' }));`);
  assert.equal(r.status, 1);
  assert.match(r.text, /補示範資料失敗：RangeError（錯誤碼 28P01）/);
  assert.doesNotMatch(r.text, /fake-pw|fake_user|example\.invalid|\bat |main\.mjs/);
});

test('頂層 await 的動態 import 失敗：只印類別與錯誤碼', () => {
  const r = runThrowing(`await import('./does-not-exist-fake-secret.mjs');`);
  assert.equal(r.status, 1);
  assert.match(r.text, /補示範資料失敗：Error（錯誤碼 ERR_MODULE_NOT_FOUND）/);
  assert.doesNotMatch(r.text, /does-not-exist|fake-secret|\bat /);
});

test('丟出的不是 Error（字串、物件）：印未知例外，不印內容', () => {
  const r = runThrowing(`throw ${JSON.stringify(LEAK)};`);
  assert.equal(r.status, 1);
  assert.match(r.text, /補示範資料失敗：未知例外/);
  assert.doesNotMatch(r.text, /fake-pw|example\.invalid/);
});

test('入口程式第一個 import 就是 last-resort，後面的動態 import 失敗接得住（靜態 import 失敗接不到）', () => {
  const src = readFileSync(path.join(ROOT, 'scripts/demo-backfill.mjs'), 'utf8');
  const firstImport = src.split('\n').find((l) => /^import /.test(l));
  assert.match(firstImport, /'\.\/demo-backfill\/last-resort\.mjs'/);
});

test('GUARD_SECRET_ENV 列出這個步驟的所有環境變數（FILE_STORE 與它自己除外）', () => {
  const lines = yml.split('\n');
  const start = lines.findIndex((l) => l.trim() === '- name: 補示範資料');
  const envAt = lines.findIndex((l, i) => i > start && l === '        env:');
  const names = [];
  for (const l of lines.slice(envAt + 1)) {
    if (l.trim() === '') continue;
    if (!l.startsWith('          ')) break;
    const m = l.match(/^ {10}([A-Z][A-Z0-9_]*):/);
    if (m) names.push(m[1]);
  }
  const guarded = (yml.match(/GUARD_SECRET_ENV: (\S+)/)?.[1] ?? '').split(',');
  const expected = names.filter((n) => n !== 'FILE_STORE' && n !== 'GUARD_SECRET_ENV');
  assert.ok(expected.length >= 6, `讀到的變數太少：${names}`);
  assert.deepEqual(expected.filter((n) => !guarded.includes(n)), [], '有變數沒列進 GUARD_SECRET_ENV');
});
