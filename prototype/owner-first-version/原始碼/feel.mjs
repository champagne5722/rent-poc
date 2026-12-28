// 兩頁樣本的版面與手感：check.mjs 量的是一張靜止的畫面，這裡量寬度變了、滑過、按下、鍵盤走、記完、改回來時的樣子。
// 用法（在專案根目錄，先打包）：
//   node prototype/owner-first-version/原始碼/feel.mjs            全部
//   node prototype/owner-first-version/原始碼/feel.mjs --breaks   故意做壞，每一種都要被對應的那一項擋下
// 環境變數：CHROMIUM、HTML；ONLY=版面、ONLY=手感、ONLY=改回來 只跑一段。
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const FILE = pathToFileURL(process.env.HTML ?? resolve(dirname(fileURLToPath(import.meta.url)), '../兩頁樣本.html')).href;
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
const HOME = '/properties/house';
const SALE = `${HOME}/sale`;
const open = async (start, hash, { scheme = 'teal', size = [1440, 900], calm = false } = {}) => {
  const context = await browser.newContext({ viewport: { width: size[0], height: size[1] }, locale: 'zh-TW', timezoneId: 'Asia/Taipei', reducedMotion: calm ? 'reduce' : 'no-preference' });
  context.setDefaultTimeout(5000);
  const page = await context.newPage();
  await page.addInitScript(([s, c]) => { window.__START__ = s; window.__SCHEME__ = c; }, [start, scheme]);
  await page.goto(`${FILE}#${hash}`);
  await page.locator('[data-calm]').first().waitFor();
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(200);
  return page;
};
const shut = (page) => page.context().close();

/* ---------- 版面：三種寬度 ---------- */
const layout = ({ fold }) => {
  const bad = [];
  const add = (k, x) => bad.push(`${k}：${x}`);
  const t = (el) => (el.innerText ?? '').replace(/\s+/g, ' ').trim();
  const seen = (el) => el.getClientRects().length > 0 && !el.closest('[aria-hidden="true"]');
  const root = document.querySelector('[data-calm]');
  const area = document.querySelector('[data-scroll-region]').getBoundingClientRect();
  const box = root.getBoundingClientRect();
  // 內容左右留白一樣（刻意置中，不是擠在左邊），而且頁首列的左邊和內容對齊
  const [l, r] = [Math.round(box.left - area.left), Math.round(area.right - box.right)];
  if (Math.abs(l - r) > 16) add('置中', `左邊空 ${l}px，右邊空 ${r}px`);
  if (box.width < 960 && innerWidth >= 1280) add('置中', `內容只有 ${Math.round(box.width)}px 寬`);
  const first = document.querySelector('[data-slot="shell-header"] button').getBoundingClientRect();
  if (Math.abs(first.left - box.left) > 12) add('置中', `頁首列從 ${Math.round(first.left)}px 開始，內容從 ${Math.round(box.left)}px 開始`);
  // 第一屏：待辦與每一戶都看得到
  if (fold) {
    const bottom = document.querySelector('aside[aria-label="原型"]')?.getBoundingClientRect().top ?? innerHeight;
    for (const el of root.querySelectorAll(fold)) if (el.getBoundingClientRect().bottom > bottom + 1) add('第一屏', `「${t(el).slice(0, 12)}」不在第一屏`);
  }
  // 同一張清單：只有一行字的列一樣高；第一個動作的左邊與右邊都對齊；動作沒有底線、沒有箭頭
  const lists = [...root.querySelectorAll('[role="list"], section[data-part="要知道"] ul, [data-slot="sheet"] tbody, [data-slot="timeline"] ol')].filter(seen);
  for (const list of lists) {
    const rows = [...list.querySelectorAll('[data-row], tr')].filter(seen);
    const name = list.closest('[data-part]')?.dataset.part ?? '頁籤';
    const h = rows.map((x) => Math.round(x.getBoundingClientRect().height));
    if (h.length && Math.max(...h) - Math.min(...h) > 1) add('列高', `${name}：${h.join('、')}px`);
    const acts = rows.map((x) => x.querySelector('[data-row-act]:not(:disabled), [data-row-menu]')).filter((x) => x && !x.closest('[data-row-acts]')?.querySelector(':disabled'));
    for (const side of ['left', 'right']) {
      const at = acts.filter((x) => x.matches('[data-row-act]') || t(x)).map((x) => Math.round(x.getBoundingClientRect()[side]));
      if (at.length && Math.max(...at) - Math.min(...at) > 1) add('動作對齊', `${name}：第一個動作的${side === 'left' ? '左' : '右'}邊在 ${at.join('、')}px`);
    }
  }
  for (const el of root.querySelectorAll('[data-row-act]')) {
    if (!seen(el)) continue;
    if (getComputedStyle(el).textDecorationLine.includes('underline')) add('底線與箭頭', `「${t(el)}」有底線`);
    if (el.querySelector('.lucide-arrow-right')) add('底線與箭頭', `「${t(el)}」有箭頭`);
  }
  // 主要內容 16、次要 14：這一頁沒有更小的字
  for (const el of root.querySelectorAll('*')) if (seen(el) && [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()) && parseFloat(getComputedStyle(el).fontSize) < 14) { add('字太小', `「${t(el).slice(0, 12)}」${getComputedStyle(el).fontSize}`); break; }
  // 側欄沒選到的：和內文一樣深，而且按得下去
  const ink = getComputedStyle(document.body).color;
  for (const el of document.querySelectorAll('[data-slot="sidebar-menu-button"]')) {
    if (!seen(el) || el.dataset.active === 'true') continue;
    const st = getComputedStyle(el);
    if (el.disabled || el.getAttribute('aria-disabled') === 'true' || Number(st.opacity) < 1 || st.cursor === 'not-allowed') add('側欄', `「${t(el)}」看起來不能按`);
    else if (st.color !== ink && st.color !== getComputedStyle(el.closest('[data-slot="sidebar-inner"]') ?? el).color) add('側欄', `「${t(el)}」的字比內文淡：${st.color}`);
  }
  return bad;
};

/* ---------- 滑過、按下、鍵盤 ---------- */
const bgOf = (loc) => loc.evaluate((el) => getComputedStyle(el).backgroundColor);
/** 顏色有多深：畫在白底上的亮度，越小越深。 */
const depth = (page, css) => page.evaluate((c) => { const x = document.createElement('canvas').getContext('2d'); for (const f of ['#fff', c]) { x.fillStyle = f; x.fillRect(0, 0, 1, 1); } const [r, g, b] = x.getImageData(0, 0, 1, 1).data; return r * 0.3 + g * 0.59 + b * 0.11; }, css);
async function feel(page) {
  const bad = [];
  const wait = () => page.waitForTimeout(160);
  // 每一種列各挑一列：指到的那一顆要變深，旁邊那一顆不變，按下去再深；停在列上別的地方時，不能按的列不變
  for (const [what, sel] of [['待辦的列', 'section[data-part="待辦"] [data-row]'], ['單位的列', '[data-calm] section[data-part="單位"] tbody tr, [data-name="units"] tbody tr:has([data-row-act])'], ['要知道的列', 'section[data-part="要知道"] [data-row]']]) {
    const row = page.locator(sel).filter({ has: page.locator('button, a') }).first();
    if (!(await row.count())) continue;
    await row.scrollIntoViewIfNeeded();
    await page.mouse.move(2, 2);
    await wait();
    const acts = row.locator('[data-row-act], [data-row-menu], [data-more]');
    const act = acts.first();
    const next = (await acts.count()) > 1 ? acts.nth(1) : null;
    const [row0, act0, next0] = [await bgOf(row), await bgOf(act), next && (await bgOf(next))];
    // 停在這一列最左邊的字上，不停在按鈕上
    const b = await row.boundingBox();
    await page.mouse.move(b.x + 20, b.y + b.height / 2);
    await wait();
    if ((await bgOf(row)) !== row0) bad.push(`滑過：${what}不能按，停上去卻變色`);
    const whole = (await row.locator('[data-more]').count()) > 0;
    if (!whole && (await bgOf(act)) !== act0) bad.push(`滑過：還沒指到按鈕，${what}的按鈕就變色`);
    if (whole && (await bgOf(row.locator('[data-more]'))) === act0) bad.push(`滑過：${what}整列按得到，停上去「細節」卻沒有變深`);
    await act.hover();
    await wait();
    const over = await depth(page, await bgOf(act));
    if (over >= (await depth(page, act0))) bad.push(`滑過：指到${what}的按鈕，它沒有變深`);
    if (next && (await bgOf(next)) !== next0) bad.push(`滑過：指到${what}的一顆，旁邊那一顆也變色，分不出會按到哪一顆`);
    // 按住不放再量，移開才放，不會真的按下去
    await page.mouse.down();
    await wait();
    if ((await depth(page, await bgOf(act))) >= over) bad.push(`按下：${what}的動作按下去沒有更深`);
    await page.mouse.move(2, 2);
    await page.mouse.up();
  }
  // 「要知道」整列按得到：真的滑鼠按在字上（左、中、右），按一次展開、再按一次收起來
  const heeds = page.locator('section[data-part="要知道"] [data-row]').filter({ has: page.locator('[data-more]') });
  for (let i = 0; i < (await heeds.count()); i++) {
    const row = heeds.nth(i);
    const more = row.locator('[data-more]');
    await more.scrollIntoViewIfNeeded();
    for (const at of [0.03, 0.35, 0.65]) for (const want of ['true', 'false']) {
      const b = await row.locator(':scope > div').first().boundingBox();
      await page.mouse.move(b.x + b.width * at, b.y + b.height / 2);
      await page.mouse.down();
      await page.waitForTimeout(60);
      await page.mouse.up();
      await page.waitForTimeout(60);
      const got = await more.getAttribute('aria-expanded');
      if (got !== want) bad.push(`按下：「要知道」第 ${i + 1} 列按在字上（${at * 100}% 的地方），沒有${want === 'true' ? '展開' : '收起來'}`);
    }
  }
  // 頁籤用滑鼠點：只有底線，不出現鍵盤的框
  for (const i of [1, 2, 0]) {
    const one = page.getByRole('tab').nth(i);
    if (!(await one.count())) continue;
    // 先把焦點放掉再點：瀏覽器只在這種時候把滑鼠點的當成鍵盤走到
    await page.evaluate(() => document.activeElement?.blur());
    await one.click();
    const st = await one.evaluate((el) => { const c = getComputedStyle(el); return [c.outlineStyle === 'none' ? 0 : parseFloat(c.outlineWidth), c.boxShadow]; });
    if (st[0] || !/^none$|^(rgba\(0, 0, 0, 0\)[^,]*,? ?)+$/.test(st[1])) bad.push(`滑過：滑鼠點「${(await one.innerText()).trim()}」頁籤，留下一個框（${st.join('，')}）`);
  }
  // 主要按鈕：停上去、按下去各有不同
  const main = page.locator('[data-calm] [data-slot="button"][data-variant="default"]').first();
  if (await main.count()) {
    await page.mouse.move(2, 2);
    await wait();
    const rest = await bgOf(main);
    await main.hover();
    await wait();
    const over = await bgOf(main);
    await page.mouse.down();
    await wait();
    const down = await bgOf(main);
    await page.mouse.move(2, 2);
    await page.mouse.up();
    if (rest === over) bad.push('滑過：主要按鈕停上去沒有變');
    if (over === down) bad.push('按下：主要按鈕按下去沒有變');
  }
  // 鍵盤：從頁面標題開始一直按 Tab，內容裡每一個能按的都走得到、照畫面的順序、而且看得到焦點在哪
  await page.evaluate(() => { const h = document.querySelector('[data-calm] h1'); h.tabIndex = -1; h.focus(); document.querySelectorAll('[data-calm] :is(a, button)').forEach((el, i) => (el.dataset.n = i)); });
  const want = await page.evaluate(() => [...document.querySelectorAll('[data-calm] :is(a, button)')].filter((el) => el.getClientRects().length && !el.disabled && !(el.matches('[role=tab]') && el.getAttribute('aria-selected') !== 'true')).map((el) => el.dataset.n));
  const got = [];
  for (let i = 0; i < want.length + 3; i++) {
    await page.keyboard.press('Tab');
    const f = await page.evaluate(() => {
      const el = document.activeElement;
      if (!el?.closest('[data-calm]') || !el.dataset.n) return null;
      const st = getComputedStyle(el);
      const c = document.createElement('canvas').getContext('2d');
      const lum = (css) => { for (const f of ['#fff', css]) { c.fillStyle = f; c.fillRect(0, 0, 1, 1); } const [r, g, b] = Array.from(c.getImageData(0, 0, 1, 1).data).map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
      const r = el.getBoundingClientRect();
      const region = document.querySelector('[data-scroll-region]').getBoundingClientRect();
      return { n: el.dataset.n, name: (el.getAttribute('aria-label') ?? el.innerText).replace(/\s+/g, ' ').trim(), ring: st.outlineStyle === 'solid' ? parseFloat(st.outlineWidth) : 0, contrast: 1.05 / (lum(st.outlineColor) + 0.05), seen: r.top >= region.top - 1 && r.bottom <= region.bottom + 1 };
    });
    if (!f) continue;
    got.push(f.n);
    if (f.ring < 2 || f.contrast < 3) bad.push(`鍵盤：「${f.name}」看不出焦點在這裡（框 ${f.ring}px，對比 ${f.contrast.toFixed(1)}）`);
    if (!f.seen) bad.push(`鍵盤：「${f.name}」拿到焦點時不在畫面裡`);
  }
  if (JSON.stringify(got) !== JSON.stringify(want)) bad.push(`鍵盤：能按的有 ${want.length} 個，照順序走到 ${got.length} 個`);
  // 側欄這次不走的：按了要有回應
  const off = page.locator('[data-slot="sidebar-menu-button"]', { hasText: '通知' }).first();
  await off.click();
  if (!(await page.getByText('這份樣本還沒做這一頁').isVisible().catch(() => false))) bad.push('側欄：按了「通知」沒有回應');
  return bad;
}

/* ---------- 記完、改回來：兩頁上每一個會記東西的按鈕都按一次 ---------- */
/** 這一頁看得到的事實。經過會多一筆更正、文件可能多一份，是規則本來就要留的紀錄，不比。 */
const facts = (page) => page.evaluate(() => {
  const t = (el) => (el?.innerText ?? '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
  return JSON.stringify([...document.querySelectorAll('[data-slot="page-heading"], [data-calm] section[data-part]')].filter((el) => el.getClientRects().length).map(t));
});
/** 兩頁各讀一次，讀完留在原本那一頁。 */
const both = async (page) => {
  const was = await page.evaluate(() => location.hash);
  const out = [];
  for (const h of [HOME, SALE]) { await page.evaluate((x) => (location.hash = x), h); await page.waitForTimeout(60); out.push(await facts(page)); }
  await page.evaluate((x) => (location.hash = x), was);
  await page.waitForTimeout(60);
  return out;
};
const dialog = (page) => page.locator('[data-slot="dialog-content"], [data-slot="alert-dialog-content"]').last();
const settle = async (page) => { await page.getByRole('menu').waitFor({ state: 'detached' }).catch(() => {}); await dialog(page).waitFor({ timeout: 250 }).catch(() => {}); };
/** 這一頁所有的按鈕（連結不算，那是去別頁），選單裡的也算。 */
async function buttons(page) {
  const names = await page.evaluate(() => [...document.querySelectorAll('[data-calm] button:not(:disabled):not([role=tab]):not([data-more]):not([data-slot="money-line"])')].filter((b) => b.getClientRects().length && !b.closest('[data-part="剛做完"]')).map((b) => ({ name: b.getAttribute('aria-label') ?? b.innerText.replace(/\s+/g, ' ').trim(), menu: b.hasAttribute('data-row-menu') })));
  const out = [];
  for (const b of names) {
    if (!b.menu) { out.push({ name: b.name }); continue; }
    await page.getByRole('button', { name: b.name, exact: true }).first().click();
    const items = page.getByRole('menuitem');
    await items.first().waitFor();
    for (const x of await items.evaluateAll((els) => els.filter((e) => !e.hasAttribute('data-disabled')).map((e) => e.getAttribute('aria-label') ?? e.innerText.trim()))) out.push({ name: x, menu: b.name });
    await page.keyboard.press('Escape');
    await page.getByRole('menu').waitFor({ state: 'detached' });
  }
  return out;
}
async function press(page, b) {
  if (b.menu) {
    await page.getByRole('button', { name: b.menu, exact: true }).first().click();
    await page.getByRole('menuitem', { name: b.name, exact: true }).click();
  } else await page.getByRole('button', { name: b.name, exact: true }).first().click();
  await settle(page);
}
/** 按一顆、記下來、看變化、改回來。spoil：故意做壞用。 */
async function roundTrip(start, hash, b, spoil) {
  const page = await open(start, hash);
  const bad = [];
  let kind = '去別頁或要填的';
  try {
    const before = await both(page);
    await press(page, b);
    if (await dialog(page).count()) {
      // 對話框都帶好預設的日期與金額：不另外填，直接記
      const ok = dialog(page).locator('button[data-variant="default"], button[data-variant="destructive"], [data-slot="alert-dialog-action"]').last();
      if (await ok.count()) await ok.click();
      await page.waitForTimeout(250);
      if (await dialog(page).count()) return { kind: '要先填東西才能記，這裡不填', bad };
    }
    await page.waitForTimeout(120);
    if (spoil) { await page.evaluate(spoil); await page.waitForTimeout(80); }
    const box = page.locator('[data-part="剛做完"]');
    if (!(await box.count()) || !(await box.innerText()).trim()) return { kind, bad };
    kind = '記下來，沒有改回來的';
    const said = (await box.innerText()).replace(/\s+/g, ' ').trim();
    const now = await facts(page);
    const here = before[hash === HOME ? 0 : 1];
    const view = await page.evaluate(() => { const el = document.querySelector('[data-part="剛做完"]'); const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, h: innerHeight, focus: !!document.activeElement?.closest('[data-calm]') }; });
    if (view.top < 0 || view.bottom > view.h) bad.push('記完：剛記了什麼不在畫面裡');
    if (!view.focus) bad.push('記完：焦點掉了，鍵盤要從頭走');
    // 同一頁的事實變了，那一行就要說變了什麼
    const back = box.getByRole('button', { name: '記錯了，改回來' });
    if (here !== now && (await page.evaluate(() => location.hash)).endsWith(hash) && !/變成|現在是|現在走到|不變|押金|過戶|買賣契約|證明|交屋|通知|房貸|抵押/.test(said)) bad.push(`記完：畫面變了，卻沒說變了什麼：「${said}」`);
    if (await back.count()) {
      kind = '記下來，改得回來';
      await back.click();
      await settle(page);
      if (await dialog(page).count()) { kind += '（先問一次）'; await dialog(page).getByRole('button', { name: '改回來', exact: true }).click(); await page.waitForTimeout(200); }
      await page.waitForTimeout(120);
      if (!(await box.innerText()).includes('改回來了')) bad.push('改回來：沒有說改回來了');
      const after = await both(page);
      for (const [i, name] of [[0, '主頁'], [1, '賣掉這棟']]) if (after[i] !== before[i]) {
        const [x, y] = [JSON.parse(before[i]), JSON.parse(after[i])];
        const k = x.findIndex((v, j) => v !== y[j]);
        bad.push(`改回來：${name}和記之前不一樣：「${(y[k] ?? '').slice(0, 90)}」，原本「${(x[k] ?? '').slice(0, 90)}」`);
      }
    }
    return { kind, bad, said };
  } catch (e) {
    bad.push(`走不下去：${e.message.split('\n')[0]}`);
    return { kind, bad };
  } finally {
    await shut(page);
  }
}
/** 同時開幾頁。 */
const pool = async (list, one, n = 5) => { const out = []; let i = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < list.length) { const k = i++; out[k] = await one(list[k]); } })); return out; };

const started = Date.now();
const secs = () => `${((Date.now() - started) / 1000).toFixed(1)} 秒`;
let failed = 0;
const ONLY = process.env.ONLY;
const say = (name, bad) => { failed += bad.length; console.log(`${name}：${bad.length ? `${bad.length} 項不過` : '通過'}`); for (const x of [...new Set(bad)].slice(0, 8)) console.log(`  ${x}`); };
if (process.argv.includes('--breaks')) {
  const css = (text) => `(() => { const s = document.createElement('style'); s.textContent = ${JSON.stringify(text)}; document.head.append(s); })()`;
  const FOLD = { fold: 'section[data-part="待辦"], section[data-part="單位"] tbody tr' };
  const look = async (js, size) => { const p = await open('managed', HOME, { size }); await p.evaluate(js); await p.waitForTimeout(100); const bad = await p.evaluate(layout, FOLD); await shut(p); return bad; };
  const touch = async (js) => { const p = await open('managed', HOME); await p.evaluate(js); await p.waitForTimeout(100); const bad = await feel(p); await shut(p); return bad; };
  const record = { name: '記下收到 20,000 元：3 樓委託代管' };
  const BREAKS = [
    ['內容擠在左邊', '置中', () => look(css('[data-calm]{margin-left:0!important}'), [1920, 1080])],
    ['頁首列沒跟著內容', '置中', () => look(css('[data-slot="shell-header"] > div{max-width:none!important}'), [1920, 1080])],
    ['待辦太高，擠掉最後一戶', '第一屏', () => look(css('[data-hero]{padding-block:140px!important}'), [1280, 800])],
    ['有一列比較高', '列高', () => look(css('section[data-part="單位"] tbody tr:nth-child(2) td{height:60px!important}'))],
    ['同一欄的動作沒對齊', '動作對齊', () => look(css('section[data-part="單位"] tbody tr:nth-child(2) [data-row-act]{margin-left:12px}'))],
    ['動作又有底線', '底線與箭頭', () => look(css('[data-row-act]{text-decoration:underline}'))],
    ['次要的字縮回 12', '字太小', () => look(css('[data-calm]{--text-xs:0.75rem!important}'))],
    ['側欄又變淡', '側欄', () => look(css('[data-slot="sidebar-menu-button"]:not([data-active="true"]){opacity:.5}'))],
    ['指到按鈕沒有反應', '滑過', () => touch(css('[data-calm] [data-row-act]:hover:not(:active){background-color:rgb(247,248,248)!important}'))],
    ['一列的按鈕一起變深', '滑過', () => touch(css('[data-calm] tbody tr:hover [data-variant="ghost"]{background-color:#e5e7eb!important}'))],
    ['不能按的列也變色', '滑過', () => touch(css('[data-calm] [data-slot="sheet"] tbody tr:hover{background-color:#eef0f0!important}'))],
    ['滑鼠點頁籤留下框', '滑過', () => touch(css('[data-calm] [role=tab]:focus{outline:2px solid teal!important}'))],
    ['按下去沒有反應', '按下', () => touch(css('[data-calm] [data-variant="ghost"]{background-color:#e5e7eb!important}'))],
    ['整列看起來按得到，按字卻沒反應', '按下', () => touch(css('[data-calm] [data-more]:active:active:active:active{transform:translateY(1px)!important}'))],
    ['焦點的框拿掉', '鍵盤', () => touch(css('*:focus-visible{outline:none!important}'))],
    ['有一顆鍵盤走不到', '鍵盤', () => touch(`document.querySelectorAll('[data-calm] [data-row-act]')[1].tabIndex = -1`)],
    ['記完沒說變了什麼', '記完', async () => (await roundTrip('managed', HOME, record, `document.querySelector('[data-part="剛做完"] span + span').remove()`)).bad],
    ['記完那一行不在畫面裡', '記完', async () => (await roundTrip('managed', HOME, record, css('[data-part="剛做完"]{position:relative;top:2000px}'))).bad],
    ['改回來之後沒有完全還原', '改回來', async () => (await roundTrip('managed', HOME, record, `new MutationObserver(() => { const el = document.querySelector('section[data-part="待辦"] h2 + span'); if (el && el.textContent === '1 件') el.textContent = '2 件'; }).observe(document.body, { childList: true, subtree: true })`)).bad],
  ];
  // 沒做壞的時候要是乾淨的，否則擋下的可能是別的毛病
  const base = [...(await look('0', [1280, 800])), ...(await touch('0')), ...(await roundTrip('managed', HOME, record)).bad];
  if (base.length) failed++;
  console.log(`沒有做壞時：${base.length ? base.join('；') : '全部通過'}`);
  const out = await pool(BREAKS, async ([name, want, run]) => { const bad = await run(); return { name, want, bad, line: bad.find((x) => x.startsWith(want)) }; }, 4);
  for (const x of out) { if (!x.line) failed++; console.log(`${x.line ? '擋下' : '沒擋到'}｜${x.name} → ${x.line ?? (x.bad.join('；') || '沒有回報')}`); }
  console.log(`\n故意做壞 ${BREAKS.length} 種，${failed ? `有 ${failed} 種沒擋到` : '每一種都擋下'}。${secs()}`);
} else {
  if (!ONLY || ONLY === '版面') {
    const FOLD = { home: 'section[data-part="待辦"], section[data-part="單位"] tbody tr', sale: 'section[data-part="待辦"]' };
    const jobs = [[1280, 800], [1440, 900], [1920, 1080]].flatMap((size) => [['主頁（代管中）', 'managed', HOME, FOLD.home], ['主頁（租約快到期）', 'soon', HOME, FOLD.home], ['主頁（等過戶）', 'waiting', HOME, FOLD.home], ['賣掉這棟（還沒簽約）', 'sale', SALE, null], ['賣掉這棟（等過戶）', 'waiting', SALE, FOLD.sale]].map((x) => [size, ...x]));
    const out = await pool(jobs, async ([size, name, start, hash, fold]) => {
      const p = await open(start, hash, { size });
      const bad = await p.evaluate(layout, { fold });
      for (let i = 0; i < (await p.getByRole('tab').count()); i++) { await p.getByRole('tab').nth(i).click(); await p.waitForTimeout(50); bad.push(...(await p.evaluate(layout, { fold: null }))); }
      await shut(p);
      return [`版面｜${name}｜${size.join('x')}`, bad];
    });
    for (const x of out) say(...x);
  }
  if (!ONLY || ONLY === '手感') {
    const jobs = ['bw', 'indigo', 'teal', 'plum'].flatMap((scheme) => [['主頁', 'managed', HOME], ['賣掉這棟', 'waiting', SALE]].map((x) => [scheme, ...x]));
    const out = await pool(jobs, async ([scheme, name, start, hash]) => { const p = await open(start, hash, { scheme }); const bad = await feel(p); await shut(p); return [`手感｜${name}｜${scheme}`, bad]; }, 4);
    for (const x of out) say(...x);
    // 系統設定「減少動態」時，剛變的地方不閃
    const p = await open('managed', HOME, { calm: true });
    await press(p, { name: '記下收到 20,000 元：3 樓委託代管' });
    await dialog(p).locator('button[data-variant="default"]').last().click();
    await p.waitForTimeout(200);
    say('手感｜減少動態時不閃', await p.evaluate(() => [...document.querySelectorAll('[data-flash]')].filter((el) => getComputedStyle(el).animationName !== 'none').map((el) => `還在閃：${el.innerText.slice(0, 20)}`)));
    await shut(p);
  }
  if (!ONLY || ONLY === '改回來') {
    const spots = [['managed', HOME], ['soon', HOME], ['renting', HOME], ['waiting', HOME], ['sale', SALE], ['waiting', SALE]];
    const all = (await pool(spots, async ([start, hash]) => { const p = await open(start, hash); const list = await buttons(p); await shut(p); return list.map((b) => ({ start, hash, b })); }, 4)).flat();
    const out = await pool(all, async ({ start, hash, b }) => ({ start, hash, b, ...(await roundTrip(start, hash, b)) }), 5);
    const by = {};
    for (const x of out) { (by[x.kind] ??= []).push(`${x.start}${x.hash === SALE ? ' 賣掉這棟' : ''}「${x.b.name}」`); if (x.bad.length) say(`改回來｜${x.start}${x.hash === SALE ? ' 賣掉這棟' : ' 主頁'}「${x.b.name}」`, x.bad); }
    console.log(`改回來｜按過 ${out.length} 顆：`);
    for (const [k, list] of Object.entries(by)) console.log(`  ${k} ${list.length}：${list.join('、')}`);
  }
  console.log(`\n${failed ? `有 ${failed} 項不過` : '沒有不過的項目'}。${secs()}`);
}
await browser.close();
process.exit(failed ? 1 : 0);
