import type { Page } from '@playwright/test';

/** 頁面已經載入完，等的只是資料畫出來，所以 30 秒足夠。 */
const BUTTON_TIMEOUT_MS = 30_000;

/**
 * 等按鈕出現。逾時就重新載入頁面一次，第二次仍等不到才失敗（#834）。
 * 開發伺服器重啟後，資料庫連線可能還沒恢復：頁面開得了但沒有資料，等多久都不會出現，重新載入才會再查一次。
 */
export async function waitForButtonOrReload(
  page: Pick<Page, 'getByRole'>,
  { pageName, button, reload }: { pageName: string; button: string; reload: () => Promise<void> },
): Promise<void> {
  const wait = () => page.getByRole('button', { name: button }).waitFor({ timeout: BUTTON_TIMEOUT_MS });
  const isTimeout = (e: unknown) => e instanceof Error && e.name === 'TimeoutError';
  try {
    await wait();
  } catch (first) {
    if (!isTimeout(first)) throw first;
    await reload();
    try {
      await wait();
    } catch (second) {
      if (!isTimeout(second)) throw second;
      throw new Error(`「${pageName}」等不到按鈕「${button}」：等了 ${BUTTON_TIMEOUT_MS / 1000} 秒，重新載入一次後又等了 ${BUTTON_TIMEOUT_MS / 1000} 秒。`, { cause: second });
    }
  }
}
