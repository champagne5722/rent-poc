// 暫時的證據工具（取證後自分支移除）：本機起的示範環境上跑租期驗收項目，和示範站同一組 registerLeaseChecks 與 sendOnScreen。
// 簽署用模擬（本機沒有點點簽沙盒）。用法（在 repo 根目錄）：node .tmp-acceptance/run.mjs broken|normal
// broken：每個新步驟各跑一輪，只在該步驟執行時攔截一個請求讓它壞掉，該步驟必須失敗。normal：不攔截跑一輪。
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const root = process.cwd();
const require = createRequire(path.join(root, 'package.json'));
const { chromium } = require('@playwright/test');
const at = (rel) => pathToFileURL(path.join(root, rel)).href;
const lc = await import(at('scripts/ci/demo-acceptance-lifecycle.mjs'));
const core = await import(at('scripts/ci/demo-acceptance-core.mjs'));

const ORIGIN = 'http://localhost:3999';
const BASE = '本機：畫面送簽後以模擬簽署生效';
const KNOWN_FAILURE = lc.CHECKS.tenantFeedback;

const fake = (status) => (route) => route.fulfill({ status, contentType: 'application/json', body: '{"data":{}}' });
const post = (pattern, handle) => ({ method: 'POST', pattern, handle });
const FAULTS = [
  { check: BASE, what: '送簽請求沒有到伺服器，只回成功', ...post(/^\/api\/contracts\/[^/]+\/send$/, fake(200)) },
  { check: lc.CHECKS.pdf, what: '下載回來的不是 PDF', method: 'GET', pattern: /\/signed-pdf$/, handle: (route) => route.fulfill({ status: 200, headers: { 'content-type': 'application/pdf', 'content-disposition': 'attachment; filename="broken.pdf"' }, body: 'not a pdf' }) },
  {
    check: lc.CHECKS.opened,
    what: '帳務資料少一期應收',
    method: 'GET',
    pattern: /^\/api\/cases\/[^/]+\/ledger$/,
    handle: async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      body.data.periods = body.data.periods.slice(0, -1);
      await route.fulfill({ response, json: body });
    },
  },
  { check: lc.CHECKS.tenantRepair, what: '承租人的報修沒有存進去', ...post(/^\/api\/tenant\/cases\/[^/]+\/repairs$/, fake(201)) },
  { check: lc.CHECKS.repair, what: '代登的電話報修沒有存進去', ...post(/^\/api\/cases\/[^/]+\/repairs$/, fake(201)) },
  { check: lc.CHECKS.receipt, what: '收租沒有存進去', ...post(/^\/api\/cases\/[^/]+\/receipts$/, fake(201)) },
  { check: lc.CHECKS.restart, what: '取消退租沒有生效', ...post(/^\/api\/cases\/[^/]+\/move-out\/cancel$/, fake(200)) },
  { check: lc.CHECKS.cancelPeriods, what: '取消應收期別沒有生效', ...post(/^\/api\/cases\/[^/]+\/ledger\/cancel-periods$/, fake(200)) },
  { check: lc.CHECKS.prepaid, what: '超收的那一筆沒有存進去', ...post(/^\/api\/cases\/[^/]+\/receipts$/, fake(201)) },
  { check: lc.CHECKS.settle, what: '結算沒有存進去', ...post(/^\/api\/cases\/[^/]+\/settlement$/, fake(200)) },
];

const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
const sessions = {};
let fault = null;
let current = null;
let hits = 0;
async function login(email) {
  if (sessions[email]) return sessions[email];
  const context = await browser.newContext({ baseURL: ORIGIN, viewport: { width: 1440, height: 900 }, locale: 'zh-TW', timezoneId: 'Asia/Taipei', acceptDownloads: true });
  await context.route('**/*', async (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    if (fault && current === fault.check && request.method() === fault.method && fault.pattern.test(pathname)) {
      hits += 1;
      return fault.handle(route);
    }
    return route.fallback();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  await page.goto('/login');
  await page.getByLabel('email').fill(email);
  await page.getByRole('button', { name: '寄送驗證碼' }).click();
  await page.getByText('驗證碼已寄出').waitFor();
  let code = null;
  for (let i = 0; i < 10 && !code; i++) code = core.parseOtpCode(await (await page.request.get('/demo/otp')).text(), email);
  await page.keyboard.type(code);
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 20_000 });
  return (sessions[email] = { context, page });
}
const asJson = async (r) => ({ status: r.status(), body: await r.json().catch(() => null) });

async function walk() {
  const results = [];
  const check = (name, fn, requires = []) =>
    core.runCheck(results, name, async () => ((current = name), fn()), { requires });
  let lease = null;
  await check(BASE, async () => {
    const { page } = await login('chou@example.com');
    const list = await asJson(await page.request.get('/api/contracts'));
    const target = core.signableContracts(list.body.data)[0];
    const sent = await lc.sendOnScreen(page, target.id);
    if (sent.status !== 200) throw new Error(`送簽回應 ${sent.status}`);
    for (let i = 0; i < 6; i++) {
      const c = await asJson(await page.request.get(`/api/contracts/${target.id}`));
      if (c.body?.data?.status === 'completed') break;
      const r = await page.request.post('/api/mock/advance', { data: { contract_id: target.id, event: 'completed' } });
      if (!r.ok()) throw new Error(`模擬簽署回應 ${r.status()}`);
    }
    const cases = await asJson(await page.request.get('/api/cases'));
    for (const row of cases.body.data) {
      const d = await asJson(await page.request.get(`/api/cases/${row.id}`));
      if ((d.body?.data?.contracts ?? []).some((c) => c.id === target.id)) lease = { caseId: row.id, contractId: target.id };
    }
    if (!lease) throw new Error('找不到案件');
  });
  await lc.registerLeaseChecks({
    check,
    after: BASE,
    lease: () => lease,
    ownerPage: () => sessions['chou@example.com'].page,
    signInAs: async (email) => (await login(email)).page,
    get: async (page, p) => asJson(await page.request.get(p)),
    post: async (page, p, data) => asJson(await page.request.post(p, { data })),
    readFile,
    isPdf: core.isPdf,
  });
  current = null;
  console.log(core.renderSummary(results, ORIGIN));
  console.log(`本輪秒數 ${(results.reduce((s, r) => s + r.ms, 0) / 1000).toFixed(1)}`);
  return results;
}

const mode = process.argv[2];
const only = process.argv[3];
let exitCode = 0;
if (mode === 'broken') {
  const table = [];
  for (const item of FAULTS.filter((f) => !only || f.check === only)) {
    fault = item;
    hits = 0;
    console.log(`\n=== 故意改壞：${item.what} → 應該失敗的項目：${item.check} ===`);
    const results = await walk();
    const target = results.find((r) => r.name === item.check);
    const failed = !target.ok && !target.skipped && !target.unverified && hits > 0;
    table.push(`${failed ? '已失敗' : '沒有失敗'}｜${item.check}｜攔截 ${hits} 次｜${target.detail ?? ''}`);
    const others = results.filter((r) => !r.ok && r.name !== item.check && r.name !== KNOWN_FAILURE && !r.skipped).map((r) => r.name);
    if (others.length) console.log(`同一輪另有失敗：${others.join('、')}`);
    if (!failed || others.length) exitCode = 2;
  }
  console.log(`\n=== 先失敗彙整（本輪紅燈代表每一步都被改壞條件抓到）===\n${table.join('\n')}`);
  exitCode ||= 1;
} else if (mode === 'normal') {
  const results = await walk();
  const failed = results.filter((r) => !r.ok && !r.unverified).map((r) => r.name);
  const unexpected = failed.filter((n) => n !== KNOWN_FAILURE);
  console.log(`\n=== 後通過彙整 === 非預期的失敗 ${unexpected.length} 項；已知失敗（產品錯 #1777）${failed.length - unexpected.length} 項`);
  exitCode = unexpected.length ? 1 : 0;
} else {
  console.error('用法：node .tmp-acceptance/run.mjs broken|normal');
  exitCode = 64;
}
await browser.close();
process.exit(exitCode);
