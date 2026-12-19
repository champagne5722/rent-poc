// 真瀏覽器的回歸測試（#1009）：Playwright 1.65 的 chromium 只要 context 設了 httpCredentials，任何導覽都卡到逾時。
// 驗收改成用 route 只對同 origin 的請求加 Authorization 標頭。這裡用本機要求 Basic Auth 的伺服器確認：
// 5 秒內拿到 200，而且另一個 origin 的子資源請求沒有帶 Authorization。沒有 @playwright/test 套件或沒有 chromium 時略過（CI 的 skill-flow-tests 不安裝 npm 套件）。
// 注意：2026-12-20 在開發機實測，httpCredentials 的逾時在 127.0.0.1 與 localhost 不會發生（只在真站與外部網址發生），
// 所以這支測試鎖的是修正後的行為（同 origin 才帶標頭、不卡住），不保證舊寫法在本機變紅。
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { basicAuthHeader, installOriginAuth } from './demo-acceptance-core.mjs';

const USER = 'verify';
const PASSWORD = 'local-test-password';
const EXPECTED = basicAuthHeader(USER, PASSWORD);

// 動態載入：套件不存在時不讓整個檔失敗，改成略過。
const chromium = await import('@playwright/test').then((m) => m.chromium, () => null);
const executable = (() => {
  try {
    return chromium ? chromium.executablePath() : '';
  } catch {
    return '';
  }
})();
const skipReason = !chromium
  ? '沒有安裝 @playwright/test 套件（npm ci），略過真瀏覽器測試'
  : executable && existsSync(executable)
    ? false
    : '沒有安裝 chromium（npx playwright install chromium），略過真瀏覽器測試';

const listen = (server, host) => new Promise((resolve) => server.listen(0, host, () => resolve(server.address().port)));

test('真瀏覽器：5 秒內拿到 200，另一個 origin 的子資源沒有帶 Authorization', { skip: skipReason, timeout: 30_000 }, async () => {
  const otherSeen = [];
  const other = createServer((req, res) => {
    otherSeen.push({ url: req.url, authorization: req.headers.authorization ?? null });
    res.writeHead(200, { 'content-type': 'image/gif', 'access-control-allow-origin': '*' });
    res.end(Buffer.from('R0lGODlhAQABAAAAACw=', 'base64'));
  });
  const otherPort = await listen(other, '127.0.0.1');
  const demoSeen = [];
  const demo = createServer((req, res) => {
    demoSeen.push({ url: req.url, authorization: req.headers.authorization ?? null });
    if (req.headers.authorization !== EXPECTED) {
      res.writeHead(401, { 'www-authenticate': 'Basic realm="demo"' });
      res.end('unauthorized');
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><title>ok</title><img src="/same.gif"><img src="http://127.0.0.1:${otherPort}/tile.gif">`);
  });
  const demoPort = await listen(demo, '127.0.0.1');
  const origin = `http://127.0.0.1:${demoPort}`;
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ baseURL: origin });
    await installOriginAuth(context, { origin, user: USER, password: PASSWORD });
    const page = await context.newPage();
    const started = Date.now();
    const response = await page.goto('/', { timeout: 5_000, waitUntil: 'load' });
    assert.equal(response?.status(), 200);
    assert.ok(Date.now() - started < 5_000);
    assert.ok(otherSeen.length > 0, '另一個 origin 沒有收到子資源請求，測試沒有驗到東西');
    assert.deepEqual(otherSeen.filter((r) => r.authorization !== null), [], '另一個 origin 的請求不得帶 Authorization');
    assert.ok(demoSeen.some((r) => r.url === '/same.gif' && r.authorization === EXPECTED), '同 origin 的子資源必須帶 Authorization');
    await context.close();
  } finally {
    await browser.close();
    demo.close();
    other.close();
  }
});
