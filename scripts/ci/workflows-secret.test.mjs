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

// 兩個 workflow 都不得把密碼寫進摘要、檔案或標準輸出，也不得引用舊的 GitHub secret（#1147）
for (const name of [ROTATE, ACCEPT]) {
  test(`${name}：密碼不寫進摘要、檔案、環境檔或標準輸出，也不上傳密碼相關的成品`, async () => {
    const text = code(await read(name));
    assert.doesNotMatch(text, /GITHUB_STEP_SUMMARY/);
    assert.doesNotMatch(text, /GITHUB_OUTPUT/);
    assert.doesNotMatch(text, /GITHUB_ENV/);
    assert.doesNotMatch(text, /set -x|set -[a-z]*x/);
    // 上傳成品：輪換 workflow 完全不得上傳；驗收 workflow 只得上傳設計系統展示站的截圖（#1132），而且那一步不得碰密碼
    const uploads = text.split(/\n(?=\s*- )/).filter((step) => /upload-artifact/.test(step));
    if (name === ACCEPT) {
      for (const step of uploads) {
        assert.match(step, /path:[^\n]*demo-design-system-screenshots\/\*\.png\s*$/m, '只得上傳展示站截圖資料夾的 png');
        assert.doesNotMatch(step, /password|secret/i, '上傳那一步不得碰密碼');
      }
    } else {
      assert.deepEqual(uploads, [], '不得上傳成品');
    }
    assert.doesNotMatch(text, /\$\{\{\s*secrets\./, '不得引用任何 GitHub secret');
    const echoes = text.split('\n').filter((l) => /\becho\b/.test(l) && !l.includes('::add-mask::'));
    assert.doesNotMatch(echoes.join('\n'), /\$\{?\w*PASSWORD|outputs\.password/, '不得 echo 密碼（遮蔽用的 ::add-mask:: 除外）');
  });
}

test('輪換 workflow：密碼變數只出現在產生、遮蔽、stdin 寫入與清除', async () => {
  const text = code(await read(ROTATE));
  for (const line of text.split('\n')) {
    if (!/NEW_PASSWORD/.test(line)) continue;
    const ok = /openssl rand -hex 24|::add-mask::|printf '%s' "\$NEW_PASSWORD" \| gcloud secrets versions add|unset NEW_PASSWORD/.test(line);
    assert.ok(ok, `不允許的用法：${line.trim()}`);
    assert.doesNotMatch(line, /\s>>?\s*(?!\/dev\/null)\S/, line);
  }
});

test('驗收 workflow：驗證用密碼只從 get-secretmanager-secrets 的輸出取得，只傳給驗收腳本', async () => {
  const text = code(await read(ACCEPT));
  const uses = text.split('\n').filter((l) => /steps\.verify-secret\.outputs\.password/.test(l));
  assert.equal(uses.length, 1);
  assert.match(uses[0], /DEMO_VERIFY_PASSWORD:/);
});

test('輪換 workflow：重新部署失敗時，用舊版本號把 Cloud Run 退回舊密碼（#1147）', async () => {
  const text = code(await read(ROTATE));
  const redeploy = text.indexOf('gcloud run services update');
  const rollback = text.indexOf('--update-secrets DEMO_VERIFY_AUTH_PASSWORD=demo-verify-auth-password:');
  assert.match(text, /id: redeploy/);
  assert.match(text, /if: \$\{\{ failure\(\) && steps\.redeploy\.outcome == 'failure' \}\}/);
  assert.ok(rollback > redeploy, '回復步驟在重新部署之後');
  // 舊版本號：新版本寫入前取得，不能用 latest
  assert.match(text, /OLD_VERSION/);
  assert.doesNotMatch(text.slice(rollback, rollback + 120), /:latest/);
});

test('文件：輪換失敗表寫有回復方式，不再寫無法退回', async () => {
  const deploy = await readFile(new URL('../../docs/deployment.md', import.meta.url), 'utf8');
  assert.doesNotMatch(deploy, /無法退回舊密碼/);
  assert.match(deploy, /--update-secrets DEMO_VERIFY_AUTH_PASSWORD=demo-verify-auth-password:/);
  assert.match(deploy, /repo 只剩 `ANTHROPIC_API_KEY` 一個 GitHub secret/);
  assert.doesNotMatch(deploy, /repo 沒有 GitHub secrets/);
  const head = await read(ROTATE);
  assert.doesNotMatch(head, /無法退回舊密碼/);
});

test('串接文件：簽完到合約生效先用 demo-backfill 補，清空重建是另一個選項', async () => {
  const doc = await readFile(new URL('../../docs/dottedsign-integration.md', import.meta.url), 'utf8');
  const sec = doc.slice(doc.indexOf('### 簽完到合約生效'));
  assert.doesNotMatch(sec, /補的做法都是清空重建/);
  assert.match(sec, /demo-backfill/);
});

test('輪換 workflow：用 setup-gcloud 並固定主版本，gcloud 指令才有保證的環境', async () => {
  const text = code(await read(ROTATE));
  const auth = text.indexOf('google-github-actions/auth@');
  const setup = text.search(/google-github-actions\/setup-gcloud@v\d+/);
  const add = text.indexOf('gcloud secrets versions add');
  assert.ok(setup > auth, 'setup-gcloud 必須在登入之後');
  assert.ok(add > setup, 'setup-gcloud 必須在第一個 gcloud 指令之前');
});
