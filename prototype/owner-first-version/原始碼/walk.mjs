// 用瀏覽器照屋主的順序走。用法（在專案根目錄）：node prototype/owner-first-version/原始碼/walk.mjs
// 有錯誤、連網、橫向捲軸、多於一顆黑色主要按鈕、帳對不起來就失敗。只跑一段：ONLY=從頭、ONLY=起點、ONLY=退回、ONLY=先後、ONLY=登記、ONLY=確認、ONLY=手機（這時不動截圖）。
// 分兩段同時跑：PART=1/2 與 PART=2/2（截圖要先自己清空，加上 SHOTS=截圖資料夾）。
import { mkdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { compareNumbers } from './numbers.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const sharp = require('sharp');
const { AxeBuilder } = require('@axe-core/playwright');
const here = dirname(fileURLToPath(import.meta.url));
const FILE = pathToFileURL(process.env.HTML ?? resolve(here, '../兩頁樣本.html')).href;
/** NAME=搬走：只走名字裡有這幾個字的那幾組。 */
const picked = (of) => Object.entries(of).filter(([name]) => !process.env.NAME || name.includes(process.env.NAME));
const ONLY = process.env.ONLY;
const SHOTS = process.env.SHOTS || resolve(here, '../截圖');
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
  // 樣本檔一打開是代管中那一棟的主頁；走查照舊從還沒有不動產開始
  await page.addInitScript(() => { window.__START__ = 'begin'; });
  await page.goto(FILE);
  let n = 0;
  const box = () => page.getByRole('dialog').or(page.getByRole('alertdialog'));
  /* ---- 兩頁樣本的排法：一欄，待辦、要知道在頁籤上面，其餘收進頁籤；一列只有一兩個動作就露出來，三個以上其餘收進「⋯」。找不到時，一個一個頁籤、一個一個選單打開來找 ---- */
  const tabList = () => page.getByRole('tab');
  const nowTab = () => page.evaluate(() => [...document.querySelectorAll('[role=tab]')].findIndex((x) => x.getAttribute('aria-selected') === 'true'));
  /** 現在的分頁沒有，就換分頁找。找到就停在那個分頁；都沒有就回到原本那個。 */
  const inTabs = async (found) => {
    if (await found()) return true;
    const count = await tabList().count();
    if (!count || (await box().count())) return false;
    const was = await nowTab();
    for (let i = 0; i < count; i++) {
      if (i === was) continue;
      await tabList().nth(i).click();
      if (await found()) return true;
    }
    if (was >= 0) await tabList().nth(was).click();
    return false;
  };
  /** 這個分頁每一列的「⋯」選單裡有沒有這一項；有就按下去。 */
  const inMenus = async (name) => {
    const triggers = page.locator('[data-row-menu]');
    for (let i = 0; i < (await triggers.count()); i++) {
      await triggers.nth(i).click();
      const item = page.getByRole('menuitem', { name, exact: true });
      if (await item.count()) {
        await item.first().click();
        return true;
      }
      await page.keyboard.press('Escape');
      await page.getByRole('menu').waitFor({ state: 'detached' }).catch(() => {});
    }
    return false;
  };
  const check = async (name) => {
    await page.waitForTimeout(120);
    // 快轉的選單收完才看，否則無障礙檢查會掃到收到一半的樣子
    await page.getByRole('menu').waitFor({ state: 'detached' }).catch(() => bad(`${name} 選單沒有收起來`));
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
    bads: (what, list) => list.forEach((x) => bad(`${what}：${x}`)),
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
      await sharp(await page.screenshot()).webp({ quality: 80 }).toFile(`${SHOTS}/${prefix.replace(/\s/g, '')}-${String(++n).padStart(2, '0')}-${name}.webp`);
      await page.setViewportSize({ width, height: 900 });
    },
    /** 按頁面上的一顆按鈕或連結；對話框開著時只看對話框裡面。 */
    press: async (name) => {
      const scope = (await box().count()) ? box().last() : page.locator('body');
      const hit = () => scope.getByRole('button', { name, exact: true }).or(scope.getByRole('link', { name, exact: true }));
      // 看得到的按鈕先按；沒有才到別的分頁找，再沒有才到每一列的「⋯」找
      if (!(await hit().count()) && !(await box().count())) {
        await page.waitForTimeout(150);
        if (!(await inTabs(async () => (await hit().count()) > 0)) && (await inTabs(() => inMenus(name)))) {
          await box().waitFor({ timeout: 600 }).catch(() => {});
          return check(name);
        }
      }
      await hit().first().click();
      await check(name);
    },
    /** 打開「其他」選單再選一項。 */
    more: async (item, menu = '其他') => {
      // 只有一件時，直接是一顆按鈕
      const open = page.getByRole('button', { name: menu, exact: true });
      await inTabs(async () => (await open.or(page.getByRole('button', { name: item, exact: true })).count()) > 0);
      await open.or(page.getByRole('button', { name: item, exact: true })).first().waitFor({ state: 'visible' });
      if (!(await open.count())) return w.press(item);
      await page.getByRole('button', { name: menu, exact: true }).click();
      await page.getByRole('menuitem', { name: item, exact: true }).click();
      await box().waitFor().catch(() => {});
      await check(item);
    },
    today: async () => (await page.getByText(/^今天是 \d{4}/).innerText()).slice(4).trim(),
    /** 快轉旁邊的「換一種結果」。 */
    pickResult: async (name) => {
      await page.getByRole('button', { name: '換一種結果', exact: true }).click();
      await page.getByRole('menuitem', { name, exact: true }).click();
      await check(name);
    },
    fill: async (values) => {
      for (const [label, value] of Object.entries(values)) {
        const el = page.getByLabel(label, { exact: true }).or(page.getByLabel(`${label}（選填）`, { exact: true })).first();
        await el.fill(value);
        await el.blur();
      }
    },
    pick: async (label, option) => {
      await page.getByLabel(label, { exact: true }).click();
      await page.getByRole('option', { name: option, exact: ['有', '沒有'].includes(option) }).click();
    },
    choose: (name) => page.getByLabel(name, { exact: true }).first().check(),
    file: (label, name) => page.locator(`input[type=file][aria-label="${label}"]`).setInputFiles({ name, mimeType: 'application/pdf', buffer: Buffer.from('x') }),
    see: async (text) => {
      const seen = () => page.getByText(text).first().isVisible().catch(() => false);
      if (await seen()) return;
      await page.waitForTimeout(200);
      if (await inTabs(seen)) return;
      await page.getByText(text).first().waitFor({ state: 'visible', timeout: 2500 }).catch(() => bad(`看不到「${text}」`));
    },
    /** 每個分頁都不該有。看完回到原本的分頁。 */
    unseen: async (text) => {
      const was = await nowTab();
      if (await inTabs(async () => (await page.getByText(text).count()) > 0)) bad(`不該看到「${text}」`);
      if (was >= 0 && (await nowTab()) !== was) await tabList().nth(was).click();
    },
    /** 打開某個分頁（兩頁樣本才有）。沒有這個分頁就不動。 */
    tab: async (name) => {
      const t = page.getByRole('tab', { name: new RegExp(`^${name}`) });
      if (!(await t.count())) return false;
      // 按下去之後等它真的換過去；電腦忙的時候再按一次
      for (let i = 0; i < 3 && (await t.first().getAttribute('aria-selected')) !== 'true'; i++) {
        await t.first().click();
        await page.waitForTimeout(60 * (i + 1));
      }
      return true;
    },
    inTabs,
    /** 從主頁走到現金帳、文件、正在辦的事那一頁：先開那個分頁，再按分頁右上的連結。 */
    door: async (view) => {
      await w.tab({ money: '現金帳', docs: '文件', matters: '正在辦的事' }[view]);
      if (process.env.DEBUG) console.log('door', view, await page.evaluate(() => [location.hash, [...document.querySelectorAll('[role=tab]')].map((x) => `${x.innerText.replace(/\s+/g, ' ')}:${x.getAttribute('aria-selected')}`).join(' | '), [...document.querySelectorAll('[data-slot="tabs-content"][data-state="active"] a')].map((a) => a.getAttribute('href')).join(' ')].join(' ## ')));
      await page.locator(`[data-slot="tabs-content"][data-state="active"] a[href$="/${view}"]`).click();
      await page.waitForTimeout(80);
    },
    crumb: async (name) => {
      await page.getByRole('navigation', { name: '目前位置' }).getByRole('link', { name }).click();
      await page.getByRole('heading', { level: 1, name, exact: true }).waitFor();
    },
    start: (name) => page.getByRole('group', { name: '從這裡開始' }).getByRole('button', { name, exact: true }).click(),
    day: async (name, rents) => {
      await page.getByRole('button', { name: '快轉日期' }).click();
      await page.getByRole('menuitem', { name }).first().click();
      // 中間有收租日時，先說這是示範，再問要不要代記。選單收完才會打開對話框：等選單收完，再等一下對話框
      // （原本固定等 150 毫秒，電腦忙的時候對話框還沒出來就往下走，下一步會按不到）
      await page.getByRole('menu').waitFor({ state: 'detached' }).catch(() => {});
      await box().waitFor({ timeout: 400 }).catch(() => {});
      if (await box().count()) {
        await w.see('這是示範用的工具，不是產品功能');
        if (rents) {
          await w.choose(rents);
          await w.shot('快轉-先說是示範', true);
        }
        await w.press('快轉');
      } else if (rents) bad(`快轉 ${name} 沒有問要不要代記租金`);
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
      if (!(await w.tab('登記'))) await w.tab('賣掉以前');
      const use = (await page.locator('dt', { hasText: /^誰在用$/ }).locator('+ dd').innerText()).replace(/\u00a0/g, ' ').trim();
      await w.tab('現金帳');
      const door = await page.locator('[data-slot="tabs-content"][data-state="active"]').innerText();
      const docs = money(await page.getByRole('tab', { name: /^文件/ }).innerText());
      const list = {};
      await page.evaluate(() => (location.hash = '/properties/house/money'));
      await page.waitForTimeout(80);
      const all = page.getByRole('button', { name: /^看全部/ });
      if (await all.count()) await all.click();
      const dd = async (k) => money(await page.locator('dt', { hasText: new RegExp(`^${k}$`) }).locator('+ dd').first().innerText());
      const has = await page.locator('dt', { hasText: /^持有期間的收益$/ }).count();
      if (has) for (const k of ['持有的收入', '持有的支出', '付給業者', '持有期間的收益']) list[k] = await dd(k);
      // 自己把每一列依類別加一遍：記錯的和抵掉的灰字不算
      const sum = await page.evaluate(() => {
        const t = document.querySelector('table');
        const num = (x) => Number(x.innerText.replace(/[^\d]/g, '') || 0);
        const by = { 持有的收入: 0, 持有的支出: 0, 付給業者: 0 };
        if (!t || !t.innerText.includes('付出')) return by;
        for (const r of [...t.querySelectorAll('tbody tr')].filter((x) => !x.className.includes('text-muted-foreground'))) if (r.cells[2].innerText in by) by[r.cells[2].innerText] += num(r.cells[4]) - num(r.cells[5]);
        return by;
      });
      if (has) {
        w.expect('現金帳每一類加起來', [sum['持有的收入'], -sum['持有的支出'] || 0, -sum['付給業者'] || 0], [list['持有的收入'], list['持有的支出'], list['付給業者']]);
        w.expect('持有期間的收益', list['持有期間的收益'], list['持有的收入'] - list['持有的支出'] - list['付給業者']);
      }
      const deps = await page.evaluate(() => { const t = [...document.querySelectorAll('table')].find((x) => x.innerText.includes('誰保管')); return t ? [...t.querySelectorAll('tbody tr')].map((r) => [r.cells[0].innerText, r.cells[3].innerText, Number(r.cells[4].innerText.replace(/[^\d]/g, ''))]) : []; });
      await page.evaluate(() => (location.hash = '/properties/house/docs'));
      await page.waitForTimeout(80);
      w.expect('文件份數', await page.locator('tbody tr').count(), docs);
      await page.evaluate((h) => (location.hash = h), at);
      await page.waitForTimeout(80);
      return { use, left: list['持有期間的收益'] ?? 0, deps, docs, door };
    },
    close: () => context.close(),
  };
  return w;
}

/** 主頁「待辦」那一區。單位表的動作露出來之後，同名的連結「單位」那一區可能也有；要按待辦的就從這裡找。 */
const todoPart = (w) => w.page.locator('section[data-part="待辦"]');
/** 租期滿了，屋主決定請他搬走。 */
async function askOut(w) {
  await w.press('決定要不要續租');
  await w.choose('已經請王先生搬走');
  await w.press('記下來');
}
const RENT = { 承租人姓名: '周小姐', '承租人 Email': 'tenant@example.com' };
/** 租約上缺的房屋資料，簽名前補齊。填過一次就不再問。 */
async function marks(w) {
  if (!(await w.page.getByRole('button', { name: '補齊房屋資料', exact: true }).count())) return;
  w.expect('缺資料時不能簽名', await w.page.getByRole('button', { name: /簽名並寄出|印出來簽/ }).count(), 0);
  await w.press('補齊房屋資料');
  await w.fill({ 坐落地號: '56', '專有部分面積（平方公尺）': '62.15', 各層面積: '一層 62.15', 主要用途: '住家用' });
  await w.pick('有沒有車位', '沒有');
  await w.press('存好');
}
/** 入住：送出點交，承租人從連結確認。 */
async function comeIn(w, day) {
  await w.press('記下入住');
  if (day) await w.fill({ 哪一天入住: day });
  await w.press('送出');
  await w.press('快轉到承租人確認');
}
/** 從「找到承租人了嗎」走到簽好。 */
async function sign(w, terms, kind = '租約') {
  await w.press(kind === '租約' ? '填寫租約' : '填寫委託契約');
  await w.fill(terms);
  if (kind === '租約') await w.choose('可以提早結束，要先通知對方');
  await w.press('存好，下一步');
  if (kind === '租約') await marks(w);
  await w.press('簽名並寄出');
  await w.press('簽名並寄出');
  await w.press(kind === '租約' ? '快轉到對方簽好名' : '快轉到業者簽好名');
}

const val = (w, label) => w.page.getByLabel(label, { exact: true }).inputValue();
/** 填好登錄申請送出。日期用今天。 */
async function apply(w, values = {}) {
  await w.fill({ 怎麼稱呼它: '老公寓', 地址: '台北市大安區和平東路二段 100 號', 分成幾個單位: '1', 段小段: '示範段一小段', 建號: '1234', 謄本是哪一天申請的: await w.today(), ...values });
  await w.file('第二類謄本', '建物謄本.pdf');
  await w.choose('同意平台用這份謄本核對所有權');
  await w.press('送出登錄申請');
}
/** 月中過戶：把要分給買方的租金都記下來，回傳總共分了多少。 */
async function splitAll(w) {
  let sum = 0;
  const b = w.page.getByRole('button', { name: /^記下分給買方/ });
  while (await b.count()) {
    await b.first().click();
    sum += Number(await val(w, '分給買方多少（元）'));
    await w.press('記下來');
  }
  return sum;
}
/** 從登錄一路走到帶著租約賣掉，不跳起點。 */
async function whole(width) {
  const w = await open(width, `從頭-${width}`);
  await w.shot('還沒有不動產', true);
  await w.press('登錄不動產');
  await w.press('送出登錄申請');
  await w.see('還沒填怎麼稱呼它。');
  await w.see('要先同意，才能送出謄本。');
  await w.shot('登錄-漏填', true);
  await w.fill({ 怎麼稱呼它: '四層透天', 地址: '台北市大安區和平東路二段 100 號', 分成幾個單位: '3', 段小段: '示範段一小段', 建號: '12A', 謄本是哪一天申請的: '2026-12-29' });
  w.expect('縣市和鄉鎮市區從地址帶入，所有權人帶入自己', [await val(w, '縣市'), await val(w, '鄉鎮市區'), await val(w, '所有權人')], ['台北市', '大安區', '陳先生']);
  await w.file('第二類謄本', '建物謄本.pdf');
  await w.choose('同意平台用這份謄本核對所有權');
  await w.press('送出登錄申請');
  await w.see('建號是 1 到 5 位數字。');
  await w.see('還沒到這一天');
  await w.fill({ 建號: '1234', 謄本是哪一天申請的: '2026-12-24' });
  await w.shot('登錄-填好', true);
  await w.press('送出登錄申請');
  await w.shot('核對中');
  await w.press('收回修改');
  await w.press('收回修改');
  w.expect('收回後不用重填', await w.page.getByLabel('地址', { exact: true }).inputValue(), '台北市大安區和平東路二段 100 號');
  await w.fill({ 分成幾個單位: '4' });
  await w.press('送出登錄申請');
  // 沒通過：留在同一份申請，改好再送
  await w.pickResult('沒通過：建號不符');
  await w.see('謄本沒有通過核對');
  await w.shot('核對-沒通過', true);
  await w.press('修正後重新送出');
  w.expect('補件不用重填', await val(w, '段小段'), '示範段一小段');
  await w.fill({ 建號: '1235' });
  await w.press('重新送出謄本');
  await w.pickResult('通過：你單獨所有，有房貸抵押');
  await w.see('核對通過了。');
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

  // 3 樓：找承租人、簽約、收押金、入住
  await w.press('出租 3 樓');
  await w.shot('出租-選哪裡');
  await w.press('開始出租');
  await w.shot('找承租人');
  await w.press('填寫租約');
  await w.press('存好，下一步');
  await w.shot('填租約-漏填');
  await w.fill({ ...RENT, 開始日: '2027-01-10', '每月租金（元）': '22000', '押金（元）': '99999' });
  await w.press('存好，下一步');
  await w.see('押金最多兩個月租金');
  await w.fill({ '押金（元）': '44000' });
  await w.press('存好，下一步');
  await w.see('還沒選能不能提早結束。');
  await w.choose('可以提早結束，要先通知對方');
  await w.press('存好，下一步');
  await w.see('租約上的房屋資料還沒填齊');
  await w.shot('簽名前-補齊房屋資料', true);
  await marks(w);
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
  await comeIn(w);
  await w.shot('出租中-第一期租金', true);
  let f = await w.facts();
  w.expect('入住後的押金', f.deps, [['3 樓', '你', 44000]]);
  w.expect('入住後的誰在用', f.use, '自己住 1、借人 1、出租 1、沒有人用 1');
  await w.press('記下收到租金');
  await w.shot('記租金');
  await w.press('記下來');

  // 修繕記到現金帳，記錯再更正
  await w.crumb('四層透天');
  await w.door('money');
  await w.press('記一筆');
  await w.press('記下來');
  await w.see('還沒填項目。');
  await w.fill({ 項目: '修水塔', '金額（元）': '3000' });
  await w.pick('類別', '改良');
  await w.see('讓房子變好、能用超過兩年的');
  await w.pick('類別', '持有的支出');
  await w.file('收據', '修水塔收據.jpg');
  await w.press('記下來');
  await w.more('更正項目、日期或金額', '其他：2027-01-10 修水塔');
  await w.shot('更正一筆');
  await w.fill({ '金額（元）': '3500' });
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
  await sign(w, { 承租人姓名: '王先生', '承租人 Email': 'tenant@example.com', 開始日: '2027-02-05', '每月租金（元）': '20000', '押金（元）': '40000' });
  await w.press('記下收到押金');
  await w.press('記下來');
  await w.press('快轉到 2027-02-05');
  await w.shot('等業者點交');
  await w.press('快轉到安心代管辦好入住');
  await w.shot('代管中的租約', true);
  await w.home();
  await w.shot('資產頁-代管中', true);
  // 這一件待辦的按鈕改成直接記「記下收到 20,000 元」；要到委託頁，改按單位表 4 樓那一列的「看代管」
  await w.page.getByRole('link', { name: '看代管：4 樓委託代管' }).click();
  await w.shot('委託代管中', true);
  await w.see('2027-02 的代管費安心代管還沒記');
  await w.press('快轉到安心代管記下 2027-02 代管費');
  await w.see('還有 18,000 元沒交給你');
  await w.shot('業者記了代管費', true);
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
  await w.press('續約或換承租人：3 樓');
  await w.press('下一步');
  await w.see('還沒選接下來怎麼做。');
  await w.choose('和周小姐續約');
  await w.shot('續約或換承租人');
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
  await w.day(/4 樓租期滿了，王先生還住著/);
  await w.home();
  await w.shot('資產頁-期滿還住著', true);
  // 按鈕原本寫「去處理」，現在寫出那一頁等著按的動作
  await w.page.getByRole('link', { name: '去辦：決定要不要續租：4 樓租期滿了，王先生還住著' }).click();
  await w.see('你還沒說要不要續租');
  await w.shot('期滿還住著', true);
  await askOut(w);
  await w.see('租期過了，王先生還沒搬');
  await w.shot('過期沒搬', true);
  await w.press('記下搬走');
  await w.shot('搬走-送出點交');
  await w.press('送出');
  await w.see('等王先生確認搬走點交');
  await w.shot('搬走-等承租人確認', true);
  await w.press('快轉到承租人確認');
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
  await w.press('找下一位承租人');
  await w.press('開始找');
  await sign(w, { 承租人姓名: '李小姐', '承租人 Email': 'tenant@example.com', 開始日: '2028-02-20', '每月租金（元）': '21000', '押金（元）': '42000' });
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
  f = await w.press('取消').then(() => w.facts());
  await w.press('記下過戶');
  await w.press('記下過戶');
  await w.shot('過戶後-交接', true);
  // 收過、跨過過戶那天的租金，照天數分給買方
  const shared = await splitAll(w);
  await w.press('記下交給買方：3 樓押金'); // 頁首不再放捷徑，按清單上那一列
  await w.press('記下來');
  for (const [open, ok] of [['記下搬走', '記下搬走'], ['記下已通知', '記下來'], ['記下辦好了', '記下來']]) {
    if (await w.page.getByRole('button', { name: open, exact: true }).count()) await w.press(open);
    else await w.page.getByRole('button', { name: new RegExp(`^${open}`) }).first().click();
    await w.press(ok);
  }
  await w.press(/^記下買方同意接手/);
  await w.press('記下來');
  // 買方同意接手之後，才通知這一位
  await w.see('通知李小姐。');
  await w.press(/^記下已通知/);
  await w.press('記下來');
  await w.press('記下交給買方：4 樓押金');
  await w.press('記下來');
  await w.see('交接都辦完了');
  await w.shot('交接辦完', true);
  await w.home();
  await w.shot('以前持有的', true);
  const after = await w.facts();
  w.expect('賣掉前後，收支只差分給買方的租金', after.left, f.left - shared);
  w.expect('賣掉前後，誰在用（停在過戶前一刻）', after.use, f.use);
  w.expect('賣掉後，押金都不在你手上', after.deps, []);
  w.expect('過戶之後多三份文件：所有權移轉登記紀錄，和先後兩次通知承租人換出租人', after.docs, f.docs + 3);
  console.log(`從頭 ${width}：賣掉前`, JSON.stringify(f), '賣掉後', JSON.stringify(after));
  await w.close();
}


/** 每個起點各走一次，到那個情境的下一個停點。 */
const STARTS = {
  剛登錄: async (w) => {
    await w.shot('起點', true);
    await w.pick('1 樓', '自己住');
    await w.pick('3 樓', '已經租給別人');
    await w.press('存好');
    await w.see('補上現在的租約');
    await w.press('存好');
    await w.fill({ 承租人姓名: '周小姐', 開始日: '2026-06-01', 結束日: '2027-05-31', '每月租金（元）': '22000', '押金（元）': '44000' });
    await w.file('租約的檔案', '手寫租約.jpg');
    await w.shot('補租約', true);
    await w.press('存好');
    await w.shot('資產頁', true);
    const f = await w.facts();
    w.expect('補好之後', [f.use, f.deps, f.docs], ['自己住 1、出租 1、還沒登記 2', [['3 樓', '你', 44000]], 3]);
    await w.press('登記誰在用');
    await w.press('之後再說');
    await w.press('看租約：3 樓出租');
    await w.shot('補好的租約', true);
  },
  出租中: async (w) => {
    await w.shot('起點', true);
    w.expect('起點的帳', (await w.facts()).left, 211600);
    await w.press('記下收到租金：3 樓');
    await w.press('記下來');
    w.expect('記完租金', (await w.facts()).left, 233600);
    await w.day('過一個月');
    await w.day(/3 樓租約剩 60 天/);
    await w.home();
    await w.shot('三樓快到期', true);
    await w.door('docs');
    await w.shot('文件', true);
    await w.press('看內容：3 樓租約');
    await w.shot('文件內容');
    await w.press('看完了');
    await w.home();
    await w.door('matters');
    await w.shot('正在辦的事', true);
  },
  租約快到期: async (w) => {
    // 承租人不續：找到下一位、搬走點交、退押金、新承租人入住
    await w.shot('起點', true);
    for (const u of ['3 樓', '4 樓']) {
      const b = w.page.getByRole('button', { name: `記下收到租金：${u}` });
      if (await b.count()) {
        await b.click();
        await w.press('記下來');
      }
    }
    await w.press('續約或換承租人：4 樓');
    await w.choose('王先生不續租，找下一位承租人');
    await w.press('下一步');
    await w.press('填寫租約');
    await w.fill({ 承租人姓名: '李小姐', '承租人 Email': 'tenant@example.com', 開始日: '2027-02-20', '每月租金（元）': '21000', '押金（元）': '42000' });
    await w.press('存好，下一步');
    await w.see('4 樓租給王先生到 2027-02-28');
    await w.fill({ 結束日: '2028-02-29', 開始日: '2027-03-01' });
    await w.choose('不能提早結束，要雙方談好');
    await w.press('存好，下一步');
    await w.press('簽名並寄出');
    await w.press('簽名並寄出');
    await w.press('快轉到對方簽好名');
    await w.press('記下收到押金');
    await w.press('記下來');
    await w.day(/2027-03-01/);
    await w.see('王先生還沒搬走，李小姐不能入住');
    await w.shot('前承租人還沒搬', true);
    await w.press('去辦王先生搬走');
    await w.press('記下已請承租人搬走');
    await w.press('記下來');
    await goOut(w);
    await w.press('退押金並結清');
    await w.press('記下退還並結清');
    await w.home();
    await w.shot('資產頁-可以交屋', true);
    await todoPart(w).getByRole('link', { name: '繼續辦：4 樓出租' }).click();
    await comeIn(w);
    const f = await w.facts();
    w.expect('換好承租人', [f.use, f.deps], ['自己住 1、借人 1、出租 2', [['3 樓', '你', 44000], ['4 樓', '你', 42000]]]);
  },
  代管中: async (w) => {
    await w.shot('起點', true);
    await w.press('記下業者交來租金');
    await w.press('記下來');
    await w.more('提早結束委託');
    await w.fill({ 做到哪一天: '2026-12-31' });
    await w.press('記下來');
    await w.see('不能早於今天');
    await w.fill({ 做到哪一天: '2027-01-31' });
    await w.press('記下來');
    await w.day(/3 樓委託結束的隔天/);
    await w.shot('要交還的', true);
    for (const [open, ok] of [['記下業者交來押金', '記下來'], ['記下收到契約與點交文件', '記下來'], ['記下收到鑰匙', '記下來']]) {
      const b = w.page.getByRole('button', { name: new RegExp(`^${open}`) }).first();
      if (await b.count()) await b.click();
      await w.press(ok);
    }
    await w.press('快轉到安心代管通知好了');
    await w.see('都交還給你了');
    await w.home();
    await w.shot('自己接回來管', true);
    w.expect('押金都在你手上', (await w.facts()).deps, [['3 樓', '你', 44000], ['4 樓', '你', 40000]]);
  },
  準備賣: async (w) => {
    const f = await w.facts();
    await w.shot('起點', true);
    await w.press('記下簽了買賣契約');
    await w.press('記下來');
    await w.press('記下業者交來押金：3 樓');
    await w.press('記下來');
    await w.press('記下管到哪天');
    await w.fill({ 做到哪一天: '2027-01-31' });
    await w.press('記下來');
    await w.press('記下過戶');
    await w.press('記下過戶');
    await w.shot('過戶後', true);
    for (const u of ['4', '3']) {
      const top = w.page.getByRole('button', { name: `記下 ${u} 樓押金交給買方`, exact: true });
      if (await top.count()) await top.click();
      else await w.press(`記下交給買方：${u} 樓押金`);
      await w.press('記下來');
    }
    for (const [open, ok] of [['記下搬走', '記下搬走'], ['記下搬走', '記下搬走'], ['記下管到哪天', '記下來'], ['記下業者交來租金', '記下來'], ['記下已通知', '記下來'], ['記下辦好了', '記下來']]) {
      const b = w.page.getByRole('button', { name: new RegExp(`^${open}`) }).first();
      if (!(await b.count())) continue;
      await b.click();
      const day = w.page.getByLabel('做到哪一天', { exact: true });
      if (await day.count()) await day.fill('2027-01-31');
      await w.press(ok);
    }
    const shared = await splitAll(w); // 收過、跨過過戶那天的租金，照天數分給買方
    await w.shot('剩下的', true);
    await w.see('交接都辦完了');
    await w.home();
    await w.shot('以前持有的', true);
    const g = await w.facts();
    w.expect('賣掉前後', [g.use, g.left, g.deps], [f.use, f.left - shared, []]);
  },
};
const starts = (width) => picked(STARTS).map(([name, go]) => async () => {
  const w = await open(width, `${name}-${width}`);
  await w.start(name);
  await go(w).catch((e) => { throw Object.assign(e, { message: `${name}：${e.message}`, stack: `${name} ${e.stack}` }); });
  await w.close();
});

/** 每件事各做錯一次、退回一次。退回之後，誰在用、收支、押金、文件都要和做之前一樣。 */
const same = async (w, what, before, docs = 0) => {
  const now = await w.facts();
  w.expect(`${what}退回後`, [now.use, now.left, now.deps, now.docs], [before.use, before.left, before.deps, before.docs + docs]);
};
const at = (w, hash) => w.page.evaluate((h) => (location.hash = `/properties/house${h}`), hash).then(() => w.page.waitForTimeout(100));
const BACK = {
  誰在用: async (w) => {
    await w.start('剛登錄');
    await at(w, '');
    const f = await w.facts();
    await w.press('登記誰在用：1 樓');
    await w.press('存好');
    await w.see('還沒選誰在用。');
    await w.choose('借給別人');
    await w.fill({ 借給誰: '弟弟', 借到哪一天: '2026-01-01' });
    await w.press('存好');
    await w.see('要在今天');
    await w.fill({ 借到哪一天: '2027-02-30' });
    await w.press('存好');
    await w.see('日期看不懂');
    await w.fill({ 借到哪一天: '2027-03-31' });
    await w.press('存好');
    await w.more('更正：這筆記錯了', '其他：1 樓');
    await w.press('拿掉');
    await same(w, '借給別人', f);
    // 自己住、不再自己住、借人、延長、搬走
    await w.press('登記誰在用：1 樓');
    await w.choose('自己住');
    await w.press('存好');
    await w.more('不再自己住', '其他：1 樓');
    await w.press('不再自己住');
    await w.more('借給別人', '其他：1 樓沒有人用');
    await w.fill({ 借給誰: '弟弟', 借到哪一天: '2027-03-31' });
    await w.press('存好');
    await w.more('延長借用', '其他：1 樓');
    await w.fill({ 借到哪一天: '2027-04-30' });
    await w.press('存好');
    await w.see('借給弟弟，到 2027-04-30');
    await w.press('記下搬走：1 樓');
    await w.press('記下搬走');
    w.expect('借用結束', (await w.facts()).use, '沒有人用 1、還沒登記 3');
  },
  出租到入住: async (w) => {
    await w.start('剛登錄');
    await at(w, '');
    const f = await w.facts();
    await w.press('出租 4 樓');
    await w.press('開始出租');
    await w.press('先不出租');
    await w.press('先不出租');
    await same(w, '開始出租', f);
    await w.press('出租 4 樓');
    await w.press('開始出租');
    await w.press('填寫租約');
    await w.fill({ ...RENT, 開始日: '2027-01-10', '每月租金（元）': '20000', '押金（元）': '40000' });
    await w.choose('可以提早結束，要先通知對方');
    await w.press('存好，下一步');
    await w.press('修改租約');
    await w.fill({ '每月租金（元）': '21000' });
    await w.press('存好，下一步');
    await marks(w);
    await w.press('簽名並寄出');
    await w.press('簽名並寄出');
    await w.press('收回租約');
    await w.press('收回租約');
    await w.see('租約寫好了');
    await w.press('簽名並寄出');
    await w.press('簽名並寄出');
    await w.press('快轉到對方簽好名');
    const g = await w.facts();
    await w.press('記下收到押金');
    await w.press('記下來');
    await w.more('更正：沒有收到押金');
    await w.press('這一筆不算');
    await same(w, '收押金', g);
    await w.press('記下收到押金');
    await w.press('記下來');
    // 解除：先收回，再真的解除
    const h = await w.facts();
    await w.more('不租了，解除租約');
    await w.fill({ 為什麼: '承租人臨時換工作' });
    await w.pick('要不要補償', '你補償');
    await w.fill({ '補償多少（元）': '99999' });
    await w.press('寄給周小姐同意');
    await w.see('補償最多一個月租金');
    await w.fill({ '補償多少（元）': '5000' });
    await w.press('寄給周小姐同意');
    await w.shot('等同意解除');
    await w.more('收回，租約照舊');
    await w.press('收回');
    await same(w, '解除租約', h);
    await w.press('快轉到 2027-01-10');
    await w.press('記下入住');
    await w.press('送出');
    await w.more('更正：還沒入住');
    await w.press('收回點交');
    await same(w, '還沒確認的入住', h);
    await comeIn(w);
    await w.unseen('更正：還沒入住');
    w.expect('確認之後不能取消入住', await w.page.getByRole('button', { name: /更正：還沒入住/ }).count(), 0);
  },
  真的解除: async (w) => {
    await w.start('剛登錄');
    await at(w, '');
    const f = await w.facts();
    await w.press('出租 4 樓');
    await w.press('開始出租');
    await sign(w, { ...RENT, 開始日: '2027-01-20', '每月租金（元）': '20000', '押金（元）': '40000' });
    await w.press('記下收到押金');
    await w.press('記下來');
    await w.more('不租了，解除租約');
    await w.fill({ 為什麼: '承租人臨時換工作' });
    await w.pick('要不要補償', '周小姐補償你');
    await w.fill({ '補償多少（元）': '5000' });
    await w.press('寄給周小姐同意');
    await w.press('快轉到承租人同意');
    await w.shot('解除-要退還');
    await w.press('記下退還');
    await w.press('記下來');
    await w.see('租約已經解除，錢也退清了');
    const g = await w.facts();
    w.expect('解除後', [g.use, g.left, g.deps], [f.use, 5000, []]);
  },
  收租與記帳: async (w) => {
    await w.start('出租中');
    const f = await w.facts();
    await w.press('記下收到租金：3 樓');
    await w.press('取消');
    w.expect('關掉對話框後，焦點回到原本的按鈕', await w.page.evaluate(() => document.activeElement?.getAttribute('aria-label')), '記下收到租金：3 樓');
    await w.press('記下收到租金：3 樓');
    await w.fill({ '收到多少（元）': '30000' });
    await w.press('記下來');
    await w.see('這一期只剩 22,000 元沒收');
    await w.fill({ '收到多少（元）': '20000' });
    await w.press('記下來');
    await w.see('2027-01-01 要付 2,000 元');
    await at(w, '/rent/Lu3');
    await w.shot('只收到一部分', true);
    await w.more('更正金額或日期', '其他：2027-01 租金');
    await w.fill({ '正確的金額（元）': '22000' });
    await w.press('更正');
    w.expect('更正租金', (await w.facts()).left, f.left + 22000);
    await w.more('這筆不該記', '其他：2027-01 租金');
    await w.press('這一筆不算');
    await same(w, '記租金', f);
    await at(w, '/money/new');
    await w.fill({ 項目: '火險', '金額（元）': '2400', 哪一天: '2027-02-01' });
    await w.pick('類別', '持有的支出');
    await w.press('記下來');
    await w.see('還沒到這一天');
    await w.fill({ 哪一天: '2026-12-20' });
    await w.press('記下來');
    await w.more('放收據', '其他：2026-12-20 火險');
    await w.press('放好');
    await w.see('還沒放收據');
    await w.file('收據', '火險收據.pdf');
    await w.press('放好');
    await w.more('這筆不該記', '其他：2026-12-20 火險');
    await w.press('這一筆不算');
    await same(w, '記一筆', f, 1);
    await at(w, '/docs');
    await w.press('放一份文件');
    await w.fill({ 這是什麼: '火險保單' });
    await w.file('檔案', '保單.pdf');
    await w.press('放好');
    await w.press('看內容：火險保單');
    await w.press('拿掉這份');
    await same(w, '放文件', f, 1);
  },
  搬走與結清: async (w) => {
    await w.start('出租中');
    await w.press('記下收到租金：3 樓');
    await w.press('記下來');
    await at(w, '/rent/Lu3');
    const f = await w.facts();
    await w.more('承租人要搬走');
    await w.choose('雙方說好提早搬');
    await w.fill({ 最後一天: '2028-01-01' });
    await w.press('記下來');
    await w.see('租約只到 2027-06-30');
    await w.fill({ 最後一天: '2027-01-20' });
    await w.press('記下來');
    await w.more('承租人不搬了');
    await w.choose('記錯了，也還沒通知過對方');
    await w.fill({ 哪裡記錯: '記成別的承租人' });
    await w.press('送出');
    await same(w, '承租人要搬走', f);
    await w.more('承租人要搬走');
    await w.choose('雙方說好提早搬');
    await w.fill({ 最後一天: '2027-01-20' });
    await w.press('記下來');
    await w.more('承租人不搬了');
    await w.choose('說好要搬，現在改成不搬，寄信請林小姐同意');
    await w.press('送出');
    await w.shot('等同意不搬');
    await w.more('不用問了，照原本搬');
    await w.press('收回');
    await w.more('承租人不搬了');
    w.expect('通知過對方，就不能當成記錯', await w.page.getByLabel('記錯了，也還沒通知過對方', { exact: true }).isDisabled());
    await w.press('取消');
    await w.press(/快轉到 2027-01-20/);
    await w.press('記下搬走');
    await w.press('送出');
    await w.more('更正：還沒搬走');
    await w.press('收回點交');
    await same(w, '搬走', { ...f, left: f.left + 20000 }); // 走到 1 月 20 日，中間 4 樓收了一期
    await goOut(w);
    w.expect('確認之後不能取消搬走', await w.page.getByRole('button', { name: /更正：還沒搬走/ }).count(), 0);
    const g = await w.facts();
    await w.press('退押金並結清');
    await w.fill({ '扣修理費（元）': '3000', 修理什麼: '換鎖' });
    await w.press('記下退還並結清');
    w.expect('扣下的算收入', (await w.facts()).left, g.left + 3000 - 7806); // 收了 1 月整月 22,000，住 20／31 天，退 7,806
    await w.press('更正結清的金額');
    await w.press('更正');
    await w.see('和原本的金額一樣');
    await w.fill({ '扣修理費（元）': '1000' });
    await w.press('更正');
    await w.see('押金也處理好了');
    await w.shot('更正結清的金額', true);
    const h = await w.facts();
    w.expect('更正金額後，仍是結清', [h.left, h.deps, h.use], [g.left + 1000 - 7806, g.deps.filter((d) => d[0] !== '3 樓'), g.use]);
  },
  續約: async (w) => {
    await w.start('租約快到期');
    await at(w, '/rent/Lu4');
    if (await w.page.getByRole('button', { name: '記下收到租金', exact: true }).count()) {
      await w.press('記下收到租金');
      await w.press('記下來');
    }
    const f = await w.facts();
    await w.press('續約或換承租人');
    await w.choose('和王先生續約');
    await w.press('下一步');
    await w.fill({ 開始日: '2027-02-20' });
    await w.press('存好，下一步');
    await w.see('上一份租到 2027-02-28');
    await w.fill({ 開始日: '2027-03-01', '押金（元）': '30000' });
    await w.press('存好，下一步');
    await w.press('簽名並寄出');
    await w.press('簽名並寄出');
    await w.press('快轉到對方簽好名').catch(() => {});
    await w.more('不租了，解除租約');
    await w.fill({ 為什麼: '王先生改變主意' });
    await w.press('寄給王先生同意');
    await w.press('快轉到承租人同意');
    await at(w, '/rent/Lu4');
    await w.press('續約或換承租人');
    await w.choose('和王先生續約');
    await w.press('下一步');
    await w.press('先離開');
    await w.more('先不續約');
    await w.press('先不續約');
    await same(w, '續約', f, 2); // 解除的續約與解除紀錄留著
    // 押金變少，退差額；上一份欠租時續約接不上
    await w.press('續約或換承租人');
    await w.choose('和王先生續約');
    await w.press('下一步');
    await w.fill({ '押金（元）': '30000' });
    await w.press('存好，下一步');
    await w.press('簽名並寄出');
    await w.press('簽名並寄出');
    await w.press('快轉到對方簽好名');
    await w.press(/快轉到 2027-03-01/);
    await w.press('記下收到租金');
    await w.press('記下來');
    await w.press('記下退還押金差額');
    await w.press('記下來');
    w.expect('退差額後的押金', (await w.facts()).deps.find((d) => d[0] === '4 樓'), ['4 樓', '你', 30000]);
    // 退過差額之後搬走、結清、再更正金額：退過的差額不會變回在你手上
    await w.more('承租人要搬走');
    await w.choose('雙方說好提早搬');
    await w.fill({ 最後一天: await w.today() });
    await w.press('記下來');
    await goOut(w);
    const g = await w.facts();
    await giveBack(w);
    await fixBack(w, { '扣修理費（元）': '1000', 修理什麼: '換燈' });
    const h = await w.facts();
    w.expect('退過差額又更正結清', [h.left - g.left, h.deps.filter((d) => d[0] === '4 樓')], [1000 - 19355, []]); // 03-01 只住一天：20,000 收了整月，退 19,355
  },
  補上的租約: async (w) => {
    await w.start('剛登錄');
    await at(w, '');
    const f = await w.facts();
    const old = { 承租人姓名: '周小姐', 結束日: '2027-05-31', '每月租金（元）': '22000', '押金（元）': '44000' };
    await at(w, '/existing/u3');
    await w.fill({ ...old, 開始日: '2027-06-01' });
    await w.press('存好');
    await w.see('還沒開始的，請回去按「出租」'); // 檔案選填，沒有書面也能補登
    await w.file('租約的檔案', '手寫租約.jpg');
    await w.fill({ 開始日: '2026-06-01', 結束日: '2027-05-31', '押金（元）': '4000' });
    await w.press('存好');
    await w.press('看租約：3 樓出租');
    await w.more('更正：這份租約填錯了');
    await w.press('拿掉重填');
    await w.see('請重新填');
    await same(w, '補租約', f);
    await at(w, '/existing/u3');
    await w.fill({ ...old, 開始日: '2026-06-01' });
    await w.file('租約的檔案', '手寫租約.jpg');
    await w.press('存好');
    w.expect('重填後的押金', (await w.facts()).deps, [['3 樓', '你', 44000]]);
  },
  欠租從押金抵: async (w) => {
    await w.start('出租中');
    const f = await w.facts();
    await at(w, '/rent/Lu3');
    await w.more('承租人要搬走');
    await w.choose('雙方說好提早搬');
    await w.fill({ 最後一天: '2027-01-20' });
    await w.press('記下來');
    await w.day(/2027-01-20|3 樓/);
    await goOut(w);
    const g = await w.facts();
    await w.press('退押金並結清');
    await w.fill({ '從押金抵租金（元）': '1000' });
    await w.press('記下退還並結清');
    await w.see('還沒填');
    const owed = g.left; // 先記住抵租金前的收支
    await w.shot('欠租從押金抵');
    await w.press('取消');
    await w.press('退押金並結清');
    await w.press('記下退還並結清');
    const h = await w.facts();
    w.expect('抵掉的租金算進收支，押金退清', [h.left > owed, h.deps.some((d) => d[0] === '3 樓'), f.deps.length], [true, false, 2]);
    await w.press('更正結清的金額');
    await w.fill({ '從押金抵租金（元）': '0', '租金沒收齊，為什麼先結清': '說好下個月匯' });
    await w.press('更正');
    w.expect('改成不抵租金', (await w.facts()).left, g.left);
  },
  交還項目: async (w) => {
    await w.start('代管中');
    await w.press('記下業者交來租金');
    await w.press('記下來');
    await w.more('提早結束委託');
    await w.fill({ 做到哪一天: '2027-01-31' });
    await w.press('記下來');
    await w.day(/3 樓委託結束的隔天/);
    const f = await w.facts();
    for (const [open, title] of [['記下收到契約與點交文件', '契約與點交文件'], ['記下收到鑰匙', '鑰匙']]) {
      await w.press(open);
      await w.press('記下來');
      await w.press(`更正：${title}`);
      await w.press('拿掉紀錄');
      await w.page.getByRole('button', { name: open }).waitFor();
    }
    await same(w, '交還項目', f);
  },
  委託: async (w) => {
    await w.start('代管中');
    const f = await w.facts();
    await w.press('記下業者交來租金');
    await w.press('記下來');
    await w.more('更正：還沒收到租金');
    await w.press('拿掉紀錄');
    await w.see('還有 20,000 元沒交給你');
    await w.more('提早結束委託');
    await w.fill({ 做到哪一天: '2027-01-10' });
    await w.press('記下來');
    await w.more('更正：照原本的日子結束');
    await w.press('改回管到 2027-06-30');
    await same(w, '提早結束委託', f);
    await w.more('提早結束委託');
    await w.fill({ 做到哪一天: '2027-01-10' });
    await w.press('記下來');
    await w.day(/3 樓委託結束的隔天/);
    await w.press(/^記下業者交來押金/);
    await w.press('記下來');
    w.expect('押金交回', (await w.facts()).deps.find((d) => d[0] === '3 樓'), ['3 樓', '你', 44000]);
    await w.press('更正：押金');
    await w.press('拿掉紀錄');
    await same(w, '押金交回', f);
    await w.home();
    await w.press('委託代管');
    await w.choose('4 樓');
    await w.press('開始找業者');
    await w.press('填寫委託契約');
    await w.press('存好，下一步');
    await w.see('還沒填業者名稱。');
    await w.fill({ 業者名稱: '安心代管', '業者 Email': 'agent@example.com', 開始日: '2027-02-01', '每月代管費（元）': '2000' });
    await w.press('存好，下一步');
    await w.press('簽名並寄出');
    await w.press('簽名並寄出');
    await w.press('收回委託契約');
    await w.press('收回委託契約');
    await w.press('先不委託');
    await w.press('先不委託');
    await same(w, '開始委託', f);
  },
  賣房: async (w) => {
    await w.start('準備賣');
    const f = await w.facts();
    await w.press('記下簽了買賣契約');
    await w.press('記下來');
    await w.press('更正：沒有要賣了');
    await w.press('拿掉紀錄');
    await same(w, '買賣契約', f);
    await w.press('記下簽了買賣契約');
    await w.press('記下來');
    for (const [open, ok, title, back] of [['記下已通知', '記下來', '書面通知承租人換出租人', '改回還沒通知'], ['記下辦好了', '記下來', '還清房貸，取消抵押', '改回還沒還清']]) {
      await w.press(open);
      await w.press(ok);
      await w.press(`更正：${title}`);
      await w.press(back);
    }
    await same(w, '通知與塗銷', f, 1);
    await w.press('記下過戶');
    await w.press('記下過戶');
    await w.press('記下交給買方：4 樓押金');
    await w.press('記下來');
    // 做不到就先說明，不讓人按了才知道
    w.expect('押金交出去後，不能取消過戶', await cantUndo(w));
    await w.see('先到「押金」更正那一筆');
    await w.shot('先說明-要先更正押金');
    await w.press('更正：4 樓押金');
    await w.press('拿掉紀錄');
    await w.press('更正：還沒過戶');
    await w.press('改回還沒過戶');
    await same(w, '過戶', f, 1);
    // 過戶以後別的頁只能看
    await w.press('記下過戶');
    await w.press('記下過戶');
    for (const h of ['/money', '/docs', '/rent/Lu3', '/mandate/M3', '/matters']) {
      await at(w, h);
      await w.check(`賣掉後 ${h}`);
      for (const b of [...(h === '/money' ? [] : ['記一筆']), '放一份文件', '記下收到租金']) if (await w.page.getByRole('button', { name: b, exact: true }).or(w.page.getByRole('link', { name: b, exact: true })).count()) w.bad(`賣掉後 ${h} 還有「${b}」`);
    }
  },
};
const back = picked(BACK).map(([name, go]) => async () => {
  const w = await open(1280, `退回-${name}`);
  await go(w).catch((e) => { throw Object.assign(e, { stack: `退回-${name} ${e.stack}` }); });
  await w.close();
});

/* ---------- 同一件事換不同的先後順序，每一步各頁都要對得起來 ---------- */
/** 賣房頁某個分頁裡的一張表，每一列的文字。 */
const rows = async (w, tab, name) => {
  await w.tab(tab);
  return w.page.evaluate((k) => [...document.querySelectorAll(`[data-slot="sheet"][data-name="${k}"] tbody tr`)].map((r) => [...r.cells].map((c) => c.innerText.replace(/\s+/g, ' ').trim())), name);
};
const left = (text) => Number(text.match(/還有 (\d+) 件要交接/)?.[1] ?? 0);
/** 待辦一律全部列出；賣掉這棟辦好的超過 8 列時收成「看辦好的 N 件」：展開再數。 */
const allLines = async (w) => { const b = w.page.getByRole('button', { name: /^看(全部|辦好的) \d+ 件$/ }); if (await b.count()) await b.first().click(); };
/** 待辦標題旁寫的那一句。主頁「N 件」；賣掉這棟「還有 N 件，辦好 M 件」「都辦好了」「都辦完了」。沒寫就是空字串。 */
const todoSaid = (w) => w.page.evaluate(() => (document.querySelector('section[data-part="待辦"] h2 + span')?.innerText ?? '').replace(/\s+/g, ' ').trim());
/** 那一句說還有幾件沒辦。讀不懂的寫法回傳 -1，和任何列數都對不上。 */
const saidLeft = (said) => (/^還有 \d+ 件(，辦好 \d+ 件)?$/.test(said) ? Number(said.match(/^還有 (\d+) 件/)[1]) : ['都辦好了', '都辦完了'].includes(said) ? 0 : -1);
/** 賣掉這棟「走到哪一步」那一行，現在在哪一步（等過戶、交接給買方）。都走完了就是空字串。 */
const stepNow = (w) => w.page.evaluate(() => (document.querySelector('[data-part="走到哪一步"] [aria-current="step"]')?.innerText ?? '').replace(/\s+/g, ' ').replace(/^現在：/, '').trim());
/** 賣掉這棟待辦標題旁的件數：過戶之後還要交接幾件。 */
const leftIs = async (w, count) => w.expect('待辦標題旁：還要交接幾件', [await stepNow(w), saidLeft(await todoSaid(w))], ['交接給買方', count]);
/** 「更正：還沒過戶」收在過戶登記分頁的「⋯」裡：那一項不能按。原因直接寫在分頁上，另外用 see 看。 */
const cantUndo = async (w) => {
  await w.tab('過戶登記');
  await w.page.getByRole('button', { name: '其他：所有權移轉登記', exact: true }).click();
  const off = await w.page.getByRole('menuitem', { name: /^更正：還沒過戶/ }).getAttribute('aria-disabled');
  await w.page.keyboard.press('Escape');
  await w.page.getByRole('menu').waitFor({ state: 'detached' });
  return off === 'true';
};
/** 主頁「現金帳」頁籤的關鍵數字：名稱（收入扣掉支出）和值。要先開那個頁籤才畫得出來。 */
const figure = (w) => w.page.evaluate(() => (document.querySelector('[data-slot="key-figure"]')?.innerText ?? '').split('\n').map((x) => x.trim()).filter(Boolean));
/** 現金帳合計、押金在誰手上、每層誰在用、待辦件數：每一頁說的都要一樣。回傳這一步的四項。 */
async function agree(w, what) {
  const path = await w.page.evaluate(() => location.hash);
  const f = await w.facts(); // 現金帳每列加起來等於合計、文件份數對得上，在這裡面核對
  const n = (x) => Number(String(x).replace(/[^\d]/g, '') || 0);
  const body = async (h) => { await at(w, h); await allLines(w); return (await w.page.locator('[data-scroll-region]').innerText()).replace(/\u00a0/g, ' '); };
  const total = f.deps.reduce((a, d) => a + d[2], 0);
  w.expect(`${what}：資產頁的押金＝現金帳的押金`, n(f.door.replace(/\u00a0/g, ' ').match(/押金 ([\d,]+)/)?.[1] ?? 0), total);
  // 主頁「現金帳」頁籤的「收入扣掉支出」＝現金帳那一頁的合計（原本是頁首的「剩多少」）
  await at(w, '');
  await w.tab('現金帳');
  const top = await figure(w);
  w.expect(`${what}：主頁現金帳頁籤的關鍵數字是收入扣掉支出`, top[0], '收入扣掉支出');
  if (top[1] !== '還沒有收支') w.expect(`${what}：主頁的收入扣掉支出＝現金帳的合計`, (/^\s*[-−]/.test(top[1]) ? -1 : 1) * n(top[1]), f.left);
  // 頁首右邊也寫同一個數字（沒有收支時不寫）：一樣要等於現金帳的合計。第三棒以前寫在地址那一行的最後
  const line = w.page.locator('[data-slot="page-heading"] [data-slot="money-line"]');
  const head = (await line.count()) ? (await line.innerText()).replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').match(/^(?:從持有到現在|持有期間)，收入扣掉支出 ([-−]?[\d,]+) 元(?: 其中 [\d,]+ 元還在.+那裡)?$/)?.[1] : undefined;
  w.expect(`${what}：頁首有沒有寫收入扣掉支出`, head !== undefined, top[1] !== '還沒有收支');
  if (head !== undefined) w.expect(`${what}：頁首的收入扣掉支出＝現金帳的合計`, (/^[-−]/.test(head) ? -1 : 1) * n(head), f.left);
  // 第三棒新寫的數字（現金帳的加減、每月租金、押金逐筆、例行帳合成一筆）：和別頁的原始紀錄自己加的比
  w.bads(what, (await compareNumbers(w.page)).bad);
  const house = await body('');
  const sold = house.includes('以前持有的');
  if (!sold) w.expect(`${what}：主頁的待辦，件數＝列數`, n((await todoSaid(w)).match(/^(\d+) 件$/)?.[1] ?? 0), await w.page.evaluate(() => document.querySelector('section[data-part="待辦"]').querySelectorAll('[role=listitem]').length));
  await body('/sale');
  const said = await todoSaid(w);
  const step = await stepNow(w);
  const open = await w.page.evaluate(() => document.querySelectorAll('[role=listitem][data-done=false]').length);
  const units = await rows(w, '單位', 'units');
  const all = await rows(w, '押金', 'deposits');
  const deps = all.filter((x) => x[2] !== '交給買方了').map((x) => [x[0], x[2].split('保管')[0], n(x[3])]);
  w.expect(`${what}：賣房頁的押金＝現金帳的押金`, deps, f.deps.map((d) => [d[0].replace(/\s+/g, ' '), d[1], d[2]]));
  const count = (k) => n(f.use.match(new RegExp(`(?:^|、)${k} (\\d+)`))?.[1] ?? 0);
  if (!sold) {
    w.expect(`${what}：賣房頁的每一層＝誰在用`, [units.filter((x) => x[1] === '交屋前要搬空').length, units.filter((x) => ['租約跟著房子', '買方可以不接', '還要確認', '等承租人確認搬走'].includes(x[1])).length], [count('自己住') + count('借人') + count('借人過期還沒還'), count('出租') + count('租期過了還沒搬') + count('租期滿了還住著')]);
    // 等過戶（走到哪一步停在「等過戶」）：待辦標題旁寫的還有幾件＝還沒辦的列數
    if (step === '等過戶') w.expect(`${what}：賣房頁還沒辦的件數＝列數`, saidLeft(said), open);
    // 多核對：主頁「簽了買賣契約，等過戶」那一件待辦寫的「還有 N 件沒辦」，也是同一個數字
    if (step === '等過戶') w.expect(`${what}：主頁寫的賣掉還有幾件沒辦＝賣房頁還沒辦的列數`, Number(house.match(/還有 (\d+) 件沒辦。過戶之後，回來記下日期。/)?.[1] ?? -1), open);
  } else {
    const homeLeft = left(house);
    const saleLeft = saidLeft(said);
    const matters = await body('/matters');
    w.expect(`${what}：三個地方的待交接件數`, [homeLeft, left(matters)], [saleLeft, saleLeft]);
    // 每一件沒辦的，按鈕都在它自己那一列；買方接不接手兩個答案在一起，黑色按鈕不替他選；不會又說還有又說沒有
    await at(w, '/sale');
    await allLines(w);
    w.bads(what, await w.page.evaluate(() => {
      const t = (el) => el.innerText.replace(/\s+/g, ' ').trim();
      const acts = (el) => [...el.querySelectorAll('button:not([data-row-menu]), a')].filter((b) => !b.disabled).map(t);
      const bad = [];
      for (const r of document.querySelectorAll('section[data-part="待辦"] [role=listitem][data-done=false]')) {
        // 還在等業者或承租人的押金，沒有屋主現在能按的，不算漏
        if (!acts(r).length && !/等買方決定|等承租人確認/.test(t(r))) bad.push(`「${t(r)}」那一列沒有按鈕`);
        if (/接不接手/.test(t(r)) && acts(r).filter((x) => /接手$/.test(x)).length !== 2) bad.push(`「${t(r)}」沒有兩個答案`);
      }
      // 黑色按鈕不管在哪裡，都不得是接手或不接手
      const main = document.querySelector('[data-scroll-region] [data-slot=button][data-variant=default]');
      if (main && /接手/.test(t(main))) bad.push('黑色按鈕替買方選了接手');
      const part = document.querySelector('section[data-part="待辦"]');
      if (part && /還有 \d+ 件/.test(t(part.querySelector('h2 + span') ?? part.querySelector('h2'))) && t(part).includes('沒有待辦。')) bad.push('說還有要交接的，又說沒有待辦');
      return bad;
    }));
    // 過戶之後，待辦、押金、等買方決定的都列在同一張清單：標題旁的件數＝還沒辦的列數
    w.expect(`${what}：待交接件數＝還沒辦的列數`, saleLeft, open);
  }
  // 多核對：標題旁寫的「辦好 M 件」＝清單上辦好的列數（收起來的先展開）
  if (/^還有/.test(said)) {
    await at(w, '/sale');
    await allLines(w);
    w.expect(`${what}：賣房頁辦好的件數＝列數`, n(said.match(/辦好 (\d+) 件$/)?.[1] ?? 0), await w.page.evaluate(() => document.querySelectorAll('section[data-part="待辦"] [role=listitem][data-done=true]').length));
  }
  await w.page.evaluate((h) => (location.hash = h), path);
  await w.page.waitForTimeout(100);
  return { ...f, units, left: f.left };
}
const goOut = async (w, day) => {
  await w.press('記下搬走');
  if (day) await w.fill({ 哪一天搬走: day });
  await w.press('送出');
  await w.press('快轉到承租人確認');
};
const fixBack = async (w, values) => {
  const name = '更正結清的金額';
  await ((await w.page.getByRole('button', { name, exact: true }).count()) ? w.press(name) : w.more(name));
  await w.fill(values);
  await w.press('更正');
};
const giveBack = async (w, values = {}) => {
  await w.press('退押金並結清');
  await w.fill(values);
  await w.press('記下退還並結清');
};
const sign2 = async (w, day) => {
  await at(w, '/sale');
  await w.press('記下簽了買賣契約');
  if (day) await w.fill({ 哪一天簽的: day });
  await w.press('記下來');
};
const over = async (w, day) => {
  await at(w, '/sale');
  await w.press('記下過戶');
  if (day) await w.fill({ 登記完成日: day });
  await w.press('記下過戶');
};
const undoOver = async (w) => {
  await at(w, '/sale');
  await w.press('更正：還沒過戶');
  await w.press('改回還沒過戶');
};
const leaving = async (w, unit, day) => {
  await at(w, `/rent/${unit}`);
  await w.more('承租人要搬走');
  await w.choose('雙方說好提早搬');
  await w.fill({ 最後一天: day });
  await w.press('記下來');
};
/** 4 樓續約簽好，2 月租金沒收，續約 2027-03-01 開始。停在上一份租約。 */
const lateRenew = async (w) => {
  await w.start('租約快到期');
  await w.press('續約或換承租人：4 樓');
  await w.choose('和王先生續約');
  await w.press('下一步');
  await w.press('存好，下一步');
  await w.press('簽名並寄出');
  await w.press('簽名並寄出');
  await w.press('快轉到對方簽好名');
  await at(w, '/rent/Lu4');
  await w.more('這筆不該記', '其他：2027-02 租金');
  await w.press('這一筆不算');
  await w.day(/2027-03-01/);
  await at(w, '/rent/Lu4');
};
const fourth = (f) => f.units.filter((x) => x[0] === '4 樓').map((x) => x[1]);
const ORDER = {
  '搬走-到期當天全部辦完': async (w) => {
    await w.start('租約快到期');
    await w.press('續約或換承租人：4 樓');
    await w.choose('王先生不續租，先不找人');
    await w.press('下一步');
    await w.day(/2027-02-28/);
    await agree(w, '到期當天');
    await at(w, '/rent/Lu4');
    await goOut(w);
    await agree(w, '搬走');
    await giveBack(w);
    await agree(w, '結清');
    await sign2(w);
    const before = await agree(w, '簽買賣契約');
    await over(w);
    const f = await agree(w, '過戶');
    w.expect('4 樓已經搬走', [fourth(before), fourth(f), f.use], [['空屋'], ['空屋'], before.use]);
    await w.unseen('買方選擇接手');
    await w.shot('同一天搬走又過戶', true);
  },
  '搬走-過期後更正再重做': async (w) => {
    await w.start('租約快到期');
    await sign2(w);
    await w.day(/租期滿了，王先生還住著/);
    await at(w, '/rent/Lu4');
    await askOut(w);
    const a = await agree(w, '過期沒搬');
    w.expect('還沒搬時', fourth(a), ['買方可以不接']);
    await w.press('記下搬走');
    await w.press('送出');
    const b0 = await agree(w, '送出搬走點交，還沒確認');
    w.expect('還沒確認時', [fourth(b0), b0.use], [['等承租人確認搬走'], a.use]);
    await w.more('更正：還沒搬走');
    await w.press('收回點交');
    w.expect('取消搬走', fourth(await agree(w, '取消搬走')), ['買方可以不接']);
    await goOut(w, '2027-02-28');
    const b = await agree(w, '補記昨天搬走');
    w.expect('確認之後', fourth(b), ['空屋']);
    await giveBack(w);
    await fixBack(w, { '扣修理費（元）': '2000', 修理什麼: '換鎖' });
    w.expect('更正結清', (await agree(w, '更正結清')).left, b.left + 2000);
    await over(w);
    const c = await agree(w, '過戶');
    w.expect('過戶後', [fourth(c), c.use], [['空屋'], b.use]);
    await undoOver(w);
    await agree(w, '取消過戶');
    await over(w);
    w.expect('再過戶', fourth(await agree(w, '再過戶')), ['空屋']);
  },
  '搬走-隔天才過戶': async (w) => {
    await w.start('租約快到期');
    await leaving(w, 'Lu4', '2027-02-01');
    await goOut(w);
    await giveBack(w);
    const a = await agree(w, '搬走結清');
    await w.day(/下一次收租日|過一個月/);
    await sign2(w, '2027-02-10');
    await over(w, '2027-03-01');
    const b = await agree(w, '一個月後過戶');
    w.expect('4 樓', [fourth(b), a.use, b.use], [['空屋'], '自己住 1、借人 1、出租 1、沒有人用 1', '自己住 1、借人 1、出租 1、沒有人用 1']);
  },
  '補記-不合理的日期': async (w) => {
    await w.start('租約快到期');
    await at(w, '/rent/Lu3');
    await w.more('承租人要搬走');
    await w.choose('雙方說好提早搬');
    await w.fill({ 最後一天: '2027-02-01' });
    await w.press('記下來');
    await w.press('記下搬走');
    for (const [day, why] of [['2027-02-02', '還沒到這一天'], ['2026-06-30', '2026-07-01 才入住']]) {
      await w.fill({ 哪一天搬走: day });
      await w.press('送出');
      await w.see(why);
    }
    await w.shot('補記搬走-不合理');
    await w.press('取消');
    await at(w, '/sale');
    await w.press('記下簽了買賣契約');
    await w.fill({ 哪一天簽的: '2020-01-01' });
    await w.press('記下來');
    await w.see('才登錄');
    await w.fill({ 哪一天簽的: '2027-01-15' });
    await w.press('記下來');
    await w.press('記下過戶');
    for (const [day, why] of [['2027-01-10', '2027-01-15 才簽'], ['2027-01-20', '過戶不能比它早'], ['2027-02-03', '還沒到這一天']]) {
      await w.fill({ 登記完成日: day });
      await w.press('記下過戶');
      await w.see(why);
    }
    await w.shot('補記過戶-不合理');
    await w.press('取消');
    await agree(w, '全部取消之後');
    // 自己住、借用搬走也能補記
    await w.home();
    await w.press('記下搬走：1 樓');
    await w.fill({ 哪一天搬走: '2027-01-25' });
    await w.press('記下搬走');
    await w.see('空了 7 天');
  },
  '樣子-搬空塗銷都在過戶當天': async (w) => {
    await w.start('準備賣');
    await sign2(w);
    await w.press('記下搬走：1 樓');
    await w.press('記下搬走');
    await agree(w, '1 樓搬空');
    await w.press('記下辦好了');
    await w.press('記下來');
    const f = await agree(w, '塗銷');
    // 四項現況在主頁的「登記」分頁；賣掉之後在「賣掉以前」分頁。找「誰的」開頭的那一組
    const look = async (title) => { await w.home(); await w.tab(title); return w.page.evaluate(() => [...[...document.querySelectorAll('[data-slot="tabs-content"][data-state="active"] dl')].find((x) => x.querySelector('dt')?.innerText === '誰的').querySelectorAll('dd')].map((x) => x.innerText.replace(/\u00a0/g, ' ').replace(/。謄本超過 .*$/, ''))); }; // 舊謄本的提醒只在還持有時寫
    const was = await look('登記');
    await over(w);
    const g = await agree(w, '過戶');
    w.expect('停在過戶前一刻', [await look('賣掉以前'), g.use], [was, f.use]);
    await w.shot('賣掉以前的樣子', true);
    // 過戶之後才辦的，不會回頭改
    await at(w, '/sale');
    await w.page.getByRole('button', { name: /^記下.*搬走/ }).first().click();
    await w.press('記下搬走');
    w.expect('過戶後有人搬走，以前的樣子不變', await look('賣掉以前'), was);
    await agree(w, '過戶後 2 樓搬走');
  },
  '樣子-過戶後才塗銷再取消重來': async (w) => {
    await w.start('準備賣');
    await sign2(w);
    const f = await agree(w, '簽買賣契約');
    await over(w);
    await w.press('記下辦好了');
    await w.press('記下來');
    await w.home();
    await w.see('有房貸抵押，沒有查封');
    await agree(w, '過戶後塗銷');
    await undoOver(w);
    await w.home();
    await w.see('房貸抵押已取消（塗銷），沒有查封');
    await agree(w, '取消過戶');
    await over(w);
    await w.home();
    await w.see('房貸抵押已取消（塗銷），沒有查封');
    w.expect('誰在用', (await agree(w, '再過戶')).use, f.use);
  },
  '樣子-入住當天過戶': async (w) => {
    await w.start('剛登錄');
    await at(w, '');
    await w.press('出租 3 樓');
    await w.press('開始出租');
    await sign(w, { ...RENT, 開始日: '2027-01-05', '每月租金（元）': '20000', '押金（元）': '40000' });
    await w.press('記下收到押金');
    await w.press('記下來');
    await w.press('快轉到 2027-01-05');
    await comeIn(w);
    await sign2(w);
    const f = await agree(w, '入住當天簽約');
    await over(w);
    const g = await agree(w, '入住當天過戶');
    w.expect('出租中的 3 樓還在', [g.use, f.use], ['出租 1、還沒登記 3', '出租 1、還沒登記 3']);
  },
  '代管費-每月交和幾個月交一次': async (w) => {
    await w.start('代管中');
    const pay = async (rents, net) => { await w.press('記下業者交來租金'); await w.see(`代收 ${rents} 期租金 ${(22000 * rents).toLocaleString('en-US')} 元，業者記了代管費 ${(2000 * rents).toLocaleString('en-US')} 元，要交給你 ${net.toLocaleString('en-US')} 元`); await w.press('記下來'); await agree(w, `交來 ${rents} 期`); };
    await agree(w, '起點');
    await pay(1, 20000);
    await w.more('更正：還沒收到租金');
    await w.press('拿掉紀錄');
    await agree(w, '取消交來');
    await pay(1, 20000);
    await w.day('過一個月');
    await agree(w, '一個月後');
    await w.see('還有 22,000 元沒交給你');
    await w.press('快轉到安心代管記下 2027-02 代管費');
    await w.see('還有 20,000 元沒交給你');
    await agree(w, '業者記了二月的代管費');
    await w.day('過一個月');
    await w.press('快轉到安心代管記下 2027-03 代管費');
    await pay(2, 40000);
    await w.shot('交來的明細', true);
    await w.page.getByRole('button', { name: /^看明細：.*2027-02、2027-03/ }).click();
    await w.see('2027-03-10，3 樓代管費，2027-03，業者記的 2,000 元');
    await w.shot('交來的明細-看明細');
    await w.press('看完了');
  },
  // 多的一組：主頁待辦第一件現在能直接記業者交來的錢（原本只能到委託頁記）。和到委託頁記的結果要一樣，記錯了能就地改回來
  '代管費-在主頁直接記，記錯改回來': async (w) => {
    await w.start('代管中');
    await w.home();
    const four = (f) => [f.left, f.deps, f.use, f.docs];
    const a = await agree(w, '起點');
    const name = '記下收到 20,000 元：3 樓委託代管';
    await w.see('代收 3 樓 2027-01 的租金 22,000 元，已經減掉代管費 2,000 元。收到之後再記。');
    await w.press(name);
    // 對話框就是委託頁那一個：金額怎麼來的，寫得一樣
    await w.see('代收 1 期租金 22,000 元，業者記了代管費 2,000 元，要交給你 20,000 元');
    await w.press('記下來');
    await w.see('記下安心代管交來 20,000 元。');
    await w.see('現在沒有待辦。');
    // 記完當場看得到從什麼變成什麼；這一筆不影響收入扣掉支出，也要說為什麼不變
    await w.see('待辦從 1 件變成都辦好了。收入扣掉支出不變，業者代收的時候就算進去了。');
    await w.shot('主頁-記下業者交來的錢', true);
    // 第三棒：就在那一行按一下就改回來，不再另外問一次（賣掉、過戶那兩種才問）
    await w.press('記錯了，改回來');
    await w.see('改回來了，剛才那一筆不算。');
    await w.see('待辦從 0 件變成 1 件。');
    w.expect('改回來之後和記之前一樣', four(await agree(w, '改回來')), four(a));
    await w.home();
    w.expect('改回來之後，那一件待辦回來了', await w.page.getByRole('button', { name, exact: true }).count(), 1);
    await w.press(name);
    await w.press('記下來');
    const b = await agree(w, '主頁記下交來');
    await at(w, '/mandate/M3');
    await w.see('還沒交 0 元');
    // 同一筆改到委託頁記：四項都一樣
    await w.more('更正：還沒收到租金');
    await w.press('拿掉紀錄');
    await w.press('記下業者交來租金');
    await w.see('代收 1 期租金 22,000 元，業者記了代管費 2,000 元，要交給你 20,000 元');
    await w.press('記下來');
    await w.see('還沒交 0 元');
    w.expect('在主頁記和到委託頁記，結果一樣', four(await agree(w, '委託頁記下交來')), four(b));
  },
  '代管費-業者沒記就不減，記錯由業者更正': async (w) => {
    await w.start('剛登錄');
    await at(w, '');
    await w.press('委託代管');
    await w.choose('4 樓');
    await w.press('開始找業者');
    await sign(w, { 業者名稱: '安心代管', '業者 Email': 'agent@example.com', 開始日: '2027-01-01', '每月代管費（元）': '2000' }, '委託');
    await w.press('快轉到 2027-01-01');
    await w.day('過一個月');
    await agree(w, '空屋一個月');
    await w.home();
    await w.press('出租 4 樓');
    await w.press('開始出租');
    await sign(w, { ...RENT, 開始日: '2027-02-10', '每月租金（元）': '20000', '押金（元）': '0' });
    await w.press('快轉到 2027-02-10');
    await w.press('快轉到安心代管辦好入住');
    await agree(w, '業者辦好入住');
    await w.home();
    // 這一件待辦的按鈕改成直接記「記下收到 20,000 元」；要到委託頁，改按單位表 4 樓那一列的「看代管」
    await w.page.getByRole('link', { name: '看代管：4 樓委託代管' }).click();
    w.expect('沒有自動扣代管費', (await agree(w, '業者還沒記')).left, 20000);
    await w.press('記下業者交來租金');
    await w.see('代收 1 期租金 20,000 元，業者還沒記代管費，要交給你 20,000 元');
    await w.press('取消');
    await w.press('快轉到安心代管記下 2027-02 代管費');
    w.expect('業者記了才算', (await agree(w, '業者記了')).left, 18000);
    await w.pickResult('安心代管更正，拿掉最近一筆代管費').catch(() => w.press('安心代管更正，拿掉最近一筆代管費'));
    w.expect('業者更正', (await agree(w, '業者更正')).left, 20000);
    await w.press('快轉到安心代管記下 2027-02 代管費');
    await w.press('記下業者交來租金');
    await w.see('要交給你 18,000 元');
    await w.press('記下來');
    w.expect('交來之後收益不變', (await agree(w, '交來第一期')).left, 18000);
    await at(w, '/mandate/' + (await w.page.evaluate(() => location.hash)).split('/').at(-1));
    await w.see('代收 20,000 元，安心代管記的代管費 2,000 元，已經交給你 18,000 元，還沒交 0 元');
    await w.shot('業者代收-交清了', true);
  },
  '沒結清-照樣記過戶，之後由你結清': async (w) => {
    await w.start('準備賣');
    await sign2(w);
    await leaving(w, 'Lu4', '2027-01-10');
    await agree(w, '說好今天搬');
    await goOut(w);
    await agree(w, '搬走還沒結清');
    await at(w, '/sale');
    w.expect('沒結清時，記下過戶可以按', await w.page.getByRole('button', { name: '記下過戶', exact: true }).isEnabled());
    await w.see('你保管，要退給王先生');
    await w.press('記下過戶');
    await w.see('還沒辦：4 樓和王先生結清');
    await w.shot('沒結清-過戶時列出還沒辦的');
    await w.press('記下過戶');
    const h = await agree(w, '過戶');
    w.expect('押金兩筆都在', h.deps.length, 2);
    await at(w, '/sale');
    await w.see('4 樓和王先生結清');
    await w.shot('過戶後-還沒結清', true);
    await w.press('去結清：4 樓');
    await giveBack(w, { '扣修理費（元）': '3000', 修理什麼: '換鎖' });
    const g = await agree(w, '過戶後結清');
    // 1 月收了整月 20,000，住到 1/10：只算 10／31 天，退 13,548
    w.expect('仍由你結清', [g.left, g.deps], [h.left + 3000 - 13548, [['3 樓', '安心代管', 44000]]]);
    await at(w, '/rent/Lu4');
    await fixBack(w, { '扣修理費（元）': '1000' });
    w.expect('過戶後更正結清的金額', (await agree(w, '過戶後更正')).left, h.left + 1000 - 13548);
    await undoOver(w);
    await agree(w, '取消過戶');
  },
  '管到哪天-過戶前就記好': async (w) => {
    await w.start('準備賣');
    await sign2(w);
    await w.press('記下管到哪天');
    await w.fill({ 做到哪一天: '2027-01-31' });
    await w.press('記下來');
    // 辦好的排在還沒辦的後面，清單很長時先收起來；「好了」寫在這一列最前面
    const row = async () => { await allLines(w); return (await w.page.getByRole('listitem').filter({ hasText: '管到哪一天' }).innerText()).split('\n').filter(Boolean).slice(0, 3); };
    const want = ['好了', '3 樓決定安心代管管到哪一天', '管到 2027-01-31'];
    w.expect('過戶前', (await row()).map((x) => x.replace(/\s+/g, ' ')), want);
    await over(w);
    w.expect('過戶後仍然算數', (await row()).map((x) => x.replace(/\s+/g, ' ')), want);
    await leftIs(w, 9); // 原本 7 件，加上 3 樓、4 樓各一期照天數分給買方
    await agree(w, '過戶');
    await w.shot('過戶後-管到哪天還在', true);
    await at(w, '/matters');
    await w.see('做到 2027-01-31');
    await w.see('已過戶，還有 9 件要交接');
  },
  '續約-簽好又欠一期': async (w) => {
    await w.start('租約快到期');
    await w.press('續約或換承租人：4 樓');
    await w.choose('和王先生續約');
    await w.press('下一步');
    await w.press('存好，下一步');
    await w.press('簽名並寄出');
    await w.press('簽名並寄出');
    await w.press('快轉到對方簽好名');
    await at(w, '/rent/Lu4');
    await w.more('這筆不該記', '其他：2027-02 租金');
    await w.press('這一筆不算');
    await w.day(/2027-03-01/);
    await w.home();
    await w.unseen('王先生還沒搬');
    await w.see('還有 20,000 元租金沒收到。欠款不會因為續約消失');
    const f = await agree(w, '續約開始，上一份欠租');
    w.expect('誰在用', f.use, '自己住 1、借人 1、出租 2');
    w.expect('4 樓只列一列', fourth(f), ['租約跟著房子']);
    await w.shot('續約開始-上一份欠租', true);
    await at(w, '/rent/Lu4');
    await w.see('已續約，還有租金沒收');
    await w.shot('租約頁-續約又欠租', true);
    await sign2(w);
    await over(w);
    const g = await agree(w, '過戶');
    w.expect('過戶後 4 樓', fourth(g), ['租約跟著房子']);
    await at(w, '/sale');
    await w.unseen('等買方決定');
    await w.shot('過戶後-續約又欠租', true);
    await w.press('記下交給買方：4 樓押金');
    await w.press('記下來');
    await agree(w, '4 樓押金交出去');
    await at(w, '/sale');
    await w.press(/^去記租金：4 樓/);
    await w.see('這筆是你的');
    await w.press('記下收到租金');
    await w.press('記下來');
    w.expect('過戶後收到欠租', (await agree(w, '收到欠租')).left, g.left + 20000);
    await at(w, '/rent/Lu4');
    await w.more('這筆不該記', '其他：2027-02 租金');
    await w.press('這一筆不算');
    w.expect('記錯能更正', (await agree(w, '更正')).left, g.left);
  },
  '續約-欠租收齊才結束上一份': async (w) => {
    await w.start('租約快到期');
    await w.press('續約或換承租人：4 樓');
    await w.choose('和王先生續約');
    await w.press('下一步');
    await w.press('存好，下一步');
    await w.press('簽名並寄出');
    await w.press('簽名並寄出');
    await w.press('快轉到對方簽好名');
    await at(w, '/rent/Lu4');
    await w.more('這筆不該記', '其他：2027-02 租金');
    await w.press('這一筆不算');
    await w.day(/2027-03-01/);
    const f = await agree(w, '續約開始');
    await w.home();
    await w.page.getByRole('button', { name: '記下收到租金：4 樓' }).first().click();
    await w.press('記下來');
    const g = await agree(w, '收齊');
    w.expect('收到一期，押金合計不變', [g.left, g.deps, g.use], [f.left + 20000, f.deps, f.use]);
    await at(w, '/rent/Lu4');
    await w.see('已經續約，新的一份從 2027-03-01 開始');
    await w.see('40,000 元，轉到續約');
  },
  '欠租-搬走後和結清後補收': async (w) => {
    await w.start('租約快到期');
    await at(w, '/rent/Lu4');
    await w.more('這筆不該記', '其他：2027-01 租金');
    await w.press('這一筆不算');
    await leaving(w, 'Lu4', '2027-02-28');
    await w.day(/2027-02-28/);
    await at(w, '/rent/Lu4');
    await goOut(w);
    const f = await agree(w, '搬走');
    await w.see('還有 20,000 元租金沒收');
    await w.shot('搬走後-還能記租金', true);
    await w.press(/^記下收到租金/);
    await w.fill({ '收到多少（元）': '5000' });
    await w.press('記下來');
    w.expect('搬走後收到一部分', (await agree(w, '搬走後補收')).left, f.left + 5000);
    await w.press('退押金並結清');
    await w.fill({ '從押金抵租金（元）': '0', '租金沒收齊，為什麼先結清': '說好下個月匯', 哪一天退還: '2027-02-27' });
    await w.press('記下退還並結清');
    await w.see('2027-02-28 才搬走，退押金和結清不能更早');
    await w.shot('退押金日早於搬走日');
    await w.fill({ 哪一天退還: '2027-02-28' });
    await w.press('記下退還並結清');
    await agree(w, '結清還欠一萬五');
    await w.see('還有 15,000 元租金沒收');
    await w.shot('結清後-還能記租金', true);
    await w.press(/^記下收到租金/);
    await w.press('記下來');
    w.expect('結清後收齊', (await agree(w, '結清後補收')).left, f.left + 20000);
    await at(w, '/money');
    await w.see('4 樓租金，2027-01');
  },
  '欠租-委託以前就欠的': async (w) => {
    await w.start('出租中');
    await w.press('委託代管');
    await w.choose('3 樓');
    await w.press('開始找業者');
    await sign(w, { 業者名稱: '安心代管', '業者 Email': 'agent@example.com', 開始日: '2027-01-05', '每月代管費（元）': '2000' }, '委託');
    await w.press('快轉到 2027-01-05');
    const f = await agree(w, '委託開始');
    await w.home();
    await w.see('3 樓欠 2027-01 的租金 22,000 元，晚了 4 天');
    await w.see('這是委託安心代管以前的，由你自己收');
    await w.shot('代管中-以前欠的還看得到', true);
    await w.day('過一個月');
    const g = await agree(w, '業者代收下一期');
    w.expect('業者只收委託以後的，另有 4 樓自己收的一期；代管費沒有自動扣', g.left, f.left + 22000 + 20000);
    await w.home();
    await w.press('記下收到租金：3 樓');
    await w.press('記下來');
    const h = await agree(w, '補收委託以前的');
    w.expect('你收到的不扣代管費', h.left, g.left + 22000);
    await at(w, '/money');
    await w.see('在安心代管那裡，沒交給你');
    await w.shot('現金帳-業者手上多少', true);
  },
  '搬走-晚一個月補記': async (w) => {
    await w.start('租約快到期');
    await w.day(/2027-03-01/);
    await at(w, '/rent/Lu4');
    await askOut(w);
    await w.day('過一個月');
    await at(w, '/rent/Lu4');
    await goOut(w, '2027-03-10');
    await agree(w, '補記搬走');
    await w.see('王先生搬走，鑰匙交回');
    await w.see('送出搬走點交，寄給王先生確認');
    await w.press('看內容：4 樓還屋點交紀錄');
    await w.see('搬走日期：2027-03-10');
    await w.press('看完了');
    await w.shot('補記搬走-寫實際那天', true);
    await at(w, '/matters');
    await w.see('2026-03-01 到 2027-03-10');
  },
  '沒押金的新租約-件數': async (w) => {
    await w.start('準備賣');
    await leaving(w, 'Lu4', '2027-01-10');
    await goOut(w);
    await giveBack(w);
    await w.press('找下一位承租人');
    await w.press('開始找');
    await sign(w, { 承租人姓名: '李小姐', '承租人 Email': 'tenant@example.com', 開始日: '2027-01-20', '每月租金（元）': '20000', '押金（元）': '0' });
    await agree(w, '簽好還沒入住');
    await at(w, '/sale');
    await w.see('標「等買方同意」的，要先和買方說好');
    await w.see('通知林小姐');
    await sign2(w);
    await over(w);
    const f = await agree(w, '過戶');
    w.expect('4 樓等買方', fourth(f), ['等買方同意']);
    await at(w, '/sale');
    await w.see('通知林小姐。');
    await w.unseen('李小姐。通知以前');
    await at(w, '/sale');
    await w.see('買方接不接手');
    while (await w.page.getByRole('button', { name: /^記下(業者交來押金|交給買方|搬走|弟弟搬走|管到哪天|業者交來租金|已通知|辦好了|分給買方)|押金交給買方$/ }).count()) {
      const b = w.page.getByRole('button', { name: /^記下(業者交來押金|交給買方|搬走|弟弟搬走|管到哪天|業者交來租金|已通知|辦好了|分給買方)|押金交給買方$/ }).first();
      await b.click();
      const day = w.page.getByLabel('做到哪一天', { exact: true });
      if (await day.count()) await day.fill('2027-01-31');
      const box = w.page.getByRole('dialog').or(w.page.getByRole('alertdialog')).last();
      await box.getByRole('button').last().click();
      await w.page.waitForTimeout(120);
      await agree(w, '交接中');
      if (!(await w.page.evaluate(() => location.hash)).endsWith('/sale')) await at(w, '/sale');
    }
    await w.press(/^記下買方同意接手/);
    await w.press('記下來');
    // 買方同意接手了，才要通知這一位
    await agree(w, '買方接手');
    await at(w, '/sale');
    await w.see('通知李小姐。通知以前');
    await w.press('記下已通知');
    await w.see('已經書面通知李小姐了？');
    await w.press('記下來');
    await agree(w, '再通知一位');
    await at(w, '/sale');
    await w.see('交接都辦完了');
    w.expect('買方接手後，不能取消過戶', await cantUndo(w));
    await w.see('買方已經接手 4 樓的租約');
    await w.shot('先說明-買方接手後不能取消過戶', true);
    // 唯一一棟賣掉之後，登錄下一棟
    await w.page.evaluate(() => (location.hash = '/properties'));
    await w.page.waitForTimeout(100);
    await w.shot('賣掉之後的列表', true);
    await w.press('登錄不動產');
    w.expect('下一棟從空白開始', await w.page.getByLabel('地址', { exact: true }).inputValue(), '');
    await apply(w, { 怎麼稱呼它: '河邊公寓', 地址: '新北市板橋區文化路一段 1 號', 分成幾個單位: '1' });
    await w.see('河邊公寓');
    await w.press('快轉到核對完成');
    await w.press('之後再說');
    await w.page.evaluate(() => (location.hash = '/properties'));
    await w.page.waitForTimeout(100);
    await w.shot('兩棟的列表', true);
    await w.press('四層透天');
    await w.see('交接都辦完了');
    await agree(w, '回頭看賣掉的那棟');
    await w.page.evaluate(() => (location.hash = '/properties'));
    await w.page.waitForTimeout(100);
    await w.press('河邊公寓');
    // 主頁那一區原本叫「要處理的事」，現在叫「待辦」。只看字會撞到側欄的「我的待辦」，改看那一區的標題
    await todoPart(w).getByRole('heading', { name: '待辦', exact: true }).waitFor().catch(() => w.bad('看不到「待辦」那一區'));
  },
  '押金抵扣-三種去向': async (w) => {
    await w.start('剛登錄');
    await at(w, '');
    await w.press('出租 3 樓');
    await w.press('開始出租');
    await sign(w, { ...RENT, 開始日: '2027-01-05', 結束日: '2027-02-04', '每月租金（元）': '15000', '押金（元）': '30000' });
    await w.press('記下收到押金');
    await w.press('記下來');
    await w.press('快轉到 2027-01-05');
    await comeIn(w);
    await w.more('承租人要搬走');
    await w.choose('租約到期，不續租');
    await w.press('記下來');
    await agree(w, '欠一期租金');
    await w.day(/2027-02-04/);
    await goOut(w);
    const f = await agree(w, '搬走');
    w.expect('押金還在你手上', f.deps, [['3 樓', '你', 30000]]);
    const text = async () => (await w.page.locator('[data-scroll-region]').innerText()).replace(/\u00a0/g, ' ');
    const line = async (want) => w.expect('押金去了哪裡', (await text()).includes(want), true);
    await giveBack(w, { '從押金抵租金（元）': '15000', '扣修理費（元）': '5000', 修理什麼: '補牆' });
    await line('30,000 元：退還 10,000 元、抵租金 15,000 元、扣修理費 5,000 元');
    await w.shot('押金去了哪裡', true);
    w.expect('抵扣算收入', (await agree(w, '結清')).left, f.left + 20000);
    await fixBack(w, { '從押金抵租金（元）': '15000', '扣修理費（元）': '0' });
    await line('30,000 元：退還 15,000 元、抵租金 15,000 元');
    w.expect('更正之後', (await agree(w, '更正')).left, f.left + 15000);
    await fixBack(w, { '從押金抵租金（元）': '15000', '扣修理費（元）': '15000', 修理什麼: '換地板' });
    await line('30,000 元：抵租金 15,000 元、扣修理費 15,000 元');
    await agree(w, '押金全部抵掉');
    await sign2(w);
    await over(w);
    await agree(w, '過戶');
  },
  /* ---------- 照法規改的規則（2026-12-28）。金額都是自己另外算的 ---------- */
  '法-過期沒有反對，變成沒有期限': async (w) => {
    await w.start('租約快到期');
    await w.day(/租期滿了，王先生還住著/);
    await w.home();
    // 隔天不替屋主下結論：先讓他選，也不把期滿後的錢當成欠租
    await w.see('4 樓租期滿了，王先生還住著');
    await w.unseen('是沒有期限的租約，');
    await w.unseen(/4 樓(欠|今天要收)/);
    await at(w, '/rent/Lu4');
    await w.see('租期滿了，對方還住著');
    await w.unseen('出租中，沒有期限');
    w.expect('期滿還沒決定，不能直接記收租', await w.page.getByRole('button', { name: '記下收到租金' }).count(), 0);
    w.expect('續約直接看得到', await w.page.getByRole('button', { name: '續約', exact: true }).count(), 1);
    await w.press('決定要不要續租');
    await w.see('太晚說，或照收租金，可能變成沒有期限的租約');
    await w.press('下一步');
    await w.see('還沒選要怎麼做');
    await w.shot('期滿-先決定要不要續租');
    await w.choose('先不決定');
    // 按鈕寫真的會做的事
    await w.press('先不決定');
    await w.see('2027-03-01 選了先不決定');
    const none = await agree(w, '先不決定');
    await w.shot('期滿-先不決定', true);
    // 拖了一個月，還是不替他下結論
    await w.day('過一個月');
    await at(w, '/rent/Lu4');
    await w.see('租期滿了，對方還住著');
    await w.unseen('出租中，沒有期限');
    // 收期滿後的錢：先說後果，選了才記。當賠償收的，不叫租金，也不算同意續租
    const take = async (as) => {
      await w.more('記下收到期滿後的錢');
      await w.see('照收租金，可能變成沒有期限的租約，之後要收回房子，就要有法律列的理由');
      await w.press('記下來');
      await w.see('還沒選這筆錢是什麼');
      if (as.startsWith('沒搬走')) await w.shot('期滿後的錢-先說後果');
      await w.choose(as);
      await w.press('記下來');
    };
    await take('沒搬走的賠償，不是續租');
    await w.see('租期滿了，對方還住著');
    await agree(w, '當賠償收');
    await at(w, '/money');
    await w.see('4 樓沒搬走的賠償，2027-03');
    await w.unseen('4 樓租金，2027-03');
    await at(w, '/rent/Lu4');
    await w.more('這筆不該記', '其他：2027-03 租金');
    await w.press('這一筆不算');
    await take('租金，讓王先生繼續租');
    w.expect('只多了 4 樓這一期', (await agree(w, '當租金收')).left - none.left, 20000);
    await w.see('出租中，沒有期限');
    await w.shot('沒有期限的租約', true);
    await w.more('結束租約');
    await w.choose('你要收回房子');
    await w.press('記下來');
    await w.see('沒有這幾種理由，要和承租人說好才能結束');
    await w.choose('自己要住');
    // 今天 2027-04-01：至少一個月前、落在月底
    w.expect('最早的日子', await val(w, '最後一天'), '2027-05-31');
    await w.fill({ 最後一天: '2027-05-15' });
    await w.press('記下來');
    await w.see('最早只能到 2027-05-31');
    await w.fill({ 最後一天: '2027-05-31' });
    await w.shot('收回沒有期限的租約');
    await w.press('記下來');
    await w.see('住到 2027-05-31');
    await agree(w, '通知收回');
    // 已經通知，又要續約：先讓雙方同意取消
    await w.more('續約');
    await w.press('開始續約');
    await w.press('存好，下一步');
    await w.see('要續約，請先讓雙方同意取消終止');
    await w.shot('已通知終止又要續約', true);
    await w.press(/^取消終止/);
    await w.choose('說好要搬，現在改成不搬，寄信請王先生同意');
    await w.shot('取消終止-要雙方同意');
    await w.press('送出');
    await w.press('看王先生回覆了沒');
    await w.press('快轉到承租人同意');
    await agree(w, '同意取消終止');
  },
  '法-續約欠租，用押金抵': async (w) => {
    await lateRenew(w);
    const f = await agree(w, '續約開始');
    await w.press('用押金抵');
    await w.shot('續約欠租-用押金抵');
    await w.press('用押金抵');
    const g = await agree(w, '抵掉了');
    // 押金 40,000 抵 20,000：收入多 20,000，剩 20,000 轉到續約，再補收 20,000
    w.expect('抵租金', [g.left - f.left, g.deps.find((d) => d[0] === '4 樓')], [20000, ['4 樓', '你', 20000]]);
    await at(w, '/rent/Lu4');
    await w.press('看續約');
    await w.see('向王先生補收押金 20,000 元');
    await w.shot('續約欠租-抵完要補收', true);
  },
  '法-續約欠租，不收了': async (w) => {
    await lateRenew(w);
    const f = await agree(w, '續約開始');
    await w.press('不向對方收了');
    await w.see('之後不能反悔');
    await w.press('不收了');
    const g = await agree(w, '不收了');
    w.expect('收入不變、押金整筆轉過去', [g.left, g.deps.find((d) => d[0] === '4 樓')], [f.left, ['4 樓', '你', 40000]]);
    await at(w, '/rent/Lu4');
    await w.see('不收了');
    await w.see('已經續約，新的一份從 2027-03-01 開始');
  },
  '法-續約欠租，先結束再追': async (w) => {
    await lateRenew(w);
    const f = await agree(w, '續約開始');
    await w.press('先結束，之後再追');
    await w.press('先結束上一份');
    await agree(w, '先結束');
    await w.see('已經續約，上一份的錢還沒清');
    await w.shot('續約欠租-先結束再追', true);
    // 過戶之後，上一份的錢仍由你和承租人結清
    await sign2(w);
    await over(w);
    await agree(w, '過戶');
    await at(w, '/rent/Lu4');
    await w.press('退押金並結清');
    w.expect('先抵欠的租金', await val(w, '從押金抵租金（元）'), '20000');
    await w.press('記下退還並結清');
    const g = await agree(w, '結清');
    w.expect('押金抵了 20,000', [g.left - f.left, g.deps.filter((d) => d[0] === '4 樓').length], [20000, 0]);
  },
  '法-提早搬，退多收的租金': async (w) => {
    await w.start('出租中');
    await w.press('記下收到租金：3 樓');
    await w.press('記下來');
    await leaving(w, 'Lu3', '2027-01-20');
    await w.press(/快轉到 2027-01-20/);
    await goOut(w);
    const f = await agree(w, '搬走');
    await w.press('退押金並結清');
    // 22,000 收了整月，住 20／31 天是 14,194，退 7,806
    w.expect('照天數退', await val(w, '退還多收的租金（元）'), '7806');
    await w.see('11 天／31 天');
    await w.shot('提早搬-退多收的租金');
    await w.fill({ '退還多收的租金（元）': '7000' });
    await w.press('記下退還並結清');
    await w.see('還沒填為什麼不照天數退');
    await w.fill({ 為什麼不照天數退: '說好補貼清潔' });
    await w.press('記下退還並結清');
    const g = await agree(w, '結清');
    w.expect('退 7,000', g.left, f.left - 7000);
    await fixBack(w, { '退還多收的租金（元）': '7806' });
    w.expect('更正成 7,806', (await agree(w, '更正')).left, f.left - 7806);
  },
  '法-多付的租金，先存著再抵': async (w) => {
    await w.start('出租中');
    await w.press('記下收到租金：3 樓');
    await w.fill({ '收到多少（元）': '25000' });
    await w.press('記下來');
    await w.see('真的多收了，請勾下面的「多的先存著」');
    await w.choose('多的先存著');
    await w.shot('多收租金');
    await w.press('記下來');
    const f = await agree(w, '多收 3,000');
    await w.day('過一個月');
    await at(w, '/rent/Lu3');
    await w.press(/^用多付的抵/);
    await w.press('抵掉');
    const g = await agree(w, '抵掉');
    // 另外 4 樓的王先生同一天付了 2 月的 20,000
    w.expect('抵了 3,000', g.left - f.left, 3000 + 20000);
    await w.press('記下收到租金');
    w.expect('剩 19,000', await val(w, '收到多少（元）'), '19000');
    await w.press('取消');
  },
  '法-催租有紀錄': async (w) => {
    await w.start('出租中');
    await w.day('過一個月');
    await at(w, '/rent/Lu3');
    // 今天才到期的那一期不算欠
    await w.see('欠 2027-01 的租金 22,000 元，晚了 31 天；今天要收 2027-02 的租金 22,000 元');
    await w.press(/^記下催過了/);
    await w.see('還欠 22,000 元。催的時候');
    await w.fill({ 請對方哪天以前付: '2027-02-10' });
    await w.shot('記下催過了');
    await w.press('記下來');
    await w.see('催過 1 次，最近是 2027-02-01，請對方 2027-02-10 以前付');
    await w.shot('欠租-催過', true);
  },
  '法-月中過戶，租金照天數分': async (w) => {
    await w.start('租約快到期');
    await w.day(/2027-02-28/);
    const f = await agree(w, '過戶前');
    await sign2(w, '2027-02-10');
    await w.press('記下過戶');
    await w.fill({ 登記完成日: '2027-02-20', 交屋日: '2027-02-25', '賣價（元）': '12000000' });
    await w.file('證明', '新謄本.pdf');
    await w.shot('過戶-交屋日與證明');
    await w.press('記下過戶');
    await agree(w, '過戶');
    // 2 月 28 天，交屋日 2/25 起 4 天算買方：20,000×4÷28＝2,857；22,000×4÷28＝3,143
    await w.see('依交屋日 2027-02-25 按天分：你留 17,143 元，交給買方 2,857 元');
    await w.see('你留 18,857 元，交給買方 3,143 元');
    await w.see('平台沒有核對');
    await w.shot('月中過戶-按天分', true);
    // 改成過戶那天算：9 天
    await w.press('修改交屋日');
    await w.fill({ 交屋日: '' });
    await w.press('存好');
    await w.see('依過戶那天 2027-02-20 按天分：你留 13,571 元，交給買方 6,429 元');
    w.expect('分給買方的合計', await splitAll(w), 6429 + 7071);
    const g = await agree(w, '分好了');
    w.expect('收益少了分給買方的', g.left, f.left - 6429 - 7071);
    await at(w, '/money');
    await w.see('12,000,000 元');
    await w.press('補記買價');
    await w.fill({ '買價（元）': '9000000', 哪一天: '2015-06-18' });
    await w.press('記下來');
    await w.see('3,000,000 元');
    await w.shot('賣掉的獲利', true);
  },
  '法-沒有期限的租約，買方不接手': async (w) => {
    await w.start('租約快到期');
    await w.day(/租期滿了，王先生還住著/);
    await sign2(w);
    await over(w);
    const f = await agree(w, '過戶');
    w.expect('4 樓買方得不接', fourth(f), ['買方可以不接']);
    await at(w, '/sale');
    await w.shot('買方可以不接', true);
    await w.press(/^記下買方不接手/);
    await w.press('記下來');
    const g = await agree(w, '買方不接手');
    w.expect('結果', fourth(g), ['買方不接手']);
    await at(w, '/sale');
    await w.press('去結清：4 樓');
    await w.see('買方不接手，和王先生說好怎麼結束');
    await w.press('和王先生結清');
    await w.fill({ '另外補償王先生多少（元）': '5000' });
    await w.see('要還給王先生 25,000 元，含另外補償 5,000 元');
    await w.shot('買方不接手-結清');
    await w.press('記下退還並結清');
    const h = await agree(w, '結清');
    // 3/1 那一期 20,000 沒收，從押金抵；另外補償 5,000
    w.expect('押金抵 20,000、補償 5,000，押金退了', [h.left - g.left, h.deps.filter((d) => d[0] === '4 樓').length], [15000, 0]);
  },
  '法-補登的租約，沒寫期限': async (w) => {
    await w.start('剛登錄');
    await w.pick('4 樓', '已經租給別人');
    await w.press('存好');
    await w.see('承租人沒有確認');
    await w.fill({ 承租人姓名: '吳先生', 開始日: '2020-05-01', '每月租金（元）': '15000', '押金（元）': '45000' });
    await w.see('超過兩個月租金');
    await w.shot('補登-沒寫期限', true);
    await w.press('存好');
    await w.home();
    await w.see('租給吳先生，沒有期限');
    await agree(w, '補登');
    await w.press(/^看租約/);
    await w.see('屋主自己填的，承租人沒確認');
    await w.shot('補登的租約-沒有期限', true);
    await w.see('沒有期限');
    await w.unseen('雙方都簽好了');
  },
  '法-補登已經過期的，有沒有馬上反對': async (w) => {
    await w.start('剛登錄');
    await w.pick('4 樓', '已經租給別人');
    await w.press('存好');
    const today = await w.today();
    await w.fill({ 承租人姓名: '吳先生', 開始日: '2024-01-01', 結束日: '2026-12-15', '每月租金（元）': '15000', '押金（元）': '30000' });
    // 問題要看得到，不是只有選項
    await w.see('租期滿了，對方還住著。你有沒有馬上告訴對方不續租？');
    await w.unseen(/30 天/);
    await w.shot('補登-過期先問有沒有說', true);
    await w.press('存好');
    await w.see('還沒選有沒有告訴對方不續租');
    await w.choose('有，也留了紀錄');
    // 過了很久才說的，法律沒有寫幾天，不擋
    await w.fill({ 哪一天告訴對方的: '2026-12-16' });
    await w.see('法律沒有寫幾天內才算馬上');
    await w.shot('補登-過期有反對', true);
    await w.press('存好');
    await w.home();
    w.expect('今天在到期之後', today > '2026-12-15');
    await w.see('4 樓租期過了，吳先生還沒搬');
    await agree(w, '補登過期的');
    // 沒說過或不確定：先列成還沒決定，不直接寫成沒有期限
    await w.start('剛登錄');
    await w.pick('4 樓', '已經租給別人');
    await w.press('存好');
    await w.fill({ 承租人姓名: '吳先生', 開始日: '2024-01-01', 結束日: '2026-11-30', '每月租金（元）': '15000', '押金（元）': '30000' });
    await w.choose('沒有，或不確定');
    await w.press('存好');
    await w.home();
    await w.see('4 樓租期滿了，吳先生還住著');
    await w.unseen('租給吳先生，沒有期限');
    await agree(w, '補登過期、不確定');
  },
  '法-沒有 Email，紙本印得出來': async (w) => {
    await w.start('剛登錄');
    await at(w, '');
    await w.press('出租 4 樓');
    await w.press('開始出租');
    await w.press('填寫租約');
    await w.fill({ 承租人姓名: '周小姐', 開始日: await w.today(), '每月租金（元）': '20000', '押金（元）': '0' });
    await w.choose('可以提早結束，要先通知對方');
    await w.press('存好，下一步');
    await marks(w);
    await w.press(/^看租約全文/);
    await w.see('承租人至少有 3 天可以帶回去看');
    w.expect('出租人寫姓名，不寫「你」', await w.page.locator('dt', { hasText: /^出租人$/ }).locator('+ dd').innerText(), '陳先生');
    for (const x of ['出租人簽名', '承租人簽名']) await w.see(x);
    w.expect('兩邊都有簽約日期', await w.page.getByText('簽約日期', { exact: true }).count(), 2);
    await w.shot('租約全文', true);
    await w.page.goBack();
    await w.press('印出來簽');
    await w.press('內容固定，去印');
    await w.press('列印／下載');
    await w.page.goBack();
    await w.press('上傳簽好的租約');
    await w.file('簽好的租約', '紙本.pdf');
    await w.press('上傳');
    await w.press('複製確認連結');
    await w.shot('複製確認連結');
    await w.press('複製連結');
    await w.see('連結複製好了，請交給周小姐');
  },
  '法-登錄第二間，待辦放在同一頁': async (w) => {
    await w.start('出租中');
    await w.page.evaluate(() => (location.hash = '/properties'));
    await w.press('登錄不動產');
    await apply(w, { 怎麼稱呼它: '老公寓', 謄本是哪一天申請的: '2026-06-01' });
    await w.press('快轉到核對完成');
    await w.press('之後再說');
    await w.see('超過 3 個月');
    // 頁首原本有「謄本超過 3 個月」的標籤；現在同一件事寫在「要知道」，多久以前申請的寫成人話
    w.expect('舊謄本的提醒寫在「要知道」', /謄本舊了\s*\d+ (天|個月)前申請的，內容可能已經不同。/.test(await w.page.locator('section[data-part="要知道"]').innerText()));
    // 哪一天申請的、超過幾個月，縮進細節：點開要看得到
    await w.press('細節：謄本舊了');
    await w.see('謄本是 2026-06-01 申請的，超過 3 個月。');
    await w.tab('登記');
    w.expect('舊謄本的提醒就在限制旁邊', /沒有查封。謄本超過 3 個月，可能已經不同/.test(await w.page.locator('dt', { hasText: /^有什麼限制$/ }).locator('+ dd').innerText()));
    await w.shot('舊謄本-提醒在限制旁邊', true);
    await w.page.evaluate(() => (location.hash = '/properties'));
    await w.see('四層透天');
    await w.see('老公寓');
    await w.shot('列表-兩間', true);
    await w.page.getByRole('link', { name: '我的待辦' }).click();
    await w.page.getByRole('heading', { level: 1, name: '我的待辦' }).waitFor();
    await w.see('四層透天');
    await w.shot('我的待辦', true);
    await w.press(/^去處理/);
    await w.page.getByRole('heading', { level: 1, name: '四層透天' }).waitFor();
  },
  '法-過戶那一期還沒收，先寫怎麼分': async (w) => {
    await w.start('出租中');
    // 示範的快轉可以選不代記：3 樓 1/1、4 樓 1/15 都還沒收
    const a = await w.facts();
    await w.day('過一個月', '不要記，留給我自己記');
    w.expect('不代記租金', (await agree(w, '快轉不代記')).left, a.left);
    await w.home();
    await w.see('4 樓欠 2027-01 的租金 20,000 元，晚了 17 天');
    await sign2(w, '2027-01-02');
    await over(w, '2027-01-17');
    const f = await agree(w, '過戶');
    await at(w, '/sale');
    // 1/17 到 1/31 共 15 天算買方：22,000×15÷31＝10,645。4 樓 1/17 到 2/14 共 29 天：20,000×29÷31＝18,710
    await w.see('收齊後你留 11,355 元，交給買方 10,645 元（15 天／31 天）');
    await w.see('收齊後你留 1,290 元，交給買方 18,710 元（29 天／31 天）');
    await w.unseen('仍是你的');
    await w.shot('過戶那一期沒收-先寫怎麼分', true);
    await w.press('去記租金：3 樓');
    await w.see('收齊後你留 11,355 元，交給買方 10,645 元');
    await w.press('記下收到租金');
    await w.press('記下來');
    await w.see('其中 10,645 元要交給買方，列在交接清單');
    await w.see('收到的租金，有 10,645 元要交給買方');
    await w.shot('收完-說有多少要交給買方', true);
    await agree(w, '收完');
    await at(w, '/rent/Lu3');
    await w.press('去交接清單');
    await w.press('記下分給買方：3 樓 2027-01');
    w.expect('要分的金額和先寫的一樣', await val(w, '分給買方多少（元）'), '10645');
    await w.press('記下來');
    w.expect('你留下 11,355', (await agree(w, '分給買方')).left - f.left, 11355);
    await at(w, '/rent/Lu3');
    await w.see('房子賣掉了，這裡只能看');
  },
  '賣-只剩等買方決定，說法一致': async (w) => {
    await w.press('登錄不動產');
    await apply(w);
    await w.press('快轉到核對完成');
    await w.press('之後再說');
    await w.press('出租整間');
    await w.press('開始出租');
    await sign(w, { ...RENT, 開始日: '2027-03-01', '每月租金（元）': '31000', '押金（元）': '62000' });
    await w.press('記下收到押金');
    await w.press('記下來');
    await sign2(w);
    await over(w);
    // 過戶之後，要辦的事、押金與等買方決定的列在同一張清單，不再分兩處說
    await leftIs(w, 1);
    await w.see('買方接不接手');
    w.expect('清單上只剩等買方決定的那一列', await w.page.locator('[role=listitem][data-done=false]').allInnerTexts().then((x) => x.map((t) => /買方接不接手/.test(t))), [true]);
    w.expect('兩個答案都是白色按鈕，整頁沒有黑色按鈕', await w.page.locator('[data-scroll-region] [data-slot=button][data-variant=default]').count(), 0);
    await w.shot('只剩等買方決定', true);
    await agree(w, '只剩等買方決定');
  },
  '賣-等過戶時不叫人把房子租出去': async (w) => {
    await w.start('租約快到期');
    await sign2(w);
    await w.press('記下搬走：1 樓');
    await w.press('記下搬走');
    await agree(w, '1 樓搬空');
    await at(w, '/sale');
    await w.see('1 樓搬空');
    await w.home();
    w.expect('空房不列成待辦', await w.page.getByRole('listitem').filter({ hasText: '沒有人用' }).count(), 0);
    w.expect('等過戶，看不到「出租 1 樓」', await w.page.getByRole('button', { name: '出租 1 樓', exact: true }).count(), 0);
    await w.see('等過戶，留給買方');
    await w.shot('等過戶-空房不叫人出租', true);
    // 續約前也先提醒
    await w.press('續約或換承租人：4 樓');
    await w.see('這間房子簽了買賣契約，等過戶');
    await w.shot('等過戶-續約前先提醒');
    await w.press('取消');
    // 真的要租：先看到提醒；租了也不排到過戶前面，賣房頁會說
    await w.more('出租 1 樓', '其他：1 樓');
    await w.see('答應交空屋的，就不要再租出去');
    await w.shot('等過戶-出租前先提醒');
    await w.press('開始出租');
    await w.home();
    const list = await w.page.locator('section [role=listitem]').allInnerTexts();
    w.expect('過戶排在找承租人前面', list.findIndex((x) => x.includes('等過戶')) < list.findIndex((x) => x.includes('找到承租人了嗎')));
    await at(w, '/sale');
    await w.see('1 樓還在找承租人');
    await agree(w, '等過戶又找承租人');
  },
  '法-過戶日就是收租日，全部算買方': async (w) => {
    await w.start('出租中');
    await sign2(w);
    await over(w);
    await at(w, '/sale');
    await w.see('2027-01 這一期全部算買方的');
    await w.see('收齊後要把 22,000 元交給買方');
    await w.unseen('仍是你的');
    await w.shot('過戶日就是收租日', true);
    await w.press('去記租金：3 樓');
    await w.press('記下收到租金');
    await w.press('記下來');
    await w.see('收到的租金，有 22,000 元要交給買方');
    await agree(w, '收完');
  },
  '法-還沒入住就賣，買方不接手': async (w) => {
    await w.start('剛登錄');
    await at(w, '');
    await w.press('出租 4 樓');
    await w.press('開始出租');
    await sign(w, { ...RENT, 開始日: '2027-03-01', '每月租金（元）': '20000', '押金（元）': '40000' });
    await w.press('記下收到押金');
    await w.press('記下來');
    await sign2(w);
    const quiet = async (when) => { await at(w, '/sale'); w.expect(`${when}，沒有要通知換出租人`, (await w.page.getByText('書面通知承租人換出租人').count()) + (await w.page.getByRole('button', { name: '記下已通知' }).count()), 0); };
    await quiet('簽了買賣契約');
    await over(w);
    await quiet('買方還沒決定');
    await agree(w, '買方還沒決定');
    await at(w, '/sale');
    await w.see('等買方決定要不要接手租約');
    await w.shot('買方還沒決定-兩個答案在同一列', true);
    await w.press(/^記下買方不接手/);
    await w.press('記下來');
    await quiet('買方不接手');
    await agree(w, '買方不接手');
    await at(w, '/sale');
    await w.press('去結清：4 樓');
    await w.press('和周小姐結清');
    w.expect('沒有入住，不問修理費', await w.page.getByLabel('扣修理費（元）', { exact: true }).count(), 0);
    await w.fill({ '另外補償周小姐多少（元）': '25000' });
    await w.shot('沒入住-結清不問修理費');
    await w.press('記下退還並結清');
    // 押金 40,000 加補償 25,000。從來沒住進來，不能寫搬走
    await w.see('還給周小姐 65,000 元，含另外補償 25,000 元');
    await w.see('周小姐沒有入住，租約結清了');
    await w.see('押金以外，另外補償了周小姐 25,000 元');
    await w.see('另外補償 25,000 元，結清');
    await w.unseen(/搬走了|已搬走/);
    w.expect('租約頁列出補償', (await w.page.locator('dt', { hasText: /^另外補償$/ }).locator('+ dd').innerText()).replace(/\u00a0/g, ' '), '25,000 元');
    await w.shot('沒入住-結清之後', true);
    await agree(w, '結清');
    await at(w, '/matters');
    await w.see('沒入住，已結清');
    await w.unseen('已搬走');
    await quiet('結清之後');
  },
  '代管費-沒有租金可扣，你付給業者': async (w) => {
    await w.start('剛登錄');
    await at(w, '');
    await w.press('委託代管');
    await w.choose('3 樓');
    await w.press('開始找業者');
    await sign(w, { 業者名稱: '安心代管', '業者 Email': 'agent@example.com', 開始日: '2027-01-05', '每月代管費（元）': '1500' }, '委託');
    await w.press('快轉到 2027-01-05');
    await w.press('快轉到安心代管記下 2027-01 代管費');
    await w.press('記下付了代管費');
    await w.press('記下來');
    await w.see('你已經補給安心代管 1,500 元');
    await w.see('你付了 1,500 元');
    await w.unseen('-1,500');
    await w.shot('付完代管費-不寫負數', true);
    await agree(w, '付了代管費');
  },
  '登錄第三間，所有權人照樣帶入': async (w) => {
    const list = async () => { await w.page.evaluate(() => (location.hash = '/properties')); await w.page.waitForTimeout(100); };
    for (const name of ['甲屋', '乙屋']) {
      await list();
      await w.press('登錄不動產');
      await apply(w, { 怎麼稱呼它: name });
    }
    // 換回第一間再登錄：以前這時「所有權人」是空的
    await list();
    await w.press('甲屋');
    await list();
    await w.press('登錄不動產');
    w.expect('所有權人帶入自己的名字', await val(w, '所有權人'), '陳先生');
    await w.shot('第三間-所有權人有帶入', true);
  },
  '好幾件事一起看得到': async (w) => {
    await w.start('租約快到期');
    await at(w, '/rent/Lu4');
    await w.more('這筆不該記', '其他：2027-02 租金');
    await w.press('這一筆不算');
    await w.home();
    await w.see('4 樓今天要收 2027-02 的租金 20,000 元');
    await w.see('4 樓租約剩 27 天');
    await agree(w, '欠租又快到期');
    await w.day(/租期滿了，王先生還住著/);
    await w.home();
    await w.see('4 樓租期滿了');
    const list = await w.page.locator('section [role=listitem]').allInnerTexts();
    w.expect('過期沒搬在最前，欠租其次', [list[0].includes('4 樓租期滿了'), list[1].includes('4 樓欠 2027-02 的租金 20,000')], [true, true]);
    await w.shot('同一層好幾件事', true);
    await at(w, '/rent/Lu4');
    await w.see('租期滿了，王先生還住著');
    await w.see('欠 2027-02 的租金 20,000 元，晚了 28 天');
    await w.shot('租約頁-好幾件事', true);
    await agree(w, '欠租又過期');
    // 很久以前沒收的一期，不用按「看全部」就看得到
    await w.press(/^看全部/);
    await w.more('這筆不該記', '其他：2026-03 租金');
    await w.press('這一筆不算');
    await w.home();
    await at(w, '/rent/Lu4');
    await w.see('2026-03-01 到 2026-03-31');
    await w.shot('沒收的期數一直看得到', true);
    await w.press('記下收到租金：4 樓');
    await w.see('2026-03-01 到 2026-03-31，還沒收 20,000 元');
    await w.press('取消');
  },
  '借用沒有定日期': async (w) => {
    await w.start('剛登錄');
    await w.pick('1 樓', '借給別人');
    await w.fill({ 借給誰: '弟弟' });
    await w.pick('借多久', '沒有定日期');
    await w.shot('誰在用-沒有定日期', true);
    await w.press('存好');
    await w.see('借給弟弟，沒有定到哪天');
    await agree(w, '借用沒有定日期');
    await at(w, '/matters');
    await w.see('2026-12-28 起，沒有定到哪天');
    await w.home();
    await w.more('改借到哪一天', '其他：1 樓');
    await w.fill({ 借到哪一天: '2027-03-31' });
    await w.press('存好');
    await w.see('借給弟弟，到 2027-03-31');
    await w.press('記下搬走：1 樓');
    await w.press('記下搬走');
    await agree(w, '借用的人搬走');
  },
  '現金帳-改錯的每一欄': async (w) => {
    await w.start('出租中');
    const f = await agree(w, '起點');
    await at(w, '/money');
    await w.more('更正項目、日期或金額', '其他：2026-11-18 修水塔');
    await w.fill({ 項目: '水塔補助', '金額（元）': '3000', 哪一天: '2027-05-01' });
    await w.pick('收到還是付出', '收到');
    await w.press('更正');
    await w.see('還沒到這一天');
    await w.see('「持有的支出」是付出的錢');
    await w.fill({ 哪一天: '2026-11-20' });
    await w.pick('類別', '持有的收入');
    await w.press('更正');
    await w.see('水塔補助（更正後）');
    const g = await agree(w, '付出改成收到');
    w.expect('合計跟著改', [g.left, g.docs], [f.left + 12000 + 3000, f.docs]);
    await at(w, '/money');
    await w.shot('現金帳-改方向', true);
    await w.more('更正項目、日期或金額', '其他：2026-11-20 水塔補助（更正後）');
    await w.fill({ 項目: '修水塔', '金額（元）': '12000', 哪一天: '2026-11-18' });
    await w.pick('收到還是付出', '付出');
    await w.pick('類別', '持有的支出');
    await w.press('更正');
    w.expect('改回來', (await agree(w, '改回來')).left, f.left);
  },
};
const order = picked(ORDER).map(([name, go], i) => async () => {
  const w = await open(i % 2 ? 1440 : 1280, `先後-${name}`);
  await go(w).catch((e) => { throw Object.assign(e, { stack: `先後-${name} ${e.stack}` }); });
  await w.close();
});

/* ---------- 不動產登記：核對的結果、共有、抵押、查封、換新謄本 ---------- */
const register = async (w, result) => {
  await w.press('登錄不動產');
  await apply(w);
  if (result) await w.pickResult(result);
  else await w.press('快轉到核對完成');
  await w.press('之後再說');
};
/** 整頁的文字。兩頁樣本把內容收進分頁：每個分頁都打開讀一遍，再回到原本那個。 */
const page = async (w) => {
  const read = async () => (await w.page.locator('[data-scroll-region]').innerText()).replace(/\u00a0/g, ' ');
  const tabs = w.page.getByRole('tab');
  // 剛換頁時等畫面換好，免得數到上一頁的分頁
  await w.page.waitForTimeout(80);
  const count = await tabs.count();
  // 對話框開著時分頁按不到：只讀現在看得到的
  if (!count || (await w.page.getByRole('dialog').or(w.page.getByRole('alertdialog')).count())) return read();
  const was = await w.page.evaluate(() => [...document.querySelectorAll('[role=tab]')].findIndex((x) => x.getAttribute('aria-selected') === 'true'));
  let text = await read();
  for (let i = 0; i < count; i++) {
    if (i === was) continue;
    if (!(await tabs.nth(i).click({ timeout: 1000 }).then(() => true, () => false))) return read();
    text += `\n${await w.page.locator('[data-slot="tabs-content"][data-state="active"]').innerText()}`.replace(/\u00a0/g, ' ');
  }
  await tabs.nth(was).click({ timeout: 1000 }).catch(() => {});
  return text;
};
const has = async (w, text, want = true) => w.expect(`有沒有「${text}」`, (await page(w)).includes(text), want);
/** 填好租約，停在簽名以前。 */
const draft = async (w) => {
  await w.press('出租整間');
  await w.press('開始出租');
  await w.press('填寫租約');
  await w.fill({ ...RENT, 開始日: '2027-02-01', '每月租金（元）': '20000', '押金（元）': '0' });
  await w.choose('可以提早結束，要先通知對方');
  await w.press('存好，下一步');
};
const agreeBy = async (w, names) => {
  await w.press('放進同意書');
  for (const n of names) await w.page.getByRole('checkbox').nth(n).check();
  await w.file('文件檔案', '同意書.pdf');
  await w.press('送出核對');
};
const newCopy = async (w, result) => {
  await at(w, '/title');
  await w.press((await w.page.getByRole('button', { name: '換一份再送' }).count()) ? '換一份再送' : '換新謄本');
  await w.fill({ 謄本是哪一天申請的: await w.today() });
  await w.file('第二類謄本', '新謄本.pdf');
  await w.press('送出新謄本');
  if (result) await w.pickResult(result);
  else await w.press('快轉到核對完成');
};
const TITLES = {
  '單獨持有-到能出租': async (w) => {
    await register(w);
    await has(w, '沒有抵押，沒有查封');
    await has(w, '單獨所有');
    await w.shot('資產頁-沒有限制', true);
    await draft(w);
    await has(w, '共有人同意', false);
    await has(w, '還缺：坐落地號、專有部分面積、各層面積、主要用途、有沒有車位');
    w.expect('缺資料不能簽名', await w.page.getByRole('button', { name: '簽名並寄出' }).count(), 0);
    // 在登記頁先填一部分，簽名前只問還缺的
    await at(w, '/title');
    await w.press('補上房屋標示');
    await w.fill({ '專有部分面積（平方公尺）（選填）': '很大' });
    await w.press('存好');
    await w.see('請填數字');
    await w.fill({ '專有部分面積（平方公尺）（選填）': '62.15', '主要用途（選填）': '住家用', '坐落地號（選填）': '56' });
    await w.press('存好');
    await w.home();
    await todoPart(w).getByRole('link', { name: '繼續辦：整間出租' }).click();
    await has(w, '還缺：各層面積、有沒有車位');
    await w.press('補齊房屋資料');
    w.expect('只問還缺的', await w.page.getByLabel('主要用途', { exact: true }).count(), 0);
    await w.press('存好');
    await w.see('還沒填各層面積。');
    await w.fill({ 各層面積: '一層 62.15' });
    await w.pick('有沒有車位', '有');
    await w.fill({ 汽車位幾個: '0', 機車位幾個: '0' });
    await w.press('存好');
    await w.see('不能都是 0');
    await w.fill({ 汽車位幾個: '1' });
    await w.press('存好');
    await w.see('還沒填汽車位編號。');
    await w.shot('簽名前-車位');
    await w.pick('汽車位在地上或地下', '地下');
    await w.fill({ 汽車位在第幾層: '2', 汽車位編號: '15' });
    await w.pick('汽車位是平面或機械', '平面');
    await w.press('存好');
    await has(w, '汽車位 1 個，地下第 2 層，平面，編號 15');
    await has(w, '62.15 平方公尺');
    await w.shot('簽名前-登記資料', true);
    await w.press('簽名並寄出');
    await w.see('沒有抵押，沒有查封');
    await w.press('簽名並寄出');
    await w.press('快轉到對方簽好名');
    // 沒有抵押，賣掉時就不用辦塗銷
    await at(w, '/sale');
    await has(w, '取消抵押', false);
    await at(w, '/title');
    await w.shot('登記內容-沒有限制', true);
  },
  '兩人各半-缺一不可': async (w) => {
    await register(w, '通過：兩人共有，你有 2 分之 1');
    await has(w, '你和其他 1 人共有，你有 2 分之 1');
    await at(w, '/title');
    await w.shot('登記內容-共有', true);
    await w.home();
    await draft(w);
    await has(w, '還要其他共有人同意，才能簽名寄出');
    w.expect('還不能簽名', await w.page.getByRole('button', { name: '簽名並寄出' }).count(), 0);
    await w.shot('共有-等同意', true);
    await w.press('放進同意書');
    await w.press('送出核對');
    await w.see('還沒選有誰同意。');
    await w.press('取消');
    await agreeBy(w, [0]);
    await has(w, '等平台核對共有人同意書');
    await w.shot('共有-同意書核對中', true);
    await w.more('收回同意書');
    await w.press('收回同意書');
    await agreeBy(w, [0]);
    await w.pickResult('同意書被退回');
    await has(w, '同意書被退回了，請換一份');
    await agreeBy(w, [0]);
    await w.press('快轉到同意書核對通過');
    await marks(w);
    await w.press('簽名並寄出');
    await w.press('簽名並寄出');
    await w.press('快轉到對方簽好名');
    await at(w, '/sale');
    await has(w, '其他共有人要同意');
    await w.shot('共有-賣掉以前', true);
  },
  '三人公同共有-委託要全部同意': async (w) => {
    await register(w, '通過：三人公同共有');
    await w.press('委託代管');
    await w.choose('整間');
    await w.press('開始找業者');
    await w.press('填寫委託契約');
    await w.fill({ 業者名稱: '安心代管', '業者 Email': 'agent@example.com', 開始日: '2027-02-01', '每月代管費（元）': '2000' });
    await w.press('存好，下一步');
    await agreeBy(w, [0]);
    await w.press('快轉到同意書核對通過');
    await has(w, '3 人裡有 2 人同意');
    await agreeBy(w, [0]);
    await w.press('快轉到同意書核對通過');
    await w.press('簽名並寄出');
    await w.press('簽名並寄出');
    await w.press('快轉到業者簽好名');
    await w.shot('公同共有-委託簽好', true);
  },
  '你有四分之三-自己就夠': async (w) => {
    await register(w, '通過：兩人共有，你有 4 分之 3');
    await draft(w);
    await has(w, '夠了，2 人裡有 1 人同意');
    await marks(w);
    await w.press('簽名並寄出');
    await w.shot('你佔多數-直接簽名', true);
  },
  '有查封-不能過戶，換新謄本才行': async (w) => {
    await register(w, '通過：你單獨所有，有查封');
    await has(w, '房子有查封登記');
    await w.shot('資產頁-有查封', true);
    await w.press('出租整間');
    await w.see('現在不能簽新的租約、續約或委託');
    await w.shot('有查封-出租第一步就說');
    await w.press('先不要');
    await draft(w);
    await w.see('房子有查封，現在不能簽');
    w.expect('有查封不能簽名', await w.page.getByRole('button', { name: /簽名並寄出|印出來簽/ }).count(), 0);
    await w.shot('有查封-不能簽租約', true);
    const lease = (await w.page.evaluate(() => location.hash)).split('house')[1];
    await at(w, '/sale');
    await has(w, '房子有查封，這一份現在不能簽');
    await has(w, '由買方決定要不要重新簽', false);
    await w.shot('有查封-賣掉清單', true);
    await at(w, lease);
    await w.more('先不出租');
    await w.press('先不出租');
    await at(w, '/sale');
    await w.press('記下簽了買賣契約');
    await w.press('記下來');
    w.expect('有查封不能過戶', await w.page.getByRole('button', { name: '記下過戶', exact: true }).isDisabled());
    // 原本看「要辦的事都辦好了」；現在說「可以記過戶了」的是待辦上面那一塊的「過戶以前的事都辦好了」，被查封擋住時不得出現
    await has(w, '過戶以前的事都辦好了', false);
    await has(w, '現在不能記過戶');
    await w.shot('有查封-不能過戶', true);
    await w.press('看登記');
    // 法院准許的文件：核對過就能簽租約，過戶仍然不行
    await w.press('上傳法院准許的文件');
    await w.file('法院的文件', '法院准許.pdf');
    await w.press('送出核對');
    await w.press('快轉到法院文件核對通過');
    await has(w, '法院准許的文件核對過了');
    await at(w, '/sale');
    w.expect('法院准許出租，仍不能過戶', await w.page.getByRole('button', { name: '記下過戶', exact: true }).isDisabled());
    await w.press('看登記');
    await newCopy(w, '通過：抵押和查封都塗銷了');
    await has(w, '這份謄本上沒有抵押，也沒有查封。');
    await at(w, '/sale');
    await w.press('記下過戶');
    await w.shot('過戶-登記完成日');
    await w.press('記下過戶');
    await has(w, '登記完成日');
    await has(w, '現在的所有權人');
    await at(w, '/title');
    await has(w, '起，所有權人是買方');
    w.expect('賣掉之後不能換謄本', await w.page.getByRole('button', { name: '換新謄本' }).count(), 0);
    await w.shot('登記內容-賣掉以後', true);
  },
  '有查封-新謄本已經是買方的': async (w) => {
    await register(w, '通過：你單獨所有，有查封');
    await at(w, '/sale');
    await w.see('查封塗銷前，地政機關不辦買賣過戶');
    await w.press('記下簽了買賣契約');
    await w.see('先簽約、收訂金，可能交不出房子');
    await w.press('記下來');
    await w.press('看登記');
    await newCopy(w, '通過：已經登記給買方了');
    await at(w, '/sale');
    await w.press('記下過戶');
    await w.press('記下過戶');
    await has(w, '現在的所有權人');
  },
  '共有-賣掉整間只記錄，不擋': async (w) => {
    await register(w, '通過：兩人共有，你有 2 分之 1');
    await at(w, '/sale');
    await has(w, '現在還不夠');
    await w.shot('共有賣整間-還沒記', true);
    await w.press('記下簽了買賣契約');
    await w.see('共有人同意還不夠：2 人裡有 1 人同意賣');
    await w.see('還沒記書面通知其他共有人。沒同意的');
    await w.shot('共有賣整間-簽約前再提醒');
    await w.press('取消');
    await w.press('記下誰同意賣');
    await w.page.getByRole('checkbox').first().check();
    await w.press('記下來');
    await has(w, '同意的比例夠了');
    await w.press('記下書面通知');
    await w.press('記下來');
    await has(w, '他們能用同樣的條件優先買');
    await w.shot('共有賣整間-記好了', true);
    await w.press('記下簽了買賣契約');
    await w.press('記下來');
    w.expect('不擋記過戶', await w.page.getByRole('button', { name: '記下過戶', exact: true }).isEnabled());
  },
  '換新謄本-沒通過再補': async (w) => {
    await w.start('出租中');
    await at(w, '/title');
    await w.shot('登記內容-有抵押', true);
    await w.press('換新謄本');
    await w.fill({ 謄本是哪一天申請的: '2026-01-01' });
    await w.file('第二類謄本', '舊謄本.pdf');
    await w.press('送出新謄本');
    await w.see('新的不能比它舊');
    await w.press('取消');
    await newCopy(w, '沒通過：所有權人不符');
    await has(w, '新謄本上的所有權人不是你');
    await w.shot('新謄本-沒通過', true);
    await w.home();
    await has(w, '新謄本沒有通過核對，要補件');
    await w.shot('資產頁-要補件', true);
    await newCopy(w, '沒通過：建號不符');
    await w.press('收回新謄本');
    await w.press('收回新謄本');
    await w.home();
    await has(w, '新謄本沒有通過', false);
    await newCopy(w, '通過：你把一半給了別人，變成兩人共有');
    await has(w, '以前的謄本');
    await w.shot('換新謄本-變成共有', true);
    await w.home();
    await has(w, '你和其他 1 人共有');
    await agree(w, '換謄本之後');
  },
};
const titles = picked(TITLES).map(([name, go], i) => async () => {
  const w = await open(i % 2 ? 1440 : 1280, `登記-${name}`);
  await go(w).catch((e) => { throw Object.assign(e, { stack: `登記-${name} ${e.stack}` }); });
  await w.close();
});

/* ---------- 等承租人確認：連結、當面、紙本、不同意、過期、業者經手、沒有 Email ---------- */
const NOMAIL = { 承租人姓名: '周小姐' };
/** 打開承租人那一頁，做一件事，再回到屋主的畫面。 */
const asTenant = async (w, go) => {
  await w.press('看承租人打開的畫面');
  await go();
  await w.press('回到屋主的畫面');
};
const pickRent = async (w, terms, email = true) => {
  await w.start('剛登錄');
  for (const u of ['1 樓', '2 樓', '3 樓']) await w.pick(u, '自己住');
  await w.pick('4 樓', '沒有人用');
  await w.press('存好');
  await at(w, '');
  await w.press('出租 4 樓');
  await w.press('開始出租');
  await w.press('填寫租約');
  await w.fill({ ...(email ? RENT : NOMAIL), '每月租金（元）': '20000', '押金（元）': '40000', ...terms });
};
const seeUse = async (w, what, want) => w.expect(what, (await agree(w, what)).use, want);
const CONFIRM = {
  '入住-打開不算、不同意、更正重寄、確認、補充': async (w) => {
    await pickRent(w, { 開始日: '2027-01-10' });
    await w.choose('可以提早結束，要先通知對方');
    await w.press('存好，下一步');
    await marks(w);
    await w.press('簽名並寄出');
    await w.press('簽名並寄出');
    await w.press('快轉到對方簽好名');
    await w.press('記下收到押金');
    await w.press('記下來');
    await w.press('快轉到 2027-01-10');
    await w.press('記下入住');
    await w.fill({ 電表度數: '1204' });
    await w.shot('入住-送出點交');
    await w.press('送出');
    await w.see('2027-01-10 寄到 tenant@example.com，還沒打開。2027-02-09 以前都能確認。');
    await w.shot('入住-等承租人確認', true);
    await seeUse(w, '寄出還不算入住', '自己住 3、沒有人用 1');
    await asTenant(w, async () => {
      await w.see('電表度數：1204');
      await w.shot('承租人看到的-入住', true);
      await w.press('有地方不同意');
      await w.press('送出');
      await w.see('還沒填寫明哪裡不同意');
      await w.fill({ 寫明哪裡不同意: '電表度數抄錯了' });
      await w.press('送出');
      await w.see('你寫的已經送給出租人了');
    });
    await w.see('周小姐不同意入住點交');
    await w.see('電表度數抄錯了');
    await w.shot('入住-承租人不同意', true);
    await seeUse(w, '不同意也還不算入住', '自己住 3、沒有人用 1');
    await w.press('更正後重寄');
    await w.fill({ 電表度數: '1024' });
    await w.press('送出');
    await w.see('電表度數：1024');
    await asTenant(w, async () => {
      await w.press('內容沒錯，確認');
      await w.see('你確認了入住點交。');
      w.expect('確認只有一次', await w.page.getByRole('button', { name: '內容沒錯，確認' }).count(), 0);
      await w.press('加補充');
      await w.fill({ 補充什麼: '遙控器隔天補交' });
      await w.press('加上去');
    });
    await w.see('遙控器隔天補交');
    await w.press(/^加補充/);
    await w.fill({ 補充什麼: '收到' });
    await w.press('加上去');
    await w.shot('入住-確認以後的紀錄', true);
    w.expect('確認之後不能更正入住', await w.page.getByRole('button', { name: /還沒入住|更正後重寄/ }).count(), 0);
    await seeUse(w, '確認了才算入住', '自己住 3、出租 1');
  },
  '入住-過期重寄、改寄別的信箱、改用當面': async (w) => {
    await pickRent(w, { 開始日: '2026-12-28' });
    await w.choose('可以提早結束，要先通知對方');
    await w.press('存好，下一步');
    await marks(w);
    await w.press('簽名並寄出');
    await w.press('簽名並寄出');
    await w.press('快轉到對方簽好名');
    await w.press('記下收到押金');
    await w.press('記下來');
    await w.press('記下入住');
    await w.press('送出');
    await w.press('重寄連結');
    await w.fill({ '承租人 Email': 'name@example.com' });
    await w.press('寄出');
    await w.see('寄到 name@example.com');
    await w.see('這是第 2 次寄，前面的都不能用了');
    await w.pickResult('承租人打開了，還沒回覆');
    await w.see('打開過，還沒回覆');
    await w.pickResult(/以前都沒有回覆/);
    await w.see('周小姐沒有在期限內確認入住點交');
    await w.shot('入住-連結過期', true);
    w.expect('過期後不能再按連結', await w.page.getByRole('button', { name: '看承租人打開的畫面' }).count(), 0);
    await w.press('重寄連結');
    await w.press('寄出');
    await w.see('等周小姐確認入住點交');
    await w.press('改用當面或紙本確認');
    await w.shot('改用當面或紙本');
    await w.press('記下確認');
    await w.see('當面說好，你自己記的，沒有附佐證');
    await w.see('你記下周小姐當面同意入住點交，沒有附佐證');
    await seeUse(w, '當面確認也算入住', '自己住 3、出租 1');
  },
  '搬走-不同意、紙本確認、不能取消、結清後更正': async (w) => {
    await w.start('出租中');
    await w.press('記下收到租金：3 樓');
    await w.press('記下來');
    await leaving(w, 'Lu3', '2027-01-20');
    await w.press(/快轉到 2027-01-20/);
    const f = await w.facts();
    await w.press('記下搬走');
    await w.press('送出');
    w.expect('還沒確認，押金和誰在用不變', [(await agree(w, '送出搬走點交')).use, (await w.facts()).deps], [f.use, f.deps]);
    w.expect('還沒確認不能退押金', await w.page.getByRole('button', { name: '退押金並結清' }).count(), 0);
    await w.pickResult('承租人不同意，寫了原因');
    await w.shot('搬走-承租人不同意', true);
    await w.press('改用當面或紙本確認');
    await w.choose('對方在紙本上簽名了');
    await w.press('記下確認');
    await w.see('還沒放簽好名的點交紀錄');
    await w.file('簽好名的點交紀錄', '點交紀錄.jpg');
    await w.press('記下確認');
    await w.see('接著退押金');
    w.expect('確認之後不能取消搬走', await w.page.getByRole('button', { name: /還沒搬走|不搬了/ }).count(), 0);
    await w.see('紙本簽名');
    await giveBack(w, { '扣修理費（元）': '3000', 修理什麼: '換鎖' });
    w.expect('結清之後不能倒回去', await w.page.getByRole('button', { name: /還沒結清|還沒搬走/ }).count(), 0);
    const g = await agree(w, '結清');
    await fixBack(w, { '扣修理費（元）': '5000' });
    const h = await agree(w, '更正結清的金額');
    w.expect('更正用另外的紀錄，仍是結清', [h.left - g.left, h.use, h.deps], [2000, g.use, g.deps]);
    await at(w, '/money');
    await w.shot('更正結清-原本的帳還在', true);
  },
  '搬走-承租人沒來點交，催告後往下結清': async (w) => {
    await w.start('出租中');
    await leaving(w, 'Lu3', '2027-01-20');
    await w.press(/快轉到 2027-01-20/);
    await w.press('記下搬走');
    await w.press('送出');
    await w.pickResult(/以前都沒有回覆/);
    await w.see('沒有在期限內確認搬走點交');
    await agree(w, '一直沒回覆');
    await w.more('承租人沒有來點交');
    await w.fill({ 哪一天催告的: '2027-12-31' });
    await w.press('記下來，往下結清');
    await w.see('還沒到這一天');
    await w.fill({ 哪一天催告的: '2027-02-01' });
    await w.shot('承租人沒來點交');
    await w.press('記下來，往下結清');
    await w.see('接著退押金');
    await agree(w, '催告後往下');
    await w.shot('催告之後-可以結清', true);
  },
  '解除-收回、對方不同意、過期，租約都照舊': async (w) => {
    await pickRent(w, { 開始日: '2027-02-10' });
    await w.choose('可以提早結束，要先通知對方');
    await w.press('存好，下一步');
    await marks(w);
    await w.press('簽名並寄出');
    await w.press('簽名並寄出');
    await w.press('快轉到對方簽好名');
    await w.press('記下收到押金');
    await w.press('記下來');
    const f = await w.facts();
    await w.more('不租了，解除租約');
    await w.see('可以提早結束');
    await w.page.getByLabel('要不要補償', { exact: true }).click();
    w.expect('離開始還有一個月以上，不能要補償', await w.page.getByRole('option', { name: /補償.*周小姐|周小姐補償/ }).evaluateAll((all) => all.map((x) => x.hasAttribute('data-disabled') || x.getAttribute('aria-disabled') === 'true')), [true, true]);
    await w.page.keyboard.press('Escape');
    await w.shot('解除-不能要補償');
    await w.fill({ 為什麼: '臨時要自己住' });
    await w.press('寄給周小姐同意');
    await w.see('以前沒有回覆，租約就照舊');
    await asTenant(w, async () => {
      await w.see('不影響任何一方依契約或法律能主張的權利');
      await w.shot('承租人看到的-解除', true);
      await w.press('不同意');
      await w.press('送出');
      await w.see('你不同意，租約照舊。');
    });
    await same(w, '對方不同意解除', f);
    await w.more('不租了，解除租約');
    await w.fill({ 為什麼: '臨時要自己住' });
    await w.press('寄給周小姐同意');
    await w.pickResult(/以前都沒有回覆/);
    await same(w, '解除過期', f);
    w.expect('過期就結束，沒有還在等', await w.page.getByText('等周小姐同意解除租約').count(), 0);
    await w.more('不租了，解除租約');
    await w.fill({ 為什麼: '臨時要自己住' });
    await w.press('寄給周小姐同意');
    await asTenant(w, async () => {
      await w.press('同意解除');
      await w.press('確定同意');
      await w.see('你同意了，租約解除。');
    });
    await w.see('40,000 元');
    await agree(w, '對方同意解除');
    await w.press('記下退還');
    await w.press('記下來');
    w.expect('押金退清', (await agree(w, '退清')).deps, []);
  },
  '解除-不能提早結束的，補償由雙方談': async (w) => {
    await pickRent(w, { 開始日: '2027-03-01' });
    await w.choose('不能提早結束，要雙方談好');
    await w.press('存好，下一步');
    await marks(w);
    await w.press('簽名並寄出');
    await w.press('簽名並寄出');
    await w.press('快轉到對方簽好名');
    // 沒收押金：同意當下就結束
    await w.more('不租了，解除租約');
    await w.fill({ 為什麼: '雙方說好' });
    await w.pick('要不要補償', '周小姐補償你');
    await w.fill({ '補償多少（元）': '1000' });
    await w.press('寄給周小姐同意');
    await w.see('還沒收押金，沒有錢可以扣');
    await w.pick('要不要補償', '你補償周小姐');
    await w.fill({ '補償多少（元）': '20001' });
    await w.press('寄給周小姐同意');
    await w.see('補償最多一個月租金');
    await w.shot('解除-雙方談補償');
    await w.pick('要不要補償', '都不用補償');
    await w.press('寄給周小姐同意');
    await w.press('改用紙本');
    await w.press('上傳，記下同意');
    await w.see('還沒放雙方簽好的紙本');
    await w.file('雙方簽好的紙本', '解除同意書.pdf');
    await w.press('上傳，記下同意');
    await w.see('租約已經解除');
    await agree(w, '沒有錢要退，當下結束');
    await w.shot('解除-紙本簽好', true);
  },
  '不搬了-同意、不同意、紙本': async (w) => {
    await w.start('出租中');
    const f = await w.facts();
    const ask = async (how) => {
      await w.more('承租人不搬了');
      await w.choose(how);
    };
    const mail = '說好要搬，現在改成不搬，寄信請林小姐同意';
    await leaving(w, 'Lu3', '2027-02-20');
    await ask(mail);
    await w.press('送出');
    await asTenant(w, async () => {
      await w.press('不同意');
      await w.press('送出');
      await w.see('你不同意，照原本說好的日子搬。');
    });
    await w.see('2027-02-20');
    w.expect('不同意就照原本搬', await w.page.getByRole('button', { name: '承租人不搬了' }).or(w.page.getByRole('button', { name: '其他', exact: true })).count() > 0);
    await ask(mail);
    await w.press('送出');
    await w.press('快轉到承租人同意');
    await same(w, '同意不搬', f);
    w.expect('不搬了以後，能再記要搬走', await w.page.getByRole('button', { name: /承租人要搬走|其他/ }).count() > 0);
    await leaving(w, 'Lu3', '2027-02-20');
    await ask('說好要搬，現在改成不搬，雙方簽了紙本');
    await w.press('送出');
    await w.see('還沒放雙方簽好的紙本');
    await w.file('雙方簽好的紙本', '同意書.jpg');
    await w.press('送出');
    await same(w, '紙本同意不搬', f, 1);
    await agree(w, '不搬了');
  },
  '業者經手-點交由業者辦，屋主看得到': async (w) => {
    await w.start('代管中');
    await at(w, '/rent/Lu3');
    await w.more('承租人要搬走');
    await w.choose('雙方說好提早搬');
    await w.fill({ 最後一天: '2027-01-20' });
    await w.press('記下來');
    await w.pickResult('安心代管送出點交，等承租人確認');
    await w.see('點交由安心代管辦');
    w.expect('屋主不能代業者更正或確認', await w.page.getByRole('button', { name: /重寄|改用|更正|記下搬走/ }).count(), 0);
    await w.shot('業者經手-等承租人確認', true);
    await agree(w, '業者送出搬走點交');
    await w.pickResult('承租人不同意，寫了原因');
    await w.see('由安心代管和對方談好，再更正重寄');
    await w.pickResult('安心代管更正後重寄');
    await w.press('快轉到承租人確認');
    await w.see('從連結確認');
    await agree(w, '承租人確認業者的點交');
    await w.shot('業者經手-確認之後', true);
  },
  '沒有 Email-從簽約走到搬走結清': async (w) => {
    await pickRent(w, { 開始日: '2027-01-10' }, false);
    await w.choose('可以提早結束，要先通知對方');
    await w.press('存好，下一步');
    await marks(w);
    await w.see('沒有周小姐的 Email');
    await w.shot('沒有Email-用紙本簽', true);
    await w.press('印出來簽');
    await w.shot('沒有Email-印出來');
    await w.press('內容固定，去印');
    await w.press('上傳簽好的租約');
    await w.press('上傳');
    await w.see('還沒放簽好的租約');
    await w.file('簽好的租約', '紙本租約.pdf');
    await w.press('上傳');
    await w.see('由你交給對方');
    await w.shot('紙本租約-等對方確認', true);
    await agree(w, '紙本租約等確認');
    await asTenant(w, async () => {
      await w.shot('承租人看到的-紙本租約', true);
      await w.press('不是我簽的');
      await w.press('送出');
      await w.see('你說這不是你簽的，出租人會看到。');
    });
    await w.press('上傳簽好的租約');
    await w.file('簽好的租約', '紙本租約-重簽.pdf');
    await w.press('上傳');
    await asTenant(w, () => w.press('是我簽的'));
    await w.press('記下收到押金');
    await w.press('記下來');
    await w.see('印出來交給承租人的');
    await w.shot('沒有Email-要印出來交的', true);
    await w.press('記下交給對方了');
    await w.press('記下來');
    await w.press('快轉到 2027-01-10');
    await w.press('記下入住');
    w.expect('沒有 Email 不能選寄連結', await w.page.getByRole('dialog').getByRole('radio').first().isDisabled());
    await w.press('送出');
    await seeUse(w, '當面確認入住', '自己住 3、出租 1');
    await w.home();
    await w.press(/^記下收到租金：4 樓/);
    await w.press('記下來');
    await w.press('看租約：4 樓出租');
    await w.more('承租人要搬走');
    await w.choose('雙方說好提早搬');
    await w.fill({ 最後一天: '2027-01-10' });
    await w.press('記下來');
    w.expect('沒有 Email，不搬了只能用紙本', await (async () => { await w.more('承租人不搬了'); const off = await w.page.getByLabel(/寄信請周小姐同意/).isDisabled(); await w.press('取消'); return off; })());
    await w.press('記下搬走');
    await w.press('送出');
    await giveBack(w);
    await w.see('押金退還證明');
    await agree(w, '沒有 Email 結清');
    await w.home();
    await w.see('份文件要印出來交給周小姐');
    await w.press(/^記下交給周小姐了/);
    await w.press('記下來');
    await w.home();
    await w.unseen('份文件要印出來交給周小姐');
    await agree(w, '全部交給對方');
  },
  '沒有 Email-起租前解除用紙本': async (w) => {
    await pickRent(w, { 開始日: '2027-01-15' }, false);
    await w.choose('可以提早結束，要先通知對方');
    await w.press('存好，下一步');
    await marks(w);
    await w.press('印出來簽');
    await w.press('內容固定，去印');
    await w.press('上傳簽好的租約');
    await w.file('簽好的租約', '紙本租約.pdf');
    await w.press('上傳');
    await w.press('快轉到承租人確認');
    await w.press('記下收到押金');
    await w.press('記下來');
    await w.more('不租了，解除租約');
    await w.fill({ 為什麼: '雙方說好' });
    await w.pick('要不要補償', '你補償');
    await w.fill({ '補償多少（元）': '10000' });
    await w.press('寫好，用紙本簽');
    await w.see('請周小姐在紙本上簽名');
    await w.shot('沒有Email-解除用紙本', true);
    await agree(w, '等紙本簽名');
    await w.press('上傳雙方簽好的紙本');
    await w.file('雙方簽好的紙本', '解除同意書.pdf');
    await w.press('上傳，記下同意');
    await w.see('50,000 元');
    await w.press('記下退還');
    await w.press('記下來');
    const f = await agree(w, '解除退清');
    w.expect('補償算支出', [f.left, f.deps], [-10000, []]);
  },
  '賣房-等承租人確認時過戶，之後由你辦完': async (w) => {
    await w.start('準備賣');
    await sign2(w);
    await leaving(w, 'Lu4', '2027-01-10');
    await w.press('記下搬走');
    await w.press('送出');
    await at(w, '/sale');
    await w.see('搬走點交還沒確認');
    await w.shot('賣房-還在等承租人確認', true);
    const f = await agree(w, '過戶前還在等');
    await over(w);
    await at(w, '/sale');
    await w.see('等承租人確認之後才知道交給誰');
    w.expect('還沒確認，不能把押金交給買方', await w.page.getByRole('button', { name: /4 樓.*押金|交給買方：4 樓/ }).count(), 0);
    await w.shot('過戶後-還在等承租人確認', true);
    const g = await agree(w, '過戶後還在等');
    w.expect('押金還在', g.deps, f.deps);
    await at(w, '/rent/Lu4');
    await w.press('快轉到承租人確認');
    await agree(w, '過戶後承租人確認');
    await at(w, '/rent/Lu4');
    await giveBack(w);
    await agree(w, '過戶後結清');
  },
};
const confirms = picked(CONFIRM).map(([name, go], i) => async () => {
  const w = await open(i % 2 ? 1440 : 1280, `確認-${name}`);
  await go(w).catch((e) => { throw Object.assign(e, { message: `確認-${name}：${e.message}`, stack: `確認-${name} ${e.stack}` }); });
  await w.close();
});

/** 手機寬 390：每個起點把每一頁打開，沒有字或按鈕跑到畫面外，回得了上一層，工具列整排看得到。 */
const phones = ['剛登錄', '出租中', '租約快到期', '代管中', '準備賣'].map((name) => async () => {
  const w = await open(390, `手機-${name}`);
  await w.start(name);
  if (name === '準備賣') {
    await sign2(w);
    await over(w);
  }
  await w.tab('正在辦的事');
  const ids = await w.page.evaluate(() => [...document.querySelectorAll('a[href*="/rent/"], a[href*="/mandate/"]')].map((a) => a.getAttribute('href').split('house')[1]));
  const out = () => w.page.evaluate(() => [...document.querySelectorAll('[data-scroll-region] *, nav *, [data-prototype-bar] *, header *')].filter((el) => {
    if (!el.childElementCount && !el.textContent.trim() && el.tagName !== 'INPUT') return false;
    if (el.closest('[aria-hidden="true"], .sr-only') || !el.getClientRects().length) return false;
    const r = el.getBoundingClientRect();
    return r.width > 1 && (r.right > innerWidth + 1 || r.left < -1);
  }).map((el) => el.textContent.trim().slice(0, 20)).slice(0, 3));
  for (const p of ['', '/money', '/docs', '/who', '/title', '/matters', '/sale', ...new Set(ids), ...[...new Set(ids)].filter((x) => x.startsWith('/rent/')).map((x) => `${x}/text`)]) {
    await at(w, p);
    const cut = await out();
    if (cut.length) w.bad(`${p || '總覽'} 有東西在畫面外：${cut.join('、')}`);
    await w.shot(`${(p || '總覽').replace(/^\//, '').replace(/\//g, '-')}`, ['', '/money', '/sale'].includes(p));
  }
  await at(w, '/money');
  await w.crumb('四層透天');
  for (const b of ['看說明', '快轉日期']) if (!(await w.page.getByRole('button', { name: b }).count())) continue; else w.expect(`「${b}」整顆在畫面裡`, await w.page.getByRole('button', { name: b }).first().evaluate((el) => { const r = el.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth; }));
  await w.close();
});

/** 手機寬，賣掉那一頁從過戶到交接辦完，每按一次都看：沒有左右超出，主要按鈕整顆看得到。 */
phones.push(async () => {
  const w = await open(390, '手機-賣掉每一步');
  await w.start('出租中');
  await sign2(w);
  await over(w);
  const fits = async (when) => {
    await at(w, '/sale');
    await w.check(when);
    const m = await w.page.evaluate(() => {
      const box = document.querySelector('[data-scroll-region]');
      const main = document.querySelector('[data-scroll-region] [data-slot=button][data-variant=default]')?.getBoundingClientRect();
      const name = document.querySelector('[data-slot=page-heading]').getBoundingClientRect();
      return { wide: box.scrollWidth - box.clientWidth, main: !main || (main.left >= 0 && main.right <= innerWidth), top: Math.round(name.height) };
    });
    if (m.wide > 1 || !m.main) w.bad(`${when}：左右超出 ${m.wide}，主要按鈕${m.main ? '看得到' : '跑出畫面'}`);
  };
  await fits('過戶之後');
  const main = () => w.page.locator('[data-scroll-region] [data-slot=button][data-variant=default]');
  for (let i = 0; i < 12 && (await main().count()); i++) {
    const name = (await main().innerText()).trim();
    await main().click();
    await w.page.waitForTimeout(150);
    const box = w.page.getByRole('dialog').or(w.page.getByRole('alertdialog'));
    if (await box.count()) await box.last().locator('[data-slot=button][type=submit], [data-slot=alert-dialog-action]').click();
    else await w.press('記下收到租金').then(() => w.press('記下來'));
    await fits(`按了「${name}」`);
    if (i === 0) await w.shot('交出第一筆押金之後', true);
  }
  await w.see('交接都辦完了');
  await w.shot('交接辦完', true);
  // 按鈕不能按、旁邊寫原因的那一種：有查封，記不了過戶
  await w.start('從頭');
  await w.press('登錄不動產');
  await apply(w);
  await w.pickResult('通過：你單獨所有，有查封');
  await w.press('之後再說');
  await sign2(w);
  await fits('有查封，不能記過戶');
  await w.shot('有查封-不能記過戶', true);
  await w.close();
});
const both = (f) => [1280, 1440].filter((x) => !process.env.WIDTH || x === Number(process.env.WIDTH)).map((x) => () => f(x));
const RUN = { 從頭: both(whole), 起點: [1280, 1440].filter((x) => !process.env.WIDTH || x === Number(process.env.WIDTH)).flatMap(starts), 退回: back, 先後: order, 登記: titles, 確認: confirms, 手機: phones };
const jobs = Object.entries(RUN).filter(([k]) => !ONLY || k === ONLY).flatMap(([, v]) => v);
// 一次最多四頁同時走，不把電腦佔滿
const [part, parts] = (process.env.PART ?? '1/1').split('/').map(Number);
const line = jobs.filter((_, i) => i % parts === part - 1);
const lane = async () => {
  for (let f = line.shift(); f; f = line.shift()) await f().catch((e) => problems.push(`走不下去：${e.stack.replace(/\u001b\[\d+m/g, '').split('\n').filter((l) => /Error|walk\.mjs|waiting/.test(l)).slice(0, 5).map((l) => l.trim().replace(/file:.*\//, '')).join(' / ').slice(0, 500)}`));
};
await Promise.all([lane(), lane(), lane(), lane()]);
// DUMP=1：走不下去的那幾頁，印出畫面上的文字
if (process.env.DUMP) for (const c of browser.contexts()) for (const p of c.pages()) console.log(`--- ${p.url().split('#')[1]}\n${(await p.evaluate(() => (document.querySelector('[data-scroll-region]')?.innerText ?? '') + [...document.querySelectorAll('[role=dialog],[role=alertdialog]')].map((x) => `\n[對話框] ${x.innerText}`).join(''))).replace(/\n+/g, '\n').slice(0, 1800)}`);
await browser.close();
console.log(`檢查 ${checked} 個畫面。無障礙檢查：${findings.size ? [...findings].join('；') : '沒有發現'}`);
if (problems.length) {
  console.log(`有 ${problems.length} 個問題：\n${[...new Set(problems)].join('\n')}`);
  process.exitCode = 1;
} else console.log('沒有問題。');
