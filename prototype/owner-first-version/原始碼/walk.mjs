// 用瀏覽器照屋主的順序走。用法（在專案根目錄）：node prototype/owner-first-version/原始碼/walk.mjs
// 有錯誤、連網、橫向捲軸、多於一顆黑色主要按鈕、帳對不起來就失敗。只跑一段：ONLY=從頭、ONLY=起點、ONLY=退回（這時不動截圖）。
import { mkdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const sharp = require('sharp');
const { AxeBuilder } = require('@axe-core/playwright');
const here = dirname(fileURLToPath(import.meta.url));
const FILE = pathToFileURL(resolve(here, '../第一版屋主流程.html')).href;
const ONLY = process.env.ONLY;
const SHOTS = process.env.SHOTS ?? resolve(here, '../截圖');
const KEEP = !!ONLY && !process.env.SHOTS;
if (!ONLY) rmSync(SHOTS, { recursive: true, force: true });
if (!KEEP) mkdirSync(SHOTS, { recursive: true });

const problems = [];
const findings = new Set();
let checked = 0;
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });

async function open(width, prefix) {
  const context = await browser.newContext({ viewport: { width, height: 900 }, deviceScaleFactor: 2, locale: 'zh-TW', timezoneId: 'Asia/Taipei' });
  context.setDefaultTimeout(4000);
  const page = await context.newPage();
  const bad = (text) => problems.push(`${prefix}：${text}`);
  page.on('console', (m) => ['error', 'warning'].includes(m.type()) && bad(`主控台 ${m.text()}`));
  page.on('pageerror', (e) => bad(`錯誤 ${e.message}`));
  page.on('request', (r) => !/^(file|data|blob):/.test(r.url()) && bad(`連網 ${r.url()}`));
  await page.goto(FILE);
  let n = 0;
  const box = () => page.getByRole('dialog').or(page.getByRole('alertdialog'));
  const check = async (name) => {
    await page.waitForTimeout(120);
    checked++;
    const m = await page.evaluate(() => {
      const seen = (el) => el.getClientRects().length > 0 && !el.closest('[aria-hidden="true"]');
      const text = document.querySelector('#root').innerText + [...document.querySelectorAll('[role=dialog],[role=alertdialog]')].map((x) => x.innerText).join();
      return {
        wide: [document.documentElement, ...document.querySelectorAll('[data-scroll-region], [data-slot="table-container"], aside, [data-slot="dialog-content"]')].filter((el) => el.scrollWidth > el.clientWidth + 1).length,
        primary: [...document.querySelectorAll('[data-slot="button"][data-variant="default"], [data-slot="alert-dialog-action"][data-variant="default"]')].filter(seen).length,
        odd: text.match(/undefined|NaN|null|\[object|陳先生陳|你你|。。|，。|9999/)?.[0],
      };
    });
    if (m.wide) bad(`${name} 有橫向捲軸`);
    if (m.primary > 1) bad(`${name} 有 ${m.primary} 顆主要按鈕`);
    if (m.odd) bad(`${name} 出現「${m.odd}」`);
  };
  const money = (t) => Number((t ?? '').replace(/[^\d-]/g, '') || 0);
  const w = {
    page,
    bad,
    check,
    expect: (what, got, want = true) => JSON.stringify(got) === JSON.stringify(want) || bad(`${what}：是 ${JSON.stringify(got)}，應該是 ${JSON.stringify(want)}`),
    shot: async (name, axe) => {
      await check(name);
      if (axe) {
        const { violations } = await new AxeBuilder({ page }).analyze();
        // region：外框側欄的名稱不在 landmark 裡，正式系統共用的外框本來就這樣，不是這份原型的
        for (const v of violations.filter((x) => x.id !== 'region')) findings.add(`${name}：${v.id}（${v.impact}）${v.nodes[0].target}`);
      }
      if (KEEP) return;
      const more = await page.evaluate(() => { const el = document.querySelector('[data-scroll-region]'); return el.scrollHeight - el.clientHeight; });
      if (more > 0 && !(await box().count())) await page.setViewportSize({ width, height: 900 + more });
      await sharp(await page.screenshot()).webp({ quality: 80 }).toFile(`${SHOTS}/${prefix}-${String(++n).padStart(2, '0')}-${name}.webp`);
      await page.setViewportSize({ width, height: 900 });
    },
    /** 按頁面上的一顆按鈕或連結；對話框開著時只看對話框裡面。 */
    press: async (name) => {
      const scope = (await box().count()) ? box().last() : page.locator('body');
      await scope.getByRole('button', { name, exact: true }).or(scope.getByRole('link', { name, exact: true })).first().click();
      await check(name);
    },
    /** 打開「其他」選單再選一項。 */
    more: async (item, menu = '其他') => {
      await page.getByRole('button', { name: menu, exact: true }).click();
      await page.getByRole('menuitem', { name: item, exact: true }).click();
      await box().waitFor().catch(() => {});
      await check(item);
    },
    fill: async (values) => {
      for (const [label, value] of Object.entries(values)) {
        const el = page.getByLabel(label, { exact: true });
        await el.fill(value);
        await el.blur();
      }
    },
    pick: async (label, option) => {
      await page.getByLabel(label, { exact: true }).click();
      await page.getByRole('option', { name: option }).click();
    },
    choose: (name) => page.getByLabel(name, { exact: true }).first().check(),
    file: (label, name) => page.locator(`input[type=file][aria-label="${label}"]`).setInputFiles({ name, mimeType: 'application/pdf', buffer: Buffer.from('x') }),
    see: (text) => page.getByText(text).first().waitFor({ state: 'visible', timeout: 2500 }).catch(() => bad(`看不到「${text}」`)),
    unseen: async (text) => (await page.getByText(text).count()) && bad(`不該看到「${text}」`),
    crumb: async (name) => {
      await page.getByRole('navigation', { name: '目前位置' }).getByRole('link', { name }).click();
      await page.getByRole('heading', { level: 1, name, exact: true }).waitFor();
    },
    start: (name) => page.getByRole('group', { name: '從這裡開始' }).getByRole('button', { name, exact: true }).click(),
    day: async (name) => {
      await page.getByRole('button', { name: '快轉日期' }).click();
      await page.getByRole('menuitem', { name }).first().click();
      await check(`快轉 ${name}`);
    },
    home: async () => {
      await page.evaluate(() => (location.hash = '/properties/house'));
      await page.waitForTimeout(80);
    },
    /** 從畫面讀出來的四項：誰在用、合計、押金、文件數。 */
    facts: async () => {
      const at = await page.evaluate(() => location.hash);
      await w.home();
      const use = await page.locator('dt', { hasText: /^誰在用$/ }).locator('+ dd').innerText();
      const door = await page.locator('a[href$="/money"]').innerText();
      const docs = money(await page.locator('a[href$="/docs"] [data-slot="item-description"]').innerText());
      const list = {};
      await page.evaluate(() => (location.hash = '/properties/house/money'));
      await page.waitForTimeout(80);
      const all = page.getByRole('button', { name: /^看全部/ });
      if (await all.count()) await all.click();
      if (await page.locator('dt', { hasText: /^剩下$/ }).count()) for (const k of ['收到', '付出', '剩下']) list[k] = money(await page.locator('dt', { hasText: new RegExp(`^${k}$`) }).locator('+ dd').innerText());
      // 自己把每一列加一遍：記錯的和抵掉的灰字不算
      const sum = await page.evaluate(() => {
        const t = document.querySelector('table');
        const num = (x) => Number(x.innerText.replace(/[^\d]/g, '') || 0);
        if (!t || !t.innerText.includes('付出')) return [0, 0];
        return [...t.querySelectorAll('tbody tr')].filter((r) => !r.className.includes('text-muted-foreground')).reduce((a, r) => [a[0] + num(r.cells[3]), a[1] + num(r.cells[4])], [0, 0]);
      });
      if (list['收到'] !== undefined) w.expect('現金帳每列加起來', sum, [list['收到'], list['付出']]);
      if (list['剩下'] !== undefined) w.expect('收減付', Math.abs(list['收到'] - list['付出']), Math.abs(list['剩下']));
      const deps = await page.evaluate(() => { const t = [...document.querySelectorAll('table')].find((x) => x.innerText.includes('誰保管')); return t ? [...t.querySelectorAll('tbody tr')].map((r) => [r.cells[0].innerText, r.cells[3].innerText, Number(r.cells[4].innerText.replace(/[^\d]/g, ''))]) : []; });
      await page.evaluate(() => (location.hash = '/properties/house/docs'));
      await page.waitForTimeout(80);
      w.expect('文件份數', await page.locator('tbody tr').count(), docs);
      await page.evaluate((h) => (location.hash = h), at);
      await page.waitForTimeout(80);
      return { use, left: list['剩下'] ?? 0, deps, docs, door };
    },
    close: () => context.close(),
  };
  return w;
}

const RENT = { 房客姓名: '周小姐', '房客 Email': 'tenant@example.com' };
/** 從「找到房客了嗎」走到簽好。 */
async function sign(w, terms, kind = '租約') {
  await w.press(kind === '租約' ? '填寫租約' : '填寫委託契約');
  await w.fill(terms);
  await w.press('存好，下一步');
  await w.press('簽名並寄出');
  await w.press('簽名並寄出');
  await w.press(kind === '租約' ? '快轉到對方簽好名' : '快轉到業者簽好名');
}

/** 從登錄一路走到帶著租約賣掉，不跳起點。 */
async function whole(width) {
  const w = await open(width, `從頭-${width}`);
  await w.shot('還沒有不動產', true);
  await w.press('登錄不動產');
  await w.press('送出核對');
  await w.see('還沒填怎麼稱呼它。');
  await w.shot('登錄-漏填', true);
  await w.fill({ 怎麼稱呼它: '四層透天', 地址: '台北市大安區和平東路二段 100 號', 分成幾個單位: '3' });
  await w.file('權狀或謄本', '建物謄本.pdf');
  await w.press('送出核對');
  await w.shot('核對中');
  await w.press('收回修改');
  await w.press('收回修改');
  w.expect('收回後不用重填', await w.page.getByLabel('地址', { exact: true }).inputValue(), '台北市大安區和平東路二段 100 號');
  await w.fill({ 分成幾個單位: '4' });
  await w.press('送出核對');
  await w.press('快轉到核對完成');
  await w.see('現在誰在用？');
  await w.pick('1 樓', '自己住');
  await w.pick('2 樓', '借給別人');
  await w.pick('3 樓', '沒有人用');
  await w.press('存好');
  await w.see('還沒填借給誰。');
  await w.fill({ 借給誰: '弟弟', 借到哪一天: '2027-06-30' });
  await w.shot('誰在用', true);
  await w.press('存好');
  await w.shot('資產頁-登記好', true);
  w.expect('誰在用', (await w.facts()).use, '自己住 1、借人 1、沒有人用 1、還沒登記 1');
  await w.press('登記誰在用：4 樓');
  await w.choose('沒有人用');
  await w.press('存好');

  // 3 樓：找房客、簽約、收押金、入住
  await w.press('出租 3 樓');
  await w.shot('出租-選哪裡');
  await w.press('開始出租');
  await w.shot('找房客');
  await w.press('填寫租約');
  await w.press('存好，下一步');
  await w.shot('填租約-漏填');
  await w.fill({ ...RENT, 開始日: '2027-01-10', '每月租金（元）': '22000', '押金（元）': '99999' });
  await w.press('存好，下一步');
  await w.see('押金最多兩個月租金');
  await w.fill({ '押金（元）': '44000' });
  await w.press('存好，下一步');
  await w.shot('等你簽名');
  await w.press('簽名並寄出');
  await w.shot('簽名-確認');
  await w.press('簽名並寄出');
  await w.shot('等對方簽名', true);
  await w.press('快轉到對方簽好名');
  await w.press('記下收到押金');
  await w.fill({ 哪一天收到: '2027-01-09' });
  await w.press('記下來');
  await w.see('還沒到這一天');
  await w.press('取消');
  await w.press('記下收到押金');
  await w.press('記下來');
  await w.shot('等起租日');
  await w.press('快轉到 2027-01-10');
  await w.press('記下入住');
  await w.press('記下入住');
  await w.shot('出租中-第一期租金', true);
  let f = await w.facts();
  w.expect('入住後的押金', f.deps, [['3 樓', '你', 44000]]);
  w.expect('入住後的誰在用', f.use, '自己住 1、借人 1、出租 1、沒有人用 1');
  await w.press('記下收到租金');
  await w.shot('記租金');
  await w.press('記下來');

  // 修繕記到現金帳，記錯再更正
  await w.crumb('四層透天');
  await w.page.locator('a[href$="/money"]').click();
  await w.press('記一筆');
  await w.press('記下來');
  await w.see('還沒填項目。');
  await w.fill({ 項目: '修水塔', '金額（元）': '3000' });
  await w.pick('類別', '修繕');
  await w.file('收據', '修水塔收據.jpg');
  await w.press('記下來');
  await w.more('更正', '其他：2027-01-10 修水塔');
  await w.fill({ '正確的金額（元）': '3500' });
  await w.press('更正');
  await w.shot('現金帳-更正後', true);
  f = await w.facts();
  w.expect('記帳後剩下', f.left, 22000 - 3500);

  // 4 樓：委託代管之後出租
  await w.home();
  await w.press('委託代管');
  await w.choose('4 樓');
  await w.press('開始找業者');
  await sign(w, { 業者名稱: '安心代管', '業者 Email': 'agent@example.com', 開始日: '2027-02-01', '每月代管費（元）': '2000' }, '委託');
  await w.shot('委託簽好');
  await w.press('快轉到 2027-02-01');
  await w.home();
  await w.press('出租 4 樓');
  await w.press('開始出租');
  await sign(w, { 房客姓名: '王先生', '房客 Email': 'tenant@example.com', 開始日: '2027-02-05', '每月租金（元）': '20000', '押金（元）': '40000' });
  await w.press('記下收到押金');
  await w.press('記下來');
  await w.press('快轉到 2027-02-05');
  await w.shot('等業者點交');
  await w.press('快轉到安心代管辦好入住');
  await w.shot('代管中的租約', true);
  await w.home();
  await w.shot('資產頁-代管中', true);
  await w.page.getByRole('link', { name: '去處理：4 樓委託代管' }).click();
  await w.shot('委託代管中', true);
  await w.press('記下業者交來租金');
  await w.press('記下來');
  f = await w.facts();
  w.expect('代管後的押金', f.deps, [['3 樓', '你', 44000], ['4 樓', '你', 40000]]);

  // 2 樓借用到期沒還，再搬走；3 樓租約快到期續約
  await w.day(/2 樓弟弟過了期限還沒還/);
  await w.home();
  await w.shot('資產頁-借用過期', true);
  await w.press('記下弟弟搬走');
  await w.press('記下搬走');
  await w.day(/3 樓租約剩 60 天/);
  await w.home();
  await w.shot('資產頁-3樓快到期', true);
  // 收租日剛好也到了時，先記租金
  const rent = w.page.getByRole('button', { name: '記下收到租金：3 樓' });
  while (await rent.count()) {
    await rent.click();
    await w.press('記下來');
  }
  await w.press('續約或換房客：3 樓');
  await w.press('下一步');
  await w.see('還沒選接下來怎麼做。');
  await w.choose('和周小姐續約');
  await w.shot('續約或換房客');
  await w.press('下一步');
  await w.fill({ '每月租金（元）': '23000', '押金（元）': '46000' });
  await w.shot('填續約');
  await w.press('存好，下一步');
  await w.press('簽名並寄出');
  await w.press('簽名並寄出');
  await w.press('快轉到對方簽好名');
  await w.shot('續約簽好');
  await w.press(/快轉到 2028-01-10/);
  await w.shot('續約開始', true);
  await w.press('記下收到租金');
  await w.press('記下來');
  await w.see('向周小姐補收押金 2,000 元');
  await w.press('記下補收的押金');
  await w.press('記下來');
  // 委託約定到 2028-01-31：到期後把東西收回來
  await w.day(/4 樓委託結束的隔天/);
  await w.home();
  await w.page.getByRole('link', { name: '繼續辦：4 樓委託代管' }).click();
  await w.shot('委託結束-交還', true);
  await w.press('記下業者交來租金');
  await w.press('記下來');
  await w.press('記下收到契約與點交文件');
  await w.press('記下來');
  await w.press('記下收到鑰匙');
  await w.press('記下來');
  await w.press('快轉到安心代管通知好了');
  await w.shot('委託-都交還了', true);

  // 4 樓租約到期沒搬，請他搬走、點交、扣修理費退押金，再找下一位
  await w.home();
  await w.day(/4 樓租期過了，王先生還沒搬/);
  await w.home();
  await w.shot('資產頁-過期沒搬', true);
  await w.page.getByRole('link', { name: '去處理：4 樓出租' }).click();
  await w.shot('過期沒搬', true);
  await w.press('記下已請房客搬走');
  await w.press('記下來');
  await w.press('記下搬走');
  await w.press('記下搬走');
  await w.shot('搬走-還沒結清');
  await w.press('退押金並結清');
  await w.fill({ '扣修理費（元）': '50000' });
  await w.press('記下退還並結清');
  await w.see('還沒填修理什麼。');
  await w.fill({ '扣修理費（元）': '5000', 修理什麼: '補牆壁的洞' });
  await w.shot('退押金');
  await w.press('記下退還並結清');
  await w.shot('結清', true);
  const before = await w.facts();
  w.expect('結清後的押金', before.deps, [['3 樓續約'.slice(0, 3), '你', 46000]]);
  await w.press('找下一位房客');
  await w.press('開始找');
  await sign(w, { 房客姓名: '李小姐', '房客 Email': 'tenant@example.com', 開始日: '2028-02-20', '每月租金（元）': '21000', '押金（元）': '42000' });
  await w.press('記下收到押金');
  await w.press('記下來');

  // 帶著租約賣掉
  await w.home();
  await w.press('賣掉這棟');
  await w.shot('賣掉以前', true);
  await w.press('記下簽了買賣契約');
  await w.press('記下來');
  await w.shot('等過戶', true);
  await w.press('記下過戶');
  await w.shot('過戶-確認');
  f = await w.press('先不要').then(() => w.facts());
  await w.press('記下過戶');
  await w.press('記下過戶');
  await w.shot('過戶後-交接', true);
  await w.press('記下 3 樓押金交給買方');
  await w.press('記下來');
  for (const [open, ok] of [['記下搬走', '記下搬走'], ['記下已通知', '記下來'], ['記下辦好了', '記下來']]) {
    if (await w.page.getByRole('button', { name: open, exact: true }).count()) await w.press(open);
    else await w.page.getByRole('button', { name: new RegExp(`^${open}`) }).first().click();
    await w.press(ok);
  }
  await w.press('快轉到買方同意接手 4 樓');
  await w.press('記下 4 樓押金交給買方');
  await w.press('記下來');
  await w.see('交接都辦完了。');
  await w.shot('交接辦完', true);
  await w.home();
  await w.shot('以前持有的', true);
  const after = await w.facts();
  w.expect('賣掉前後，收支剩下不變', after.left, f.left);
  w.expect('賣掉前後，誰在用（停在過戶前一天）', after.use, f.use);
  w.expect('賣掉後，押金都不在你手上', after.deps, []);
  w.expect('賣掉後多三份文件：過戶後的權狀、通知房客', after.docs, f.docs + 2);
  console.log(`從頭 ${width}：賣掉前`, JSON.stringify(f), '賣掉後', JSON.stringify(after));
  await w.close();
}

const both = (f) => [1280, 1440].filter((x) => !process.env.WIDTH || x === Number(process.env.WIDTH)).map((x) => () => f(x));
const RUN = { 從頭: both(whole) };
const jobs = Object.entries(RUN).filter(([k]) => !ONLY || k === ONLY).flatMap(([, v]) => v);
await Promise.all(jobs.map((f) => f().catch((e) => problems.push(`走不下去：${e.stack.split('\n').filter((l) => /Error|walk|waiting/.test(l)).slice(0, 6).join(' / ')}`))));
await browser.close();
console.log(`檢查 ${checked} 個畫面。無障礙檢查：${findings.size ? [...findings].join('；') : '沒有發現'}`);
if (problems.length) {
  console.log(`有 ${problems.length} 個問題：\n${[...new Set(problems)].join('\n')}`);
  process.exitCode = 1;
} else console.log('沒有問題。');
