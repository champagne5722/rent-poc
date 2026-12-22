import { expect, test, type Page } from '@playwright/test';
import { READY_FIELDS, uniqueSuffix } from '../helpers/api';
import { createDraft, deliverReview, must, ownerProperty, sendContract, signBox, startOwner, taipeiDate, type Actor } from '../helpers/business';
import { visit } from '../helpers/ui';

// 新版案件列表的租期篩選（#954，規格 #994）。三件租賃案件，租期與文件狀態如下（日期相對於今天）：
//   短租：簽署中，今天起 90 天內結束
//   長租：簽署中，今天起一年
//   草稿：還沒送簽，今天起一年
// 選「簽署中」只剩短租與長租；再輸入一段在短租結束之後的區間，只剩長租。
// 設 CASE_LIST_SHOT_DIR 時，把畫面存成圖，給畫面檢視用。

test.use({ storageState: { cookies: [], origins: [] }, actionTimeout: 20_000 });

const SHOT_DIR = process.env.CASE_LIST_SHOT_DIR;
const shot = async (page: Page, name: string) => {
  if (SHOT_DIR) await page.screenshot({ path: `${SHOT_DIR}/${name}.png` });
};

let owner: Actor;

test.afterAll(async () => {
  await owner?.context.close().catch(() => undefined);
});

async function seedLease(browser: Parameters<typeof ownerProperty>[0], name: string, endOffset: number, send: boolean): Promise<void> {
  const page = owner.page;
  const property = await ownerProperty(browser, owner, name);
  const { contractId } = await createDraft(page, { case_kind: 'lease', property_id: property.id });
  await must(page, '補欄位與簽署區', 'PUT', `/api/contracts/${contractId}`, {
    data: {
      fields: { ...READY_FIELDS, startDate: taipeiDate(0), endDate: taipeiDate(endOffset) },
      signing_method: 'online',
      signature_fields: [
        { id: 'f1', signer: 'party_a', page: 0, x: 0.6, y: 0.8, ...signBox },
        { id: 'f2', signer: 'party_b', page: 0, x: 0.1, y: 0.8, ...signBox },
      ],
    },
  });
  if (!send) return;
  await deliverReview(page, contractId);
  await sendContract(page, contractId);
}

test('案件列表：文件狀態選「簽署中」後，再輸入租期區間，只剩租期重疊的案件', async ({ browser }) => {
  test.setTimeout(600_000);
  const sfx = uniqueSuffix();
  owner = await startOwner(browser, 'term');
  const names = { short: `短租${sfx}`, long: `長租${sfx}`, draft: `草稿${sfx}` };
  await seedLease(browser, names.short, 89, true);
  await seedLease(browser, names.long, 364, true);
  await seedLease(browser, names.draft, 364, false);

  const page = owner.page;
  // 一個條件標籤的按鈕依序是：條件、值、選單。選好欄位後值的編輯器不會自己打開
  const chipValue = (field: string) => page.getByRole('group', { name: new RegExp(field) }).getByRole('button').nth(1);
  await visit(page, '/cases');
  await expect(page.getByRole('heading', { name: '案件', level: 1 })).toBeVisible();
  await page.getByRole('tab', { name: /全部/ }).click();
  const list = page.getByRole('main');
  for (const name of Object.values(names)) await expect(list.getByText(name)).toBeVisible();

  // 文件狀態：簽署中
  await page.getByRole('button', { name: '新增篩選條件' }).click();
  await page.getByRole('option', { name: '文件狀態' }).click();
  await chipValue('文件狀態').click();
  await page.getByRole('option', { name: '簽署中' }).click();
  await page.keyboard.press('Escape');
  await expect(list.getByText(names.short)).toBeVisible();
  await expect(list.getByText(names.long)).toBeVisible();
  await expect(list.getByText(names.draft)).toHaveCount(0);
  await shot(page, '1-document-state');

  // 租期：只填起日，條件未完成，不篩掉資料
  const from = taipeiDate(120);
  const to = taipeiDate(200);
  await page.getByRole('button', { name: '再加一個篩選條件' }).click();
  await page.getByRole('option', { name: '租期' }).click();
  await chipValue('租期').click();
  const fromInput = page.getByLabel('起日', { exact: true });
  const toInput = page.getByLabel('迄日', { exact: true });
  await fromInput.fill(from);
  await expect(page.getByText('條件未完成').first()).toBeVisible();
  await shot(page, '2-incomplete');
  // 迄日早於起日：寫明原因，保留輸入值
  await toInput.fill(taipeiDate(100));
  await expect(page.getByText('迄日不得早於起日')).toBeVisible();
  await expect(fromInput).toHaveValue(from);
  await shot(page, '3-reversed');
  await toInput.fill(to);
  await expect(page.getByText('迄日不得早於起日')).toHaveCount(0);
  // 鍵盤送出：在輸入欄位按 Enter 等於按「套用」
  await toInput.press('Enter');

  await expect(page.getByText(`${from} 至 ${to}`)).toBeVisible();
  await expect(list.getByText(names.long)).toBeVisible();
  await expect(list.getByText(names.short)).toHaveCount(0);
  await shot(page, '4-applied');
});
