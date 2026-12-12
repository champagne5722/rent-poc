import { expect, test, type Page } from '@playwright/test';
import { seedDraft, seedSendableDraft, seedVerifiedProperty, uniqueSuffix } from '../helpers/api';

// 建約精靈的新版型（#784，工作區加資訊區，網址 /contracts/[id]/edit?ui=next）。只驗證使用者看得到的行為：
// 右側資訊區列出步驟、送出前檢核與摘要；有缺漏時寫出還差幾項，點已完成的步驟回到那一步；第 1 步選紙本時不再要求簽名框（#785）。
// 舊版 /contracts/[id]/edit 不受影響，由 send-contract.e2e.ts 照舊驗證。
// 環境變數 CONTRACT_NEXT_SHOTS 有值時，另存畫面到那個資料夾給使用者確認效果，不當基準比對。

const shots = process.env.CONTRACT_NEXT_SHOTS;

async function shot(page: Page, name: string): Promise<void> {
  if (!shots) return;
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${shots}/${name}.png` });
}

test('新版建約精靈：資訊區的步驟、檢核與摘要', async ({ page, browser }) => {
  test.setTimeout(240_000);
  const property = await seedVerifiedProperty(page, browser, `E2E 新版精靈 ${uniqueSuffix()}`);
  await page.setViewportSize({ width: 1440, height: 900 });

  // 欄位與簽署區齊全的草稿：停在最後一步，前三步的檢核通過，只剩送簽前的事（例如審閱期的交付日）
  const ready = await seedSendableDraft(page, property.id);
  await page.goto(`/contracts/${ready}/edit?ui=next`);
  const aside = page.getByLabel('進度與摘要').last();
  await expect(aside.getByText('送出前檢核').first()).toBeVisible();
  for (const title of ['物件與範本', '填寫欄位', '預覽與簽署區']) {
    await expect(aside.getByRole('button', { name: new RegExp(`^${title}\\s*（已通過）$`) })).toBeVisible();
  }
  await expect(aside.getByText('簽署方式')).toBeVisible();
  await expect(page.locator('footer').getByRole('button', { name: /確認送簽/ })).toBeVisible();
  await shot(page, '1-ready');

  // 點已完成的步驟：回到那一步
  await aside.getByRole('button', { name: /^填寫欄位\s*（已完成）$/ }).click();
  await expect(aside.locator('[aria-current="step"]')).toContainText('填寫欄位');
  // 焦點移到工作區開頭（K40）
  await expect(page.locator(':focus')).toHaveAttribute('aria-label', /建立合約/);

  // 空白草稿：前進到簽署區那一步，檢核列出還差幾項
  const blank = await seedDraft(page, property.id);
  await page.goto(`/contracts/${blank}/edit?ui=next`);
  await expect(aside.getByRole('status')).toHaveText(/還差 \d+ 項/);
  await expect(aside.getByRole('button', { name: /請先完成欄位/ })).toBeVisible();
  await shot(page, '2-pending');

  // 第 1 步選簽署方式（#785）：選紙本後，第 3 步換成列印與簽章說明，不再要求簽名框
  await aside.getByRole('button', { name: /^物件與範本\s*（已完成）$/ }).click();
  await page.getByRole('radio', { name: /紙本簽署/ }).check();
  await expect(aside.getByText('列印與簽章說明').first()).toBeVisible();
  await expect(aside.getByRole('button', { name: /簽名框/ })).toHaveCount(0);
  await shot(page, '4-paper');

  // 窄螢幕：資訊區收進頁首的按鈕，點了打開
  await page.setViewportSize({ width: 820, height: 900 });
  await page.getByRole('button', { name: /第 \d／\d 步/ }).click();
  await expect(page.getByRole('dialog', { name: '進度與摘要' }).getByText('送出前檢核').first()).toBeVisible();
  await shot(page, '3-narrow');
});
