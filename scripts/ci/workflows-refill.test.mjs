// workflow 靜態檢查（#1340）：驗收資料剩下不到下限時自動啟動一次補示範資料。
// 不解析 YAML，只用文字比對（前例 workflows-secret.test.mjs）。
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { test } from 'node:test';

const DIR = new URL('../../.github/workflows/', import.meta.url);
const read = (name) => readFile(new URL(name, DIR), 'utf8');
// 去掉整行註解，避免註解裡的說明文字被當成設定
const code = (text) => text.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
/** 某個工作的內容：從 "  name:" 到下一個同層的工作。 */
const jobOf = (text, name) => {
  const start = text.indexOf(`\n  ${name}:`);
  assert.ok(start >= 0, `找不到工作 ${name}`);
  const rest = text.slice(start + 1);
  const next = rest.slice(1).search(/\n {2}[\w-]+:/);
  return next < 0 ? rest : rest.slice(0, next + 1);
};

test('驗收 workflow：有 refill 輸入（預設 false）與輸出，輸出來自驗收步驟', async () => {
  const text = code(await read('demo-acceptance.yml'));
  assert.match(text, /workflow_call:\n\s+inputs:\n\s+refill:\n\s+type: boolean\n\s+default: false/);
  assert.match(text, /outputs:\n\s+refill:\n\s+value: \$\{\{ jobs\.acceptance\.outputs\.refill \}\}/);
  assert.match(text, /outputs:\n\s+refill: \$\{\{ steps\.accept\.outputs\.refill \}\}/);
  assert.match(text, /- id: accept\n\s+name: 驗收示範站/);
  assert.match(text, /DEMO_REFILL_ALLOWED: \$\{\{ inputs\.refill \}\}/);
});

test('只有 ci-deploy 的驗收讓腳本可以啟動補資料；補資料與密碼輪換之後的驗收不行（不會循環）', async () => {
  const ci = code(await read('ci-deploy.yml'));
  assert.match(jobOf(ci, 'acceptance'), /with:\n\s+refill: true/);
  for (const name of ['demo-backfill.yml', 'rotate-verify-password.yml']) {
    const text = code(await read(name));
    assert.doesNotMatch(text, /refill: true/, name);
    assert.doesNotMatch(text, /demo-refill\.mjs/, name);
    assert.doesNotMatch(text, /actions: write/, `${name} 不得有啟動 workflow 的權限`);
  }
});

test('refill 工作：在驗收之後，只在 demo 分支、驗收輸出 refill 是 true 時執行，一次部署最多一次', async () => {
  const job = jobOf(code(await read('ci-deploy.yml')), 'refill');
  assert.match(job, /needs: acceptance/);
  assert.match(job, /always\(\)/);
  assert.match(job, /github\.ref == 'refs\/heads\/demo'/);
  assert.match(job, /needs\.acceptance\.outputs\.refill == 'true'/);
  assert.equal(job.match(/demo-refill\.mjs/g).length, 1);
  assert.doesNotMatch(job, /matrix|strategy/);
});

test('refill 工作不增加任何雲端權限：沒有 id-token、不登入 GCP、不讀 Secret Manager，GitHub 權限只有 contents: read 與 actions: write', async () => {
  const job = jobOf(code(await read('ci-deploy.yml')), 'refill');
  assert.match(job, /permissions:\n\s+contents: read\n\s+actions: write\n/);
  assert.doesNotMatch(job, /id-token|google-github-actions|workload_identity|DEPLOY_SA|BACKFILL_|GCP_PROJECT|secrets\./);
  assert.match(job, /GH_TOKEN: \$\{\{ github\.token \}\}/);
  assert.match(job, /persist-credentials: false/);
});

test('補資料 workflow 的身分條件、觸發方式與雲端權限沒變：demo 分支、只收 workflow_dispatch、專用身分', async () => {
  const text = code(await read('demo-backfill.yml'));
  assert.match(text, /if: \$\{\{ github\.ref == 'refs\/heads\/demo' && vars\.BACKFILL_SA_ID != '' && vars\.BACKFILL_WIF_PROVIDER != '' && vars\.DOTTEDSIGN_ENABLED == 'true' \}\}/);
  assert.match(text, /\non:\n  workflow_dispatch:\n/);
  assert.doesNotMatch(text, /^\s{2}(push|pull_request|schedule|workflow_run):/m);
});

test('除了 refill 工作，沒有其他工作啟動補資料；只有 ci-deploy 引用 demo-refill.mjs', async () => {
  for (const name of (await readdir(DIR)).filter((n) => /\.ya?ml$/.test(n))) {
    const text = code(await read(name));
    if (name === 'ci-deploy.yml') continue;
    assert.doesNotMatch(text, /demo-refill\.mjs/, name);
  }
  const ci = code(await read('ci-deploy.yml'));
  assert.equal(ci.match(/demo-refill\.mjs/g).length, 1);
  assert.doesNotMatch(ci, /gh workflow run demo-backfill|demo-backfill\.yml\/dispatches/);
});

test('refill 工作的名稱不符合自動更新的驗收工作名稱（驗收的判定不受影響）', async () => {
  // auto-deploy-demo.mjs 的 deployProblem 用 /^acceptance( \/|$)/ 找驗收工作
  assert.doesNotMatch('refill', /^acceptance( \/|$)/);
});

// ---- 文件與程式現況一致 ----
const docs = async (name) => readFile(new URL(`../../docs/${name}`, import.meta.url), 'utf8');

test('文件：deployment.md 有「驗收資料不會用完」一節，寫出目標 20、下限 10、用完仍判失敗、一次最多啟動一次、不增加雲端權限', async () => {
  const doc = await docs('deployment.md');
  const start = doc.indexOf('### 驗收資料不會用完（#1340）');
  assert.ok(start > 0);
  const section = doc.slice(start, doc.indexOf('\n### ', start + 5));
  assert.match(section, /20 份.*10 份/s);
  assert.match(section, /判失敗，不略過/);
  assert.match(section, /最多啟動一次/);
  assert.match(section, /不增加雲端權限/);
  assert.match(section, /refill=true/);
  assert.match(section, /還沒有在示範站實測/);
});

test('文件：清空重建手冊與點點簽整合文件不再寫用完時「略過，不判失敗」', async () => {
  for (const name of ['demo-reset-runbook.md', 'dottedsign-integration.md', 'deployment.md']) {
    const text = await docs(name);
    assert.doesNotMatch(text, /驗收合約已用完，下次清空重建時補/, name);
    assert.doesNotMatch(text, /用完時，驗收記為「略過/, name);
  }
});

test('文件：不再要求「用完時先手動加大常數再補」', async () => {
  const text = await docs('deployment.md');
  assert.doesNotMatch(text, /合約用完時，先加大/);
  assert.doesNotMatch(text, /數量不夠時先加大/);
});
