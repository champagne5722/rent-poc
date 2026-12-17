import { expect, test } from '@playwright/test';
import { seedDraft, seedVerifiedProperty, uniqueSuffix } from '../helpers/api';

// 居間由平台帶入，使用者不能勾（ADR-0106 決議 8、#855）。沒有生效的委託租賃案件時，看不到居間，也沒有任何提示。
// 順便存一張畫面截圖到 e2e-results（不進版控），給主控看畫面。

test('屋主組織建約：分流條件沒有居間選項，也沒有提示', async ({ page, browser }, testInfo) => {
  const property = await seedVerifiedProperty(page, browser, `E2E 居間物件 ${uniqueSuffix()}`);
  const id = await seedDraft(page, property.id);

  // 居間由平台依委託租賃案件判定。這個租賃單位沒有委託，合約不是居間
  const res = await page.request.get(`/api/contracts/${id}`);
  expect(((await res.json()) as { data: { fields: { routing: { brokerMediated: boolean } } } }).data.fields.routing.brokerMediated).toBe(false);

  await page.goto(`/contracts/${id}/edit`);
  // 等指派選項載入完，「看不到」才不是因為還沒載入
  await page.waitForLoadState('networkidle');
  // 草稿預設落在第二步。回到第一步看分流條件
  await page.getByRole('button', { name: /上一步/ }).click();
  await expect(page.getByText('分流條件（決定誰要簽署與簽署順序）')).toBeVisible();
  await expect(page.getByText('承租人是否為包租業者')).toBeVisible();
  await expect(page.getByText('是否有經紀業者居間')).toHaveCount(0);

  await page.screenshot({ path: testInfo.outputPath('owner-routing-no-broker.png'), fullPage: true });
});

test('屋主組織從物件入口進建約精靈：第一步沒有居間選項，也沒有提示', async ({ page, browser }) => {
  const property = await seedVerifiedProperty(page, browser, `E2E 精靈居間物件 ${uniqueSuffix()}`);

  await page.goto(`/contracts/new?property=${property.id}&kind=lease`);
  await expect(page.getByRole('heading', { name: '建立合約' })).toBeVisible();
  await expect(page.getByText('分流條件（決定誰要簽署與簽署順序）')).toBeVisible();
  await expect(page.getByText('承租人是否為包租業者')).toBeVisible();
  await expect(page.getByText('是否有經紀業者居間')).toHaveCount(0);
});
