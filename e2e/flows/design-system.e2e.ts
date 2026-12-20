import { expect, test, type Page } from '@playwright/test';
import { DS_METRICS, designSystemViolations, type DesignSystemExpectation } from '../helpers/design-system';
import { seedDraft, seedVerifiedProperty, uniqueSuffix } from '../helpers/api';
import { muteDevServerReload, signIn } from '../baseline/session';

// 設計系統 v2 的渲染後量測（設計系統草案第七節）。對已經改用頁面範本的頁面，量頁首列、列、按鈕、外框與字級，違規數必須是 0。
// 沒有基準檔：這些是數值的規則，不是「不比現在差」，所以一律是 0。
// 新頁面改用範本後加進下面的清單；全部頁面都改完時，清單改成從路由表推出來，沒登記的路由讓測試失敗。
// 執行：npm run e2e -- e2e/flows/design-system.e2e.ts（CI 的 usability 工作會跑）。

const TARGETS: { name: string; path: string; expectation: DesignSystemExpectation; screenshot: string }[] = [
  // 示範資料（林小姐）：要處理 3 列（不動產與動產混排）、不動產 4 列、動產 5 列、服務 2 列、修繕中 1 列（動產）、合約 2 列
  {
    name: '資產總覽（示範資料）',
    path: '/owner?account=lin%40example.com',
    expectation: { minRows: 17, sections: ['要處理', '不動產', '動產', '服務', '修繕中', '合約'] },
    screenshot: '12-資產總覽-內容第三版-實際畫面.png',
  },
  // 示範資料（陳家）：六段都有列，合約那一段有生效中、簽署中與 90 天內到期的
  {
    name: '資產總覽（示範資料，各段都有）',
    path: '/owner?account=chen.ming%40example.com',
    expectation: { minRows: 14, sections: ['要處理', '不動產', '動產', '服務', '修繕中', '合約'] },
    screenshot: '12b-資產總覽-內容第三版-各段都有.png',
  },
  // 資料庫：測試帳號沒有資產，量的是空狀態
  { name: '資產總覽（沒有資產）', path: '/owner', expectation: { minRows: 0, sections: [] }, screenshot: '13-資產總覽-內容第三版-沒有資產.png' },
];

// 設了 DS_SCREENSHOT_DIR 時，另外用 2 倍的解析度把每個畫面存成圖（給使用者看的截圖）；平常與 CI 不存。
const SCREENSHOT_DIR = process.env.DS_SCREENSHOT_DIR;

for (const target of TARGETS) {
  test(`設計系統量測：${target.name}`, async ({ page, browser }, testInfo) => {
    await muteDevServerReload(page.context());
    await page.goto(target.path);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    const violations = await designSystemViolations(page, target.expectation);
    expect(violations, `${target.name} 不符合設計系統的數值：\n${violations.join('\n')}`).toEqual([]);

    if (SCREENSHOT_DIR) {
      const { baseURL, viewport, timezoneId, locale, colorScheme, storageState } = testInfo.project.use;
      const context = await browser.newContext({ baseURL, viewport, timezoneId, locale, colorScheme, storageState, deviceScaleFactor: 2 });
      const shot = await context.newPage();
      await shot.goto(target.path);
      await expect(shot.getByRole('heading', { level: 1 })).toBeVisible();
      await shot.evaluate(() => document.fonts.ready);
      // next dev 的開發工具浮動按鈕會蓋住側欄左下角，截圖時藏起來（正式站沒有這顆按鈕）
      await shot.addStyleTag({ content: 'nextjs-portal { display: none !important; }' });
      // 內容比視窗長時把視窗拉高到整頁都看得到：捲動區在卡片裡，整頁截圖（fullPage）截不到捲動區裡的內容
      const overflow = await shot.evaluate(() => {
        const scroller = document.querySelector('[data-ds="linear"] [data-scroll-region="workspace"]');
        return scroller ? scroller.scrollHeight - scroller.clientHeight : 0;
      });
      if (overflow > 0 && viewport) await shot.setViewportSize({ width: viewport.width, height: viewport.height + overflow });
      await shot.screenshot({ path: `${SCREENSHOT_DIR}/${target.screenshot}` });
      await context.close();
    }
  });
}

// 草稿續編（「引導式建立」範本）：資料庫的租賃草稿，量第一項（當事人與標的）。右欄的項目清單是列，至少 7 列。
// 換項目、缺項、簽名框與確認送簽那幾項的量測在 e2e/flows/contract-draft-steps.e2e.ts（走完整個流程，CI 不跑）。
test('設計系統量測：草稿續編（引導式建立）', async ({ page, browser }) => {
  test.setTimeout(300_000);
  await muteDevServerReload(page.context());
  const property = await seedVerifiedProperty(page, browser, `E2E 設計系統草稿 ${uniqueSuffix()}`);
  const contractId = await seedDraft(page, property.id);
  await page.goto(`/contracts/${contractId}/edit`, { timeout: 120_000 });
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 120_000 });
  await expect(page.getByRole('navigation', { name: '要完成的項目' })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  const sections = await page.evaluate(() => Array.from(document.querySelectorAll('main section > div > h2')).map((el) => (el.textContent ?? '').trim()));
  const violations = await designSystemViolations(page, { minRows: 7, sections });
  expect(violations, `草稿續編不符合設計系統的數值：\n${violations.join('\n')}`).toEqual([]);
});

// 設定 › 設計系統（「設定」範本）。只有平台營運者能開，所以另外登入營運者；其他測試用的屋主帳號拿來驗證被擋下。
// 這一段會改全平台的品牌色，所以排在最後，而且最後還原成預設：上面的量測要的是主題檔的預設值。
const OPERATOR_EMAIL = process.env.BASELINE_OPERATOR_EMAIL ?? 'e2e-operator@example.com';
const SETTINGS_PATH = '/settings/design-system';
const SETTINGS_SECTIONS = ['品牌色', '顏色', '字級', '尺寸與元件', '頁面類型'];
/** 改成另一個合格的顏色（白字在上面 6.02:1）。 */
const OTHER_BRAND = '#1f6f5c';
/** Linear 畫面量到的原值：白字在上面只有 3.96:1，不合格。 */
const LOW_CONTRAST_BRAND = '#6d78d5';

const brandOf = (page: Page) => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--brand').trim().toLowerCase());

async function shoot(page: Page, name: string) {
  if (!SCREENSHOT_DIR) return;
  await page.addStyleTag({ content: 'nextjs-portal { display: none !important; }' });
  const overflow = await page.evaluate(() => {
    const scroller = document.querySelector('[data-ds="linear"] [data-scroll-region="workspace"]');
    return scroller ? scroller.scrollHeight - scroller.clientHeight : 0;
  });
  const size = page.viewportSize();
  if (overflow > 0 && size) await page.setViewportSize({ width: size.width, height: size.height + overflow });
  await page.screenshot({ path: `${SCREENSHOT_DIR}/${name}` });
  if (size) await page.setViewportSize(size);
}

test('設計系統量測：設定 › 設計系統（非平台營運者被擋下）', async ({ page }) => {
  await muteDevServerReload(page.context());
  await page.goto(SETTINGS_PATH);
  await expect(page.getByText('只有平台營運者身分能開啟設計系統。')).toBeVisible();
  await expect(page.getByRole('textbox', { name: '品牌色的色碼' })).toHaveCount(0);
  expect((await page.request.get('/api/settings/design-system')).status()).toBe(403);
  expect((await page.request.put('/api/settings/design-system', { data: { brand: OTHER_BRAND } })).status()).toBe(403);
  expect((await page.request.delete('/api/settings/design-system')).status()).toBe(403);
});

test('設計系統量測：設定 › 設計系統（平台營運者調整品牌色）', async ({ request, browser }, testInfo) => {
  test.setTimeout(300_000);
  const { baseURL, viewport, timezoneId, locale, colorScheme } = testInfo.project.use;
  // 設了 DS_SCREENSHOT_DIR 時用 2 倍的解析度，截圖直接從這個畫面存
  // 登入狀態明確給空的：不給的話會沿用這個測試專案的屋主帳號
  const context = await browser.newContext({ baseURL, viewport, timezoneId, locale, colorScheme, storageState: { cookies: [], origins: [] }, deviceScaleFactor: SCREENSHOT_DIR ? 2 : 1 });
  await muteDevServerReload(context);
  const operator = await context.newPage();
  await signIn(operator, OPERATOR_EMAIL);
  const input = operator.getByRole('textbox', { name: '品牌色的色碼' });
  const save = operator.getByRole('button', { name: '儲存', exact: true });
  const reset = operator.getByRole('button', { name: '還原成預設' });

  try {
    // 1. 預設值：量測，並確認畫面上的值就是實際套用的值
    await operator.goto(SETTINGS_PATH);
    await expect(operator.getByRole('heading', { level: 1, name: '設計系統' })).toBeVisible();
    await operator.evaluate(() => document.fonts.ready);
    const expectation: DesignSystemExpectation = { minRows: 0, sections: SETTINGS_SECTIONS, minSettingControls: 2 };
    let violations = await designSystemViolations(operator, expectation);
    expect(violations, `設定 › 設計系統 不符合設計系統的數值：\n${violations.join('\n')}`).toEqual([]);
    await expect(input).toHaveValue(await brandOf(operator));
    await expect(save).toBeDisabled();
    await expect(reset).toBeDisabled();
    await shoot(operator, '14-設定-設計系統.png');

    // 2. 對比不合格：不能存，畫面寫出實際的對比與門檻
    await input.fill(LOW_CONTRAST_BRAND);
    await expect(operator.locator('[data-slot="alert"]')).toContainText('對比不足，不能儲存');
    await expect(operator.locator('[data-slot="alert"]')).toContainText('品牌色上的白色文字 3.96:1，至少要 4.5:1');
    await expect(save).toBeDisabled();
    expect((await operator.request.put('/api/settings/design-system', { data: { brand: LOW_CONTRAST_BRAND } })).status()).toBe(422);
    expect((await operator.request.put('/api/settings/design-system', { data: { brand: 'red;}' } })).status()).toBe(400);
    expect(await brandOf(operator)).toBe(DS_METRICS.brand);
    await shoot(operator, '16-設定-設計系統-對比不合格.png');

    // 3. 改成另一個合格的顏色並儲存：這一頁與別的頁面都換成新的品牌色
    await input.fill(OTHER_BRAND);
    await expect(operator.locator('[data-slot="alert"]')).toHaveCount(0);
    await save.click();
    await expect(operator.getByRole('status')).toHaveText('已儲存');
    await expect.poll(() => brandOf(operator)).toBe(OTHER_BRAND);
    await expect(reset).toBeEnabled();
    await operator.reload();
    await expect(input).toHaveValue(OTHER_BRAND);
    await operator.evaluate(() => document.fonts.ready);
    violations = await designSystemViolations(operator, { ...expectation, brand: OTHER_BRAND });
    expect(violations, `改品牌色之後不符合設計系統的數值：\n${violations.join('\n')}`).toEqual([]);
    await shoot(operator, '15-設定-設計系統-改品牌色後.png');

    // 別的身分、別的頁面也套用：屋主帳號（這個測試專案的登入狀態）讀資產總覽，根版型輸出同一段覆寫
    const ownerHtml = await (await request.get('/owner?account=lin%40example.com')).text();
    expect(ownerHtml).toContain(`--brand:${OTHER_BRAND};`);
    if (SCREENSHOT_DIR) {
      await operator.goto('/owner?account=lin%40example.com');
      await expect(operator.getByRole('heading', { level: 1 })).toBeVisible();
      expect(await brandOf(operator)).toBe(OTHER_BRAND);
      await operator.evaluate(() => document.fonts.ready);
      // 資產總覽上用到品牌色的是焦點框：把鍵盤焦點移到第一個統計格，圖上才看得到
      await operator.locator('[data-slot="overview-stat"]').first().focus();
      await shoot(operator, '15b-資產總覽-改品牌色後.png');
      await operator.goto(SETTINGS_PATH);
    }

    // 4. 還原成預設：覆寫消失
    await reset.click();
    await expect(operator.getByRole('status')).toHaveText('已還原成預設');
    await expect.poll(() => brandOf(operator)).toBe(DS_METRICS.brand);
    await expect(input).toHaveValue(DS_METRICS.brand);
    await operator.reload();
    await expect(operator.locator('style[data-brand-override]')).toHaveCount(0);
    expect(await (await request.get('/owner?account=lin%40example.com')).text()).not.toContain('data-brand-override');
  } finally {
    // 中途失敗也要還原，不然後面量預設值的測試都會失敗
    await operator.request.delete('/api/settings/design-system').catch(() => undefined);
    await context.close();
  }
});
