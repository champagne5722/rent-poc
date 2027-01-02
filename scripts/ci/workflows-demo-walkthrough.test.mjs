// 示範站走查（#1278 示範站那一段）的 workflow 靜態檢查。不解析 YAML，只做文字比對，和 workflows-walkthrough.test.mjs、workflows-secret.test.mjs 同一做法。
// 規則：只能手動啟動；只在 demo 分支登入 GCP 與讀密碼，其他分支明確失敗；只跑屋主自租；成品只有截圖與摘要，保存 3 天；密碼不進紀錄。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { CLEANUP_FILES, DEMO_OPERATOR_EMAIL, SELF_RENTAL_BASE_TIMEOUT_MS, SELF_RENTAL_EXAMPLES, SELF_RENTAL_RULES_TIMEOUT_MS, selfRentalTimeoutMs, validateExampleBinding } from './demo-walkthrough-core.mjs';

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
  // 唯一的輸入是這次走到哪裡（until），沒有選分支或版本的輸入
  const inputs = [...text.matchAll(/^\s{6}([\w-]+):\n\s{8}description:/gm)].map((m) => m[1]);
  assert.deepEqual(inputs, ['until']);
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
  // 安裝約 10 分鐘，彙整測試 60 秒，兩條走查結束前的收拾各 120 秒
  const needed = 10 + (selfRentalTimeoutMs('demo') + SELF_RENTAL_RULES_TIMEOUT_MS + 60_000 + 2 * 120_000) / 60_000;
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
  const start = target.indexOf('async signContractOnScreen');
  const end = target.indexOf('async completeDocument', start);
  assert.ok(start >= 0 && end > start, '擷取範圍的頭尾都要找得到');
  const loop = target.slice(start, end);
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

test('摘要寫這次實際建的名稱：兩條走查都寫進 run.json，彙整測試與 workflow 讀它（主測試失敗時後續在另一個 worker，名稱尾碼會重新產生）', async () => {
  const walk = code(await read('e2e/walkthrough/self-rental.walk.ts'));
  assert.match(walk, /writeFileSync\(RUN_FILE,/);
  assert.match(walk, /readFileSync\(RUN_FILE,/);
  assert.match(walk, /rulesListingTitle: RULES_LISTING_TITLE/);
});

test('結束前的收拾有自己的上限，workflow 檢查兩條走查各自的收拾紀錄並提醒人工確認沒下架的刊登', async () => {
  const walk = code(await read('e2e/walkthrough/self-rental.walk.ts'));
  assert.match(walk, /CLEANUP_TIMEOUT_MS/);
  assert.match(walk, /CLEANUP_FILES\.main/);
  assert.match(walk, /CLEANUP_FILES\.rules/);
  assert.equal(CLEANUP_FILES.main, 'cleanup-main.txt');
  assert.equal(CLEANUP_FILES.rules, 'cleanup-rules.txt');
  const text = code(await read(WORKFLOW));
  const summary = text.slice(text.indexOf('name: 寫入步驟摘要'), text.indexOf('actions/upload-artifact'));
  assert.match(summary, /CLEANUP_FILES\.main/);
  assert.match(summary, /CLEANUP_FILES\.rules/);
  assert.match(summary, /cleanupSummaryLines/);
  assert.match(summary, /run\.json/);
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

// ---- PR 1442 第二輪：分段執行、沙盒額度用完、小修 ----

test('示範站走查：手動輸入選走到哪裡，兩個選項和程式的對照一致，預設走到送簽前；輸入經環境變數傳入', async () => {
  const text = code(await read(WORKFLOW));
  const { WALK_SCOPE_OPTIONS } = await import('./demo-walkthrough-core.mjs');
  assert.match(text, /^\s{4}inputs:\n\s{6}until:\n/m);
  assert.match(text, /^\s{8}type: choice$/m);
  assert.ok(text.includes(`        default: ${WALK_SCOPE_OPTIONS['before-send']}\n`), '預設是走到送簽前');
  for (const label of Object.values(WALK_SCOPE_OPTIONS)) assert.ok(text.includes(`          - ${label}\n`), label);
  assert.match(text, /^\s{10}WALK_UNTIL: \$\{\{ inputs\.until \}\}$/m);
  const run = text.match(/run: (npx playwright test[^\n]*)/)[1];
  assert.doesNotMatch(run, /\$\{\{/, '輸入不得直接展開在指令裡');
});

test('文件與 workflow 檔頭寫出兩種啟動方式的完整指令', async () => {
  const { WALK_SCOPE_OPTIONS } = await import('./demo-walkthrough-core.mjs');
  for (const path of ['docs/deployment.md', 'docs/agents/implementing.md', WORKFLOW]) {
    const text = await read(path);
    assert.ok(text.includes('gh workflow run demo-walkthrough.yml --ref demo'), `${path}：走到送簽前`);
    // 值有空格（「用 1 份」），沒加引號時殼層會拆開，照抄會失敗
    assert.ok(text.includes(`gh workflow run demo-walkthrough.yml --ref demo -f "until=${WALK_SCOPE_OPTIONS.all}"`), `${path}：九步全走要加引號`);
    assert.ok(!text.includes(`-f until=${WALK_SCOPE_OPTIONS.all}`), `${path}：不得有沒加引號的寫法`);
  }
});

test('走到送簽前：第 7 到 9 步不執行，記成「這次沒有執行」；必備截圖只算有執行的步驟；九步全走時照舊全部要求', async () => {
  const walk = code(await read('e2e/walkthrough/self-rental.walk.ts'));
  assert.match(walk, /walkScope\(process\.env\.WALK_UNTIL\)/);
  assert.match(walk, /if \(SCOPE === 'before-send'\) \{[\s\S]*?b\.skip\([\s\S]*?return;/);
  assert.match(walk, /SCOPE === 'before-send' \? REQUIRED\.filter\(/);
});

test('九步全走：送簽在示範站只按一次，失敗不用 API 重送；沙盒額度用完標成不是產品的問題，後面的步驟不執行', async () => {
  const walk = code(await read('e2e/walkthrough/self-rental.walk.ts'));
  assert.match(walk, /sandboxQuotaExhausted\(/);
  assert.match(walk, /blocked: SANDBOX_QUOTA_NOTE/);
  // 示範站的送簽不經 screenGroup（它失敗時會用 API 接續，等於再送一次）
  const demoSend = walk.slice(walk.indexOf('if (DEMO) {', walk.indexOf('---- 7.')), walk.indexOf('---- 8.'));
  assert.doesNotMatch(demoSend.slice(0, demoSend.indexOf('} else')), /screenGroup|\/send`/);
});

test('用 API 接續判定出租權源時，只判定這次自己建的屋主組織送的項目', async () => {
  const walk = code(await read('e2e/walkthrough/self-rental.walk.ts'));
  assert.match(walk, /i\.type === 'leasing_authority' && i\.summary\.claimantOrgName === owner\.orgName &&/);
});

test('收拾拋出例外時，紀錄寫刊登名稱並請人工確認', async () => {
  const walk = code(await read('e2e/walkthrough/self-rental.walk.ts'));
  // 第三輪起提醒放句首（見下方「收拾的紀錄」）
  assert.match(walk, /line = `請人工到找租屋頁確認「\$\{created\.title\}」已下架。下架時發生錯誤：/);
});

// ---- PR 1442 第三輪 ----

test('第 7 步送簽：步驟有自己的上限，等送簽回應的時間比它短；回應讀不到時先輪詢案件狀態再判定，不重送', async () => {
  const { SEND_RESPONSE_TIMEOUT_MS, SEND_SETTLE_MS, SEND_STEP_TIMEOUT_MS } = await import('./demo-walkthrough-core.mjs');
  assert.ok(SEND_RESPONSE_TIMEOUT_MS < SEND_STEP_TIMEOUT_MS, '等回應先到期');
  assert.ok(SEND_SETTLE_MS >= 60_000 && SEND_SETTLE_MS <= 90_000);
  // 步驟內依序：等回應、輪詢案件狀態、確認視窗消失 30 秒、送簽提示 30 秒，再留 30 秒給按鈕與截圖
  assert.ok(SEND_STEP_TIMEOUT_MS >= SEND_RESPONSE_TIMEOUT_MS + SEND_SETTLE_MS + 30_000 + 30_000 + 30_000, '步驟上限容得下步驟內每一段等待的加總');
  const { selfRentalTimeoutMs, SELF_RENTAL_BASE_TIMEOUT_MS, DEMO_SIGN_STEP_TIMEOUT_MS } = await import('./demo-walkthrough-core.mjs');
  assert.ok(selfRentalTimeoutMs('demo') >= SELF_RENTAL_BASE_TIMEOUT_MS + DEMO_SIGN_STEP_TIMEOUT_MS + SEND_STEP_TIMEOUT_MS + SEND_SETTLE_MS, '測試上限要算進送簽步驟與失敗後的輪詢');
  const walk = code(await read('e2e/walkthrough/self-rental.walk.ts'));
  assert.match(walk, /sendResponseMissing/, '沒看到送簽回應時，摘要寫明無法排除額度用完');
  assert.match(walk, /timeout: SEND_RESPONSE_TIMEOUT_MS/);
  assert.match(walk, /timeoutMs: SEND_STEP_TIMEOUT_MS/);
  // 送簽送出之後，和步驟失敗後的判定，都先輪詢案件狀態 SEND_SETTLE_MS；本機照舊 60 秒
  assert.match(walk, /expect\.poll\(\(\) => caseState\(ownerPage, caseId\), \{ timeout: DEMO \? SEND_SETTLE_MS : 60_000 \}\)/);
  assert.match(walk, /expect\.poll\(\(\) => caseState\(ownerPage, caseId\), \{ timeout: SEND_SETTLE_MS \}\)\.toBe\('signing'\)/);
});

test('收拾的紀錄：人工確認的提醒與刊登名稱在句首，截字只截錯誤訊息；兩條走查各自寫獨立檔案不互蓋', async () => {
  const walk = code(await read('e2e/walkthrough/self-rental.walk.ts'));
  assert.match(walk, /line = `請人工到找租屋頁確認「\$\{created\.title\}」已下架。下架時發生錯誤：\$\{[^`]*\.slice\(0, 200\)\}`/);
  assert.match(walk, /const cleanupFile = test\.info\(\)\.title === MAIN_TEST \? CLEANUP_MAIN : CLEANUP_RULES;/);
  assert.match(walk, /writeFileSync\(cleanupFile, scrubWalkthroughText\(line\)\);/);
  assert.doesNotMatch(walk, /scrubWalkthroughText\(line\)\.slice\(/);
});

test('摘要說明：九步全走只寫這次選了九步全走，有沒有用到額度看第 7 步', async () => {
  const walk = code(await read('e2e/walkthrough/self-rental.walk.ts'));
  assert.match(walk, /'這次選了「九步全走」：有沒有用到點點簽沙盒額度（往回算 24 小時 20 份）看第 7 步送簽的結果'/);
  assert.doesNotMatch(walk, /送簽一次，用 1 份點點簽沙盒額度/);
});

test('文件：額度用完時 workflow 顯示失敗，先看摘要上的原因', async () => {
  const deploy = await read('docs/deployment.md');
  assert.match(deploy, /額度用完時這支 workflow 會顯示失敗（九步沒有走完），先看步驟摘要上的原因/);
});

// ---- #1767：示範站照屋主的操作走完，每件事都有證據 ----

test('第二條走查：示範站也會執行，測試上限寫成字面值，結束後照樣收拾刊登', async () => {
  const walk = code(await read('e2e/walkthrough/self-rental.walk.ts'));
  assert.match(walk, /const RULES_TEST = '屋主自租：/, '標題含「屋主自租」，示範站的 --grep 才選得到');
  const body = walk.slice(walk.indexOf('test(RULES_TEST'));
  assert.ok(body.includes(`test.setTimeout(${SELF_RENTAL_RULES_TIMEOUT_MS.toLocaleString('en').replaceAll(',', '_')})`));
  assert.match(walk, /!\[MAIN_TEST, RULES_TEST\]\.includes\(test\.info\(\)\.title\)/);
});

test('第二條走查不送線上簽署：確認視窗要寫「紙本簽署」才按確認，不用點點簽的額度', async () => {
  const rules = code(await read('e2e/walkthrough/self-rental-rules.ts'));
  const confirms = [...rules.matchAll(/name: '確認送簽'/g)];
  assert.equal(confirms.length, 1);
  const before = rules.slice(0, confirms[0].index);
  assert.ok(before.lastIndexOf("getByText('紙本簽署')") > before.lastIndexOf("name: '送簽', exact: true }).click()"));
});

test('第二條走查：用 API 備資料的只有登記設備那一步，而且標明缺口', async () => {
  const rules = code(await read('e2e/walkthrough/self-rental-rules.ts'));
  assert.equal([...rules.matchAll(/^.*b\.step\([^\n]*, 'api', /gm)].length, 1);
  assert.equal([...rules.matchAll(/'(POST|PUT|PATCH|DELETE)'/g)].length, 1);
  assert.match(rules, /gap: '登記動產還沒有畫面入口/);
});

test('改壞模式：示範站走查的 workflow 不得設 WALK_BREAK；走查本身也會拒絕', async () => {
  assert.doesNotMatch(code(await read(WORKFLOW)), /WALK_BREAK/);
  assert.match(code(await read('e2e/walkthrough/self-rental.walk.ts')), /breakMode\(process\.env\.WALK_BREAK, DEMO \? 'demo' : 'local'\)/);
});

test('屋主自租的走查開頁後等載入完才動手（#1801）：不直接用 helpers/ui 的 visit，連結不用重試點擊', async () => {
  for (const file of ['self-rental.walk.ts', 'self-rental-rules.ts', 'self-rental-ui.ts']) {
    const text = code(await read(`e2e/walkthrough/${file}`));
    const fromHelpers = text.match(/import \{([^}]*)\} from '\.\.\/helpers\/ui'/)?.[1] ?? '';
    assert.doesNotMatch(fromHelpers, /\bvisit\b/, `${file} 要用 draft-ui 的 visit`);
    assert.match(text, /import \{[^}]*\bvisit\b[^}]*\} from '\.\/draft-ui'/, `${file} 要用 draft-ui 的 visit`);
    assert.doesNotMatch(text, /clickUntil\([^\n]*getByRole\('link'/, `${file} 點連結要用 openLink`);
    assert.doesNotMatch(text, /getByRole\('link'[^\n;]*\)\.click\(\)/, `${file} 點連結要用 openLink`);
  }
});

test('例子清單與掛載一致：33 個例子每個檢查都有掛在走查程式上，沒有孤兒檢查也沒有清單外的例子或檢查', async () => {
  const main = code(await read('e2e/walkthrough/self-rental.walk.ts'));
  const rules = code(await read('e2e/walkthrough/self-rental-rules.ts'));
  for (const text of [main, rules]) {
    const failed = [...text.matchAll(/failFirst\(b, \w+, (?:\{ \.\.\.)?(\w+)/g)].map((m) => m[1]);
    assert.ok(failed.length > 0);
    for (const name of new Set(failed)) assert.ok(text.includes(`verify(b, ${name})`), `${name} 只有先失敗，沒有後通過`);
  }
  const wanted = { 'F01-C01': 4, 'F01-C02': 3, 'F01-C03': 3, 'F01-C04': 3, 'F05-C01': 3, 'F05-C02': 4, 'F05-C03': 4, 'F17-C01': 5, 'F17-C02': 4 };
  const ids = Object.entries(wanted).flatMap(([item, count]) => Array.from({ length: count }, (_, i) => `${item}-E0${i + 1}`));
  assert.equal(ids.length, 33);
  assert.deepEqual(SELF_RENTAL_EXAMPLES.map((e) => e.id).sort(), [...ids].sort());
  for (const ex of SELF_RENTAL_EXAMPLES) assert.ok(ex.checks.length >= 1, `${ex.id} 至少要列一個檢查`);

  const combined = `${main}\n${rules}`;
  const usedChecks = [...combined.matchAll(/checks:\s*\[([^\]]+)\]/g)]
    .flatMap((m) => [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]));
  const usedExamples = [...combined.matchAll(/F\d{2}-C\d{2}-E\d{2}/g)].map((m) => m[0]);
  const binding = validateExampleBinding(SELF_RENTAL_EXAMPLES, usedChecks, usedExamples);
  assert.deepEqual(binding.unattachedChecks, [], '有清單裡的檢查沒有人掛上');
  assert.deepEqual(binding.unknownChecks, [], '走查程式出現清單外的檢查');
  assert.deepEqual(binding.unknownExamples, [], '走查程式出現清單外的例子');
  assert.match(main, /exampleManifest: SELF_RENTAL_EXAMPLES/, '彙整摘要必須傳入 33 例清單');
});

test('審查觀察 D 四個斷言與 B 兩項改壞補強都已落實', async () => {
  const main = code(await read('e2e/walkthrough/self-rental.walk.ts'));
  const rules = code(await read('e2e/walkthrough/self-rental-rules.ts'));
  // D1：F01-C02-E01 核對期間沒有「修正建號」按鈕
  assert.match(rules, /getByRole\('button', \{ name: '修正建號' \}\), '核對期間沒有「修正建號」按鈕'\)\.toHaveCount\(0\)/);
  // D2：F05-C02-E01 滿 3 日回到文件頁後斷言「送簽」按鈕可見
  assert.match(main, /getByRole\('button', \{ name: '送簽', exact: true \}\), '審閱期已滿，文件頁看得到「送簽」按鈕'\)\.toBeVisible/);
  // D3：F17-C01-E02 重整確認不合法刊登沒有存進去；改壞那兩次跑在 brokenId，不污染乙屋（secondId）
  assert.match(rules, /不合法的刊登沒有存進去，重整後仍可看到「建立刊登」/);
  assert.match(rules, /failFirst\(b, broken, listingGuard, listingRules\(brokenId, '36000', DESCRIPTION_BANNED\)\)/);
  assert.match(rules, /listingRules\(brokenId, '36001', '測試用刊登'\)/);
  // D4：F17-C01-E05 核對實際數值（12.5 坪、屋齡 12 年、法定用途：住家用）
  assert.match(rules, /\/12\\\.5\\s\*坪\//);
  assert.match(rules, /\/屋齡\\s\*12\\s\*年\//);
  assert.match(rules, /\/法定用途\[：:\]\\s\*住家用\//);
  // B1：F05-C03-E03 補姓名與補租金兩次改壞
  assert.match(rules, /broken: '把租金填上'/);
  // B2：F05-C03-E04 補非提早簽署不應警示的改壞
  assert.match(rules, /非提早簽署不應警示/);
});

test('審查必改 4（中途取消）：第一條收拾完、第二條走查發布後中途取消沒有收拾紀錄時，workflow 仍必須印出第二條的刊登名稱請人工確認', async () => {
  const workflowText = await read(WORKFLOW);
  const blockMatch = workflowText.match(/- name: 寫入步驟摘要\n[\s\S]*?run: \|\n([\s\S]*?)(?=\n      - |\n      # )/);
  assert.ok(blockMatch, '找不到「寫入步驟摘要」步驟的 run 腳本');
  const script = blockMatch[1].replace(/^ {10}/gm, '');
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'demo-walk-cleanup-'));
  try {
    const outDir = path.join(tmp, 'walkthrough-out', 'self-rental');
    mkdirSync(outDir, { recursive: true });
    symlinkSync(fileURLToPath(new URL('../../scripts', import.meta.url)), path.join(tmp, 'scripts'));
    writeFileSync(path.join(outDir, 'summary.md'), '## 摘要\n');
    // 第一條走查已經收拾完（新舊檔名都放，驗證舊邏輯會被單一 cleanup.txt 騙過）
    writeFileSync(path.join(outDir, 'cleanup.txt'), '主線刊登已下架');
    writeFileSync(path.join(outDir, 'cleanup-main.txt'), '主線刊登已下架');
    writeFileSync(path.join(outDir, 'run.json'), JSON.stringify({
      listingTitle: '測試 大安區自租套房 MAIN1',
      rulesListingTitle: '測試 紙本簽整層住家 RULES2',
    }));
    const summaryFile = path.join(tmp, 'step-summary.md');
    execFileSync('bash', ['-euo', 'pipefail', '-c', script], {
      cwd: tmp,
      env: { ...process.env, GITHUB_STEP_SUMMARY: summaryFile },
      encoding: 'utf8',
    });
    const out = readFileSync(summaryFile, 'utf8');
    assert.match(out, /請人工確認/);
    assert.match(out, /測試 紙本簽整層住家 RULES2/);
    assert.doesNotMatch(out, /測試 大安區自租套房 MAIN1/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('審查複審必改：收拾紀錄已寫「請人工確認」但沒有產生摘要時，workflow 必須直接印出收拾紀錄內容', async () => {
  const workflowText = await read(WORKFLOW);
  const blockMatch = workflowText.match(/- name: 寫入步驟摘要\n[\s\S]*?run: \|\n([\s\S]*?)(?=\n      - |\n      # )/);
  assert.ok(blockMatch, '找不到「寫入步驟摘要」步驟的 run 腳本');
  const script = blockMatch[1].replace(/^ {10}/gm, '');
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'demo-walk-cleanup-nosummary-'));
  try {
    const outDir = path.join(tmp, 'walkthrough-out', 'self-rental');
    mkdirSync(outDir, { recursive: true });
    symlinkSync(fileURLToPath(new URL('../../scripts', import.meta.url)), path.join(tmp, 'scripts'));
    // 沒有 summary.md；兩份收拾紀錄都在，第二條紀錄寫明下架失敗請人工確認
    writeFileSync(path.join(outDir, 'cleanup-main.txt'), '刊登不在找租屋頁（狀態 unlisted），不用下架');
    writeFileSync(path.join(outDir, 'cleanup-rules.txt'), '請人工到找租屋頁確認「測試 紙本簽整層住家 RULES2」已下架。下架時發生錯誤：500');
    writeFileSync(path.join(outDir, 'run.json'), JSON.stringify({
      listingTitle: '測試 大安區自租套房 MAIN1',
      rulesListingTitle: '測試 紙本簽整層住家 RULES2',
    }));
    const summaryFile = path.join(tmp, 'step-summary.md');
    execFileSync('bash', ['-euo', 'pipefail', '-c', script], {
      cwd: tmp,
      env: { ...process.env, GITHUB_STEP_SUMMARY: summaryFile },
      encoding: 'utf8',
    });
    const out = readFileSync(summaryFile, 'utf8');
    assert.match(out, /沒有產生走查摘要/);
    assert.match(out, /請人工到找租屋頁確認「測試 紙本簽整層住家 RULES2」已下架/);
    assert.match(out, /刊登不在找租屋頁（狀態 unlisted），不用下架/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
