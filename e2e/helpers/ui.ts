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

// dev server 記憶體接近門檻時會自己重啟（run-e2e.sh 印出的「next dev 因記憶體重啟 N 次」）。
// 重啟的幾秒內換頁會連不上；重啟當下送出的換頁也可能等不到回應（#940 實測停了 8 分鐘）。
const DEV_SERVER_UNAVAILABLE = /ERR_CONNECTION_REFUSED|ERR_CONNECTION_RESET|ERR_EMPTY_RESPONSE|Timeout .* exceeded/;
// 單次換頁的上限。第一次編譯大頁面實測最長約 50 秒
const NAVIGATION_TIMEOUT = 120_000;
// 開始重試的期限。期限內最後一次換頁仍可等滿 NAVIGATION_TIMEOUT，所以最長約 6 分鐘
const RETRY_WINDOW = 240_000;

/** 連不上或等不到回應時，等 5 秒再做一次；其他錯誤照常丟出。 */
async function retryWhileUnavailable(navigate: () => Promise<unknown>): Promise<void> {
  const deadline = Date.now() + RETRY_WINDOW;
  for (;;) {
    try {
      await navigate();
      return;
    } catch (error) {
      if (!DEV_SERVER_UNAVAILABLE.test(String(error)) || Date.now() > deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, 5_000));
    }
  }
}

/** 換到指定頁面。dev server 重啟而連不上或等不到回應時重試。 */
export async function visit(page: Page, path: string): Promise<void> {
  await retryWhileUnavailable(() => page.goto(path, { timeout: NAVIGATION_TIMEOUT }));
}

/** 重新載入目前的頁面。dev server 重啟而連不上或等不到回應時重試。 */
export async function reload(page: Page): Promise<void> {
  await retryWhileUnavailable(() => page.reload({ timeout: NAVIGATION_TIMEOUT }));
}
