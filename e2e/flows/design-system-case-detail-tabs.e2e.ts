import { expect, test, type Page } from '@playwright/test';
import { READY_FIELDS, uniqueSuffix } from '../helpers/api';
import { advanceContract, createDraft, deliverReview, must, ownerProperty, sendContract, signBox, startOwner, taipeiDate, type Actor } from '../helpers/business';
import { clickToUrl, clickUntil, reload, visit } from '../helpers/ui';

// 正式案件詳情的頁籤（#1046），版型是 DashboardDetailTemplate。#1709 改了版型的頁籤選取，這裡固定網址、切換與上一頁的行為：
// 網址帶 tab 就開那一個、無效的值退回概況；切換只改網址不多一筆瀏覽紀錄；離開再按上一頁，停在原來的頁籤。
// 檔名用 design-system-：CI 的 usability 工作只跑 usability.e2e.ts 與 design-system-*.e2e.ts。假資料，只建草稿與 mock 簽署。

test.use({ storageState: { cookies: [], origins: [] }, actionTimeout: 20_000 });

let owner: Actor;

test.afterAll(async () => {
  await owner?.context.close().catch(() => undefined);
});

const tab = (page: Page, name: string) => page.getByRole('tab', { name, exact: true });
const selected = (page: Page, name: string) => page.getByRole('tab', { name, exact: true, selected: true });

test('案件詳情的頁籤：網址帶頁籤、切換、上一頁', async ({ browser }) => {
  test.setTimeout(600_000);
  const sfx = uniqueSuffix();
  owner = await startOwner(browser, 'case-tabs');
  const page = owner.page;

  // 生效中的租賃案件才有帳務與點交兩個頁籤
  const property = await ownerProperty(browser, owner, `頁籤${sfx}`);
  const { contractId, caseId } = await createDraft(page, { case_kind: 'lease', property_id: property.id });
  await must(page, '補欄位與簽署區', 'PUT', `/api/contracts/${contractId}`, {
    data: {
      fields: { ...READY_FIELDS, startDate: taipeiDate(0), endDate: taipeiDate(364) },
      signing_method: 'online',
      signature_fields: [
        { id: 'f1', signer: 'party_a', page: 0, x: 0.6, y: 0.8, ...signBox },
        { id: 'f2', signer: 'party_b', page: 0, x: 0.1, y: 0.8, ...signBox },
      ],
    },
  });
  await deliverReview(page, contractId);
  await sendContract(page, contractId);
  await advanceContract(page, contractId, 'completed');

  await page.setViewportSize({ width: 1280, height: 900 });
  await visit(page, '/cases');
  await page.getByRole('searchbox', { name: '搜尋物件、案件種類或當事人' }).fill(sfx);
  const row = page.getByRole('row').filter({ hasText: sfx });
  await expect(row).toHaveCount(1);
  await clickToUrl(page, row.getByRole('link').first(), /\/cases\/[^/?]+(\?.*)?$/);

  // 沒有帶 tab：開概況
  await expect(selected(page, '概況')).toBeVisible({ timeout: 60_000 });

  // 切換：網址跟著改
  await clickUntil(tab(page, '帳務'), selected(page, '帳務'));
  await expect(page).toHaveURL(/[?&]tab=billing/);
  await clickUntil(tab(page, '點交與修繕'), selected(page, '點交與修繕'));
  await expect(page).toHaveURL(/[?&]tab=handover/);

  // 切換不多一筆瀏覽紀錄：按一次上一頁就回到案件列表；下一頁回來，停在原來的頁籤
  await page.goBack();
  await expect(page).toHaveURL(/\/cases(\?(?!tab=).*)?$/);
  await page.goForward();
  await expect(page).toHaveURL(new RegExp(`/cases/${caseId}\\?.*tab=handover`));
  await expect(selected(page, '點交與修繕')).toBeVisible({ timeout: 60_000 });

  // 從麵包屑離開再按上一頁：同一個頁籤
  await clickToUrl(page, page.getByRole('navigation', { name: '目前位置' }).getByRole('link', { name: '案件' }), /\/cases$/);
  await page.goBack();
  await expect(page).toHaveURL(/[?&]tab=handover/);
  await expect(selected(page, '點交與修繕')).toBeVisible({ timeout: 60_000 });

  // 網址直接帶 tab（分享連結）與重新載入
  await visit(page, `/cases/${caseId}?tab=billing`);
  await expect(selected(page, '帳務')).toBeVisible({ timeout: 60_000 });
  await reload(page);
  await expect(selected(page, '帳務')).toBeVisible({ timeout: 60_000 });

  // 無效的值退回概況
  await visit(page, `/cases/${caseId}?tab=nope`);
  await expect(selected(page, '概況')).toBeVisible({ timeout: 60_000 });
});
