// 審查修正第 4 條的測試：查 GitHub 與 git 的共用函式（gh-lib.mjs）。
// 假的 gh 放在暫存資料夾，用 PATH 蓋掉真的 gh，測試不連線。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { GithubUnavailable as FromCheckLib } from './check-lib.mjs';
import { DEFAULT_GH_TIMEOUT_MS, GithubUnavailable, REPO, ghIssueExists, ghJson, ghText, git, runGh } from './gh-lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

/** 建一個假的 gh：script 是 sh 的內容。回傳 env，PATH 的最前面是假的 gh。 */
const fakeGh = (script) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-ghlib-'));
  fs.writeFileSync(path.join(dir, 'gh'), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  return { ...process.env, PATH: `${dir}:${process.env.PATH}` };
};

test('GithubUnavailable 只有一個定義，check-lib 的匯出是同一個類別', () => {
  assert.equal(FromCheckLib, GithubUnavailable);
  assert.equal(new GithubUnavailable().message, '查不到 GitHub');
});

test('預設逾時有一個值，repo 名稱是常數', () => {
  assert.equal(DEFAULT_GH_TIMEOUT_MS, 4000);
  assert.equal(REPO, 'champagne5722/rent-poc');
});

test('ghJson：回傳解析後的 JSON；輸出不是 JSON 或結束碼不是 0 時丟 GithubUnavailable', () => {
  assert.deepEqual(ghJson(['x'], { env: fakeGh('echo \'{"a":1}\'') }), { a: 1 });
  assert.throws(() => ghJson(['x'], { env: fakeGh('echo not-json') }), GithubUnavailable);
  assert.throws(() => ghJson(['x'], { env: fakeGh('echo boom >&2; exit 1') }), (e) => e instanceof GithubUnavailable && /boom/.test(e.message));
});

test('ghText：回傳 stdout；gh 不存在時丟 GithubUnavailable', () => {
  assert.equal(ghText(['x'], { env: fakeGh('printf hello') }), 'hello');
  assert.throws(() => ghText(['x'], { env: { ...process.env, PATH: '/nonexistent' } }), GithubUnavailable);
});

test('逾時用 SIGKILL 結束行程：忽略 SIGTERM 的 gh 也在逾時後結束', () => {
  const env = fakeGh('trap "" TERM; sleep 5');
  const t0 = Date.now();
  const r = runGh(['x'], { env, timeoutMs: 300 });
  assert.ok(Date.now() - t0 < 3000, '沒有在逾時後結束');
  assert.ok(r.error || r.status !== 0);
  assert.throws(() => ghText(['x'], { env, timeoutMs: 300 }), GithubUnavailable);
});

test('ghIssueExists：存在 true，GitHub 回覆找不到 false，其他情況丟 GithubUnavailable', () => {
  assert.equal(ghIssueExists(5, { env: fakeGh('echo \'{"number":5}\'') }), true);
  assert.equal(ghIssueExists(5, { env: fakeGh('echo "GraphQL: Could not resolve to an Issue with the number of 5." >&2; exit 1') }), false);
  assert.equal(ghIssueExists(5, { env: fakeGh('echo "HTTP 404: Not Found" >&2; exit 1') }), false);
  assert.throws(() => ghIssueExists(5, { env: fakeGh('echo "HTTP 502" >&2; exit 1') }), GithubUnavailable);
});

test('git：在指定目錄執行，不在 git 目錄時回傳非 0 而不丟錯', () => {
  const ok = git(here, ['rev-parse', '--show-toplevel']);
  assert.equal(ok.status, 0);
  const bad = git(fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-ghlib-nogit-')), ['rev-parse', '--show-toplevel']);
  assert.notEqual(bad.status, 0);
});

test('8 個檔不再自己呼叫 spawnSync(\'gh\'…)，都經過 gh-lib', () => {
  const files = ['adr-spread-checks', 'atlas-checks', 'basis-line-checks', 'completion-checks', 'decision-audit-input', 'demo-checks', 'diagram-source-checks', 'progress-sheet'];
  for (const f of files) {
    const text = fs.readFileSync(path.join(here, `${f}.mjs`), 'utf8');
    assert.doesNotMatch(text, /spawnSync\(\s*'(?:gh|git)'/, f);
    assert.match(text, /from '\.\/gh-lib\.mjs'/, f);
  }
});
