// 用瀏覽器從頭按到尾，每一步截圖。用法（在專案根目錄）：node prototype/asset-screens/原始碼/walk.mjs（瀏覽器不在預設位置時，用環境變數 CHROMIUM 指定）
// 只用畫面上看得到的字找按鈕，和屋主按的一樣。有錯誤、連網、橫向捲動、多於一顆主要按鈕就失敗。
import { mkdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const { chromium } = createRequire(import.meta.url)('playwright');
const here = dirname(fileURLToPath(import.meta.url));
const FILE = pathToFileURL(resolve(here, '../2樓找房客到入住.html')).href;
const SHOTS = resolve(here, '../截圖');
rmSync(SHOTS, { recursive: true, force: true });
mkdirSync(SHOTS, { recursive: true });

const problems = [];
// 瀏覽器介面語言設成中文，日期欄位才會是台灣的「年/月/日」
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM, args: ['--lang=zh-TW'], env: { ...process.env, LANGUAGE: 'zh_TW' } });

async function open(width, prefix) {
  const context = await browser.newContext({ viewport: { width, height: 900 }, deviceScaleFactor: 2, locale: 'zh-TW', timezoneId: 'Asia/Taipei' });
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
      await page.getByLabel(label).fill(value);
      await page.getByLabel(label).blur();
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
  return { page, shot, press, link, fill, see, close: () => context.close() };
}

const TERMS = { 房客姓名: '周小姐', 開始日: '2027-02-10', '每月租金（元）': '18000', '押金（元）': '36000' };

async function whole(width) {
  const w = await open(width, `${width}`);
  await w.see('2 樓沒有人用');
  await w.shot('資產頁-2樓沒有人用');
  await w.press('安排 2 樓');
  await w.page.getByRole('radio', { name: /出租/ }).check();
  await w.shot('安排2樓-選出租');
  await w.press('開始找房客');
  await w.see('找到房客了嗎？');
  await w.shot('找房客');
  await w.link('填寫租約');
  await w.shot('填寫租約-空白');
  await w.fill(TERMS);
  await w.shot('填寫租約-填好');
  await w.press('存好，下一步');
  await w.see('租約寫好了，請你簽名');
  await w.shot('租約寫好');
  await w.press('簽名並寄出');
  await w.shot('簽名前確認');
  await w.press('簽名並寄出');
  await w.see('你簽好了，等周小姐簽名');
  await w.shot('等周小姐簽名');
  await w.press('快轉到周小姐簽好名');
  await w.shot('雙方簽好-等收押金');
  await w.press('記下收到押金');
  await w.shot('記下收到押金');
  await w.press('記下來');
  await w.see('等到 2027-02-10 交屋');
  await w.shot('等起租日');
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
    await w.page.getByRole('tab', { name: tab }).click();
    await w.see(seen);
    await w.shot(`完成-${tab}`);
  }
  await w.page.getByRole('link', { name: '不動產' }).first().click();
  await w.see('都有人用');
  await w.shot('不動產列表');
  await w.close();
}

// 漏填、日期不合、退回上一步
async function mistakes() {
  const w = await open(1280, '試錯');
  await w.press('安排 2 樓');
  await w.press('開始找房客');
  await w.shot('漏填-沒選要做什麼');
  await w.page.getByRole('radio', { name: /出租/ }).check();
  await w.press('開始找房客');
  await w.link('填寫租約');
  await w.press('存好，下一步');
  await w.see('還沒填房客姓名。');
  await w.shot('漏填-租約空白就按下一步');
  await w.fill({ 房客姓名: '周小姐', 開始日: '2027-01-15', 結束日: '2027-01-01', '每月租金（元）': '18000', '押金（元）': '60000' });
  await w.see('2 樓從 2027-02-01 起才空出來');
  await w.see('結束日比開始日早');
  await w.see('押金最多兩個月租金');
  await w.shot('日期不合-開始太早與結束比開始早');
  await w.fill({ 開始日: '2027-02-10', 結束日: '2028-02-09', '押金（元）': '36000' });
  await w.shot('改好後錯誤消失');
  await w.press('存好，下一步');
  await w.press('退回上一步');
  if ((await w.page.getByLabel('房客姓名').inputValue()) !== '周小姐') problems.push('退回後要重填');
  await w.shot('退回-改租約內容還在');
  await w.press('存好，下一步');
  await w.press('簽名並寄出');
  await w.press('簽名並寄出');
  await w.press('退回上一步');
  await w.shot('退回-收回寄出的租約前確認');
  await w.press('收回租約');
  await w.see('租約寫好了，請你簽名');
  await w.shot('退回-收回後');
  await w.press('簽名並寄出');
  await w.press('簽名並寄出');
  await w.press('快轉到周小姐簽好名');
  await w.press('記下收到押金');
  await w.fill({ 哪一天收到: '2027-03-01' });
  await w.press('記下來');
  await w.see('還沒到這一天');
  await w.shot('日期不合-押金日期在未來');
  await w.fill({ 哪一天收到: '2027-02-03' });
  await w.press('記下來');
  await w.press('退回上一步');
  await w.see('向周小姐收押金');
  await w.shot('退回-取消押金紀錄');
  await w.press('重來');
  await w.see('2 樓沒有人用');
  await w.press('取消重來');
  await w.see('等你收押金');
  await w.close();
}

// 中途離開再回來、側邊選單不能按的項目、瀏覽器上一頁、入住記錯
async function wander() {
  const w = await open(1280, '離開再回來');
  await w.page.getByText('案件', { exact: true }).click({ force: true });
  await w.see('2 樓沒有人用');
  if (await w.page.getByRole('link', { name: '案件', exact: true }).count()) problems.push('側邊選單的案件還是連結');
  await w.press('安排 2 樓');
  await w.page.getByRole('radio', { name: /出租/ }).check();
  await w.press('開始找房客');
  await w.link('填寫租約');
  await w.fill({ 房客姓名: '周小姐' });
  await w.link('先離開');
  await w.page.getByRole('link', { name: '四層透天', exact: true }).click();
  await w.see('2 樓正在辦出租');
  await w.shot('離開後的資產頁');
  await w.link('繼續辦 2 樓出租');
  await w.link('填寫租約');
  if ((await w.page.getByLabel('房客姓名').inputValue()) !== '周小姐') problems.push('先離開後，填過的內容不見');
  await w.fill(TERMS);
  await w.press('存好，下一步');
  await w.see('租約寫好了，請你簽名');
  await w.page.goBack();
  await w.page.waitForTimeout(300);
  if (!(await w.page.locator('h1').first().isVisible())) problems.push('按瀏覽器上一頁後畫面空白');
  await w.page.goto(`${FILE}#/properties/house/2f`);
  await w.press('簽名並寄出');
  await w.press('簽名並寄出');
  await w.press('快轉到周小姐簽好名');
  await w.press('倒回簽好之前');
  await w.see('你簽好了，等周小姐簽名');
  await w.press('快轉到周小姐簽好名');
  await w.press('記下收到押金');
  await w.press('記下來');
  await w.press('快轉到 2027-02-10');
  await w.press('記下入住');
  await w.press('記下入住');
  await w.see('2 樓已經租給周小姐');
  await w.page.getByRole('link', { name: '2 樓', exact: true }).click();
  await w.see('周小姐已經入住 2 樓');
  await w.shot('入住後的2樓出租');
  await w.press('退回上一步');
  await w.see('可以把 2 樓交給周小姐了');
  await w.close();
}

const started = await Promise.allSettled([whole(1280), whole(1440), mistakes(), wander()]);
for (const r of started) if (r.status === 'rejected') problems.push(String(r.reason.message));
await browser.close();
if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log('1280 與 1440 都走到底；漏填、日期不合、退回、離開再回來都試過。沒有錯誤、連網與橫向捲軸，每個畫面至多一顆主要按鈕');
