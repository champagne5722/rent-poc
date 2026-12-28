// 兩頁樣本的截圖：1280、1440、1920 三種寬度，四套配色並排與灰階，和其他狀況。用法（在專案根目錄，先打包）：
//   node prototype/owner-first-version/原始碼/shots.mjs
// 環境變數：CHROMIUM=瀏覽器執行檔。圖放在 ../截圖-收尾/。上一棒的圖在 ../截圖-配色/，不重拍。改前改後由 compare.mjs 自己拍。
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const sharp = require('sharp');
const here = dirname(fileURLToPath(import.meta.url));
const OUT = resolve(here, '../截圖-收尾');
mkdirSync(OUT, { recursive: true });
const AFTER = pathToFileURL(resolve(here, '../兩頁樣本.html')).href;
const SCHEMES = { bw: '黑白（現行）', indigo: '靛藍', teal: '青藍', plum: '葡萄紫' };
const [W, H] = [1440, 900];
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });

/** 開一頁，照順序按幾下，回傳 2 倍的截圖。 */
async function shot({ file = AFTER, start, hash, scheme = 'teal', size = [W, H], steps = [] }) {
  const context = await browser.newContext({ viewport: { width: size[0], height: size[1] }, deviceScaleFactor: 2, locale: 'zh-TW', timezoneId: 'Asia/Taipei' });
  const page = await context.newPage();
  await page.addInitScript(([s, c]) => { window.__START__ = s; window.__SCHEME__ = c; }, [start, scheme]);
  await page.goto(`${file}#${hash}`);
  await page.evaluate(() => document.fonts.ready);
  for (const [role, name] of steps) {
    await page.getByRole(role, { name, exact: role !== 'tab' }).first().click();
    await page.waitForTimeout(350);
  }
  await page.mouse.move(0, 0);
  await page.waitForTimeout(350);
  const png = await page.screenshot();
  await context.close();
  return { png };
}
const save = (png, name) => sharp(png).webp({ quality: 82 }).toFile(`${OUT}/${name}.webp`);
/** 四張排成兩排兩欄，每張上面一條寫是哪一套。 */
async function grid(items, name, change = (x) => x) {
  const [w, h, bar, gap] = [W, H, 44, 16];
  const tiles = await Promise.all(items.map(async ({ png }) => change(sharp(png).resize(w, h)).png().toBuffer()));
  const label = (text) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${bar}"><rect width="100%" height="100%" fill="#1b1b1f"/><text x="16" y="29" font-size="20" fill="#fff" font-family="sans-serif">${text}</text></svg>`);
  const composite = [];
  items.forEach(({ title }, i) => {
    const [x, y] = [(i % 2) * (w + gap), Math.floor(i / 2) * (h + bar + gap)];
    composite.push({ input: label(title), left: x, top: y }, { input: tiles[i], left: x, top: y + bar });
  });
  await sharp({ create: { width: w * 2 + gap, height: (h + bar) * 2 + gap, channels: 3, background: '#d4d4d8' } }).composite(composite).webp({ quality: 80 }).toFile(`${OUT}/${name}.webp`);
}

/* 兩頁、三種寬度（青藍） */
const TWO = [['主頁-代管中', 'managed', '/properties/house'], ['賣掉這棟-等過戶', 'waiting', '/properties/house/sale']];
for (const [page, start, hash] of TWO) for (const size of [[1280, 800], [1440, 900], [1920, 1080]]) await save((await shot({ start, hash, size })).png, `${page}-${size[0]}`);
/* 四套配色並排，與轉成灰階 */
for (const [page, start, hash] of TWO) {
  const items = [];
  for (const [scheme, title] of Object.entries(SCHEMES)) items.push({ png: (await shot({ start, hash, scheme })).png, title });
  await grid(items, `並排-${page}-四套配色`);
  await grid(items, `灰階-${page}-四套配色`, (x) => x.grayscale());
}
/* 其他狀況（都用青藍） */
const OTHERS = [
  ['主頁-記完之後', { start: 'managed', hash: '/properties/house', steps: [['button', '記下收到 20,000\u00a0元：3 樓委託代管'], ['button', '記下來']] }],
  ['主頁-改回來之後', { start: 'managed', hash: '/properties/house', steps: [['button', '記下收到 20,000\u00a0元：3 樓委託代管'], ['button', '記下來'], ['button', '記錯了，改回來']] }],
  ['主頁-展開細節', { start: 'managed', hash: '/properties/house', steps: [['button', '細節：有房貸抵押'], ['button', '細節：保管押金 84,000\u00a0元']] }],
  ['主頁-現金帳', { start: 'managed', hash: '/properties/house', steps: [['button', '從持有到現在，收入扣掉支出 351,600\u00a0元，其中 20,000\u00a0元還在安心代管那裡，看怎麼算的']] }],
  ['主頁-單位的其他動作', { start: 'managed', hash: '/properties/house', steps: [['button', '其他：1 樓']] }],
  ['主頁-經過', { start: 'managed', hash: '/properties/house', steps: [['tab', '經過']] }],
  ['主頁-等過戶', { start: 'waiting', hash: '/properties/house' }],
  ['主頁-沒有待辦', { start: 'none', hash: '/properties/house' }],
  ['主頁-租約快到期', { start: 'soon', hash: '/properties/house' }],
  ['主頁-10件待辦與很長的名字-1280', { start: 'many', hash: '/properties/house', size: [1280, 800] }],
  ['賣掉這棟-還沒簽約', { start: 'sale', hash: '/properties/house/sale' }],
  ['賣掉這棟-記完之後', { start: 'waiting', hash: '/properties/house/sale', steps: [['button', '記下弟弟搬走'], ['button', '記下搬走']] }],
  ['賣掉這棟-過戶之後', { start: 'waiting', hash: '/properties/house/sale', steps: [['button', '記下過戶'], ['button', '記下過戶']] }],
  ['賣掉這棟-押金', { start: 'waiting', hash: '/properties/house/sale', steps: [['tab', '押金']] }],
];
for (const [name, options] of OTHERS) await save((await shot(options)).png, name);
await browser.close();
console.log(`截圖放在 ${OUT}`);
