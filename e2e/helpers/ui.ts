import { expect, type Locator, type Page } from '@playwright/test';

/**
 * 按下按鈕，直到預期的結果出現。
 * dev server 的頁面剛載入時可能還沒 hydrate，第一下點擊會落空。這裡重試點擊，不靠固定等待。
 */
export async function clickUntil(target: Locator, outcome: Locator): Promise<void> {
  await expect(async () => {
    // 上一輪的點擊已經生效、只是結果慢出現時，按鈕可能已經消失。結果在了就不再點
    if (await outcome.isVisible()) return;
    await target.click({ timeout: 5_000 });
    await expect(outcome).toBeVisible({ timeout: 8_000 });
  }).toPass({ timeout: 40_000 });
}

/**
 * antd 的 Select：點開下拉，再選出名稱符合的選項。
 * 下拉用虛擬清單，role=option 的節點是隱藏的輔助節點，點不到。看得見的選項以 title（與顯示文字相同）定位。
 */
export async function chooseOption(select: Locator, optionName: RegExp | string): Promise<void> {
  const page = select.page();
  const option = page.getByTitle(optionName);
  await clickUntil(select, option);
  await option.click();
}

/**
 * 點擊會換頁的按鈕：頁面還沒 hydrate 時點擊會落空，所以重試點擊；但點擊成功後第一次編譯目標路由可能很久，
 * 這時不能重點（會重複送出），只等網址。每一輪先看網址已符合就停，點擊後最多等 45 秒。
 */
export async function clickToUrl(page: Page, target: Locator, pattern: RegExp): Promise<void> {
  await expect(async () => {
    // 按鈕已經不在（上一輪的點擊已生效、列改成別的內容）時不再點，只等網址
    if (!pattern.test(page.url()) && (await target.isVisible())) await target.click({ timeout: 5_000 });
    await page.waitForURL(pattern, { timeout: 45_000 });
  }).toPass({ timeout: 240_000 });
  // E2E 的資料庫只有一條連線。新頁面還在伺服器端渲染時，接著打的 API 會排隊到借連線逾時，所以等頁面標題出現再往下
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 120_000 });
}
