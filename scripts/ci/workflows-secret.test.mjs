// workflow 靜態檢查（#1020）：驗證用密碼只存在 Secret Manager，輪換與驗收的 workflow 都不得讓它出現在紀錄裡。
// 前例：plan.test.mjs 讀 workflow 檔做斷言。這裡不解析 YAML，只用文字比對，所以不需要套件。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile, readdir } from 'node:fs/promises';

const DIR = new URL('../../.github/workflows/', import.meta.url);
const read = (name) => readFile(new URL(name, DIR), 'utf8');
// 去掉整行註解，避免註解裡的說明文字被當成設定
const code = (text) => text.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
const ROTATE = 'rotate-verify-password.yml';
const ACCEPT = 'demo-acceptance.yml';

test('任何 workflow 都不引用 secrets.DEMO_VERIFY_AUTH_PASSWORD', async () => {
  for (const name of (await readdir(DIR)).filter((n) => n.endsWith('.yml'))) {
    assert.doesNotMatch(code(await read(name)), /secrets\.DEMO_VERIFY_AUTH_PASSWORD/, name);
  }
});

test('驗收 workflow 從 Secret Manager 讀密碼，並用 Workload Identity Federation 登入', async () => {
  const text = code(await read(ACCEPT));
  assert.match(text, /workflow_call:/);
  assert.match(text, /id-token: write/);
  assert.match(text, /google-github-actions\/auth@/);
  assert.match(text, /demo-verify-auth-password(:latest)?/);
  assert.match(text, /get-secretmanager-secrets@/);
  assert.match(text, /node scripts\/ci\/demo-acceptance\.mjs/);
});

test('ci-deploy 的 acceptance 工作呼叫驗收 workflow，並給它 id-token 權限', async () => {
  const text = code(await read('ci-deploy.yml'));
  const job = text.slice(text.indexOf('\n  acceptance:'));
  assert.match(job, /uses: \.\/\.github\/workflows\/demo-acceptance\.yml/);
  assert.match(job, /id-token: write/);
  assert.match(job, /needs\.deploy\.result == 'success'/);
});

test('輪換 workflow：手動觸發，只在 demo 分支，與部署共用併發群組', async () => {
  const text = code(await read(ROTATE));
  assert.match(text, /workflow_dispatch:/);
  assert.doesNotMatch(text, /^\s{2}(push|pull_request|schedule):/m);
  assert.match(text, /github\.ref == 'refs\/heads\/demo'/);
  assert.match(text, /group: deploy-demo/);
  assert.match(text, /cancel-in-progress: false/);
  assert.match(text, /id-token: write/);
});

test('輪換 workflow：隨機產生、先遮蔽、用 stdin 寫成新版本、之後才重新部署與驗收', async () => {
  const text = code(await read(ROTATE));
  const gen = text.indexOf('openssl rand -hex 24');
  const mask = text.indexOf('::add-mask::');
  const add = text.indexOf('gcloud secrets versions add demo-verify-auth-password');
  const redeploy = text.indexOf('gcloud run services update');
  const accept = text.indexOf('demo-acceptance.yml');
  assert.ok(gen >= 0 && mask > gen, '產生後必須先遮蔽');
  assert.ok(add > mask, '遮蔽後才能寫入 Secret Manager');
  assert.match(text, /versions add demo-verify-auth-password[^\n]*--data-file=-/);
  assert.ok(redeploy > add, '新版本寫入後才重新部署');
  assert.ok(accept > redeploy, '重新部署後才驗收');
  assert.match(text, /needs: rotate/);
});

test('輪換 workflow：密碼不寫進摘要、檔案或標準輸出', async () => {
  const text = code(await read(ROTATE));
  assert.doesNotMatch(text, /GITHUB_STEP_SUMMARY/);
  assert.doesNotMatch(text, /GITHUB_OUTPUT/);
  assert.doesNotMatch(text, /GITHUB_ENV/);
  assert.doesNotMatch(text, /set -x|set -[a-z]*x/);
  // 密碼變數不得出現在 echo、printf 以外的位置，也不得導向檔案
  for (const line of text.split('\n')) {
    if (!/NEW_PASSWORD/.test(line)) continue;
    const ok = /openssl rand -hex 24|::add-mask::|printf '%s' "\$NEW_PASSWORD" \| gcloud secrets versions add|unset NEW_PASSWORD/.test(line);
    assert.ok(ok, `不允許的用法：${line.trim()}`);
    assert.doesNotMatch(line, /\s>>?\s*(?!\/dev\/null)\S/, line);
  }
  assert.doesNotMatch(text, /upload-artifact/);
});

test('輪換 workflow：用 setup-gcloud 並固定主版本，gcloud 指令才有保證的環境', async () => {
  const text = code(await read(ROTATE));
  const auth = text.indexOf('google-github-actions/auth@');
  const setup = text.search(/google-github-actions\/setup-gcloud@v\d+/);
  const add = text.indexOf('gcloud secrets versions add');
  assert.ok(setup > auth, 'setup-gcloud 必須在登入之後');
  assert.ok(add > setup, 'setup-gcloud 必須在第一個 gcloud 指令之前');
});
