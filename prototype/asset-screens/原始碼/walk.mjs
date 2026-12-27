// 用瀏覽器從頭按到尾，每一步截圖。用法（在專案根目錄）：node prototype/asset-screens/原始碼/walk.mjs（瀏覽器不在預設位置時，用環境變數 CHROMIUM 指定），約半分鐘
// 只用畫面上看得到的字找按鈕，和屋主按的一樣。有錯誤、連網、橫向捲動、多於一顆主要按鈕就失敗。
import { mkdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const { AxeBuilder } = require('@axe-core/playwright');
const here = dirname(fileURLToPath(import.meta.url));
const FILE = pathToFileURL(resolve(here, '../2樓找房客到入住.html')).href;
const SHOTS = resolve(here, '../截圖');
rmSync(SHOTS, { recursive: true, force: true });
mkdirSync(SHOTS, { recursive: true });

const problems = [];
const findings = new Set();
const launch = (lang) => chromium.launch({ executablePath: process.env.CHROMIUM, args: [`--lang=${lang}`], env: { ...process.env, LANGUAGE: lang.replace('-', '_') } });
const browser = await launch('zh-TW');
const english = await launch('en-US');

async function open(width, prefix, from = browser, locale = 'zh-TW') {
  const context = await from.newContext({ viewport: { width, height: 900 }, deviceScaleFactor: 2, locale, timezoneId: 'Asia/Taipei' });
  const page = await context.newPage();
  page.on('console', (m) => ['error', 'warning'].includes(m.type()) && problems.push(`${prefix} 主控台：${m.text()}`));
  page.on('pageerror', (e) => problems.push(`${prefix} 錯誤：${e.message}`));
  page.on('request', (r) => !/^(file|data|blob):/.test(r.url()) && problems.push(`${prefix} 連網：${r.url()}`));
  await page.goto(FILE);
  let n = 0;
  const shot = async (name) => {
    await page.waitForTimeout(350);
    const m = await page.evaluate(() => {
      const seen = (el) => el.getClientRects().length > 0 && !el.closest('[aria-hidden="true"]');
      const wide = [document.documentElement, ...document.querySelectorAll('[data-scroll-region], [data-slot="table-container"]')].filter(
        (el) => el.scrollWidth > el.clientWidth + 1,
      );
      return {
        wide: wide.length,
        primary: [...document.querySelectorAll('[data-slot="button"][data-variant="default"], [data-slot="alert-dialog-action"][data-variant="default"]')].filter(seen).length,
      };
    });
    if (m.wide) problems.push(`${prefix} ${name}：有橫向捲軸`);
    if (m.primary > 1) problems.push(`${prefix} ${name}：有 ${m.primary} 顆主要按鈕`);
    await page.screenshot({ path: `${SHOTS}/${prefix}-${String(++n).padStart(2, '0')}-${name}.png` });
  };
  const press = (name) => page.getByRole('button', { name, exact: true }).click();
  const link = (name) => page.getByRole('link', { name, exact: true }).click();
  const fill = async (values) => {
    for (const [label, value] of Object.entries(values)) {
      await page.getByLabel(label, { exact: true }).fill(value);
      await page.getByLabel(label, { exact: true }).blur();
    }
  };
  const see = async (text) => {
    const seen = await page
      .getByText(text)
      .first()
      .waitFor({ state: 'visible', timeout: 3000 })
      .then(
        () => true,
        () => false,
      );
    if (!seen) problems.push(`${prefix}：看不到「${text}」`);
  };
  const expect = (what, ok) => ok || problems.push(`${prefix}：${what}`);
  /** 表格某一列的文字，一格一個。 */
  const row = (name) =>
    page
      .getByRole('row')
      .filter({ has: page.getByText(name, { exact: true }) })
      .first()
      .getByRole('cell')
      .allTextContents();
  const tab = (name) => page.getByRole('tab', { name }).click();
  const crumbs = async (names) => {
    await page.locator('[data-slot="breadcrumb-page"]', { hasText: names.at(-1) }).waitFor();
    const seen = await page.getByRole('navigation', { name: '目前位置' }).getByRole('listitem').allTextContents();
    expect(`麵包屑是 ${seen}`, seen.filter(Boolean).join() === names.join());
  };
  const axe = async (name) => {
    const { violations } = await new AxeBuilder({ page }).analyze();
    for (const v of violations) findings.add(`${name}：${v.id}（${v.impact}）${v.nodes[0].target}`);
  };
  return { page, expect, row, tab, crumbs, axe, shot, press, link, fill, see, close: () => context.close() };
}

const MAIL = 'tenant@example.com';
const TERMS = { 房客姓名: '周小姐', '房客 Email': MAIL, 開始日: '2027-02-10', '每月租金（元）': '18000', '押金（元）': '36000' };
const DEMO_SIGN = '快轉到對方簽好名';

/** 從頭走到指定的地方，不截圖。 */
async function upTo(w, stop, terms = TERMS) {
  const steps = {
    form: async () => {
      await w.press('安排 2 樓');
      await w.press('開始找房客');
      await w.link('填寫租約');
    },
    draft: async () => {
      await w.fill(terms);
      await w.press('存好，下一步');
    },
    signing: async () => {
      await w.press('簽名並寄出');
      await w.press('簽名並寄出');
    },
    signed: () => w.press(DEMO_SIGN),
    paid: async () => {
      await w.press('記下收到押金');
      await w.press('記下來');
    },
  };
  for (const [name, go] of Object.entries(steps)) {
    await go();
    if (name === stop) return;
  }
}

async function whole(width) {
  const w = await open(width, `${width}`);
  const axe = width === 1280 ? w.axe : async () => {};
  await w.see('2 樓沒有人用');
  await w.crumbs(['不動產', '四層透天']);
  w.expect('單位表有「—」', !(await w.page.getByRole('table').innerText()).includes('—'));
  w.expect('單位表的 2 樓能按', (await w.page.getByRole('table').getByRole('link').count()) === 0);
  await w.shot('資產頁-2樓沒有人用');
  await axe('資產頁');
  await w.press('安排 2 樓');
  w.expect('出租沒有先選好', await w.page.getByRole('radio', { name: /出租/ }).isChecked());
  await w.shot('安排2樓-已選出租');
  await axe('安排');
  await w.press('開始找房客');
  await w.see('找到房客了嗎？');
  await w.crumbs(['不動產', '四層透天', '2 樓出租']);
  await w.shot('找房客');
  await w.link('填寫租約');
  await w.crumbs(['不動產', '四層透天', '填寫租約']);
  w.expect('Email 不是空的', (await w.page.getByLabel('房客 Email').inputValue()) === '');
  await w.shot('填寫租約-空白');
  await axe('填寫租約');
  await w.fill(TERMS);
  await w.shot('填寫租約-填好');
  await w.press('存好，下一步');
  await w.see('租約寫好了，請你簽名');
  await w.shot('租約寫好');
  await w.press('簽名並寄出');
  await w.see(`寄到：${MAIL}`);
  await w.shot('簽名前確認');
  await w.press('簽名並寄出');
  await w.see('你簽好了，等周小姐簽名');
  w.expect('快轉不只一顆', (await w.page.getByRole('button', { name: /^快轉/ }).count()) === 1);
  await w.shot('等周小姐簽名');
  await axe('等簽名');
  await w.press(DEMO_SIGN);
  await w.shot('雙方簽好-等收押金');
  await w.press('記下收到押金');
  await w.shot('記下收到押金');
  await axe('收押金');
  await w.press('記下來');
  await w.see('等到 2027-02-10 交屋');
  await w.shot('等開始日');
  await w.page.getByRole('navigation', { name: '目前位置' }).getByRole('link', { name: '四層透天' }).click();
  await w.see('2 樓正在辦出租');
  const unit = await w.row('2 樓');
  w.expect(`收了押金，單位表 2 樓是 ${unit}`, unit[4] === '36,000 元' && unit[5] === '你');
  await w.shot('收了押金還沒入住-單位');
  await w.tab('現金帳');
  const paid = await w.row('2 樓');
  w.expect(`收了押金，現金帳 2 樓是 ${paid}`, paid[3] === '36,000 元' && paid[4] === '你');
  w.expect('金額沒有靠右', (await w.page.getByRole('cell', { name: '36,000 元' }).evaluate((el) => getComputedStyle(el).textAlign)) === 'right');
  await w.shot('收了押金還沒入住-現金帳');
  await w.link('繼續辦 2 樓出租');
  await w.press('快轉到 2027-02-10');
  await w.shot('可以交屋');
  await w.press('記下入住');
  await w.shot('入住前確認');
  await w.press('記下入住');
  await w.see('2 樓已經租給周小姐');
  await w.see('2028-02-09');
  await w.see('36,000 元，你保管');
  await w.shot('完成-資產頁');
  for (const [tab, seen] of [
    ['正在辦的事', '2 樓出租'],
    ['現金帳', '120,000 元'],
    ['文件', '2 樓租約'],
  ]) {
    await w.tab(tab);
    await w.see(seen);
    await w.shot(`完成-${tab}`);
    await axe(tab);
  }
  const line = w.page.getByRole('row').nth(1);
  const plain = await line.evaluate((el) => getComputedStyle(el).backgroundColor);
  await line.hover();
  await w.page.waitForTimeout(300);
  w.expect('文件的列滑過會變色', (await line.evaluate((el) => getComputedStyle(el).backgroundColor)) === plain);
  await w.page.getByRole('button', { name: '收合或展開側欄' }).first().click();
  await w.shot('選單收合');
  w.expect('選單有項目沒圖示', await w.page.evaluate(() => [...document.querySelectorAll('[data-slot="sidebar-content"] [data-slot="sidebar-menu-button"]')].every((el) => el.querySelector('svg'))));
  await w.page.getByRole('navigation', { name: '目前位置' }).getByRole('link', { name: '不動產' }).click();
  await w.see('都有人用');
  await w.shot('不動產列表');
  await w.close();
}

// 漏填、日期不合、退回上一步、重來
async function mistakes() {
  const w = await open(1280, '試錯');
  const value = (label) => w.page.getByLabel(label, { exact: true }).inputValue();
  await upTo(w, 'form');
  await w.press('存好，下一步');
  await w.see('還沒填房客姓名。');
  await w.see('還沒填房客 Email。');
  await w.shot('漏填-租約空白就按下一步');
  await w.fill({ 房客姓名: '周小姐', '房客 Email': 'tenant@', 開始日: '2027/1/15', 結束日: '2027-01-01', '每月租金（元）': '18000', '押金（元）': '60000' });
  await w.see('Email 格式不對');
  await w.see('2 樓從 2027-02-01 起才空出來');
  await w.see('結束日比開始日早');
  await w.see('押金最多兩個月租金');
  w.expect('斜線日期沒有整理成年-月-日', (await value('開始日')) === '2027-01-15');
  await w.shot('格式與日期不合');
  for (const bad of ['02/10/2027', '2027-02-30', '明天']) {
    await w.fill({ 開始日: bad });
    await w.see('日期看不懂，或沒有這一天');
  }
  for (const rent of ['0', '一萬八']) {
    await w.fill({ '每月租金（元）': rent });
    await w.see('請填大於 0 的數字');
    await w.press('存好，下一步');
    await w.see('填寫租約');
    w.expect(`租金填「${rent}」也能存`, await w.page.getByLabel('房客姓名').isVisible());
  }
  await w.shot('租金填文字');
  await w.fill({ ...TERMS, 結束日: '2028-02-09' });
  await w.shot('改好後錯誤消失');
  await w.press('存好，下一步');
  await w.press('修改租約');
  w.expect('修改租約時內容不見', (await value('房客姓名')) === '周小姐' && (await value('房客 Email')) === MAIL && (await value('結束日')) === '2028-02-09');
  await w.shot('修改租約-內容還在');
  await upTo2(w);
  await w.press('退回上一步');
  await w.shot('退回-收回寄出的租約前確認');
  await w.press('收回租約');
  await w.see('租約寫好了，請你簽名');
  await w.press('簽名並寄出');
  await w.press('簽名並寄出');
  await w.press(DEMO_SIGN);
  await w.press('記下收到押金');
  await w.fill({ 哪一天收到: '2027-03-01' });
  await w.press('記下來');
  await w.see('還沒到這一天');
  await w.shot('押金日期在未來');
  await w.fill({ 哪一天收到: '2027-02-02' });
  await w.see('這天比簽約日 2027-02-03 早');
  const calm = w.page.waitForFunction(() => {
    const input = document.getElementById('received');
    return !input.matches('[aria-invalid]') && getComputedStyle(input).color === getComputedStyle(input.closest('form')).color;
  }, null, { timeout: 3000 });
  await calm.catch(() => problems.push('押金日期改好後欄位還是紅的'));
  await w.shot('押金日期早於簽約日-提醒');
  await w.press('記下來');
  await w.see('等到 2027-02-10 交屋');
  await w.press('退回上一步');
  await w.see('2027-02-02 收到的 36,000 元會從現金帳和單位表拿掉');
  await w.shot('退回-取消押金前確認');
  await w.press('先不要');
  await w.see('等到 2027-02-10 交屋');
  await w.press('退回上一步');
  await w.press('取消押金紀錄');
  await w.see('向周小姐收押金');
  await w.press('重來');
  await w.see('2 樓沒有人用');
  await w.press('取消重來');
  await w.see('等你收押金');
  await w.press('重來');
  await w.press('安排 2 樓');
  await w.press('開始找房客');
  await w.link('填寫租約');
  for (const label of [...Object.keys(TERMS), '結束日']) w.expect(`重來後「${label}」還有字`, (await value(label)) === '');
  await w.shot('重來後-租約是空的');
  // 填到一半退回起點，也能重來
  await w.fill({ 房客姓名: '周小姐' });
  await w.link('先離開');
  await w.press('退回上一步');
  await w.press('重來');
  await upTo(w, 'form');
  w.expect('退回起點再重來，姓名還在', (await value('房客姓名')) === '');
  await w.close();
}
const upTo2 = async (w) => {
  await w.press('存好，下一步');
  await w.press('簽名並寄出');
  await w.press('簽名並寄出');
};

// 中途離開再回來、側邊選單不能按的項目、瀏覽器上一頁、入住記錯
async function wander() {
  const w = await open(1280, '離開再回來');
  await w.page.getByText('案件', { exact: true }).click({ force: true });
  await w.see('2 樓沒有人用');
  w.expect('側邊選單的案件還是連結', !(await w.page.getByRole('link', { name: '案件', exact: true }).count()));
  await upTo(w, 'form');
  await w.fill({ 房客姓名: '周小姐' });
  await w.link('先離開');
  await w.page.getByRole('link', { name: '四層透天', exact: true }).click();
  await w.see('2 樓正在辦出租');
  await w.shot('離開後的資產頁');
  await w.link('繼續辦 2 樓出租');
  await w.link('填寫租約');
  w.expect('先離開後，填過的內容不見', (await w.page.getByLabel('房客姓名').inputValue()) === '周小姐');
  await w.fill(TERMS);
  await w.press('存好，下一步');
  await w.see('租約寫好了，請你簽名');
  await w.page.goBack();
  await w.page.waitForTimeout(300);
  w.expect('按瀏覽器上一頁後畫面空白', await w.page.locator('h1').first().isVisible());
  await w.page.goto(`${FILE}#/properties/house/2f`);
  await w.press('簽名並寄出');
  await w.press('簽名並寄出');
  // 在資產頁時，快轉仍在最下面那一條
  await w.link('四層透天');
  await w.press(DEMO_SIGN);
  await w.press('倒回簽好之前');
  await w.link('繼續辦 2 樓出租');
  await w.see('你簽好了，等周小姐簽名');
  await w.press(DEMO_SIGN);
  await w.press('記下收到押金');
  await w.press('記下來');
  await w.press('快轉到 2027-02-10');
  await w.press('記下入住');
  await w.press('記下入住');
  await w.see('2 樓已經租給周小姐');
  await w.tab('正在辦的事');
  // 整列都能按：按在「期間」那一格
  await w.page.getByRole('row').filter({ hasText: '2 樓出租' }).getByRole('cell').last().click({ force: true });
  await w.see('周小姐已經入住 2 樓');
  await w.shot('入住後的2樓出租');
  await w.press('退回上一步');
  await w.see('2027-02-10 的入住紀錄和點交紀錄會拿掉');
  await w.shot('退回-取消入住前確認');
  await w.press('先不要');
  await w.see('周小姐已經入住 2 樓');
  await w.press('退回上一步');
  await w.press('取消入住紀錄');
  await w.see('可以把 2 樓交給周小姐了');
  await w.close();
}

// 押金填 0：不收押金，單位表寫「不收」，現金帳沒有這一筆
async function noDeposit() {
  const w = await open(1280, '押金0');
  await upTo(w, 'signed', { ...TERMS, '押金（元）': '0' });
  await w.see('等到 2027-02-10 交屋');
  w.expect('押金 0 還要求收押金', !(await w.page.getByText('收押金').count()) && !(await w.page.getByRole('button', { name: '記下收到押金' }).count()));
  await w.shot('簽好後直接等開始日');
  await w.press('快轉到 2027-02-10');
  await w.press('記下入住');
  await w.press('記下入住');
  await w.see('沒有收押金');
  const unit = await w.row('2 樓');
  w.expect(`押金 0，單位表 2 樓是 ${unit}`, unit[4] === '不收' && unit[5] === '');
  await w.shot('單位');
  await w.tab('現金帳');
  w.expect('押金 0，現金帳卻有 2 樓', !(await w.page.getByRole('cell', { name: '2 樓', exact: true }).count()));
  await w.shot('現金帳');
  await w.close();
}

// 房客姓名 30 個字：中文一次，沒有空格的英文一次。Email 也用長的
async function longName(kind, who) {
  const w = await open(1280, `姓名30字-${kind}`);
  await upTo(w, 'draft', { ...TERMS, 房客姓名: who, '房客 Email': `${'long'.repeat(12)}@example.com` });
  await w.shot('租約寫好');
  await w.press('簽名並寄出');
  await w.shot('簽名前確認');
  await w.press('簽名並寄出');
  await w.shot('等簽名');
  await w.press(DEMO_SIGN);
  await w.press('記下收到押金');
  await w.shot('記下收到押金');
  await w.press('記下來');
  await w.press('快轉到 2027-02-10');
  await w.press('記下入住');
  await w.press('記下入住');
  await w.shot('資產頁');
  await w.tab('正在辦的事');
  await w.shot('正在辦的事');
  await w.tab('現金帳');
  await w.shot('現金帳');
  await w.close();
}

// 瀏覽器語言不同，日期欄都要是年-月-日；月曆選的也一樣
async function language(name, from, locale) {
  const w = await open(1280, `語言-${name}`, from, locale);
  w.expect(`瀏覽器語言是 ${await w.page.evaluate(() => navigator.language)}`, (await w.page.evaluate(() => navigator.language)) === locale);
  await upTo(w, 'form');
  await w.shot('日期欄空白');
  await w.page.getByRole('button', { name: '打開月曆選開始日' }).click();
  await w.page.waitForTimeout(300);
  await w.page.keyboard.press('Escape');
  await w.page.locator('input[type="date"]').first().evaluate((el) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, '2027-02-10');
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const seen = [await w.page.getByLabel('開始日', { exact: true }).inputValue(), await w.page.getByLabel('結束日', { exact: true }).inputValue()];
  w.expect(`日期欄是 ${seen}`, seen.join() === '2027-02-10,2028-02-09');
  await w.shot('日期欄填好');
  await w.close();
}

// 只用鍵盤走完：Tab 找到要的東西，Enter 或打字
async function keyboard() {
  const w = await open(1280, '鍵盤');
  const k = w.page.keyboard;
  const to = async (name) => {
    for (let i = 0; i < 60; i++) {
      await w.page.waitForTimeout(20);
      const at = await w.page.evaluate(() => {
        const el = document.activeElement;
        const label = el.getAttribute('aria-label') ?? (el.id && document.querySelector(`label[for="${el.id}"]`)?.textContent) ?? '';
        const box = el.getBoundingClientRect();
        return { name: label || el.textContent.trim(), hidden: box.bottom > window.innerHeight || box.top < 0 };
      });
      if (at.name === name) {
        if (at.hidden) problems.push(`鍵盤：「${name}」在畫面外`);
        return;
      }
      await k.press('Tab');
    }
    throw new Error(`鍵盤：按 60 次 Tab 找不到「${name}」`);
  };
  const enter = async (name) => {
    await to(name);
    await k.press('Enter');
    await w.page.waitForTimeout(250);
  };
  await enter('安排 2 樓');
  await enter('開始找房客');
  await enter('填寫租約');
  for (const [label, text] of Object.entries(TERMS)) {
    await to(label);
    await k.type(text);
  }
  await w.shot('填好租約');
  await enter('存好，下一步');
  await enter('簽名並寄出');
  await enter('簽名並寄出');
  await w.see('你簽好了');
  await to(DEMO_SIGN);
  await w.shot('焦點在快轉');
  await enter(DEMO_SIGN);
  await enter('記下收到押金');
  await enter('記下來');
  await enter('快轉到 2027-02-10');
  await enter('記下入住');
  await enter('記下入住');
  await w.see('2 樓已經租給周小姐');
  await w.shot('走到最後');
  await w.close();
}

const jobs = [
  () => whole(1280),
  () => whole(1440),
  mistakes,
  wander,
  noDeposit,
  keyboard,
  () => longName('中文', '歐陽'.repeat(15)),
  () => longName('英文', 'Abcdefghij'.repeat(3)),
  () => language('中文', browser, 'zh-TW'),
  () => language('英文', english, 'en-US'),
];
// 一次跑 4 個，不把機器塞滿
const worker = async () => {
  for (let job = jobs.shift(); job; job = jobs.shift()) await job().catch((e) => problems.push(String(e.message)));
};
await Promise.all([worker(), worker(), worker(), worker()]);
await browser.close();
await english.close();
if (findings.size) console.log(`無障礙檢查（axe）：\n${[...findings].join('\n')}`);
if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log('全部情況都走到底。沒有錯誤、連網與橫向捲軸，每個畫面至多一顆主要按鈕');
