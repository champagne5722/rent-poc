// 示範站走查（#1278 示範站那一段）的 workflow 靜態檢查。不解析 YAML，只做文字比對，和 workflows-walkthrough.test.mjs、workflows-secret.test.mjs 同一做法。
// 規則：只能手動啟動；只在 demo 分支登入 GCP 與讀密碼，其他分支明確失敗；只跑屋主自租；成品只有截圖與摘要，保存 3 天；密碼不進紀錄。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { DEMO_OPERATOR_EMAIL, SELF_RENTAL_BASE_TIMEOUT_MS, selfRentalTimeoutMs } from './demo-walkthrough-core.mjs';

const root = new URL('../../', import.meta.url);
const read = (path) => readFile(new URL(path, root), 'utf8');
const code = (text) => text.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
const WORKFLOW = '.github/workflows/demo-walkthrough.yml';

/** 某個 job 的內容：從「  <名稱>:」到下一個同層的 job。 */
function job(text, name) {
  const start = text.indexOf(`\n  ${name}:\n`);
  assert.ok(start >= 0, `找不到 job ${name}`);
  const rest = text.slice(start + 1);
  const next = rest.slice(1).search(/\n {2}[\w-]+:\n/);
  return next < 0 ? rest : rest.slice(0, next + 1);
}

test('示範站走查：只能手動啟動，沒有 pull_request、push、排程或被呼叫的觸發', async () => {
  const text = code(await read(WORKFLOW));
  assert.match(text, /^on:\n\s{2}workflow_dispatch:/m);
  assert.doesNotMatch(text, /pull_request|^\s{2}(push|schedule|workflow_call|workflow_run):/m);
});

test('示範站走查：只在 demo 分支登入 GCP 與讀密碼；其他分支由另一個 job 明確失敗，不讀密碼', async () => {
  const text = code(await read(WORKFLOW));
  // 最上層只有讀取權限：id-token 只給走查那個 job
  const top = text.slice(0, text.indexOf('\njobs:'));
  assert.doesNotMatch(top, /id-token/);
  const walk = job(text, 'walk');
  assert.match(walk, /^\s{4}if: \$\{\{ github\.ref == 'refs\/heads\/demo'/m);
  assert.match(walk, /id-token: write/);
  const refuse = job(text, 'refuse');
  assert.match(refuse, /^\s{4}if: \$\{\{ github\.ref != 'refs\/heads\/demo' \|\| vars\.GCP_PROJECT_ID == '' \}\}/m, 'demo 分支缺設定時也明確失敗，不靜默略過');
  assert.match(refuse, /exit 1/);
  assert.doesNotMatch(refuse, /google-github-actions|verify-secret|id-token|PASSWORD/);
  // 登入與讀密碼只出現在走查的 job
  const outside = text.replace(walk, '');
  assert.doesNotMatch(outside, /google-github-actions|demo-verify-auth-password|get-secretmanager-secrets/);
});

test('示範站走查：登入與讀密碼照 demo-acceptance.yml，不引用 GitHub secret，不新增憑證', async () => {
  const walk = job(code(await read(WORKFLOW)), 'walk');
  assert.match(walk, /uses: google-github-actions\/auth@v3\n\s+with:\n\s+workload_identity_provider: \$\{\{ vars\.WIF_PROVIDER \}\}\n\s+service_account: \$\{\{ vars\.DEPLOY_SA \}\}/);
  assert.match(walk, /uses: google-github-actions\/get-secretmanager-secrets@v3/);
  assert.match(walk, /password:\$\{\{ vars\.GCP_PROJECT_ID \}\}\/demo-verify-auth-password\/latest/);
  assert.doesNotMatch(walk, /\$\{\{\s*secrets\./);
  assert.doesNotMatch(walk, /credentials_json|BACKFILL_WIF_PROVIDER/);
});

test('示範站走查：密碼只傳給遮蔽與走查兩個步驟，不寫進環境檔、輸出或摘要，不開 set -x', async () => {
  const text = code(await read(WORKFLOW));
  const uses = text.split('\n').filter((l) => /steps\.verify-secret\.outputs\.password/.test(l));
  assert.equal(uses.length, 2, uses.join('\n'));
  for (const line of uses) assert.match(line, /^\s+DEMO_VERIFY_PASSWORD: \$\{\{ steps\.verify-secret\.outputs\.password \}\}$/);
  assert.doesNotMatch(text, /GITHUB_ENV|GITHUB_OUTPUT/);
  assert.doesNotMatch(text, /set -x|set -[a-z]*x/);
  // 帳密組合的 base64（Basic 標頭的值）先遮蔽：Playwright 的錯誤紀錄可能帶出請求標頭
  assert.match(text, /::add-mask::\$\(printf '%s' "verify:\$DEMO_VERIFY_PASSWORD" \| base64 -w0\)/);
  const echoes = text.split('\n').filter((l) => /\becho\b/.test(l) && !l.includes('::add-mask::'));
  assert.doesNotMatch(echoes.join('\n'), /PASSWORD|outputs\.password/);
  // 摘要只抄走查自己的摘要檔（已遮罩）
  const summary = text.split('\n').filter((l) => /GITHUB_STEP_SUMMARY/.test(l));
  for (const line of summary) assert.doesNotMatch(line, /PASSWORD|password/);
});

test('示範站走查：只跑屋主自租，對象是示範站，網址只寫示範站，不留 trace', async () => {
  const walk = job(code(await read(WORKFLOW)), 'walk');
  assert.match(walk, /run: npx playwright test --project walkthrough --grep "屋主自租" --trace off$/m);
  assert.match(walk, /WALK_TARGET: demo/);
  assert.match(walk, /BASE_URL: https:\/\/rent-poc-demo-\$\{\{ vars\.GCP_PROJECT_NUMBER \}\}\.asia-east1\.run\.app/);
  assert.match(walk, /DEMO_VERIFY_USER: verify/);
  assert.doesNotMatch(walk, /run-e2e\.sh/, '不在執行機起站：對象是示範站');
});

test('示範站走查：程式用 demo 分支自己的版本（第 13 項的結論：不加改用 dev 的輸入）', async () => {
  const text = code(await read(WORKFLOW));
  assert.doesNotMatch(text, /^\s{4}inputs:/m, '沒有輸入');
  assert.doesNotMatch(text, /actions\/checkout@v\d+\n\s+with:\n\s+ref:/, 'checkout 不指定別的分支');
  assert.doesNotMatch(text, /refs\/heads\/dev|--ref dev|ref: dev/);
});

test('示範站走查：成品只有截圖與摘要，保存 3 天；不上傳 trace 與執行紀錄', async () => {
  const text = code(await read(WORKFLOW));
  const upload = text.slice(text.indexOf('actions/upload-artifact'));
  assert.ok(text.includes('actions/upload-artifact'), '要上傳截圖');
  assert.match(upload, /path: walkthrough-out$/m);
  assert.match(upload, /retention-days: 3$/m);
  assert.doesNotMatch(upload, /e2e-results|\.log|trace/);
  assert.match(upload, /if: \$\{\{ always\(\) \}\}/);
});

test('示範站走查：部署後驗收的 workflow 照舊不上傳成品（#1020）', async () => {
  assert.doesNotMatch(code(await read('.github/workflows/demo-acceptance.yml')), /upload-artifact/);
});

test('示範站走查：同一時間只跑一次，不取消進行中的那一次（中途取消會留下沒收拾的刊登）', async () => {
  const text = code(await read(WORKFLOW));
  assert.match(text, /concurrency:\n\s+group: demo-walkthrough\n\s+cancel-in-progress: false/);
});

test('示範站走查：job 的時間上限容得下安裝、測試上限（含簽署）與彙整', async () => {
  const walk = job(code(await read(WORKFLOW)), 'walk');
  const minutes = Number(walk.match(/timeout-minutes:\s*(\d+)/)?.[1]);
  // 安裝約 10 分鐘，彙整測試 60 秒，結束前的收拾 120 秒
  const needed = 10 + (selfRentalTimeoutMs('demo') + 60_000 + 120_000) / 60_000;
  assert.ok(minutes >= needed, `timeout-minutes ${minutes} 不夠，至少要 ${needed}`);
  assert.ok(minutes <= 90, `timeout-minutes ${minutes} 太長`);
});

test('屋主自租走查：本機的測試上限照舊寫成字面值，示範站另外放寬到含簽署的上限', async () => {
  const walk = code(await read('e2e/walkthrough/self-rental.walk.ts'));
  assert.ok(walk.includes(`test.setTimeout(${SELF_RENTAL_BASE_TIMEOUT_MS.toLocaleString('en').replaceAll(',', '_')})`), '本機的字面值');
  assert.match(walk, /test\.setTimeout\(selfRentalTimeoutMs\('demo'\)\)/);
  assert.match(walk, /timeoutMs: DEMO_SIGN_STEP_TIMEOUT_MS/);
});

test('示範站的營運者帳號是示範資料裡的平台營運者', async () => {
  const seed = await read('src/lib/demo-seed/mock-data/organizations.ts');
  const line = seed.split('\n').find((l) => l.includes(`'${DEMO_OPERATOR_EMAIL}'`));
  assert.ok(line, `示範資料沒有 ${DEMO_OPERATOR_EMAIL}`);
  assert.match(line, /operator: \{/);
  assert.match(line, /canLogin: true/);
});

test('示範站走查：第一層保護的標頭只給示範站，page.request 也補', async () => {
  const target = code(await read('e2e/walkthrough/target-demo.ts'));
  assert.match(target, /installOriginAuth\(context, config\)/);
  assert.match(target, /addOriginHeaders\(context\.request, headers\)/);
  assert.match(target, /authHeadersFor\(new URL\(url, origin\)\.href, config\)/);
});

// ---- PR 1442 審查的修正 ----

test('第 8 步：取得簽署連結不是 200 時記下回饋、等一下再按，不直接失敗', async () => {
  const target = code(await read('e2e/walkthrough/target-demo.ts'));
  const loop = target.slice(target.indexOf('async signContractOnScreen'), target.indexOf('async version'));
  assert.match(loop, /signLinkOutcome\(/);
  assert.doesNotMatch(loop, /res\.status\(\) !== 200[^\n]*throw/);
});

test('示範站的截圖與畫面原文不帶出別人的資料：共用清單頁只拍自己那一列或那張卡，找不到時遮住整個內容區；畫面原文只取標題與回饋訊息', async () => {
  const walk = code(await read('e2e/walkthrough/self-rental.walk.ts'));
  const shoot = walk.slice(walk.indexOf('shoot: async'), walk.indexOf('\n});', walk.indexOf('shoot: async')));
  assert.match(shoot, /DEMO/);
  assert.match(shoot, /sharedListPage\(screen\.url\(\)\)/);
  assert.match(shoot, /mask: \[/);
  assert.match(walk, /desk: \(page[^\n]*getByRole\('listitem'\)\.filter\(\{ hasText: owner/);
  assert.match(walk, /rent: \(page[^\n]*getByRole\('link'/);
  const screenText = walk.slice(walk.indexOf('screenText:'), walk.indexOf('\n', walk.indexOf('screenText:')));
  assert.doesNotMatch(screenText, /locator\('body'\)/);
  assert.match(walk, /FEEDBACK_SELECTOR = '[^']*\[role="alert"\][^']*'/);
  const comment = await read(WORKFLOW);
  assert.match(comment, /共用清單頁（審核台、找租屋頁）只拍自己那一列或那張卡/);
});

test('本機走查的截圖不變：共用清單頁的處理只在示範站', async () => {
  const walk = code(await read('e2e/walkthrough/self-rental.walk.ts'));
  assert.match(walk, /if \(DEMO\) \{\s*const kind = sharedListPage\(screen\.url\(\)\)/);
});

test('真的地圖要軟體繪圖：屋主自租走查的瀏覽器帶 SwiftShader 參數（同 map-shots 專案）', async () => {
  const walk = await read('e2e/walkthrough/self-rental.walk.ts');
  const use = walk.slice(walk.indexOf('test.use({'), walk.indexOf('});', walk.indexOf('test.use({')));
  for (const arg of ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist']) assert.ok(use.includes(`'${arg}'`), arg);
});

test('讀版本不拖慢走查：重用一段時間內讀到的值，單次 gcloud 上限 15 秒', async () => {
  const target = code(await read('e2e/walkthrough/target-demo.ts'));
  assert.match(target, /cachedReader\(/);
  assert.match(target, /timeout: 15_000/);
});

test('摘要寫這次實際建的名稱：主測試寫進 run.json，彙整測試讀它（主測試失敗時彙整在另一個 worker，名稱尾碼會重新產生）', async () => {
  const walk = code(await read('e2e/walkthrough/self-rental.walk.ts'));
  assert.match(walk, /writeFileSync\(RUN_FILE,/);
  assert.match(walk, /readFileSync\(RUN_FILE,/);
});

test('結束前的收拾有自己的上限，workflow 提醒人工確認沒下架的刊登', async () => {
  const walk = code(await read('e2e/walkthrough/self-rental.walk.ts'));
  assert.match(walk, /CLEANUP_TIMEOUT_MS/);
  const text = code(await read(WORKFLOW));
  const summary = text.slice(text.indexOf('name: 寫入步驟摘要'), text.indexOf('actions/upload-artifact'));
  assert.match(summary, /cleanup\.txt/);
  assert.match(summary, /run\.json/);
  assert.match(summary, /找租屋頁/);
});

test('審核台找不到自己那一筆時，用看得懂的訊息失敗（寫明清單筆數與上限）', async () => {
  const walk = code(await read('e2e/walkthrough/self-rental.walk.ts'));
  assert.ok((walk.match(/deskMissingMessage\(/g) ?? []).length >= 2, '畫面與用 API 接續都要用');
});

test('文件寫明示範站走查與啟動方式', async () => {
  const deploy = await read('docs/deployment.md');
  assert.match(deploy, /demo-walkthrough\.yml/);
  assert.match(deploy, /gh workflow run demo-walkthrough\.yml --ref demo/);
  const implementing = await read('docs/agents/implementing.md');
  assert.match(implementing, /demo-walkthrough/);
});
