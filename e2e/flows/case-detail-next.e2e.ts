import { expect, test, type Page } from '@playwright/test';
import { seedSendableDraft, seedVerifiedProperty, uniqueSuffix } from '../helpers/api';

// 案件詳情的新版型（#787，工作區加資訊區，網址 /cases/[id]?ui=next）。只驗證使用者看得到的行為：
// 中間是「下一步」與頁籤，右側資訊區是案件階段與案件屬性；案件屬性不在概況重複。
// 舊版 /cases/[id] 不受影響，由 case-list-detail.e2e.ts 照舊驗證。

const shots = process.env.CONTRACT_NEXT_SHOTS;

async function shot(page: Page, name: string): Promise<void> {
  if (!shots) return;
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${shots}/${name}.png` });
}

test('新版案件詳情：資訊區的案件階段與屬性', async ({ page, browser }) => {
  test.setTimeout(240_000);
  const property = await seedVerifiedProperty(page, browser, `E2E 新版案件 ${uniqueSuffix()}`);
  const contractId = await seedSendableDraft(page, property.id);
  const rows = (await (await page.request.get('/api/cases')).json()).data as Array<{ id: string }>;
  let caseId = '';
  for (const row of rows) {
    const contracts = (await (await page.request.get(`/api/cases/${row.id}`)).json()).data.contracts as Array<{ id: string }>;
    if (contracts.some((c) => c.id === contractId)) caseId = row.id;
  }
  expect(caseId, '合約所屬的案件').not.toBe('');
  await page.setViewportSize({ width: 1440, height: 900 });

  await page.goto(`/cases/${caseId}?ui=next`);
  const aside = page.getByLabel('進度與摘要').last();
  await expect(aside.getByText('案件階段')).toBeVisible();
  await expect(aside.locator('[aria-current="step"]')).toContainText('擬約');
  await expect(aside.getByText('案件種類')).toBeVisible();
  await expect(page.locator('.ant-card-head-title', { hasText: '案件屬性' })).toHaveCount(0);
  await shot(page, '7-case');
});
