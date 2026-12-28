// 在本機或 CI 的伺服器上只跑「要先備好起點」那幾項（#1774）。伺服器與起點資料由 scripts/e2e/run-e2e.sh acceptance 準備。
// 和示範站的驗收用同一支步驟（demo-acceptance-prepared.mjs）；差別只有網址、沒有第一層 Basic Auth。
// PREPARED_BROKEN=1：每一項少做讓它成立的那一步，用來取得「先失敗」的紀錄。結束碼同示範站驗收：有失敗是 1。
import { appendFileSync } from 'node:fs';
import { chromium } from '@playwright/test';
import { failedItems, parseOtpCode, renderSummary, runCheck } from './demo-acceptance-core.mjs';
import { OPERATOR_EMAIL } from './demo-acceptance-design-system.mjs';
import { PREPARED_ACCOUNTS, preparedAcceptance } from './demo-acceptance-prepared.mjs';

const origin = (process.env.BASE_URL ?? '').replace(/\/$/, '');
if (!/^http:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/.test(origin)) {
  console.error('BASE_URL 必須是本機網址：這支腳本只給本機與 CI 用');
  process.exit(2);
}
const broken = process.env.PREPARED_BROKEN === '1';
const accounts = { ...PREPARED_ACCOUNTS, operator: OPERATOR_EMAIL };
// PREPARED_CHROMIUM：本機裝的瀏覽器版本和專案的 Playwright 不同時指定執行檔
const browser = await chromium.launch(process.env.PREPARED_CHROMIUM ? { executablePath: process.env.PREPARED_CHROMIUM } : {});
const sessions = {};
const results = [];
const remaining = {};
const newContext = () => browser.newContext({ baseURL: origin, viewport: { width: 1440, height: 900 }, locale: 'zh-TW', timezoneId: 'Asia/Taipei' });

async function login(key) {
  const email = accounts[key];
  const context = await newContext();
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  await page.goto('/login');
  await page.getByLabel('email').fill(email);
  await page.getByRole('button', { name: '寄送驗證碼' }).click();
  await page.getByText('驗證碼已寄出').waitFor({ timeout: 10_000 });
  let code = null;
  for (let i = 0; i < 10 && !code; i += 1) {
    code = parseOtpCode(await (await page.request.get('/demo/otp')).text(), email);
    if (!code) await page.waitForTimeout(1_000);
  }
  if (!code) throw new Error('/demo/otp 找不到這個帳號的驗證碼');
  await page.keyboard.type(code);
  await page.waitForURL((url) => !url.pathname.startsWith('/login'), { timeout: 30_000 });
  sessions[key] = { context, page };
}

const get = async (page, path) => {
  const response = await page.request.get(path);
  return { status: response.status(), body: await response.json().catch(() => null) };
};

const started = Date.now();
await preparedAcceptance({ check: (name, fn, requires) => runCheck(results, name, fn, { requires }), login, sessions, get, newContext, origin, remaining, broken });
for (const { context } of Object.values(sessions)) await context.close();
await browser.close();

const seconds = Math.round((Date.now() - started) / 1000);
const summary = `${renderSummary(results, `${origin}${broken ? '（故意改壞）' : ''}`)}\n這幾項共用時 ${seconds} 秒。起點剩 ${remaining.prepared ?? '未知'} 件。\n`;
console.log(summary);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
process.exit(failedItems(results).length === 0 ? 0 : 1);
