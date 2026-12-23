// 自動啟動補示範資料（#1340）：部署後驗收發現驗收資料剩下不到下限時，ci-deploy 的 refill 工作啟動一次 demo-backfill。
// 只用 workflow_dispatch，不改補資料的身分條件與雲端權限；輸出只有類別，不含錯誤原文。
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { startRefill } from './demo-refill.mjs';

const REPO = 'owner/repo';
const DEMO = 'refs/heads/demo';

/** 假的 GitHub API：記下每次呼叫。running 是目前排隊或執行中的補資料。 */
function fakeApi({ running = {}, fail = null } = {}) {
  const calls = [];
  const api = async (path, body) => {
    calls.push({ path, body });
    if (fail && fail(path, body)) throw new Error('GitHub API 失敗，HTTP 403');
    if (body !== undefined) return null;
    const status = /status=(\w+)/.exec(path)?.[1];
    return { workflow_runs: running[status] ? [{ id: 1 }] : [] };
  };
  return { api, calls };
}
const quiet = () => {};

test('在 demo 分支，沒有補資料在跑：用 workflow_dispatch 啟動 demo-backfill 一次，ref 是 demo', async () => {
  const { api, calls } = fakeApi();
  assert.equal(await startRefill({ env: { REPO, REF: DEMO }, api, log: quiet }), 'started');
  const posts = calls.filter((c) => c.body !== undefined);
  assert.equal(posts.length, 1);
  assert.equal(posts[0].path, `repos/${REPO}/actions/workflows/demo-backfill.yml/dispatches`);
  assert.deepEqual(posts[0].body, { ref: 'demo' });
});

test('已有一次補資料排隊或執行中：不重複啟動', async () => {
  for (const status of ['queued', 'in_progress', 'pending', 'waiting', 'requested']) {
    const { api, calls } = fakeApi({ running: { [status]: true } });
    assert.equal(await startRefill({ env: { REPO, REF: DEMO }, api, log: quiet }), 'running', status);
    assert.equal(calls.filter((c) => c.body !== undefined).length, 0, status);
  }
});

test('不在 demo 分支：不呼叫 GitHub，不啟動', async () => {
  for (const ref of ['refs/heads/dev', 'refs/pull/1/merge', '', undefined]) {
    const { api, calls } = fakeApi();
    assert.equal(await startRefill({ env: { REPO, REF: ref }, api, log: quiet }), 'not-demo', String(ref));
    assert.equal(calls.length, 0);
  }
});

test('GitHub API 失敗：回 failed，輸出只有類別與 HTTP 狀態，不含 token 或回應原文', async () => {
  const logs = [];
  const { api } = fakeApi({ fail: (_p, body) => body !== undefined });
  assert.equal(await startRefill({ env: { REPO, REF: DEMO, GH_TOKEN: 'ghs_SECRET' }, api, log: (m) => logs.push(m) }), 'failed');
  assert.ok(logs.length > 0);
  for (const line of logs) assert.doesNotMatch(line, /ghs_SECRET|token/i);
});

test('只呼叫兩種路徑：查補資料的執行、啟動補資料；不碰其他 workflow、不改任何設定', async () => {
  const { api, calls } = fakeApi();
  await startRefill({ env: { REPO, REF: DEMO }, api, log: quiet });
  for (const c of calls) assert.match(c.path, /^repos\/owner\/repo\/actions\/workflows\/demo-backfill\.yml\/(runs\?|dispatches$)/);
});

test('腳本用同一個 GitHub 呼叫函式，不另寫強制推送或直接的資料庫、雲端呼叫', async () => {
  const text = await readFile(new URL('./demo-refill.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(text, /--force|gcloud|google-github-actions|DATABASE|BACKFILL_|secrets\./);
});
