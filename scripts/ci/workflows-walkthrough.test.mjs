// 五種業務走查（#1278）的 workflow 與接線的靜態檢查。不解析 YAML，只做文字比對，和 workflows-secret.test.mjs 同一做法。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';

const root = new URL('../../', import.meta.url);
const read = (path) => readFile(new URL(path, root), 'utf8');
const code = (text) => text.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');

test('走查 workflow：只有手動與限定路徑的 PR 兩種啟動方式，不是必要檢查也不排程', async () => {
  const text = code(await read('.github/workflows/walkthrough.yml'));
  assert.match(text, /^\s{2}workflow_dispatch:/m);
  assert.match(text, /^\s{2}pull_request:\n\s{4}paths:/m);
  assert.doesNotMatch(text, /^\s{2}(push|schedule|workflow_call):/m);
  assert.doesNotMatch(text, /^\s{6}branches:/m);
});

test('走查 workflow：不需要密碼或 GCP 登入，不引用 secret', async () => {
  const text = code(await read('.github/workflows/walkthrough.yml'));
  assert.doesNotMatch(text, /id-token: write/);
  assert.doesNotMatch(text, /google-github-actions/);
  assert.doesNotMatch(text, /\$\{\{\s*secrets\./);
  assert.doesNotMatch(text, /DEMO_VERIFY|WALK_TARGET/, '這個 workflow 只跑 PR 當下的程式，不對示範站執行');
});

test('走查 workflow：用既有的起站外殼跑 walkthrough 專案', async () => {
  const text = code(await read('.github/workflows/walkthrough.yml'));
  assert.match(text, /scripts\/e2e\/run-e2e\.sh walkthrough/);
});

test('走查 workflow：只上傳截圖與摘要，保存期限不超過 3 天；不上傳 trace 與伺服器 log（內含登入驗證碼）', async () => {
  const text = code(await read('.github/workflows/walkthrough.yml'));
  const upload = text.slice(text.indexOf('upload-artifact'));
  assert.match(upload, /walkthrough-out/);
  assert.doesNotMatch(upload, /e2e-results|e2e-logs|\.log/);
  assert.doesNotMatch(text, /--trace/);
  const days = Number(upload.match(/retention-days:\s*(\d+)/)?.[1]);
  assert.ok(days >= 1 && days <= 3, `保存期限 ${days} 天`);
});

test('既有的 npm run e2e 與 e2e:visual 不跑走查：走查是獨立的 Playwright 專案', async () => {
  const pkg = JSON.parse(await read('package.json'));
  assert.match(pkg.scripts.e2e, /run-e2e\.sh flows/);
  assert.match(pkg.scripts['e2e:visual'], /run-e2e\.sh visual/);
  const config = await read('playwright.config.ts');
  const flows = config.match(/name: 'flows',[\s\S]*?\}/)[0];
  assert.match(flows, /testMatch: 'flows\/\*\.e2e\.ts'/);
  assert.match(config, /name: 'walkthrough',\s*testMatch: 'walkthrough\/\*\.walk\.ts'/);
  const shell = await read('scripts/e2e/run-e2e.sh');
  assert.match(shell, /flows\|visual\|baseline\|walkthrough/);
});

test('CI 其他工作不跑走查：ci-deploy.yml 沒有 walkthrough', async () => {
  assert.doesNotMatch(await read('.github/workflows/ci-deploy.yml'), /walkthrough/);
});

test('走查的檔案不含密碼、驗證碼或簽署連結的輸出', async () => {
  for (const path of ['e2e/walkthrough/five-businesses.walk.ts', 'e2e/walkthrough/target.ts', 'e2e/walkthrough/target-demo.ts']) {
    const text = await read(path);
    assert.doesNotMatch(code(text), /console\.(log|info|error)\([^)]*(password|PASSWORD|sign_link|sign-link|otp)/, path);
  }
});
