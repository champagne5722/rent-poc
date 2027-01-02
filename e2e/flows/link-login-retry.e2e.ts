import { expect, test } from '@playwright/test';
import { newUserContext } from '../baseline/session';
import { uniqueSuffix } from '../helpers/api';
import { loginFromLinkPage, startVerifiedPractice } from '../helpers/practice';

// 測試工具自己的檢查（#1780）：第一次登入沒有在時限內完成時，loginFromLinkPage 必須真的重新開登入頁再試。
// 以前停在輸入驗證碼那一步就不會重開，之後一直等不存在的 email 欄位，整個測試卡到逾時（CI 執行 52286712448、52293002448）。

test.use({ storageState: { cookies: [], origins: [] } });

test('從連結頁登入：第一次寄送驗證碼的回應太慢，重試時重新開登入頁並登入', async ({ browser }) => {
  test.setTimeout(90_000);
  const suffix = uniqueSuffix();
  const practice = await startVerifiedPractice(browser, { email: `e2e-link-retry-practice-${suffix}@example.com`, name: `E2E 重試業者 ${suffix}` });
  const context = await newUserContext(browser);
  try {
    const created = await practice.page.request.post('/api/mandate-requests', { data: { kind: 'management' } });
    expect(created.status(), await created.text()).toBe(201);
    const { link_path: linkPath } = ((await created.json()) as { data: { link_path: string } }).data;
    const page = await context.newPage();
    let delayed = false;
    await page.route('**/api/auth/otp', async (route) => {
      if (!delayed) {
        delayed = true;
        await new Promise((resolve) => setTimeout(resolve, 6_000));
      }
      await route.continue();
    });
    await page.goto(linkPath);
    await loginFromLinkPage(page, `e2e-link-retry-owner-${suffix}@example.com`);
    await expect(page).toHaveURL(/\/request\//);
  } finally {
    await context.close();
    await practice.context.close();
  }
});
