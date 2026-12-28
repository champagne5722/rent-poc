// 兩頁樣本的截圖：四套配色的並排、灰階、模糊，其他狀況，與改前改後。用法（在專案根目錄，先打包）：
//   BEFORE=<上一棒的網頁檔> node prototype/owner-first-version/原始碼/shots.mjs
// 上一棒的檔：git show 1b08420:prototype/owner-first-version/兩頁樣本.html > 某個暫存檔。沒有給 BEFORE 就不拍改前。
// 環境變數：CHROMIUM=瀏覽器執行檔。圖放在 ../截圖-配色/，標記的位置寫在 標記.json（給「改前改後」那一頁用）。
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const sharp = require('sharp');
const here = dirname(fileURLToPath(import.meta.url));
const OUT = resolve(here, '../截圖-配色');
mkdirSync(OUT, { recursive: true });
const AFTER = pathToFileURL(resolve(here, '../兩頁樣本.html')).href;
const BEFORE = process.env.BEFORE && pathToFileURL(resolve(process.env.BEFORE)).href;
const SCHEMES = { bw: '黑白（現行）', indigo: '靛藍', teal: '青藍', plum: '葡萄紫' };
const [W, H] = [1440, 900];
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });

/** 開一頁，照順序按幾下，回傳 2 倍的截圖與要標記的那幾塊在哪。 */
async function shot({ file = AFTER, start, hash, scheme = 'teal', size = [W, H], steps = [], marks = {} }) {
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
  const rects = {};
  for (const [key, selector] of Object.entries(marks)) {
    const box = await page.locator(selector).first().boundingBox().catch(() => null);
    if (box) rects[key] = { x: box.x / size[0], y: box.y / size[1], w: box.width / size[0], h: box.height / size[1] };
  }
  const png = await page.screenshot();
  await context.close();
  return { png, rects };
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

const marks = {};
/* 四套配色：主頁（代管中）與賣掉這棟（等過戶） */
for (const [page, start, hash] of [['主頁-代管中', 'managed', '/properties/house'], ['賣掉這棟-等過戶', 'waiting', '/properties/house/sale']]) {
  const items = [];
  for (const [scheme, title] of Object.entries(SCHEMES)) {
    const { png } = await shot({ start, hash, scheme });
    await save(png, `${page}-${title.replace(/（.*）/, '')}`);
    items.push({ png, title });
  }
  await grid(items, `並排-${page}-四套配色`);
  await grid(items, `灰階-${page}-四套配色`, (x) => x.grayscale());
  await grid(items, `模糊-${page}-四套配色`, (x) => x.blur(8));
}
/* 其他狀況（都用青藍）：等過戶時的主頁、沒有待辦、10 件待辦與很長的名字、還沒簽約、過戶之後、按了之後、記完之後、每個頁籤 */
const OTHERS = [
  ['主頁-等過戶', { start: 'waiting', hash: '/properties/house' }],
  ['主頁-沒有待辦', { start: 'none', hash: '/properties/house' }],
  ['主頁-10件待辦與很長的名字-1280x800', { start: 'many', hash: '/properties/house', size: [1280, 800] }],
  ['主頁-租約快到期', { start: 'soon', hash: '/properties/house' }],
  ['主頁-代管中-1280x800', { start: 'managed', hash: '/properties/house', size: [1280, 800] }],
  ['主頁-按了記下收到-先確認日期', { start: 'managed', hash: '/properties/house', steps: [['button', '記下收到 20,000\u00a0元：3 樓委託代管']] }],
  ['主頁-記完之後', { start: 'managed', hash: '/properties/house', steps: [['button', '記下收到 20,000\u00a0元：3 樓委託代管'], ['button', '記下來']] }],
  ['主頁-頁籤-正在辦的事', { start: 'managed', hash: '/properties/house', steps: [['tab', '正在辦的事']] }],
  ['主頁-頁籤-文件', { start: 'managed', hash: '/properties/house', steps: [['tab', '文件']] }],
  ['主頁-頁籤-登記', { start: 'managed', hash: '/properties/house', steps: [['tab', '登記']] }],
  ['主頁-頁籤-經過', { start: 'managed', hash: '/properties/house', steps: [['tab', '經過']] }],
  ['主頁-單位的其他動作', { start: 'managed', hash: '/properties/house', steps: [['button', '其他：1 樓']] }],
  ['賣掉這棟-還沒簽約', { start: 'sale', hash: '/properties/house/sale' }],
  ['賣掉這棟-等過戶-1280x800', { start: 'waiting', hash: '/properties/house/sale', size: [1280, 800] }],
  ['賣掉這棟-過戶之後', { start: 'waiting', hash: '/properties/house/sale', steps: [['button', '記下過戶'], ['button', '記下過戶']] }],
  ['賣掉這棟-頁籤-押金', { start: 'waiting', hash: '/properties/house/sale', steps: [['tab', '押金']] }],
  ['賣掉這棟-頁籤-經過', { start: 'waiting', hash: '/properties/house/sale', steps: [['tab', '經過']] }],
];
for (const [name, options] of OTHERS) await save((await shot(options)).png, name);

/* 改前改後：同一頁同一個狀態。改前是上一棒的黑白，改後用青藍 */
if (BEFORE) {
  for (const [page, start, hash, before, after] of [
    ['主頁-代管中', 'managed', '/properties/house',
      { 數字: '[data-slot="key-figure"]', 橙框: '[data-part="要留意"]', 按鈕: '[data-part="要處理的事"] [data-slot="button"]', 說明: '[data-part="要處理的事"] [data-slot="item-content"]', 點點: '[data-slot="sheet"] tbody tr:nth-child(3) td:last-child', 經過: '[data-slot="timeline"]' },
      { 待辦: '[data-part="待辦"] [data-hero]', 要知道: '[data-part="要知道"]', 連結: '[data-part="單位"] tbody tr:nth-child(3) td:last-child', 頁籤: '[role="tablist"]', 金額: '[data-slot="key-figure"]' }],
    ['賣掉這棟-等過戶', 'waiting', '/properties/house/sale',
      { 數字: '[data-slot="key-figure"]', 橙框: '[data-part="要留意"]', 清單: '[data-part="要辦的事"]', 右欄: '[data-slot="timeline"]' },
      { 步驟: '[data-part="走到哪一步"]', 待辦: '[data-part="待辦"] [data-hero]', 其餘: '[data-part="待辦"] [role="list"]', 要知道: '[data-part="要知道"]', 頁籤: '[role="tablist"]' }],
  ]) {
    const b = await shot({ file: BEFORE, start, hash, scheme: 'bw', marks: before });
    const a = await shot({ start, hash, scheme: 'teal', marks: after });
    await save(b.png, `改前-${page}`);
    marks[page] = { 改前: b.rects, 改後: a.rects };
    await grid([{ png: b.png, title: `改前（上一棒 1b08420）｜${page}` }, { png: a.png, title: `改後（青藍）｜${page}` }, { png: await sharp(b.png).grayscale().toBuffer(), title: '改前，灰階' }, { png: await sharp(a.png).grayscale().toBuffer(), title: '改後，灰階' }], `並排-改前改後-${page}`);
    await sharp(b.png).resize(W, H).blur(8).webp({ quality: 80 }).toFile(`${OUT}/模糊-改前-${page}.webp`);
    await sharp(a.png).resize(W, H).blur(8).webp({ quality: 80 }).toFile(`${OUT}/模糊-改後-${page}.webp`);
  }
  writeFileSync(`${OUT}/標記.json`, `${JSON.stringify(marks, null, 2)}\n`);
}
await browser.close();
console.log(`截圖放在 ${OUT}`);
