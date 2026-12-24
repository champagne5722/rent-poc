// 走查（#1278：五種業務走查與屋主自租走查；#1456：包租給業者走查）的 workflow 與接線的靜態檢查。不解析 YAML，只做文字比對，和 workflows-secret.test.mjs 同一做法。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readdir, readFile } from 'node:fs/promises';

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
  for (const path of ['e2e/walkthrough/five-businesses.walk.ts', 'e2e/walkthrough/self-rental.walk.ts', 'e2e/walkthrough/master-lease-practice.walk.ts', 'e2e/walkthrough/target.ts', 'e2e/walkthrough/target-demo.ts']) {
    const text = await read(path);
    assert.doesNotMatch(code(text), /console\.(log|info|error)\([^)]*(password|PASSWORD|sign_link|sign-link|otp)/, path);
  }
});

test('測試逾時加總不超過 workflow 逾時（扣掉安裝與建置的 15 分鐘）：加總 e2e/walkthrough/ 底下每一個 .walk.ts', async () => {
  const dir = new URL('e2e/walkthrough/', root);
  const files = (await readdir(dir)).filter((f) => f.endsWith('.walk.ts'));
  assert.ok(['five-businesses.walk.ts', 'self-rental.walk.ts', 'master-lease-practice.walk.ts'].every((f) => files.includes(f)), files.join('、'));
  const walk = (await Promise.all(files.map((f) => read(`e2e/walkthrough/${f}`)))).join('\n');
  const total = [...walk.matchAll(/test\.setTimeout\((\d+(?:_\d+)*)\)/g)].map((m) => Number(m[1].replaceAll('_', ''))).reduce((a, b) => a + b, 0) / 1000;
  const minutes = Number((await read('.github/workflows/walkthrough.yml')).match(/timeout-minutes:\s*(\d+)/)[1]);
  assert.ok(total > 0, '找不到 test.setTimeout');
  assert.ok(total <= (minutes - 15) * 60, `測試逾時加總 ${total} 秒，workflow 只有 ${minutes} 分鐘`);
});

test('走查 workflow 的 paths 涵蓋它依賴的 helper、基準與設定檔，摘要寫 PR 的 head commit', async () => {
  const text = code(await read('.github/workflows/walkthrough.yml'));
  for (const path of ['e2e/walkthrough/**', 'e2e/helpers/**', 'e2e/baseline/**', 'playwright.config.ts', 'scripts/e2e/**', 'scripts/ci/demo-walkthrough*', 'scripts/ci/walkthrough-*.mjs']) assert.ok(text.includes(`'${path}'`), path);
  assert.match(text, /WALK_COMMIT:.*pull_request\.head\.sha/);
});

test('走查用真實時間：外殼設 WALK_REAL_TIME，專案設 actionTimeout', async () => {
  assert.match(await read('scripts/e2e/run-e2e.sh'), /walkthrough \] && export WALK_REAL_TIME=1/);
  assert.match(await read('playwright.config.ts'), /name: 'walkthrough'[\s\S]*actionTimeout: 20_000/);
});

test('手動執行可以只跑名稱符合的走查：選用的輸入經環境變數傳給外殼，不直接展開在指令裡；PR 觸發時是空值，照舊全跑', async () => {
  const text = code(await read('.github/workflows/walkthrough.yml'));
  assert.match(text, /^\s{2}workflow_dispatch:\n\s{4}inputs:\n\s{6}only:\n/m);
  assert.match(text, /^\s{8}required: false$/m);
  assert.match(text, /^\s{8}default: ''$/m);
  assert.match(text, /WALK_ONLY: \$\{\{ inputs\.only \}\}/);
  const run = text.match(/run: (.*run-e2e\.sh walkthrough.*)/)[1];
  assert.doesNotMatch(run, /\$\{\{/, '輸入不得直接展開在 run 裡');
  assert.match(run, /\$\{WALK_ONLY:\+--grep "\$WALK_ONLY"\}/);
});

test('步驟摘要也寫屋主自租走查的摘要', async () => {
  const text = code(await read('.github/workflows/walkthrough.yml'));
  assert.match(text, /walkthrough-out\/summary\.md/);
  assert.match(text, /walkthrough-out\/self-rental\/summary\.md/);
});

test('步驟摘要也寫包租給業者走查的摘要（#1456）', async () => {
  const text = code(await read('.github/workflows/walkthrough.yml'));
  assert.match(text, /walkthrough-out\/master-lease-practice\/summary\.md/);
});

test('包租給業者走查的測試標題能單獨用 only 選到，不和五種業務的「包租」「轉租」撞名（#1456）', async () => {
  const walks = await Promise.all(['five-businesses.walk.ts', 'self-rental.walk.ts'].map((f) => read(`e2e/walkthrough/${f}`)));
  const mine = await read('e2e/walkthrough/master-lease-practice.walk.ts');
  const titles = (text) => [...text.matchAll(/^(?:test\(|const MAIN_TEST = )'([^']+)'/gm)].map((m) => m[1]);
  const own = titles(mine);
  assert.ok(own.length >= 2 && own.every((t) => t.startsWith('包租給業者：')), own.join('、'));
  for (const other of walks.flatMap(titles)) assert.ok(!other.includes('包租給業者'), other);
});
