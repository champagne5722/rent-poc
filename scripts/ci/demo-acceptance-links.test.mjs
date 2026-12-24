// 列表取詳情連結的回歸測試（#1392）：新的案件列表是官方表格，舊的列表是 [data-list-row]。
// 用真瀏覽器開一段 HTML；沒有 @playwright/test 套件或沒有 chromium 時略過（CI 的 skill-flow-tests 不安裝 npm 套件）。
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { test } from 'node:test';
import { collectDetailLinks } from './demo-acceptance-links.mjs';

const chromium = await import('@playwright/test').then((m) => m.chromium, () => null);
const executable = (() => {
  try {
    return chromium ? chromium.executablePath() : '';
  } catch {
    return '';
  }
})();
const skip = !chromium
  ? '沒有安裝 @playwright/test 套件（npm ci），略過真瀏覽器測試'
  : executable && existsSync(executable)
    ? false
    : '沒有安裝 chromium（npx playwright install chromium），略過真瀏覽器測試';

const ORIGIN = 'http://list.test';
const caseAccept = (p) => /^\/cases\/[^/]+$/.test(p);

async function withPage(html, fn) {
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ baseURL: ORIGIN });
    await context.route(`${ORIGIN}/**`, (route) => route.fulfill({ contentType: 'text/html; charset=utf-8', body: html }));
    await fn(await context.newPage());
  } finally {
    await browser.close();
  }
}

const table = (rows) => `<!doctype html><table><thead><tr><th>物件</th><th>操作</th></tr></thead><tbody>${rows}</tbody></table>`;
const tableRow = (id) => `<tr><td><a href="/cases/${id}">物件 ${id}</a></td><td><button>${id}的操作</button></td></tr>`;

test('表格列：取得標題欄連到詳情的連結，表頭那一列不算', { skip, timeout: 30_000 }, async () => {
  await withPage(table(tableRow('c1') + tableRow('c2')), async (page) => {
    assert.deepEqual(await collectDetailLinks(page, '/cases', caseAccept, 12, ORIGIN), ['/cases/c1', '/cases/c2']);
  });
});

test('舊的 [data-list-row]：列內有連結照舊取得', { skip, timeout: 30_000 }, async () => {
  const html = '<!doctype html><div data-list-row><a href="/properties/P1">一</a></div><div data-list-row><a href="/properties/P2">二</a></div>';
  await withPage(html, async (page) => {
    assert.deepEqual(await collectDetailLinks(page, '/properties', (p) => /^\/properties\/P\d$/.test(p), 8, ORIGIN), ['/properties/P1', '/properties/P2']);
  });
});

test('舊的 [data-list-row]：列內沒有連結時點列開摘要，取「開啟完整頁」', { skip, timeout: 30_000 }, async () => {
  const html = `<!doctype html><div data-list-row><button onclick="document.getElementById('o').hidden=false">開</button></div>
    <a id="o" hidden href="/properties/P9">開啟完整頁</a>`;
  await withPage(html, async (page) => {
    assert.deepEqual(await collectDetailLinks(page, '/properties', (p) => /^\/properties\/P\d$/.test(p), 8, ORIGIN), ['/properties/P9']);
  });
});

test('有列但沒有可開啟詳情的連結：拋出「沒有可開啟詳情的列」', { skip, timeout: 30_000 }, async () => {
  const html = table('<tr><td><a href="/other/x">別的頁</a></td></tr>');
  await withPage(html, async (page) => {
    await assert.rejects(collectDetailLinks(page, '/cases', caseAccept, 12, ORIGIN), /\/cases 沒有可開啟詳情的列/);
  });
});
