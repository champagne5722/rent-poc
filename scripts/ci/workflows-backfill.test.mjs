// workflow 靜態檢查（#1091）：補示範資料的 workflow 只能手動觸發、只在 demo 分支、金鑰只從 Secret Manager 讀、輸出不洩漏。
// 前例：workflows-secret.test.mjs。不解析 YAML，只用文字比對。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile, readdir } from 'node:fs/promises';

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

test('併發群組設在整個 workflow：補資料之後的驗收結束前，下一版的部署不會開始（#1340）', async () => {
  const text = code(await read(FILE));
  const head = text.slice(0, text.indexOf('\njobs:'));
  assert.match(head, /\nconcurrency:\n\s+group: deploy-demo\n\s+cancel-in-progress: false/);
  assert.doesNotMatch(text.slice(text.indexOf('\njobs:')), /concurrency:/, '工作層級不再設群組，否則驗收不在群組內');
});

test('用 Workload Identity Federation 登入，金鑰從 Secret Manager 讀，不使用 GitHub secrets', async () => {
  const text = code(await read(FILE));
  assert.match(text, /google-github-actions\/auth@/);
  assert.match(text, /id-token: write/);
  assert.match(text, /get-secretmanager-secrets@/);
  for (const name of ['dottedsign-client-id', 'dottedsign-client-secret', 'demo-backfill-project-id']) assert.match(text, new RegExp(`${name}/latest`));
  assert.doesNotMatch(text, /\$\{\{\s*secrets\./);
});

test('金鑰與連線字串只放步驟的環境變數：不印出、不寫檔、不上傳、不開 xtrace', async () => {
  const text = code(await read(FILE));
  assert.doesNotMatch(text, /set -x|set -[a-z]*x/);
  assert.doesNotMatch(text, /GITHUB_ENV|GITHUB_OUTPUT/);
  assert.doesNotMatch(text, /upload-artifact/);
  for (const line of text.split('\n')) {
    if (/\b(echo|printf|cat)\b/.test(line)) assert.doesNotMatch(line, /DOTTEDSIGN_CLIENT|GATE_URL|DATABASE_URL|PROJECT_ID|steps\.secrets|ds_secret/, `不得印出金鑰：${line.trim()}`);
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

/** backfill 工作的內容，不含呼叫驗收的工作（它用部署用的 service account 讀驗證用密碼，是另一個工作）。 */
const backfillJob = async () => {
  const text = code(await read(FILE));
  return text.slice(text.indexOf('\n  backfill:'), text.indexOf('\n  acceptance:'));
};

test('補資料用專用的 service account 與專用的身分提供者，不用部署用的（#1252）', async () => {
  const job = await backfillJob();
  assert.match(job, /service_account: \$\{\{ vars\.BACKFILL_SA_ID \}\}/);
  assert.match(job, /workload_identity_provider: \$\{\{ vars\.BACKFILL_WIF_PROVIDER \}\}/);
  assert.equal(job.match(/google-github-actions\/auth@/g).length, 1, '只登入一次');
  assert.doesNotMatch(job, /DEPLOY_SA|RUNTIME_SA|vars\.WIF_PROVIDER|rent-poc-deployer|rent-poc-runtime/);
});

test('專用身分只有這個 workflow 引用（#1252）', async () => {
  const dir = new URL('../../.github/workflows/', import.meta.url);
  for (const name of (await readdir(dir)).filter((n) => /\.ya?ml$/.test(n) && n !== FILE)) {
    assert.doesNotMatch(await read(name), /BACKFILL_|rent-poc-backfill/, name);
  }
});

test('沒有長期的資料庫密碼：種子的登入經資料庫的兩個函式開關，收尾步驟一定執行（#1252）', async () => {
  const job = await backfillJob();
  assert.doesNotMatch(job, /demo-seed-database-url|DATABASE_URL:/);
  assert.match(job, /BACKFILL_GATE_URL:/);
  assert.match(job, /--auto-iam-authn/);
  const close = job.slice(job.indexOf('- name: 收回種子的登入'));
  assert.match(close, /if: \$\{\{ always\(\)/);
  assert.match(close, /node scripts\/demo-backfill\/seeder-login\.mjs/);
});

test('時間上限：補資料步驟 < 種子密碼的 180 分鐘 <= 工作 < GitHub 的 6 小時；憑證用能更新的檔案，不用固定 1 小時的 token（#1252）', async () => {
  const job = await backfillJob();
  const [jobLimit, stepLimit] = [...job.matchAll(/timeout-minutes: (\d+)/g)].map((m) => Number(m[1]));
  const gate = await readFile(new URL('../../db/demo-backfill-gate.sql', import.meta.url), 'utf8');
  assert.match(gate, /interval '3 hours'/);
  assert.ok(stepLimit >= 120 && stepLimit < 180 && jobLimit >= 180 && jobLimit < 360, `${stepLimit}、${jobLimit}`);
  assert.doesNotMatch(job, /token_format|--token|create_credentials_file: false/);
});

test('workflow 不能修改權限設定，專案 ID 只從遮蔽的 secret 取（#1252）', async () => {
  const job = await backfillJob();
  assert.doesNotMatch(job, /gcloud|iam-policy|sql users|sql instances/);
  // repo 變數不會被 GitHub 遮蔽，步驟的環境變數與輸入會印在公開的紀錄。判斷式（if）不會印
  const printed = job.split('\n').filter((l) => !/^\s*if:/.test(l)).join('\n');
  assert.doesNotMatch(printed, /vars\.(GCP_PROJECT_ID|CLOUDSQL_INSTANCE)/);
});

test('不還原快取：別的分支能寫入的快取會進到拿得到專用身分的執行機（#1252）', async () => {
  const job = await backfillJob();
  assert.doesNotMatch(job, /^\s*cache: |actions\/cache/m);
  assert.match(job, /package-manager-cache: false/);
});

test('讀金鑰的步驟設 GOOGLE_CLOUD_PROJECT 為專案編號，不放在工作層級（#1188）', async () => {
  const job = await backfillJob();
  const start = job.indexOf('name: 從 Secret Manager 讀金鑰與專案 ID');
  const step = job.slice(start, job.indexOf('\n      - ', start + 1) < 0 ? undefined : job.indexOf('\n      - ', start + 1));
  assert.match(step, /\n\s+env:\n\s+GOOGLE_CLOUD_PROJECT: \$\{\{ vars\.GCP_PROJECT_NUMBER \}\}/);
  assert.equal(job.match(/GOOGLE_CLOUD_PROJECT: \$\{\{ vars\.GCP_PROJECT_NUMBER/g).length, 1, '專案編號只設在這個步驟，後面的步驟用真正的專案 ID');
});
