// 用瀏覽器照屋主的順序按，每一步截圖。用法（在專案根目錄）：node prototype/asset-page-layouts/原始碼/walk.mjs（瀏覽器不在預設位置時，用環境變數 CHROMIUM 指定），約半分鐘
// 有錯誤、連網、橫向捲動、多於一顆主要按鈕就失敗。
import { mkdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const sharp = require('sharp');
const { AxeBuilder } = require('@axe-core/playwright');
const here = dirname(fileURLToPath(import.meta.url));
const FILE = pathToFileURL(resolve(here, '../資產頁三種排法.html')).href;
const SHOTS = resolve(here, '../截圖');
rmSync(SHOTS, { recursive: true, force: true });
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
    crumb: (name) => page.getByRole('navigation', { name: '目前位置' }).getByRole('link', { name }).click(),
    tab: (name) => page.getByRole('tab', { name, exact: true }).click(),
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
    await w.page.getByRole('group', { name: '選一個單位' }).getByRole('button', { name: new RegExp(`^${u}`) }).click();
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
      await w.page.getByRole('group', { name: '選一個單位' }).getByRole('button', { name: new RegExp(`^${u}`) }).click();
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
  await w.link('看 3 樓租約');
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
    if (key === 'B') await w.page.getByRole('button', { name: /^4 樓/ }).click();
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

const jobs = [
  ...[1280, 1440].flatMap((width) => [...'ABC'].map((key) => () => whole(key, width))),
  () => size('one', '一個單位'),
  () => size('twelve', '十二個單位'),
  two,
  together,
  next,
  self,
  wander,
  ...[...'ABC'].map((key) => () => keyboard(key)),
];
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
console.log(`全部走到底，檢查了 ${checked} 個畫面。沒有錯誤、連網與橫向捲軸，每個畫面至多一顆主要按鈕`);
