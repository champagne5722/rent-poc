import { expect, test, type Page } from '@playwright/test';
import { seedSendableDraft, seedVerifiedProperty, uniqueSuffix } from '../helpers/api';

// 合約詳情的新版型（#786，工作區加資訊區，網址 /contracts/[id]?ui=next）。只驗證使用者看得到的行為：
// 中間是「下一步」、簽署相關的區塊與兩個頁籤，右側資訊區是簽署進度與摘要；簽署進度不在中間重複。
// 舊版 /contracts/[id] 不受影響，由 contract-detail.e2e.ts 照舊驗證。
// 環境變數 CONTRACT_NEXT_SHOTS 有值時，另存畫面給使用者確認效果，不當基準比對。

const shots = process.env.CONTRACT_NEXT_SHOTS;

async function shot(page: Page, name: string): Promise<void> {
  if (!shots) return;
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${shots}/${name}.png` });
}

test('新版合約詳情：資訊區的簽署進度與摘要', async ({ page, browser }) => {
  test.setTimeout(240_000);
  const property = await seedVerifiedProperty(page, browser, `E2E 新版詳情 ${uniqueSuffix()}`);
  const id = await seedSendableDraft(page, property.id);
  await page.setViewportSize({ width: 1440, height: 900 });

  // 草稿：摘要的第一列是狀態，沒有簽署進度
  await page.goto(`/contracts/${id}?ui=next`);
  const aside = page.getByLabel('進度與摘要').last();
  await expect(aside.getByText('摘要')).toBeVisible();
  await expect(aside.getByText('狀態')).toBeVisible();
  await expect(page.getByRole('tab', { name: '合約內容' })).toBeVisible();
  await expect(page.getByRole('tab', { name: '簽署' })).toHaveCount(0);
  await shot(page, '5-detail-draft');

  // 用紙本送出後：資訊區出現簽署進度，最後一步是完成；頁籤裡不再有簽署進度卡片
  const res = await page.request.post(`/api/contracts/${id}/send`, { data: { method: 'paper' } });
  expect(res.status(), await res.text()).toBe(200);
  await page.reload();
  await expect(aside.getByText('簽署進度')).toBeVisible();
  await expect(aside.getByText('完成')).toBeVisible();
  await expect(page.locator('.ant-card-head-title', { hasText: '簽署進度' })).toHaveCount(0);
  await shot(page, '6-detail-signing');
});
