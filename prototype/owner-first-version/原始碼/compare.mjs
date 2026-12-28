// 產生給使用者看的「改前改後」那一頁：單一網頁檔，圖都包在裡面，雙擊就能開。
// 用法（在專案根目錄，先跑 shots.mjs 拍好圖）：node prototype/owner-first-version/原始碼/compare.mjs
// 先圖後字。每一處差別在圖上用數字標出來，下面一句白話；改前的圖另外用字母標出我們自己犯過的毛病。
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const sharp = require('sharp');
const here = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(here, '../截圖-配色');
const marks = JSON.parse(readFileSync(`${SHOTS}/標記.json`, 'utf8'));
const image = async (name) => `data:image/webp;base64,${(await sharp(`${SHOTS}/${name}.webp`).resize(1440).webp({ quality: 78 }).toBuffer()).toString('base64')}`;

/**
 * 每一頁：改前與改後各一張圖。
 * diffs：五處差別 [改前標在哪一塊, 改後標在哪一塊, 一句白話]。
 * flaws：改前的毛病 [字母, 標在哪一塊, 一句白話]。
 */
const PAGES = [
  {
    key: '主頁-代管中',
    title: '不動產的主頁',
    note: '同一棟、同一天：3 樓交給代管業者，業者手上有 20,000 元還沒交給你。',
    after: '主頁-代管中-青藍',
    diffs: [
      ['數字', '待辦', '以前最大的字是一個金額。現在最大的字是你現在要做的那件事。'],
      ['按鈕', '待辦', '以前按鈕寫「去處理」，要按了才知道會去哪。現在按鈕直接寫「記下收到 20,000 元」，在這一頁就能記，少按一次。'],
      ['橙框', '要知道', '以前橙色的框一直掛在最上面，比要做的事還搶眼。有抵押是長期的事，現在改成一般的字，每一行前面用粗體寫是哪一件。'],
      ['點點', '連結', '以前每一列只有「⋯」，要點開才知道能做什麼。現在最常用的那一個直接寫出來，例如「看租約」。'],
      ['經過', '頁籤', '以前右邊一整欄都是每個月重複的帳。現在收進「經過」頁籤，每個月的帳合成一筆，真的有變化的才一筆一筆列。'],
    ],
    flaws: [
      ['甲', '橙框', '三個一樣寬的框疊在一起，右邊再一張卡，四塊一樣重，看不出先看哪。'],
      ['乙', '說明', '要做的事和它的說明一樣大；說明有四句，其中兩句和這件事無關。'],
      ['丙', '點點', '每一列的動作都藏在「⋯」裡。'],
      ['丁', '數字', '「剩多少」第一次看不懂是什麼的剩。現在叫「收入扣掉支出」，寫在名稱下面那一行；怎麼算的在「現金帳」頁籤。'],
    ],
  },
  {
    key: '賣掉這棟-等過戶',
    title: '賣掉這棟',
    note: '同一棟、同一天：簽了買賣契約，等過戶，還有 3 件事沒辦。',
    after: '賣掉這棟-等過戶-青藍',
    diffs: [
      ['數字', '待辦', '以前「3 件」寫在右上角，要自己往下找是哪 3 件。現在直接寫下一件是什麼，旁邊就是按鈕。'],
      ['橙框', '要知道', '以前橙色的框佔了最上面。現在是一般的字，放在要辦的事下面；抵押那一句併進「還清房貸」那一件。'],
      ['清單', '其餘', '以前每一件都掛一顆有底色的按鈕。現在只有下一件有按鈕，其他是有底線的字；辦好的直接看得到「更正」。'],
      ['右欄', '頁籤', '以前右邊一整欄只放兩筆經過，大半是空的。現在是一欄，經過收進頁籤。'],
      ['數字', '步驟', '以前看不出賣房子走到哪一步。現在最上面一行寫：簽買賣契約、等過戶、交接給買方，現在在哪一步。'],
    ],
    flaws: [
      ['甲', '右欄', '右邊一整欄只有兩筆，佔掉三成的寬度。'],
      ['乙', '清單', '每一列都掛按鈕，下一件和其他件看起來一樣。'],
      ['丙', '橙框', '提醒比要辦的事還搶眼。'],
    ],
  },
];

const pin = (r, label, kind, i) => {
  // 標記釘在框的角上，不蓋住裡面的字：差別在左上角，毛病在右下角。同一塊有兩個標記時往右錯開
  const left = Math.min(98, Math.max(1.5, (kind === 'flaw' ? r.x + r.w : r.x) * 100 + i * 2.4));
  const top = Math.min(97, Math.max(2.5, (kind === 'flaw' ? r.y + r.h : r.y) * 100));
  return `<span class="pin ${kind}" style="left:${left.toFixed(2)}%;top:${top.toFixed(2)}%">${label}</span><span class="box ${kind}" style="left:${(r.x * 100).toFixed(2)}%;top:${(r.y * 100).toFixed(2)}%;width:${(r.w * 100).toFixed(2)}%;height:${(r.h * 100).toFixed(2)}%"></span>`;
};
const sections = [];
for (const p of PAGES) {
  const m = marks[p.key];
  const seen = { before: {}, after: {} };
  // 兩個標記釘在同一個角時（不同的框，左上角同一點），第二個往右錯開
  const at = (side, r) => { const key = `${r.x.toFixed(2)},${r.y.toFixed(2)}`; return (seen[side][key] = (seen[side][key] ?? -1) + 1); };
  const before = [...p.diffs.map(([b], i) => (m.改前[b] ? pin(m.改前[b], i + 1, 'diff', at('before', m.改前[b])) : '')), ...p.flaws.map(([letter, b]) => (m.改前[b] ? pin(m.改前[b], letter, 'flaw', 0) : ''))].join('');
  const after = p.diffs.map(([, a], i) => (m.改後[a] ? pin(m.改後[a], i + 1, 'diff', at('after', m.改後[a])) : '')).join('');
  sections.push(`
<section>
  <h2>${p.title}</h2>
  <p class="note">${p.note}</p>
  <div class="pair">
    <figure><figcaption>改前</figcaption><div class="shot"><img alt="改前的${p.title}" src="${await image(`改前-${p.key}`)}">${before}</div></figure>
    <figure><figcaption>改後</figcaption><div class="shot"><img alt="改後的${p.title}" src="${await image(p.after)}">${after}</div></figure>
  </div>
  <div class="lists">
    <div>
      <h3>五處差別（圖上的數字）</h3>
      <ol>${p.diffs.map(([, , text]) => `<li>${text}</li>`).join('')}</ol>
    </div>
    <div>
      <h3>改前的毛病（圖上的字）</h3>
      <ul>${p.flaws.map(([letter, , text]) => `<li><b>${letter}</b>${text}</li>`).join('')}</ul>
    </div>
  </div>
</section>`);
}
const colors = await image('並排-主頁-代管中-四套配色');
const html = `<!DOCTYPE html>
<html lang="zh-Hant-TW">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>兩頁樣本：改前和改後</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font: 16px/1.7 'PingFang TC', 'Noto Sans TC', 'Microsoft JhengHei', sans-serif; color: #1a1c1c; background: #fff; padding: 32px 24px 64px; }
  main { max-width: 1600px; margin: 0 auto; display: flex; flex-direction: column; gap: 56px; }
  h1 { font-size: 28px; line-height: 1.4; }
  h2 { font-size: 22px; line-height: 1.4; }
  h3 { font-size: 16px; margin-bottom: 8px; }
  .lead { color: #525757; max-width: 60em; }
  .note { color: #525757; margin-bottom: 16px; }
  section { display: flex; flex-direction: column; }
  .pair { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; }
  @media (max-width: 1100px) { .pair, .lists { grid-template-columns: 1fr !important; } }
  figure { min-width: 0; }
  figcaption { font-weight: 600; margin-bottom: 8px; }
  .shot { position: relative; border: 1px solid #c9cdcd; border-radius: 8px; overflow: hidden; line-height: 0; }
  .shot img { width: 100%; height: auto; display: block; }
  .pin { position: absolute; z-index: 2; transform: translate(-50%, -50%); min-width: 26px; height: 26px; padding: 0 6px; border-radius: 13px; display: inline-flex; align-items: center; justify-content: center; font: 700 15px/1 sans-serif; color: #fff; background: #1a1c1c; box-shadow: 0 0 0 2px #fff; }
  .pin.flaw { background: #fff; color: #1a1c1c; box-shadow: 0 0 0 2px #1a1c1c; }
  .box { position: absolute; z-index: 1; border: 2px solid #1a1c1c; border-radius: 6px; pointer-events: none; }
  .box.flaw { border-style: dashed; border-width: 2px; }
  .lists { display: grid; grid-template-columns: 3fr 2fr; gap: 32px; margin-top: 20px; }
  ol, ul { padding-left: 1.6em; display: flex; flex-direction: column; gap: 6px; }
  ul { list-style: none; padding-left: 0; }
  ul b { display: inline-flex; width: 26px; height: 26px; margin-right: 8px; border-radius: 13px; align-items: center; justify-content: center; box-shadow: 0 0 0 2px #1a1c1c inset; font-size: 15px; }
  .wide img { width: 100%; height: auto; border: 1px solid #c9cdcd; border-radius: 8px; }
  .ask { background: #f3f6f6; border-radius: 8px; padding: 20px 24px; }
  .ask li { margin-left: 1.4em; }
</style>
</head>
<body>
<main>
  <header>
    <h1>兩頁樣本：改前和改後</h1>
    <p class="lead">實線框和黑底數字是改了的地方，左右兩張圖同一個數字是同一件事。虛線框和白底的字是改前的毛病。資料都是假的；事實、金額、能做的事沒有變，變的是位置、大小、顏色和說法。</p>
  </header>
  ${sections.join('\n')}
  <section class="wide">
    <h2>顏色：三套新的，加上現在的黑白</h2>
    <p class="note">四張圖只差顏色。每一套都只有一個顏色，只用在「現在要按的那顆按鈕」和「你現在在哪」；紅、橙、綠只用來標狀態，而且一定有字。打開樣本檔，最下面那一條可以一鍵切換。</p>
    <img alt="同一頁的四套配色" src="${colors}">
  </section>
  <section class="ask">
    <h2>請你看了之後決定</h2>
    <ol>
      <li>這樣的排法（一欄，要做的事最大）要不要往其他頁推。</li>
      <li>顏色要哪一套：黑白、靛藍、青藍、葡萄紫。做的人建議青藍，理由寫在說明裡。</li>
      <li>有抵押、押金、謄本這些長期的事改成一般的字之後，你會不會漏看。</li>
    </ol>
    <p class="note" style="margin:12px 0 0">這一版只有 AI 檢查過，沒有真的屋主試過。</p>
  </section>
</main>
</body>
</html>
`;
writeFileSync(resolve(here, '../兩頁樣本-改前改後.html'), html);
console.log(`已產生 兩頁樣本-改前改後.html，${Math.round(html.length / 1024)} KB`);
