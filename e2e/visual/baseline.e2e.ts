import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { seedSendableDraft, seedVerifiedProperty } from '../helpers/api';

// 截圖基準（MIL-168）：案件列表、合約文件頁、資產列表。舊的合約列表與建約精靈在 #903 移除，它們的基準圖一併刪除。
// UI 重構改外觀時，這裡的比對失敗是預期的。基準只在階段驗收時由主控更新：npm run e2e:visual -- --update-snapshots
//
// 讓比對能重現：
// - 視窗 1440x900、台北時區、繁體中文，見 playwright.config.ts。
// - 瀏覽器端的時間固定在 FIXED_NOW。伺服器端產生的時間戳與 ID 每次不同，截圖前換成固定樣本。
// - 截圖前等字型載入完成，動畫關閉（設定檔）。
// - 資料庫每次執行都是全新的，資料名稱與內容固定，所以列表的筆數與順序固定。

const FIXED_NOW = new Date('2026-11-10T10:00:00+08:00');

const seeded = {
  propertyA: '',
  propertyB: '',
  sentContractId: '',
};

// 後面的測試共用這裡備好的資料
test.describe.configure({ mode: 'serial' });

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(FIXED_NOW);
});

/**
 * 每次執行都不同的內容：合約 ID（末碼、標題裡的 #XXXXXX）、租賃單位的顯示編碼、物件的建號（seedProperty 隨機產生）與伺服器端的時間戳。
 * 不用遮罩：ID 的字寬不同，標題旁邊的標籤位置會跟著位移，遮住文字擋不住位移。
 * 改成截圖前把這些文字換成固定的樣本，版面就一致。只改畫面上的文字，不動應用程式碼。
 */
async function normalizeVolatileText(page: Page): Promise<void> {
  await page.evaluate(() => {
    const replacements: Array<[RegExp, string]> = [
      [/#[0-9A-Z]{6}/g, '#ABCDEF'],
      [/^[0-9A-Z]{6}$/, 'ABCDEF'],
      [/^\d{2}-\d{2} \d{2}:\d{2}$/, '01-01 00:00'],
      // 合約歷程的「YYYY-MM-DD HH:mm」每次執行不同，換成固定樣本
      [/\d{4}-\d{2}-\d{2} \d{2}:\d{2}/g, '2026-01-01 00:00'],
      [/A02-[0-9A-HJKMNP-TV-Z]{6}/g, 'A02-ABCDEF'],
      [/建號 \d{5}-000/g, '建號 01234-000'],
    ];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      // 不動 <style> 與 <script> 的文字：CSS 裡的 #232529 這類全數字色碼也符合 /#[0-9A-Z]{6}/，
      // 換成 #ABCDEF 會讓文字色變成淡藍色（MIL-175 發現）
      const tag = node.parentElement?.tagName;
      if (tag === 'STYLE' || tag === 'SCRIPT' || tag === 'NOSCRIPT') continue;
      let text = node.nodeValue ?? '';
      for (const [pattern, sample] of replacements) text = text.replace(pattern, sample);
      if (text !== node.nodeValue) node.nodeValue = text;
    }
  });
}

async function settle(page: Page): Promise<void> {
  await page.evaluate(() => document.fonts.ready);
  await page.waitForLoadState('networkidle');
}

async function shoot(page: Page, name: string, options: { fullPage?: boolean } = {}): Promise<void> {
  await settle(page);
  await normalizeVolatileText(page);
  await expect(page).toHaveScreenshot(name, {
    fullPage: options.fullPage ?? true,
    stylePath: path.join(__dirname, 'screenshot.css'),
  });
}

test('準備截圖用的資料', async ({ page, browser }) => {
  seeded.propertyA = (await seedVerifiedProperty(page, browser, '截圖基準物件甲', '台北市大安區和平東路二段 100 號 3 樓')).id;
  seeded.propertyB = (await seedVerifiedProperty(page, browser, '截圖基準物件乙', '新北市板橋區文化路一段 200 號 5 樓')).id;
  seeded.sentContractId = await seedSendableDraft(page, seeded.propertyA);
  const sent = await page.request.post(`/api/contracts/${seeded.sentContractId}/send`);
  expect(sent.ok()).toBe(true);
  // 另一個物件上也有一份可送簽的草稿，案件列表有兩列
  await seedSendableDraft(page, seeded.propertyB);
});

test('案件列表', async ({ page }) => {
  await page.goto('/cases');
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
  await shoot(page, 'cases-list.png');
});

test('合約文件頁（簽署中）', async ({ page }) => {
  await page.goto(`/contracts/${seeded.sentContractId}`);
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
  await shoot(page, 'contract-doc-signing.png');
});

test('資產列表', async ({ page }) => {
  await page.goto('/properties');
  // 一列一個資產：用物件名稱定位，只對應一個物件
  await expect(page.getByText('截圖基準物件乙').first()).toBeVisible();
  await shoot(page, 'properties-list.png');
});
