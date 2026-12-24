import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { signIn } from '../baseline/session';
import { READY_FIELDS, uniqueSuffix } from '../helpers/api';
import { createDraft, deliverReview, must, ownerProperty, sendContract, signBox, startOwner, taipeiDate, type Actor } from '../helpers/business';
import { OFFICIAL_SHELL_PARTS, officialPartProblems } from '../helpers/official-parts';
import { clickToUrl, clickUntil, visit } from '../helpers/ui';

// 正式的案件列表（#1392）：使用者 2026-12-24 認可的原型的版面與官方外觀，內容是真實的案件（ADR-0119 決議 8）。
// 原本這個檔是租期篩選的測試（#954）。照原型拿掉「文件狀態」與「租期」篩選後，找快到期的租約改用迄日排序，這裡改測排序（#1392 的留言）。
// 三件租賃案件（日期相對於今天）：短租今天起 90 天內結束、長租今天起一年，都已送簽；草稿還沒送簽。
// 設 CASE_LIST_SHOT_DIR 時，把 1280 寬的畫面存成圖，給 PR 與畫面檢視用。

test.use({ storageState: { cookies: [], origins: [] }, actionTimeout: 20_000 });

const SHOT_DIR = process.env.CASE_LIST_SHOT_DIR;
const shot = async (page: Page, name: string) => {
  if (SHOT_DIR) await page.screenshot({ path: `${SHOT_DIR}/${name}.png` });
};

let owner: Actor;
let other: Actor | undefined;

test.afterAll(async () => {
  await owner?.context.close().catch(() => undefined);
  await other?.context.close().catch(() => undefined);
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

// 表格的列：用角色找，只留這次測試物件的列（名稱都帶隨機尾碼），不含欄位標題那一列
const rows = (page: Page, sfx: string) => page.getByRole('row').filter({ hasText: sfx });

test('案件列表：官方外觀、真實資料；迄日排序找快到期的租約；新增案件；換到還沒換的頁再回來；切換身分', async ({ browser }) => {
  test.setTimeout(600_000);
  const sfx = uniqueSuffix();
  owner = await startOwner(browser, 'cases');
  const names = { short: `短租${sfx}`, long: `長租${sfx}`, draft: `草稿${sfx}` };
  await seedLease(browser, names.short, 89, true);
  await seedLease(browser, names.long, 364, true);
  await seedLease(browser, names.draft, 364, false);

  const page = owner.page;
  await page.setViewportSize({ width: 1280, height: 800 });
  await visit(page, '/cases');

  // 外框、標題、說明、檢視分頁與表格欄位照原型；沒有「原型，假資料」標示與切換狀況的按鈕
  const root = page.getByRole('main');
  await expect(root).toBeVisible();
  await expect(page.getByRole('button', { name: '收合或展開側欄' }).first()).toBeVisible();
  await expect(page.getByRole('heading', { name: '案件', level: 1 })).toBeVisible();
  await expect(page.getByText('每件案件進行到哪一步，被什麼擋住，在這裡一次看完。')).toBeVisible();
  for (const view of ['進行中', '全部', '已結束']) await expect(page.getByRole('tab', { name: new RegExp(view) })).toBeVisible();
  for (const column of ['物件', '案件種類', '狀態', '步驟', '到簽約的進度']) await expect(page.getByRole('columnheader', { name: column })).toBeVisible();
  await expect(page.getByRole('note')).toHaveCount(0);
  await expect(page.getByText('原型，假資料')).toHaveCount(0);
  // 側欄是真實的選單；麵包屑第一層是真實選單的首頁那一項
  await expect(page.getByRole('link', { name: '案件', exact: true }).first()).toHaveAttribute('data-active', 'true');
  await expect(page.getByRole('navigation', { name: '目前位置' }).getByRole('link', { name: '我的待辦' })).toBeVisible();
  for (const name of Object.values(names)) await expect(rows(page, sfx).filter({ hasText: name })).toHaveCount(1);

  // 原型沒有的「文件狀態」與「租期」篩選拿掉了；篩選是狀態、案件種類、主辦
  const filters = page.getByRole('group', { name: '搜尋與篩選' });
  for (const name of ['狀態', '案件種類', '主辦']) await expect(filters.getByRole('button', { name })).toBeVisible();
  await expect(filters.getByRole('button', { name: '文件狀態' })).toHaveCount(0);
  await expect(filters.getByRole('button', { name: '租期' })).toHaveCount(0);

  // 篩選後沒有結果：寫「找不到」與下一步
  await page.getByRole('searchbox', { name: '搜尋物件、案件種類或當事人' }).fill(`沒有這件${sfx}`);
  await expect(page.getByText('找不到符合的案件。換個關鍵字，或清除篩選。')).toBeVisible();

  // 找快到期的租約：預設依迄日排序，快到期的在前，沒有迄日的在最後
  await page.getByRole('searchbox', { name: '搜尋物件、案件種類或當事人' }).fill(sfx);
  await expect(rows(page, sfx)).toHaveCount(3);
  const order = (await rows(page, sfx).allInnerTexts()).map((text) => Object.entries(names).find(([, name]) => text.includes(name))?.[0]);
  expect(order.indexOf('short'), '快到期的短租排在長租前面').toBeLessThan(order.indexOf('long'));
  await page.getByRole('button', { name: '顯示欄位' }).click();
  await page.getByRole('menuitemcheckbox', { name: '迄日' }).click();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('columnheader', { name: '迄日' })).toHaveAttribute('aria-sort', 'ascending');
  await expect(rows(page, sfx).filter({ hasText: names.short })).toContainText(taipeiDate(89));
  await shot(page, 'cases-1280');
  // 調過的欄位存在瀏覽器（和舊的案件列表相同）：重新整理後迄日欄還在
  await page.reload();
  await expect(page.getByRole('columnheader', { name: '迄日' })).toBeVisible();

  // 1280 與 1440 寬都沒有橫向捲動，無障礙檢查通過
  for (const width of [1280, 1440]) {
    await page.setViewportSize({ width, height: 800 });
    const over = await page.evaluate(() => {
      const table = document.querySelector('[data-slot="table-container"]');
      return { page: document.documentElement.scrollWidth - window.innerWidth, table: table ? table.scrollWidth - table.clientWidth : 0 };
    });
    expect.soft(over.page, `${width} 寬時整頁橫向捲動`).toBeLessThanOrEqual(0);
    expect.soft(over.table, `${width} 寬時表格橫向捲動`).toBeLessThanOrEqual(0);
    // 官方外框的尺寸和展示站的「外框」同一份目標值（e2e/helpers/official-parts.ts）
    expect.soft(await officialPartProblems(page, OFFICIAL_SHELL_PARTS, `正式頁的案件列表`), `${width} 寬時外框和官方的尺寸不同`).toEqual([]);
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  expect(violations.flatMap((v) => v.nodes.map((node) => `axe:${v.id} ${node.target.join(' ')}`))).toEqual([]);

  // 新增案件：認可的對話框。沒選資產就送出時，資產欄位顯示錯誤
  await clickUntil(page.getByRole('button', { name: '新增案件' }), page.getByRole('dialog', { name: '新增案件' }));
  const dialog = page.getByRole('dialog', { name: '新增案件' });
  const assetField = dialog.getByRole('combobox', { name: '資產' });
  await dialog.getByRole('button', { name: '新增租賃案件' }).click();
  await expect(assetField).toHaveAttribute('aria-invalid', 'true');
  await expect(dialog.getByText('請選資產', { exact: true })).toBeVisible();
  await shot(page, 'cases-create-asset-required-1280');
  await assetField.click();
  // 選單上的資產名稱是地址，三件測試物件同一個地址，選第一件即可
  await page.getByRole('option').first().click();
  await expect(assetField).not.toHaveAttribute('aria-invalid', 'true');
  const submit = dialog.getByRole('button', { name: '新增租賃案件' });
  await expect(submit).toBeEnabled();
  await clickToUrl(page, submit, /\/contracts\/[^/]+$/);

  // 回到列表：新案件出現在列表（這次的測試物件從三件案件變成四件）
  await visit(page, '/cases');
  await page.getByRole('searchbox', { name: '搜尋物件、案件種類或當事人' }).fill(sfx);
  await expect(rows(page, sfx)).toHaveCount(4);

  // 從 /cases 點到還沒換的頁（不動產，NAV_LABEL.properties），再點回來：兩邊都正常
  await page.getByRole('link', { name: '不動產', exact: true }).first().click();
  await expect(page).toHaveURL(/\/properties$/);
  await expect(page.getByRole('navigation', { name: '目前位置' })).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await page.getByRole('link', { name: '案件', exact: true }).first().click();
  await expect(page).toHaveURL(/\/cases$/);
  await expect(root).toBeVisible();
  await expect(page.getByRole('navigation', { name: '目前位置' })).toBeVisible();
  await expect(page.getByRole('heading', { name: '案件', level: 1 })).toBeVisible();

  // 切換身分：側欄最上面那一格，和後台外框同一份身分與同一個切換動作（#1392）。
  // 另一個帳號有自己的屋主組織，又被邀請進這個組織（重新登入時接受邀請），所以有兩種身分
  other = await startOwner(browser, 'cases-switch');
  await must(page, '邀請成員', 'POST', '/api/org/members', { data: { email: other.email, role: 'staff' } });
  await must(other.page, '登出', 'POST', '/api/auth/logout');
  await signIn(other.page, other.email);
  const page2 = other.page;
  await page2.setViewportSize({ width: 1280, height: 800 });
  await visit(page2, '/cases');
  const switcher = page2.getByRole('button', { name: /切換身分/ });
  await expect(switcher).toBeVisible();
  const before = await switcher.getAttribute('aria-label');
  await switcher.click();
  const identityMenu = page2.getByRole('menu');
  await expect(identityMenu.getByRole('menuitem')).toHaveCount(2);
  await expect(identityMenu.getByRole('menuitem', { disabled: true })).toHaveCount(1);
  // 選單淡入結束才截圖，不然截到半透明的樣子
  await identityMenu.evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished)));
  await shot(page2, 'cases-identity-switch-1280');
  const target = identityMenu.getByRole('menuitem', { disabled: false });
  const targetLabel = (await target.innerText()).trim();
  await target.click();
  // 切換成功後整頁換到那個身分的落地頁（和後台外框相同），再從選單回到案件
  await page2.waitForURL((url) => url.pathname !== '/cases');
  await expect(page2.getByRole('heading', { level: 1 }).first()).toBeVisible();
  await page2.getByRole('link', { name: '案件', exact: true }).first().click();
  await expect(page2).toHaveURL(/\/cases$/);
  await expect(page2.getByRole('main')).toBeVisible();
  await expect(page2.getByRole('button', { name: '收合或展開側欄' }).first()).toBeVisible();
  await expect(page2.getByRole('navigation', { name: '目前位置' })).toBeVisible();
  // 側欄最上面那一格換成新的身分，選單裡目前的身分也跟著換
  await expect(switcher).not.toHaveAttribute('aria-label', before ?? '');
  await switcher.click();
  await expect(identityMenu.getByRole('menuitem', { disabled: true })).toHaveText(targetLabel);
  await page2.keyboard.press('Escape');
});
