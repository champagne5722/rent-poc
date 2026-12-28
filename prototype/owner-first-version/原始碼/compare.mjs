// 產生給使用者看的「改前改後」那一頁：單一網頁檔，圖都包在裡面，雙擊就能開。
// 用法（在專案根目錄，先打包）：BEFORE=<上一棒的網頁檔> node prototype/owner-first-version/原始碼/compare.mjs
// 上一棒的檔：git show 4e837ee:prototype/owner-first-version/兩頁樣本.html > 某個暫存檔。環境變數：CHROMIUM。
// 重做的理由：以前把標號和框疊在縮小的整頁圖上，標號互相蓋、框壓到字，圖也小到讀不出差別。
// 現在圖上不放任何東西：一處差別一段，標號在標題裡；圖只裁那一處，用原本的大小（100%）上下排，改前在上、改後在下。
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const sharp = require('sharp');
const here = dirname(fileURLToPath(import.meta.url));
if (!process.env.BEFORE) throw new Error('要給 BEFORE=<上一棒的網頁檔>');
const FILE = { before: pathToFileURL(resolve(process.env.BEFORE)).href, after: pathToFileURL(resolve(here, '../兩頁樣本.html')).href };
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });

/** 拍一塊：of 是要框進去的幾塊（取聯集），沒有寫就是整個畫面。width：這張圖用多寬的視窗拍。 */
async function take(side, { start, hash, size = [1440, 900], of, steps = [], hover, pad = 16 }) {
  const context = await browser.newContext({ viewport: { width: size[0], height: size[1] }, deviceScaleFactor: 2, locale: 'zh-TW', timezoneId: 'Asia/Taipei', reducedMotion: 'reduce' });
  const page = await context.newPage();
  await page.addInitScript((s) => { window.__START__ = s; window.__SCHEME__ = 'teal'; }, start);
  await page.goto(`${FILE[side]}#${hash}`);
  await page.evaluate(() => document.fonts.ready);
  for (const [role, name] of steps) { await page.getByRole(role, { name, exact: true }).first().click(); await page.waitForTimeout(350); }
  await page.mouse.move(0, 0);
  if (hover) await page.locator(hover).first().hover();
  await page.waitForTimeout(300);
  let clip;
  if (of) {
    const boxes = [];
    for (const sel of of) { const b = await page.locator(sel).first().boundingBox().catch(() => null); if (!b) throw new Error(`${side} 找不到 ${sel}`); boxes.push(b); }
    const x = Math.max(0, Math.min(...boxes.map((b) => b.x)) - pad);
    const y = Math.max(0, Math.min(...boxes.map((b) => b.y)) - pad);
    clip = { x, y, width: Math.min(size[0], Math.max(...boxes.map((b) => b.x + b.width)) + pad) - x, height: Math.min(size[1] - 41, Math.max(...boxes.map((b) => b.y + b.height)) + pad) - y };
  }
  const png = await page.screenshot({ clip });
  await context.close();
  const width = Math.round(clip?.width ?? size[0]);
  return { width, src: `data:image/webp;base64,${(await sharp(png).webp({ quality: 82 }).toBuffer()).toString('base64')}` };
}

const HOME = { start: 'managed', hash: '/properties/house' };
const SALE = { start: 'waiting', hash: '/properties/house/sale' };
const RECORD = [['button', '記下收到 20,000\u00a0元：3 樓委託代管'], ['button', '記下來']];
const FIX = [['button', '更正：3 樓決定安心代管管到哪一天']];
/** 每一處：[標題, 一句白話, 改前怎麼拍, 改後怎麼拍, 'side' 是左右排（圖本來就窄或只看整體）]。 */
const PAGES = [
  {
    title: '不動產的主頁',
    note: '同一棟、同一天：3 樓交給代管業者，業者手上有 20,000 元還沒交給你。',
    diffs: [
      ['大螢幕不再擠在左邊', '內容放在中間，左右留一樣寬。這兩張是 1920 寬的整個畫面，只看位置，字不用讀。', { ...HOME, size: [1920, 1080] }, { ...HOME, size: [1920, 1080] }, 'side'],
      ['先看每一戶，再看長期的事', '以前「要知道」的長句排在每一戶前面。現在待辦下面就是每一戶，多了每月租金；長期的事一件一句，按「細節」才展開。段落標題也放大，掃過去分得出段落。', { ...HOME, of: ['[data-part="待辦"]', '[data-part="單位"]'] }, { ...HOME, of: ['[data-part="待辦"]', '[data-part="要知道"]'] }],
      ['賺了多少，一眼找得到', '以前「收入扣掉支出」接在地址後面。現在在右上方，字大一級，寫明是哪段時間的、其中多少還在業者那裡；按下去就看得到怎麼算的。', { ...HOME, of: ['[data-slot="page-heading"]'] }, { ...HOME, of: ['[data-slot="page-heading"]'] }],
      ['字放大，按鈕對齊', '主要內容從 14 放大到 16，次要的從 12 放大到 14。同一欄的按鈕一樣寬、上下對齊，拿掉底線和箭頭；每一列一樣高。', { ...HOME, of: ['[data-part="單位"]'] }, { ...HOME, of: ['[data-part="單位"]'] }],
      ['記完之後，當場看到變了什麼', '以前只說記了什麼，要改回來還得再確認一次。現在寫出從幾件變成幾件、金額有沒有變；記錯了，按一下就改回來。', { ...HOME, steps: RECORD, of: ['[data-slot="page-heading"]', '[data-part="待辦"]'] }, { ...HOME, steps: RECORD, of: ['[data-slot="page-heading"]', '[data-part="待辦"]'] }],
      ['指到哪一顆，看得出來', '滑鼠指著 3 樓的「看代管」。以前沒有底色可以對照；現在只有指到的那一顆變深，按下去再深一點。', { ...HOME, hover: '[data-part="單位"] tbody tr:nth-child(3) a >> nth=-1', of: ['[data-part="單位"]'] }, { ...HOME, hover: '[data-part="單位"] tbody tr:nth-child(3) a >> nth=-1', of: ['[data-part="單位"]'] }],
      ['左邊的選單不再像壞掉', '以前這次沒做的項目淡到像不能按。現在一樣清楚，按了會說「這份樣本還沒做這一頁」。', { ...HOME, of: ['[data-slot="sidebar-inner"]'], pad: 0, size: [1440, 620] }, { ...HOME, of: ['[data-slot="sidebar-inner"]'], pad: 0, size: [1440, 620] }, 'side'],
    ],
  },
  {
    title: '賣掉這棟',
    note: '同一棟、同一天：簽了買賣契約，等過戶，還有 3 件事沒辦。',
    diffs: [
      ['大螢幕不再擠在左邊', '和主頁同一個寬度，換頁時內容不會跳來跳去。', { ...SALE, size: [1920, 1080] }, { ...SALE, size: [1920, 1080] }, 'side'],
      ['賣價拿出來，簽約日不重複', '以前賣價和簽約日接在一句話裡，下面那一行又寫一次簽約日。現在賣價在右上方，簽約日只寫一次。', { ...SALE, of: ['[data-slot="page-heading"]', '[data-part="走到哪一步"]'] }, { ...SALE, of: ['[data-slot="page-heading"]', '[data-part="走到哪一步"]'] }],
      ['待辦對齊，一眼分得出做了沒', '每一件一樣高，按鈕對齊成一欄。還沒辦的字是粗的，辦好的打勾、變淡。', { ...SALE, of: ['[data-part="待辦"]'] }, { ...SALE, of: ['[data-part="待辦"]'] }],
      ['按「更正」真的能改', '以前按「更正」只能整筆取消。現在打開原本那張表，帶著原本的日期讓你改；要整筆拿掉收在「其他」。更正之後也能改回來。', { ...SALE, steps: FIX, of: ['[role="alertdialog"]'], pad: 24 }, { ...SALE, steps: FIX, of: ['[role="dialog"]'], pad: 24 }, 'side'],
      ['長期的事縮成一句', '以前是整句說明。現在一件一句，誰保管多少押金、謄本哪一天申請的，按「細節」才展開。', { ...SALE, of: ['[data-part="要知道"]'] }, { ...SALE, of: ['[data-part="要知道"]'] }],
    ],
  },
];
let total = 0;
const figure = ({ width, src }, side, title) => `<figure><figcaption class="${side}">${side === 'before' ? '改前' : '改後'}</figcaption><img alt="${side === 'before' ? '改前' : '改後'}：${title}" src="${src}" style="width:${width}px"></figure>`;
const sections = [];
for (const [k, p] of PAGES.entries()) {
  const parts = await Promise.all(p.diffs.map(async ([title, text, b, a, side], i) => {
    const [before, after] = [await take('before', b), await take('after', a)];
    return `<article id="p${k + 1}-${i + 1}"><h3><b>${i + 1}</b>${title}</h3><p>${text}</p><div class="${side ?? 'stack'}">${figure(before, 'before', title)}${figure(after, 'after', title)}</div></article>`;
  }));
  total += parts.length;
  sections.push(`<section><h2>${p.title}</h2><p class="note">${p.note}</p>${parts.join('\n')}</section>`);
}
const wide = [];
for (const [name, o] of [['不動產的主頁', HOME], ['賣掉這棟', SALE]]) for (const size of [[1280, 800], [1440, 900], [1920, 1080]]) wide.push(`<figure><figcaption>${name}，${size[0]} 寬</figcaption><img alt="${name}，${size[0]} 寬" src="${(await take('after', { ...o, size })).src}"></figure>`);
await browser.close();
const html = `<!DOCTYPE html>
<html lang="zh-Hant-TW">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>兩頁樣本：改前和改後</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font: 17px/1.7 'PingFang TC', 'Noto Sans TC', 'Microsoft JhengHei', sans-serif; color: #1a1c1c; background: #f3f5f5; padding: 40px 24px 80px; }
  main { max-width: 1160px; margin: 0 auto; display: flex; flex-direction: column; gap: 72px; }
  h1 { font-size: 30px; line-height: 1.4; }
  h2 { font-size: 26px; line-height: 1.4; }
  h3 { font-size: 20px; line-height: 1.5; display: flex; align-items: center; gap: 12px; }
  h3 b { flex: none; width: 34px; height: 34px; border-radius: 17px; background: #1a1c1c; color: #fff; display: inline-flex; align-items: center; justify-content: center; font-size: 18px; }
  p { max-width: 46em; }
  .note { color: #4d5353; }
  section { display: flex; flex-direction: column; gap: 32px; }
  section > h2 + .note { margin-top: -24px; }
  article { background: #fff; border: 1px solid #d5dada; border-radius: 12px; padding: 24px; display: flex; flex-direction: column; gap: 12px; }
  .stack, .side { display: grid; gap: 20px; margin-top: 8px; }
  .side { grid-template-columns: 1fr 1fr; }
  figure { min-width: 0; }
  figcaption { font-weight: 700; margin-bottom: 8px; }
  figcaption.after::before, figcaption.before::before { content: ''; display: inline-block; width: 12px; height: 12px; border-radius: 6px; margin-right: 8px; border: 2px solid #1a1c1c; }
  figcaption.after::before { background: #1a1c1c; }
  img { max-width: 100%; height: auto; display: block; border: 1px solid #c3c9c9; border-radius: 8px; }
  ol { padding-left: 1.5em; display: flex; flex-direction: column; gap: 8px; }
  @media (max-width: 800px) { .side { grid-template-columns: 1fr; } }
</style>
</head>
<body>
<main>
  <header>
    <h1>兩頁樣本：改前和改後</h1>
    <p>一處差別一段，上面是改前、下面是改後，圖是原本的大小。資料都是假的；事實、金額、能做的事沒有變，變的是位置、大小、按起來的感覺和說法。</p>
  </header>
  ${sections.join('\n')}
  <section>
    <h2>整頁看：三種螢幕寬度</h2>
    ${wide.join('\n')}
  </section>
  <section>
    <h2>請你看了之後決定</h2>
    <ol>
      <li>這樣的排法要不要往其他頁推。</li>
      <li>顏色要哪一套：黑白、靛藍、青藍、葡萄紫。做的人建議青藍。打開樣本檔，最下面那一條可以一鍵切換。</li>
      <li>長期的事只寫一句，會不會漏看。</li>
      <li>頁首的「收入扣掉支出」要不要改成今年的。現在是從持有到現在的合計，金額和以前一樣，只多寫了期間。設計總監建議改成今年，做的人也建議改：今年的數字才看得出最近好不好，合計留在下面的現金帳。</li>
    </ol>
    <p class="note">這一版還沒有真的屋主試過。</p>
  </section>
</main>
</body>
</html>
`;
writeFileSync(resolve(here, '../兩頁樣本-改前改後.html'), html);
console.log(`已產生 兩頁樣本-改前改後.html，${total} 處差別，${Math.round(html.length / 1024)} KB`);
