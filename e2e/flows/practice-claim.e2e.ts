import { expect, test, type Page } from '@playwright/test';
import { deskQueue, submitLicense } from '../baseline/seed';
import { createPracticeOrg, newUserContext, signIn } from '../baseline/session';
import { uniqueSuffix } from '../helpers/api';

// 業者註冊後看到的畫面，不因統編有沒有被別的組織登錄而不同（#1780，ADR-0012 決議 8）。
// 逐項比對在 src/lib/practice-entities/claim-parity.test.ts；這裡看真的畫面，以及營運者判定時的兩段文字。

const OPERATOR_EMAIL = process.env.BASELINE_OPERATOR_EMAIL ?? 'e2e-operator@example.com';

test.use({ storageState: { cookies: [], origins: [] } });

test('統編已被登錄與沒人登錄的新業者，畫面文字相同；判定理由只留在平台', async ({ browser }, testInfo) => {
  test.setTimeout(180_000);
  const suffix = uniqueSuffix();
  const taken = String(Date.now()).slice(-8);
  const free = String(Number(taken) + 1).padStart(8, '0').slice(-8);

  async function practice(label: string, taxId: string): Promise<Page> {
    const page = await (await newUserContext(browser)).newPage();
    await signIn(page, `e2e-${label}-${suffix}@example.com`);
    await createPracticeOrg(page, { name: `同名業者 ${suffix}`, taxId, entityType: 'company', kinds: ['management', 'master_lease'] });
    return page;
  }
  await practice('first', taken);
  const claimant = await practice('claimant', taken);
  const fresh = await practice('fresh', free);

  /** 頁面主要內容的文字。統編、帳號與時間本來就不同，換成固定字。 */
  async function textOf(page: Page, url: string): Promise<string> {
    await page.goto(url);
    await expect(page.locator('main').first()).toBeVisible();
    await page.waitForLoadState('networkidle');
    const text = await page.locator('main').first().innerText();
    return text.replaceAll(taken, '統編').replaceAll(free, '統編').replace(/e2e-(claimant|fresh)-/g, 'e2e-').replace(/\d{1,2}:\d{2}/g, '時間');
  }
  const sameEverywhere = async () => {
    for (const url of ['/practice', '/practitioner']) expect(await textOf(claimant, url), url).toBe(await textOf(fresh, url));
  };
  await sameEverywhere();
  for (const page of [claimant, fresh]) await submitLicense(page, 'management', '測試字第 1 號');
  await sameEverywhere();

  const operator = await (await newUserContext(browser)).newPage();
  await signIn(operator, OPERATOR_EMAIL);
  operator.setDefaultTimeout(20_000);
  const items = await deskQueue(operator);
  const claim = items.find((i) => i.type === 'entity_claim' && i.summary?.taxId === taken);
  expect(claim).toBeDefined();
  await operator.goto(`/desk/items/${claim!.id}`);
  await operator.getByLabel('判定理由').fill('內部判定：負責人與原登錄者相符');
  const note = operator.getByLabel('給申請人的補件說明');
  // 確認框是還沒刪的舊元件，兩個中文字的按鈕中間會多一個空白
  const send = async () => {
    await operator.getByRole('button', { name: '送出判定' }).click();
    await operator.getByRole('button', { name: /^送\s*出$/ }).click();
  };
  await note.fill('這個統編已經有人登錄');
  await send();
  await expect(operator.getByText('寫給申請人的說明不得提到統編已有人登錄，或別的組織')).toBeVisible();
  await testInfo.attach('審核台判定表單', { body: await operator.screenshot({ fullPage: true }), contentType: 'image/png' });
  await note.fill('請補上清楚的許可函影本');
  await send();
  await operator.waitForURL(/\/desk$/);

  const page = await textOf(claimant, '/practice');
  expect(page).toContain('請補上清楚的許可函影本');
  expect(page).not.toContain('內部判定');
  await testInfo.attach('申請人的登錄頁', { body: await claimant.screenshot({ fullPage: true }), contentType: 'image/png' });
});
