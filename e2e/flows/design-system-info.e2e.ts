import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { newUserContext, signInCached } from '../baseline/session';
import { infoLayoutProblems } from '../helpers/info-layout';
import { TWO_HALVES_ROSTER, seedCoOwnerConsent, seedDraft, seedProperty, uniqueSuffix, verifyPropertyViaApi } from '../helpers/api';

// 資訊頁版型的渲染後量測（#1131，#1128 的 G8、G9、G14、G17、G18）。共有人同意書核對是第一個用資訊頁版型的路由（登記表 src/lib/ui-structure/route-registry.mjs）。
// 期望值來自主題檔 src/components/reui/theme-linear.css：頁首 44px、右欄 320px、資訊頁內容欄最寬 760px。
// 這支測試由 CI 的 usability 工作跑；開發機不跑（#1006）。截圖上傳成 CI 的 design-system-screenshots。
// 審核台只有平台營運者能開，所以用營運者登入（BASELINE_OPERATOR_EMAIL，PLATFORM_OPERATOR_EMAILS 由 scripts/e2e/run-e2e.sh 設定）。
// 區塊主從（區塊分得開、右欄與內容區可分、標題字級）用 e2e/helpers/info-layout.ts 的 infoLayoutProblems 量，和展示站的資訊頁同一份（#1132）。
// 已遷移的資訊頁都必須有這項量測，守門測試是 src/lib/ui-structure/info-layout.guard.test.ts。
// 測試開始前用屋主走既有的 API 備一筆共有人同意書：登記兩人各二分之一的共有物件並通過核對、建一份草稿合約、
// 同意共有人同意書的個資告知、上傳涵蓋第 2 列的同意書。審核台因此有一筆共有人同意書待核對。

import { ROUTE_REGISTRY } from '../../src/lib/ui-structure/route-registry.mjs';

const OPERATOR_EMAIL = process.env.BASELINE_OPERATOR_EMAIL ?? 'e2e-operator@example.com';
const OWNER_STATE = 'e2e-results/.auth/state.json';
const ROUTE = '/desk/co-owner-consents/[id]';
const FILLABLE = 'input, select, textarea, [contenteditable], [role=combobox], [role=textbox], [role=radio], [role=checkbox]';

/**
 * 等詳情真的畫出來。正式建置的伺服器用串流回應：內容送到之前畫面是載入中的骨架（loading.tsx，右欄標 aria-busy），
 * 送到的內容先放在一個 hidden 的容器，接著才換掉骨架。換掉之前，骨架與內容各有一份右欄（run 50651138692）。
 * 內容欄的標題看得到，就代表已經換好，只剩一份。
 */
async function waitForDetail(page: Page): Promise<void> {
  await expect(page.locator('[data-template="info"] [data-slot="page-content"] h1')).toBeVisible();
  await expect(page.locator('[data-slot="page-aside"][aria-busy="true"]')).toHaveCount(0);
}

test.describe('資訊頁版型 共有人同意書核對', () => {
  test.describe.configure({ mode: 'serial' });
  test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });

  let owner: BrowserContext;
  let operator: BrowserContext;
  let page: Page;
  let detailHref = '';

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(240_000);
    expect(ROUTE_REGISTRY.find((e) => e.route === ROUTE)).toMatchObject({ template: 'info', status: 'migrated' });
    owner = await newUserContext(browser, { storageState: OWNER_STATE, deviceScaleFactor: 2 });
    const ownerPage = await owner.newPage();
    // 地址不得用 seedProperty 的預設值：同一個屋主帳號之後跑 usability.e2e.ts，它的「新版資產列表的摘要（資料庫）」
    // 用預設地址找唯一的一列（#912），同地址的物件多一筆就點不到（run 50649429841）。列表量測也用自己的地址（松仁路）
    const property = await seedProperty(ownerPage, `資訊頁量測物件 ${uniqueSuffix()}`, '台北市中山區南京東路三段 8 號 2 樓');
    await verifyPropertyViaApi(ownerPage, browser, property, { roster: TWO_HALVES_ROSTER });
    const contractId = await seedDraft(ownerPage, property.id);
    await seedCoOwnerConsent(ownerPage, contractId);
    operator = await newUserContext(browser, { deviceScaleFactor: 2 });
    page = await operator.newPage();
    await signInCached(page, OPERATOR_EMAIL);
  });

  test.afterAll(async () => {
    await owner?.close();
    await operator?.close();
  });

  test('從列表點進看得到「第 n／共 m」與上一筆、下一筆（G18）', async () => {
    await page.goto('/desk');
    const row = page.locator('[data-template="list"] a[href^="/desk/co-owner-consents/"]').first();
    await expect(row).toBeVisible();
    detailHref = (await row.getAttribute('href')) ?? '';
    await row.click();
    await page.waitForURL((url) => url.pathname === detailHref);
    const pager = page.locator('[data-template="info"] [data-slot="record-pager"]');
    await expect(pager).toBeVisible();
    await expect(pager).toContainText(/第 \d+／共 \d+/);
    await expect(pager.getByRole('button', { name: '上一筆' }).or(pager.getByRole('link', { name: '上一筆' }))).toHaveCount(1);
    await expect(pager.getByRole('button', { name: '下一筆' }).or(pager.getByRole('link', { name: '下一筆' }))).toHaveCount(1);
  });

  test('直接開網址看不到「第 n／共 m」（G18）', async () => {
    expect(detailHref).not.toBe('');
    // 新分頁：沒有從列表打開過
    const direct = await operator.newPage();
    await direct.goto(detailHref);
    await expect(direct.locator('[data-template="info"] h1')).toBeVisible();
    await expect(direct.locator('[data-slot="record-pager"]')).toHaveCount(0);
    await direct.close();
  });

  test('回到列表後在同一個分頁直接打網址，也看不到「第 n／共 m」（G18）', async () => {
    await page.goto('/desk');
    await expect(page.locator('[data-template="list"] a[href^="/desk/co-owner-consents/"]').first()).toBeVisible();
    await page.goto(detailHref);
    await expect(page.locator('[data-template="info"] h1')).toBeVisible();
    await expect(page.locator('[data-slot="record-pager"]')).toHaveCount(0);
  });

  test('結構與尺寸（G8、G9、G14、G17）', async () => {
    await page.goto(detailHref);
    await waitForDetail(page);
    const root = page.locator('[data-template="info"]');
    await expect(root).toHaveCount(1);
    // G9：頁首、右欄與內容欄寬對照主題檔
    expect((await page.locator('[data-slot="page-header"]').boundingBox())?.height).toBe(44);
    const aside = page.locator('aside[data-slot="page-aside"][data-placement="inline"]');
    await expect(aside).toBeVisible();
    expect((await aside.boundingBox())?.width).toBe(320);
    const content = page.locator('[data-slot="page-content"]');
    expect((await content.boundingBox())?.width).toBeLessThanOrEqual(760);
    // G8：右欄內沒有可填元素與按鈕；可填元素都在內容欄
    expect(await aside.locator(`${FILLABLE}, button`).count()).toBe(0);
    const fillable = await root.locator(FILLABLE).evaluateAll((els) => els.filter((el) => !el.closest('[data-slot="page-content"]')).length);
    expect(fillable).toBe(0);
    expect(await content.locator(FILLABLE).count()).toBeGreaterThan(0);
    // G14：主要動作至多一個，而且在頁首內
    const primaries = page.locator('[data-slot="button"][data-variant="default"]');
    expect(await primaries.count()).toBeLessThanOrEqual(1);
    expect(await primaries.evaluateAll((els) => els.filter((el) => !el.closest('[data-slot="page-header"]')).length)).toBe(0);
    // G17：內容欄順序固定是標題、屬於誰（狀態列）、狀態文字、內容；提示沒有帶底色的框
    const order = await content.evaluate((el) => {
      const top = (selector: string) => el.querySelector(selector)?.getBoundingClientRect().top ?? -1;
      return [top('h1'), top('[data-slot="badge"]'), top('[role="status"], [role="alert"]'), top('section')];
    });
    expect(order.every((y) => y >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    const boxed = await content.evaluate((el) => {
      const base = getComputedStyle(el).backgroundColor;
      return Array.from(el.querySelectorAll('[role="alert"], [role="status"]')).filter((n) => {
        const bg = getComputedStyle(n).backgroundColor;
        return bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent' && bg !== base;
      }).length;
    });
    expect(boxed).toBe(0);
  });

  test('區塊主從：區塊分得開、右欄可分、標題字級有主從（#1132）', async () => {
    await page.goto(detailHref);
    await waitForDetail(page);
    expect(await infoLayoutProblems(page)).toEqual([]);
  });

  test('區塊主從的量測抓得到故意寫錯的版面（#1132）', async () => {
    await page.goto(detailHref);
    await waitForDetail(page);
    expect.soft(await infoLayoutProblems(page), '正常的頁面不該有違規').toEqual([]);
    // 區塊之間的留白拿掉（這一頁現在是 Linear 版，區塊靠留白分開；ReUI 版的容器規則由 design-system-reui.e2e.ts 自我檢查）
    await page.evaluate(() => {
      for (const section of Array.from(document.querySelectorAll<HTMLElement>('[data-template="info"] section[aria-labelledby]'))) section.parentElement?.setAttribute('style', 'gap:0');
    });
    expect.soft((await infoLayoutProblems(page)).some((p) => p.includes('間距')), '區塊之間沒有留白沒被抓到').toBe(true);
    // 區塊標題縮到和內文一樣大
    await page.goto(detailHref);
    await waitForDetail(page);
    await page.evaluate(() => {
      for (const h2 of Array.from(document.querySelectorAll<HTMLElement>('[data-template="info"] section[aria-labelledby] h2'))) h2.setAttribute('style', 'font-size:12px');
    });
    expect.soft((await infoLayoutProblems(page)).some((p) => p.includes('不大於內文')), '區塊標題不夠大沒被抓到').toBe(true);
    // 頁首標題縮到比區塊標題小
    await page.goto(detailHref);
    await waitForDetail(page);
    await page.evaluate(() => document.querySelector<HTMLElement>('[data-template="info"] h1:not(.sr-only)')?.setAttribute('style', 'font-size:14px'));
    expect.soft((await infoLayoutProblems(page)).some((p) => p.includes('頁首標題')), '頁首標題字級不夠大沒被抓到').toBe(true);
    // 右欄與內容區沒有邊界
    await page.goto(detailHref);
    await waitForDetail(page);
    await page.evaluate(() => {
      const aside = document.querySelector<HTMLElement>('[data-slot="page-aside"][data-placement="inline"]');
      const region = document.querySelector<HTMLElement>('[data-template="info"] [data-scroll-region="workspace"]');
      if (aside && region) aside.setAttribute('style', `border:0;background-color:${getComputedStyle(region).backgroundColor}`);
    });
    expect.soft((await infoLayoutProblems(page)).some((p) => p.includes('右欄')), '右欄分不出來沒被抓到').toBe(true);
  });

  test('截圖：詳情（1440 寬、2 倍）', async () => {
    await page.goto('/desk');
    await page.locator(`[data-template="list"] a[href="${detailHref}"]`).click();
    await page.waitForURL((url) => url.pathname === detailHref);
    await expect(page.locator('[data-slot="record-pager"]')).toBeVisible();
    await page.screenshot({ path: 'e2e/screenshots/design-system-info-detail.png', fullPage: false });
  });

  test('截圖：窄螢幕右欄收起，頁首有打開右欄的按鈕', async () => {
    await page.setViewportSize({ width: 900, height: 900 });
    await page.goto(detailHref);
    await waitForDetail(page);
    // 原位的右欄收起；抽屜還沒打開，所以沒有抽屜裡的那一份
    await expect(page.locator('aside[data-slot="page-aside"][data-placement="inline"]')).toBeHidden();
    await expect(page.locator('[data-slot="page-aside"][data-placement="sheet"]')).toHaveCount(0);
    const open = page.getByRole('button', { name: '查看屬性' });
    await expect(open).toBeVisible();
    await page.screenshot({ path: 'e2e/screenshots/design-system-info-narrow.png', fullPage: false });
    // 打開抽屜才有右欄內容，內容同樣沒有可填元素（G8）
    await open.click();
    const sheet = page.locator('[data-slot="page-aside"][data-placement="sheet"]');
    await expect(sheet).toBeVisible();
    await expect(sheet).toContainText('項目編號末碼');
    expect(await sheet.locator(FILLABLE).count()).toBe(0);
  });
});
