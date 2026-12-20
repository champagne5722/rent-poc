// workflow 靜態檢查（#1091）：補示範資料的 workflow 只能手動觸發、只在 demo 分支、金鑰只從 Secret Manager 讀、輸出不洩漏。
// 前例：workflows-secret.test.mjs。不解析 YAML，只用文字比對。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';

const read = (name) => readFile(new URL(`../../.github/workflows/${name}`, import.meta.url), 'utf8');
// 去掉整行註解，避免註解裡的說明文字被當成設定
const code = (text) => text.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
const FILE = 'demo-backfill.yml';

test('手動觸發，不由 push、pull_request 或排程觸發', async () => {
  const text = code(await read(FILE));
  assert.match(text, /workflow_dispatch:/);
  assert.doesNotMatch(text, /^\s{2}(push|pull_request|schedule):/m);
});

test('只在 demo 分支的內容執行，而且只在示範站用點點簽沙盒時執行', async () => {
  const text = code(await read(FILE));
  assert.match(text, /github\.ref == 'refs\/heads\/demo'/);
  assert.match(text, /vars\.DOTTEDSIGN_ENABLED == 'true'/);
});

test('與部署共用併發群組，不取消執行中的部署', async () => {
  const text = code(await read(FILE));
  assert.match(text, /group: deploy-demo/);
  assert.match(text, /cancel-in-progress: false/);
});

test('用 Workload Identity Federation 登入，金鑰從 Secret Manager 讀，不使用 GitHub secrets', async () => {
  const text = code(await read(FILE));
  assert.match(text, /google-github-actions\/auth@/);
  assert.match(text, /id-token: write/);
  assert.match(text, /get-secretmanager-secrets@/);
  for (const name of ['dottedsign-client-id', 'dottedsign-client-secret', 'demo-seed-database-url']) assert.match(text, new RegExp(`${name}/latest`));
  assert.doesNotMatch(text, /\$\{\{\s*secrets\./);
});

test('金鑰與連線字串只放步驟的環境變數：不印出、不寫檔、不上傳、不開 xtrace', async () => {
  const text = code(await read(FILE));
  assert.doesNotMatch(text, /set -x|set -[a-z]*x/);
  assert.doesNotMatch(text, /GITHUB_ENV|GITHUB_OUTPUT/);
  assert.doesNotMatch(text, /upload-artifact/);
  for (const line of text.split('\n')) {
    if (/\b(echo|printf|cat)\b/.test(line)) assert.doesNotMatch(line, /DOTTEDSIGN_CLIENT|DATABASE_URL|steps\.secrets|ds_secret|db_url/, `不得印出金鑰：${line.trim()}`);
  }
  // 三個值只出現在 env 的指派，不出現在 run 的命令列
  const run = text.slice(text.indexOf('npm run --silent db:backfill'));
  assert.doesNotMatch(run.split('\n').slice(0, 1).join(''), /steps\.secrets/);
});

test('補資料之後才驗收，驗收用既有的 demo-acceptance.yml', async () => {
  const text = code(await read(FILE));
  const backfill = text.indexOf('npm run --silent db:backfill');
  const accept = text.indexOf('demo-acceptance.yml');
  assert.ok(backfill >= 0 && accept > backfill);
  assert.match(text, /needs: backfill/);
});

test('workflow 沒有出現種子角色的名稱（正式環境的部署設定不得引用它，demo-seeder-absent.test.ts）', async () => {
  assert.doesNotMatch(await read(FILE), /demo_seeder|demo-seeder/i);
});
