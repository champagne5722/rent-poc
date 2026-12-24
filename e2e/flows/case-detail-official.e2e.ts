import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { READY_FIELDS, uniqueSuffix } from '../helpers/api';
import { createDraft, must, ownerProperty, signBox, startOwner, taipeiDate, type Actor } from '../helpers/business';
import { OFFICIAL_SHELL_PARTS, officialPartProblems } from '../helpers/official-parts';
import { clickToUrl, visit } from '../helpers/ui';

// 正式的案件詳情（#1394）：使用者 2026-12-24 認可的原型的版面與官方外觀，內容是真實的案件（ADR-0119 決議 8 到 10）。
// 從案件列表點一列進詳情、再用麵包屑回列表，兩邊都是官方外框；合約文件的連結到真實的文件頁（還沒換外觀，麵包屑第一層是「案件」）再回來。
// 1280 與 1440 寬沒有橫向捲動、官方外框的尺寸和展示站同一份目標值、axe 通過。點點簽沙盒不碰：只建草稿，不送簽。
// 設 CASE_DETAIL_SHOT_DIR 時，把 1280 寬的畫面存成圖，給 PR 與畫面檢視用。

test.use({ storageState: { cookies: [], origins: [] }, actionTimeout: 20_000 });

const SHOT_DIR = process.env.CASE_DETAIL_SHOT_DIR;
const shot = async (page: Page, name: string) => {
  if (SHOT_DIR) await page.screenshot({ path: `${SHOT_DIR}/${name}.png` });
};

let owner: Actor;

test.afterAll(async () => {
  await owner?.context.close().catch(() => undefined);
});

test('案件詳情：官方外觀、真實資料；從列表進詳情再回列表；到合約文件頁再回來', async ({ browser }) => {
  test.setTimeout(600_000);
  const sfx = uniqueSuffix();
  owner = await startOwner(browser, 'case-detail');
  const page = owner.page;
  const property = await ownerProperty(browser, owner, `詳情${sfx}`);
  const { contractId } = await createDraft(page, { case_kind: 'lease', property_id: property.id });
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

  await page.setViewportSize({ width: 1280, height: 800 });
  await visit(page, '/cases');
  await page.getByRole('searchbox', { name: '搜尋物件、案件種類或當事人' }).fill(sfx);
  const row = page.getByRole('row').filter({ hasText: sfx });
  await expect(row).toHaveCount(1);
  await clickToUrl(page, row.getByRole('link').first(), /\/cases\/[^/?]+(\?.*)?$/);

  // 版面照原型：頁首（標題、狀態、一行脈絡）、下一步、屬性、內容；沒有「原型，假資料」標示與切換狀況的按鈕
  await expect(page.getByRole('main')).toBeVisible();
  await expect(page.getByRole('button', { name: '收合或展開側欄' }).first()).toBeVisible();
  await expect(page.getByRole('heading', { level: 1 })).toContainText(sfx);
  await expect(page.getByText('租賃案件，主辦：')).toBeVisible();
  await expect(page.locator('[data-slot="detail-lead"]')).toBeVisible();
  for (const label of ['狀態', '步驟', '案件種類', '物件', '主辦', '到簽約的進度', '建立時間']) await expect(page.locator('[data-slot="detail-facts"]').getByText(label, { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: '到簽約的文件項目', level: 2 })).toBeVisible();
  await expect(page.getByText('原型，假資料')).toHaveCount(0);
  await expect(page.locator('[data-slot="prototype-banner"]')).toHaveCount(0);
  // 「下一步」不寫現在輪到誰
  await expect(page.locator('[data-slot="detail-lead"]')).not.toContainText(/負責人|輪到/);
  // 主要動作在頁首右端，至多一個
  expect(await page.locator('[data-slot="page-actions"] [data-slot="button"][data-variant="default"]').count()).toBeLessThanOrEqual(1);
  // 側欄是真實的選單（案件反白），麵包屑第一層是「案件」
  await expect(page.getByRole('link', { name: '案件', exact: true }).first()).toHaveAttribute('data-active', 'true');
  const breadcrumb = page.getByRole('navigation', { name: '目前位置' });
  await expect(breadcrumb.getByRole('link', { name: '案件' })).toHaveAttribute('href', '/cases');
  await shot(page, 'case-detail-1280');

  // 1280 與 1440 寬都沒有橫向捲動，官方外框的尺寸對，無障礙檢查通過
  for (const width of [1280, 1440]) {
    await page.setViewportSize({ width, height: 800 });
    const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect.soft(over, `${width} 寬時整頁橫向捲動`).toBeLessThanOrEqual(0);
    expect.soft(await officialPartProblems(page, OFFICIAL_SHELL_PARTS, '正式頁的案件詳情'), `${width} 寬時外框和官方的尺寸不同`).toEqual([]);
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  expect(violations.flatMap((v) => v.nodes.map((node) => `axe:${v.id} ${node.target.join(' ')}`))).toEqual([]);

  // 合約文件的連結到真實的合約文件頁（還沒換外觀）：麵包屑第一層是「案件」，再點案件名稱回到詳情
  const detailUrl = page.url();
  await clickToUrl(page, page.getByRole('link', { name: /住宅租賃契約書/ }).first(), new RegExp(`/contracts/${contractId}$`));
  // 文件頁還是舊的工作區外框，麵包屑是它自己的（data-slot="breadcrumb"）
  const docTrail = page.locator('[data-slot="breadcrumb"]');
  await expect(docTrail.getByRole('link').first()).toHaveText('案件');
  await docTrail.getByRole('link', { name: new RegExp(sfx) }).click();
  await expect(page).toHaveURL(detailUrl);
  await expect(page.locator('[data-official]')).toHaveCount(1);
  await expect(page.getByRole('heading', { level: 1 })).toContainText(sfx);

  // 用麵包屑回到案件列表：也是官方外框
  await breadcrumb.getByRole('link', { name: '案件' }).click();
  await expect(page).toHaveURL(/\/cases$/);
  await expect(page.locator('[data-official]')).toHaveCount(1);
  await expect(page.getByRole('heading', { name: '案件', level: 1 })).toBeVisible();

  // 找不到案件：官方外框裡寫原因與回到案件列表
  await visit(page, '/cases/not-a-case');
  await expect(page.locator('[data-official]')).toHaveCount(1);
  await expect(page.getByText('這個案件不存在，或你不是這個案件的成員。請回到案件列表選擇案件。')).toBeVisible();
  await expect(page.getByRole('link', { name: '返回案件' })).toHaveAttribute('href', '/cases');
});
