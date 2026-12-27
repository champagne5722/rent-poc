// 用瀏覽器照屋主的順序按，每一步截圖。用法（在專案根目錄）：node prototype/asset-page-layouts/原始碼/walk.mjs（瀏覽器不在預設位置時，用環境變數 CHROMIUM 指定），約半分鐘
// 有錯誤、連網、橫向捲動、多於一顆主要按鈕、件數對不上就失敗。
// 只跑一部分：ONLY=逐項、ONLY=組合（可用 HTML 指定別的網頁檔，例如舊版）。只跑一部分時不動截圖。
import { mkdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const sharp = require('sharp');
const { AxeBuilder } = require('@axe-core/playwright');
const here = dirname(fileURLToPath(import.meta.url));
const FILE = pathToFileURL(resolve(process.env.HTML ?? resolve(here, '../資產頁三種排法.html'))).href;
const ONLY = process.env.ONLY;
const SHOTS = resolve(here, '../截圖');
if (!ONLY) rmSync(SHOTS, { recursive: true, force: true });
mkdirSync(SHOTS, { recursive: true });

const problems = [];
const findings = new Set();
let checked = 0;
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });

async function open(width, prefix, data = '') {
  const context = await browser.newContext({ viewport: { width, height: 900 }, deviceScaleFactor: 2, locale: 'zh-TW', timezoneId: 'Asia/Taipei' });
  context.setDefaultTimeout(5000);
  const page = await context.newPage();
  const bad = (text) => problems.push(`${prefix}：${text}`);
  page.on('console', (m) => ['error', 'warning'].includes(m.type()) && bad(`主控台 ${m.text()}`));
  page.on('pageerror', (e) => bad(`錯誤 ${e.message}`));
  page.on('request', (r) => !/^(file|data|blob):/.test(r.url()) && bad(`連網 ${r.url()}`));
  await page.goto(FILE + (data && `?data=${data}`));
  let n = 0;
  const check = async (name) => {
    await page.waitForTimeout(250);
    checked++;
    const m = await page.evaluate(() => {
      const seen = (el) => el.getClientRects().length > 0 && !el.closest('[aria-hidden="true"]');
      return {
        wide: [document.documentElement, ...document.querySelectorAll('[data-scroll-region], [data-slot="table-container"], aside, [data-slot="dialog-content"]')].filter((el) => el.scrollWidth > el.clientWidth + 1).length,
        primary: [...document.querySelectorAll('[data-slot="button"][data-variant="default"], [data-slot="alert-dialog-action"][data-variant="default"]')].filter(seen).length,
      };
    });
    if (m.wide) bad(`${name} 有橫向捲軸`);
    if (m.primary > 1) bad(`${name} 有 ${m.primary} 顆主要按鈕`);
  };
  const w = {
    page,
    bad,
    check,
    expect: (what, ok) => ok || bad(what),
    shot: async (name, fullPage) => {
      await check(name);
      if (ONLY) return;
      // 內容區自己捲動，要拍完整一頁時把視窗拉高
      if (fullPage) {
        const more = await page.evaluate(() => { const el = document.querySelector('[data-scroll-region]'); return el.scrollHeight - el.clientHeight; });
        if (more > 0) await page.setViewportSize({ width, height: 900 + more });
      }
      // 存成無損 WebP，比 PNG 小很多
      await sharp(await page.screenshot()).webp({ lossless: true, effort: 2 }).toFile(`${SHOTS}/${prefix}-${String(++n).padStart(2, '0')}-${name}.webp`);
      if (fullPage) await page.setViewportSize({ width, height: 900 });
    },
    press: (name) => page.getByRole('button', { name, exact: true }).click(),
    link: (name) => page.getByRole('link', { name, exact: true }).click(),
    crumb: async (name) => {
      await page.getByRole('navigation', { name: '目前位置' }).getByRole('link', { name }).click();
      await page.getByRole('heading', { level: 1, name, exact: true }).waitFor();
    },
    tab: (name) => page.getByRole('tab', { name, exact: true }).click(),
    /** 排法 B 的一層（或整棟）。 */
    floor: (name) => page.getByRole('group', { name: '選一個單位' }).locator('button[aria-pressed]').filter({ hasText: new RegExp(`^${name}`) }),
    layout: (key) => page.getByRole('button', { name: `排法 ${key}`, exact: true }).click(),
    fill: async (values) => {
      for (const [label, value] of Object.entries(values)) {
        await page.getByLabel(label, { exact: true }).fill(value);
        await page.getByLabel(label, { exact: true }).blur();
      }
    },
    see: (text) => page.getByText(text).first().waitFor({ state: 'visible', timeout: 3000 }).catch(() => bad(`看不到「${text}」`)),
    unseen: async (text) => (await page.getByText(text).count()) && bad(`不該看到「${text}」`),
    row: (name) => page.getByRole('row').filter({ has: page.getByText(name, { exact: true }) }).first(),
    axe: async (name) => {
      const { violations } = await new AxeBuilder({ page }).analyze();
      for (const v of violations) findings.add(`${name}：${v.id}（${v.impact}）${v.nodes[0].target}`);
    },
    close: () => context.close(),
  };
  return w;
}

const TERMS = { 房客姓名: '周小姐', '房客 Email': 'tenant@example.com', 開始日: '2027-02-10', '每月租金（元）': '18000', '押金（元）': '36000' };
const SIGN = '快轉到對方簽好名';

/** 三種排法各自從哪裡開始出租 2 樓。 */
const BEGIN = {
  A: (w, u = '2 樓') => w.press(`出租 ${u}`),
  B: async (w, u = '2 樓') => {
    await w.floor(u).click();
    await w.press(`出租 ${u}`);
  },
  C: async (w, u = '2 樓') => {
    await w.press('出租');
    await w.page.getByRole('checkbox', { name: u, exact: true }).check();
  },
};
async function rest(w, terms = TERMS) {
  await w.link('填寫租約');
  await w.fill(terms);
  await w.press('存好，下一步');
  await w.press('簽名並寄出');
  await w.press('簽名並寄出');
}

/** 每一種排法從頭到尾一次。每一步都切過三種排法，再切回來，畫面要和切換前一樣。 */
async function whole(key, width) {
  const w = await open(width, `排法${key}-${width}`);
  const same = async () => {
    const body = () => w.page.locator('[data-scroll-region]').innerText();
    const before = [w.page.url(), await body()];
    for (const other of [...'ABC'.replace(key, ''), key]) {
      await w.layout(other);
      await w.check(`切到排法 ${other}`);
    }
    w.expect('切換排法後，畫面和切換前不同', before.join() === [w.page.url(), await body()].join());
  };
  await w.layout(key);
  await w.shot('資產頁-起點', true);
  await w.axe(`排法 ${key} 起點`);
  await same();
  if (key === 'B') {
    for (const u of ['1 樓', '4 樓', '3 樓', '2 樓']) {
      await w.floor(u).click();
      await w.shot(`選了${u.replace(' ', '')}`);
    }
    await w.axe('排法 B 選了一層');
  }
  await BEGIN[key](w);
  await w.shot('出租-先問範圍');
  await w.axe(`排法 ${key} 出租對話框`);
  await w.press('開始找房客');
  await w.see('找到房客了嗎？');
  await w.shot('找房客');
  await same();
  await w.link('填寫租約');
  await w.fill(TERMS);
  await same();
  await w.shot('填寫租約');
  await w.press('存好，下一步');
  await w.shot('租約寫好');
  await w.press('簽名並寄出');
  await w.press('簽名並寄出');
  await w.shot('等房客簽名');
  await w.crumb('四層透天');
  await w.see('2 樓');
  await w.shot('資產頁-等房客簽名', true);
  await same();
  await w.link('看進度：2 樓出租');
  await w.press(SIGN);
  await w.crumb('四層透天');
  await w.shot('資產頁-該收押金', true);
  await w.link('繼續辦：2 樓出租');
  await w.press('記下收到押金');
  await w.shot('記下收到押金');
  await w.press('記下來');
  await w.see('等到 2027-02-10 交屋');
  await w.press('快轉到 2027-02-10');
  await w.shot('可以交屋');
  await w.press('記下入住');
  await w.press('記下入住');
  await w.see('2 樓已經租給周小姐，租到 2028-02-09。');
  await w.see('3 樓');
  await w.shot('入住後-資產頁', true);
  await same();
  for (const [name, seen] of [['正在辦的事', '以前的租約與委託'], ['現金帳', '修水塔'], ['文件', '2 樓租約']]) {
    if (key === 'A') await w.page.getByRole('link', { name: new RegExp(`^${name}`) }).click();
    else {
      // 排法 B 先看整棟的
      if (key === 'B') await w.page.getByRole('button', { name: /^整棟/ }).click();
      await w.tab(name);
    }
    await w.see(seen);
    await w.shot(`入住後-${name}`, true);
    if (width === 1280) await w.axe(`排法 ${key} ${name}`);
    await same();
    if (key === 'A') await w.crumb('四層透天');
  }
  await w.close();
}

/** 一個單位與十二個單位。 */
async function size(data, name) {
  for (const key of 'ABC') {
    const w = await open(1280, `${name}-排法${key}`, data);
    await w.layout(key);
    await w.shot('資產頁', true);
    if (data === 'twelve') {
      if (key === 'B') {
        await w.page.getByRole('button', { name: /^203/ }).click();
        await w.shot('選了203', true);
      }
      await w.press(key === 'C' ? '出租' : '出租 203');
      await w.shot('出租-先問範圍');
      if (key === 'C') await w.page.getByRole('checkbox', { name: '203' }).check();
    } else {
      await w.press(key === 'C' ? '出租' : '出租整間');
      await w.shot('出租-先問範圍');
    }
    await w.press('開始找房客');
    await rest(w);
    await w.see('你簽好了，等周小姐簽名');
    await w.press(SIGN);
    await w.press('記下收到押金');
    await w.press('記下來');
    await w.press('快轉到 2027-02-10');
    await w.press('記下入住');
    await w.press('記下入住');
    await w.see('已經租給周小姐');
    await w.check('入住後');
    await w.close();
  }
}

/** 兩層各租給不同的人、交錯著辦；退回只動自己那一件。 */
async function two() {
  const w = await open(1280, '兩層同時辦');
  await BEGIN.A(w, '3 樓');
  await w.press('開始找房客');
  await rest(w, { ...TERMS, 房客姓名: '何先生', '每月租金（元）': '22000', '押金（元）': '0' });
  await w.crumb('四層透天');
  await BEGIN.A(w, '2 樓');
  await w.unseen('要一起租給同一個人的');
  await w.press('開始找房客');
  await rest(w);
  await w.crumb('四層透天');
  await w.see('4 樓租約剩 27 天');
  await w.shot('兩件都在等簽名', true);
  await w.link('看進度：3 樓出租');
  await w.press('退回上一步');
  await w.press('收回租約');
  await w.see('租約寫好了，請你簽名');
  await w.crumb('四層透天');
  await w.see('2 樓');
  w.expect('退回 3 樓，2 樓也被退回', (await w.row('2 樓').innerText()).includes('等對方簽名'));
  await w.shot('退回3樓後-2樓不變', true);
  await w.link('繼續辦：3 樓出租');
  await w.press('修改租約');
  w.expect('3 樓的租約內容不見', (await w.page.getByLabel('房客姓名').inputValue()) === '何先生');
  await w.press('存好，下一步');
  await w.press('簽名並寄出');
  await w.press('簽名並寄出');
  await w.press(SIGN);
  await w.see('等到 2027-02-10 交屋');
  await w.press('倒回快轉之前');
  await w.see('你簽好了，等何先生簽名');
  await w.press(SIGN);
  await w.press('快轉到 2027-02-10');
  await w.press('記下入住');
  await w.press('記下入住');
  await w.link('看租約：3 樓');
  await w.press('退回上一步');
  await w.press('取消入住紀錄');
  await w.see('可以把 3 樓交給何先生了');
  await w.close();
}

/** 兩層一起租給同一個人：一件事，不是兩件。 */
async function together() {
  const w = await open(1280, '兩層租給同一人');
  await w.layout('C');
  await w.press('出租');
  await w.press('開始找房客');
  await w.see('還沒勾要出租的那一層。');
  await w.shot('沒勾就按');
  await w.page.getByRole('checkbox', { name: '2 樓' }).check();
  await w.page.getByRole('checkbox', { name: '3 樓' }).check();
  await w.shot('勾兩層');
  await w.press('開始找房客（2 樓、3 樓）');
  await rest(w);
  await w.press(SIGN);
  await w.press('記下收到押金');
  await w.press('記下來');
  await w.press('快轉到 2027-02-10');
  await w.press('記下入住');
  await w.press('記下入住');
  await w.see('2 樓、3 樓已經租給周小姐');
  await w.shot('入住後', true);
  for (const key of 'AB') {
    await w.layout(key);
    await w.check(`切到排法 ${key}`);
  }
  await w.close();
}

/** 快到期的 4 樓找下一位房客；日期太早要擋下。 */
async function next() {
  for (const key of 'ABC') {
    const w = await open(1280, `4樓換房客-排法${key}`);
    await w.layout(key);
    if (key === 'B') await w.floor('4 樓').click();
    await w.press('4 樓續約或換房客');
    await w.shot('先問要怎麼辦');
    await w.press('開始找房客');
    await w.link('填寫租約');
    await w.fill(TERMS);
    await w.see('4 樓租給王先生到 2027-02-28。請選 2027-03-01 或之後的日期。');
    if (key === 'A') await w.shot('日期太早');
    await w.fill({ 開始日: '2027-03-01', 結束日: '2028-02-29' });
    await w.press('存好，下一步');
    await w.press('簽名並寄出');
    await w.press('簽名並寄出');
    await w.press(SIGN);
    await w.press('記下收到押金');
    await w.press('記下來');
    await w.crumb('四層透天');
    await w.shot('等王先生搬走', true);
    await w.link('看進度：4 樓出租');
    await w.press('快轉到 2027-03-01（4 樓王先生到期搬走）');
    await w.press('記下入住');
    await w.press('記下入住');
    await w.see('4 樓已經租給周小姐');
    await w.check('入住後');
    await w.close();
  }
}

/** 自己住：不再自己住、改成自己住、直接出租自己住的那一層。都留紀錄。 */
async function self() {
  for (const key of 'ABC') {
    const w = await open(1280, `自己住-排法${key}`);
    await w.layout(key);
    if (key === 'B') await w.page.getByRole('button', { name: /^1 樓/ }).click();
    await w.press('不再自己住');
    await w.shot('確認不再自己住');
    await w.press('不再自己住');
    await w.see('1 樓從 2027-02-01 起沒有人用');
    await w.shot('1樓沒有人用', true);
    if (key === 'A') await w.page.getByRole('link', { name: /^正在辦的事/ }).click();
    else await w.tab('正在辦的事');
    await w.see('2020-03-01 到 2027-01-31');
    await w.shot('自己住的紀錄還在', true);
    if (key === 'A') {
      await w.crumb('四層透天');
      await w.page.getByRole('listitem').filter({ hasText: '2 樓沒有人用' }).getByRole('button', { name: '改成自己住' }).click();
      await w.press('改成自己住');
    } else if (key === 'B') {
      await w.page.getByRole('button', { name: /^2 樓/ }).click();
      await w.press('改成自己住');
      await w.press('改成自己住');
    } else {
      await w.press('改成自己住');
      await w.page.getByRole('checkbox', { name: '2 樓' }).check();
      await w.press('改成自己住');
    }
    await w.see('2 樓從 2027-02-01 起改成你自己住');
    await w.press('重來');
    await w.see('四層透天');
    await w.press('取消重來');
    await w.close();
  }
}

/** 漏填、離開再回來、先不出租、瀏覽器上一頁、重來。 */
async function wander() {
  const w = await open(1280, '離開與重來');
  const value = (label) => w.page.getByLabel(label, { exact: true }).inputValue();
  await BEGIN.A(w);
  await w.shot('可以連3樓一起');
  await w.press('取消');
  w.expect('取消後焦點不在原本的按鈕', await w.page.getByRole('button', { name: '出租 2 樓' }).evaluate((el) => el === document.activeElement));
  await BEGIN.A(w);
  await w.press('開始找房客');
  await w.link('填寫租約');
  await w.press('存好，下一步');
  await w.see('還沒填房客姓名。');
  await w.fill({ ...TERMS, 開始日: '2027-01-10', '押金（元）': '60000' });
  await w.see('2 樓從 2027-01-16 起才空出來');
  await w.see('押金最多兩個月租金');
  await w.link('先離開');
  await w.layout('B');
  await w.crumb('四層透天');
  await w.see('誰在用');
  w.expect('回到排法 B 沒有停在 2 樓', (await w.page.getByRole('button', { name: /^2 樓/ }).getAttribute('aria-pressed')) === 'true');
  await w.link('繼續辦：2 樓出租');
  await w.link('填寫租約');
  w.expect('離開再回來，內容不見', (await value('房客姓名')) === '周小姐');
  await w.link('先離開');
  await w.press('先不出租');
  await w.shot('先不出租前確認');
  await w.press('先不出租');
  await w.see('空了 16 天');
  await w.page.goBack();
  await w.page.waitForTimeout(300);
  w.expect('按瀏覽器上一頁後畫面空白', await w.page.locator('h1').first().isVisible());
  await w.crumb('不動產');
  await w.see('2 個單位沒有人用');
  await w.shot('不動產列表');
  await w.close();
}

/** 只用鍵盤，三種排法各從資產頁走到入住。 */
async function keyboard(key) {
  const w = await open(1280, `鍵盤-排法${key}`);
  const k = w.page.keyboard;
  const to = async (name) => {
    for (let i = 0; i < 80; i++) {
      await w.page.waitForTimeout(15);
      const at = await w.page.evaluate(() => {
        const el = document.activeElement;
        const box = el.getBoundingClientRect();
        return { name: (el.getAttribute('aria-label') || (el.id && document.querySelector(`label[for="${el.id}"]`)?.textContent) || el.textContent).trim(), hidden: box.bottom > innerHeight || box.top < 0 };
      });
      if (at.name.startsWith(name)) return at.hidden && w.bad(`「${name}」在畫面外`);
      await k.press('Tab');
    }
    throw new Error(`鍵盤 排法 ${key}：找不到「${name}」`);
  };
  const enter = async (name) => {
    await to(name);
    await k.press('Enter');
    await w.page.waitForTimeout(220);
  };
  await enter(`排法 ${key}`);
  if (key === 'B') await enter('2 樓');
  await enter(key === 'C' ? '出租' : '出租 2 樓');
  if (key === 'C') {
    await to('2 樓');
    await k.press('Space');
  }
  await enter('開始找房客');
  await enter('填寫租約');
  for (const [label, text] of Object.entries(TERMS)) {
    await to(label);
    await k.type(text);
  }
  for (const name of ['存好，下一步', '簽名並寄出', '簽名並寄出', SIGN, '記下收到押金', '記下來', '快轉到 2027-02-10', '記下入住', '記下入住']) await enter(name);
  await w.see('2 樓已經租給周小姐');
  await w.close();
}

/** 真的用鍵盤與滑鼠填日期：系統先填好的結束日，直接打字要能取代。 */
async function retype(width) {
  const w = await open(width, `逐項-日期-${width}`);
  const k = w.page.keyboard;
  const box = (name) => w.page.getByLabel(name, { exact: true });
  const is = async (name, want, why) => {
    const got = await box(name).inputValue();
    w.expect(`${why}：${name}是「${got}」，應該是「${want}」`, got === want);
  };
  await BEGIN.A(w);
  await w.press('開始找房客');
  await w.link('填寫租約');
  await box('開始日').click();
  await k.type('2027-02-01');
  await box('結束日').click();
  await k.type('2028-01-31');
  await is('結束日', '2028-01-31', '點進去就打');
  await k.press('Tab');
  await w.unseen('日期看不懂');
  await box('結束日').click();
  await k.type('2028-06-30');
  await is('結束日', '2028-06-30', '離開再點進去打');
  await box('結束日').click();
  await k.press('End');
  await k.press('Backspace');
  await k.type('1');
  await is('結束日', '2028-06-31', '再點一次，只改最後一個字');
  await box('開始日').click();
  await k.type('20270210');
  await k.press('Tab');
  await k.press('Tab');
  await k.type('20280209');
  await k.press('Tab');
  await is('開始日', '2027-02-10', '用 Tab 走');
  await is('結束日', '2028-02-09', '用 Tab 走');
  await box('房客姓名').click();
  await k.type('周小姐');
  await box('房客 Email').click();
  await k.type('tenant@example.com');
  await box('每月租金（元）').click();
  await k.type('18000');
  await box('押金（元）').click();
  await k.type('36000');
  await w.press('存好，下一步');
  await w.press('簽名並寄出');
  await w.press('簽名並寄出');
  await w.press(SIGN);
  await w.press('記下收到押金');
  await box('哪一天收到').click();
  await k.type('2027-02-02');
  await is('哪一天收到', '2027-02-02', '收押金的日期');
  await w.press('記下來');
  await w.see('等到 2027-02-10 交屋');
  await w.close();
}

const TOP = (w) => w.page.locator('[data-slot="page-actions"] button').evaluateAll((all) => all.map((b) => [b.innerText, b.dataset.variant, b.disabled, b.getBoundingClientRect().x, b.getBoundingClientRect().y].join()).join('｜'));
const text = async (at) => (await at.innerText()).replace(/\s+/g, ' ');

/** 另一家模型走查提出的事，逐項看。日期在 retype，件數在 counts。 */
async function items(width) {
  const w = await open(width, `逐項-${width}`);
  const four = await text(w.page.getByRole('listitem').filter({ hasText: '4 樓' }));
  w.expect(`A 的 4 樓沒有押金或看租約：${four}`, four.includes('押金 40,000 元') && four.includes('看租約'));
  await w.link('看租約：4 樓');
  await w.see('王先生住在 4 樓');
  await w.crumb('四層透天');

  await w.layout('B');
  for (const u of ['1 樓', '2 樓', '3 樓']) w.expect(`B 一打開看不到出租 ${u}`, await w.page.getByRole('button', { name: `出租 ${u}`, exact: true }).isVisible().catch(() => false));
  for (const u of ['整棟', '4 樓', '3 樓', '2 樓', '1 樓']) w.expect(`B 的${u}看不出能按`, await w.floor(u).locator('span', { hasText: new RegExp(`^${u}$`) }).last().evaluate((el) => getComputedStyle(el).textDecorationLine === 'underline').catch(() => false));
  await w.floor('4 樓').click();
  await w.tab('現金帳');
  await w.see('4 樓租金');
  const area = await w.page.getByRole('group', { name: '選一個單位' }).boundingBox();
  const seen = () => w.page.locator('table').first().locator('tbody tr').evaluateAll((all) => all.filter((r) => r.getBoundingClientRect().bottom <= innerHeight - 40).length);
  const rows = await seen();
  console.log(`${width}：樓層區高 ${area.height}，現金帳看得到 ${rows} 列`);
  w.expect(`B 的現金帳只看得到 ${rows} 列`, rows >= 7);
  await w.floor('3 樓').click();
  w.expect('B 換到有帳的 3 樓，沒有停在現金帳', (await w.page.getByRole('tab', { selected: true }).innerText()) === '現金帳');
  await w.floor('1 樓').click();
  await w.page.waitForTimeout(100);
  w.expect('B 換到沒有帳的 1 樓，沒有回到現況', (await w.page.getByRole('tab', { selected: true }).innerText()) === '現況');

  await w.layout('C');
  for (const [u, want] of [['1 樓', ['不再自己住', '出租 1 樓']], ['2 樓', ['空了 16 天', '第 2 件']], ['3 樓', ['空了 62 天', '第 1 件']], ['4 樓', ['剩 27 天', '第 3 件']]]) {
    const row = await text(w.row(u));
    w.expect(`C 的${u}缺資料：${row}`, want.every((t) => row.includes(t)));
  }
  // 右上角：從頭到尾、每一個頁籤都一樣
  const top = await TOP(w);
  const same = async (when) => w.expect(`C 右上角的按鈕變了（${when}）：${await TOP(w)}`, (await TOP(w)) === top);
  for (const t of ['正在辦的事', '現金帳', '文件', '單位']) {
    await w.tab(t);
    await same(t);
  }
  await w.press('出租');
  for (const u of ['2 樓', '3 樓']) await w.page.getByRole('checkbox', { name: u, exact: true }).check();
  await w.press('開始找房客（2 樓、3 樓）');
  await w.crumb('四層透天');
  await w.see('找房客中');
  await same('兩層開始辦');
  const pair = async (words) => {
    for (const [u, other] of [['2 樓', '3 樓'], ['3 樓', '2 樓']]) {
      await w.layout('C');
      w.expect(`C 的${u}看不出和${other}一起`, (await text(w.row(u))).includes(`和 ${other}${words}`));
      await w.layout('B');
      w.expect(`B 的${u}看不出和${other}一起`, (await text(w.floor(u))).includes(`和 ${other}${words}`));
      await w.layout('C');
    }
  };
  await pair('一起出租');
  // 沒有空的可選時，按鈕還在，按了說原因
  await w.press('改成自己住');
  await w.see('現在沒有空著、可以改成自己住的。');
  await w.check('改成自己住，沒有能選的');
  await w.press('取消');
  await w.press('出租 1 樓');
  await w.press('開始找房客');
  await w.crumb('四層透天');
  await w.press('4 樓續約或換房客');
  await w.press('開始找房客');
  await w.crumb('四層透天');
  await w.see('找新房客中');
  await same('每一層都在辦');
  await w.press('出租');
  await w.see('每一層都已經在辦出租了。');
  await w.press('取消');
  await w.page.getByRole('link', { name: '繼續辦：2 樓、3 樓出租' }).first().click();
  await rest(w);
  for (const name of [SIGN, '記下收到押金', '記下來', '快轉到 2027-02-10', '記下入住', '記下入住']) await w.press(name);
  await w.see('2 樓、3 樓已經租給周小姐');
  await same('兩層入住');
  await pair('同一份租約');
  w.expect('C 的押金沒寫合計', (await text(w.row('2 樓'))).includes('2 層合計'));
  await w.close();
}

const STAGES = ['none', 'finding', 'draft', 'signing', 'deposit', 'waiting', 'handover', 'done'];
const MINE = ['finding', 'draft', 'deposit', 'handover'];
let combos = 0;
/** 把一件出租往前推一步。從資產頁開始，做完回到資產頁。 */
async function advance(w, c) {
  const to = STAGES[STAGES.indexOf(c.stage) + 1];
  await w.layout('A');
  if (to === 'finding') {
    await w.press(c.units[0] === '4 樓' ? '4 樓續約或換房客' : `出租 ${c.units[0]}`);
    for (const u of c.units.slice(1)) await w.page.getByRole('checkbox', { name: u, exact: true }).check();
    await w.page.getByRole('button', { name: /^開始找房客/ }).click();
  } else {
    await w.page.getByRole('link', { name: new RegExp(`^(繼續辦|看進度)：${c.units.join('、')}出租$`) }).first().click();
    if (to === 'draft') {
      await w.link('填寫租約');
      await w.fill({ ...TERMS, 開始日: c.from });
      await w.press('存好，下一步');
    }
    if (to === 'deposit') await w.press(SIGN);
    if (to === 'handover') await w.page.getByRole('button', { name: new RegExp(`^快轉到 ${c.from}`) }).click();
    const press = { signing: ['簽名並寄出', '簽名並寄出'], waiting: ['記下收到押金', '記下來'], done: ['記下入住', '記下入住'] }[to] ?? [];
    for (const name of press) await w.press(name);
  }
  c.stage = to;
  if (to !== 'done') await w.crumb('四層透天');
  await w.page.getByRole('heading', { level: 1, name: '四層透天' }).waitFor();
}
/** 三種排法寫的件數，和照規則自己數的一樣。 */
async function counts(w, cases) {
  combos++;
  const at = cases.map((c) => `${c.units.join('、')} ${c.stage}`).join(' + ');
  const stage = (u) => cases.find((c) => c.units.includes(u) && c.stage !== 'none')?.stage;
  const active = cases.filter((c) => !['none', 'done'].includes(c.stage));
  const going = active.flatMap((c) => c.units).length;
  const empty = ['2 樓', '3 樓'].filter((u) => !stage(u)).length;
  const soon = stage('4 樓') ? 0 : 1;
  const todo = active.filter((c) => MINE.includes(c.stage)).length + empty + soon;
  const eq = (what, got, want) => w.expect(`${at}：${what}是「${got}」，應該是「${want}」`, String(got) === String(want));

  await w.layout('A');
  const a = await w.page.locator('[data-scroll-region]').innerText();
  eq('A 要處理的事', a.match(/要處理的事\s+(\d+) 件/)?.[1] ?? 0, todo);
  eq('A 列出的事', await w.page.locator('[data-scroll-region] [role="listitem"]').count(), todo);
  eq('A 正在辦的事', a.match(/(\d+) 件，也看得到/)?.[1] ?? 0, active.length);

  await w.layout('B');
  const whole = await text(w.floor('整棟'));
  const n = (words) => whole.match(new RegExp(`(\\d+) 層${words}`))?.[1] ?? 0;
  eq('B 正在辦出租', n('正在辦出租'), going);
  eq('B 沒有人用', n('沒有人用'), empty);
  eq('B 快到期', n('租約快到期'), soon);
  const floors = await Promise.all(['1 樓', '2 樓', '3 樓', '4 樓'].map((u) => text(w.floor(u))));
  const busy = /找房客中|找新房客中|租約還沒送出|等對方簽名|等新房客簽名|已簽約/;
  eq('B 樓層上正在辦的', floors.filter((t) => busy.test(t)).length, going);
  eq('B 樓層上沒有人用的', floors.filter((t) => !busy.test(t) && t.includes('沒有人用')).length, empty);

  await w.layout('C');
  const table = await w.page.locator('tbody tr').allInnerTexts();
  eq('C 正在辦的', table.filter((t) => busy.test(t)).length, going);
  eq('C 先辦哪件', [...new Set(table.flatMap((t) => t.match(/第 (\d+) 件/)?.[1] ?? []))].sort().join(), Array.from({ length: todo }, (_, i) => i + 1).join());
  await w.tab('正在辦的事');
  await w.see('以前的租約與委託');
  eq('頁籤裡正在辦的事', await w.page.getByRole('tabpanel').locator('section').first().locator('tbody tr').count(), active.length);
  await w.tab('單位');
}
/** 其他幾件停在固定的階段，這一件從頭走到尾，每一步都數。 */
async function matrix(fixed, moving) {
  const w = await open(1280, '件數');
  const cases = [...fixed.map(({ stop, ...c }) => ({ ...c, stage: 'none', stop })), { ...moving, stage: 'none' }];
  for (const c of cases.slice(0, -1)) while (c.stage !== c.stop) await advance(w, c);
  const last = cases.at(-1);
  await counts(w, cases);
  while (last.stage !== 'done') {
    await advance(w, last);
    await counts(w, cases);
  }
  await w.close();
}
// 3 樓停在 8 種階段，2 樓各走 8 種，共 64 種。3 樓要先能交屋時，開始日排在 2 樓前面，否則排在後面
const pairs = STAGES.map((stop) => () => matrix([{ units: ['3 樓'], from: ['handover', 'done'].includes(stop) ? '2027-02-08' : '2027-02-27', stop }], { units: ['2 樓'], from: '2027-02-26' }));
// 一份租約包含 2、3 樓，4 樓也同時在換房客
const joint = ['none', 'finding', 'signing', 'waiting'].map((stop) => () => matrix([{ units: ['4 樓'], from: '2027-03-01', stop }], { units: ['2 樓', '3 樓'], from: '2027-02-26' }));

const checks = [1280, 1440].flatMap((width) => [() => retype(width), () => items(width)]);
const all = [
  ...[1280, 1440].flatMap((width) => [...'ABC'].map((key) => () => whole(key, width))),
  () => size('one', '一個單位'),
  () => size('twelve', '十二個單位'),
  two,
  together,
  next,
  self,
  wander,
  ...[...'ABC'].map((key) => () => keyboard(key)),
  ...checks,
  ...pairs,
  ...joint,
];
const jobs = ONLY === '逐項' ? checks : ONLY === '組合' ? [...pairs, ...joint] : all;
// 一次跑 4 個，不把機器塞滿
const worker = async () => {
  for (let job = jobs.shift(); job; job = jobs.shift()) await job().catch((e) => problems.push(String(e.stack).slice(0, 700)));
};
await Promise.all([worker(), worker(), worker(), worker()]);
await browser.close();
if (findings.size) console.log(`無障礙檢查（axe）：\n${[...findings].join('\n')}`);
if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log(`全部走到底，檢查了 ${checked} 個畫面、${combos} 種階段組合。沒有錯誤、連網與橫向捲軸，每個畫面至多一顆主要按鈕`);
