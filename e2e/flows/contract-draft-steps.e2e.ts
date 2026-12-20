import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { seedDraft, seedVerifiedProperty, uniqueSuffix } from '../helpers/api';
import { acceptedRequest, addPractitioner, createDraft, deliverReview, managerEmploymentId, must, ownerProperty, startOwner, startPractice } from '../helpers/business';
import { designSystemViolations } from '../helpers/design-system';
import { frameViolations } from '../helpers/frame';
import { axeCounts, invisibleFocusCount } from '../helpers/usability';
import { clickUntil } from '../helpers/ui';
import { muteDevServerReload } from '../baseline/session';

// 草稿續編的步驟引導（引導式建立範本，版型「右欄是項目清單」）。
// 走一遍使用者的路：打開草稿、換項目、填欄位、從文件頁的缺項跳到欄位、補齊後到確認送簽。
// 同一趟另外量設計系統 v2 的數值、外框的捲動結構、axe 與焦點（可用性基準的同一組量測，基準是 0）。
// 資料準備（物件核對、當事人、簽名框、交付日）走 API；被測的行為走畫面。
// 設了 DS_SCREENSHOT_DIR 時用 2 倍解析度跑，並把幾個畫面存成圖（給使用者看的截圖）；平常與 CI 不存。
// 執行：npm run e2e -- e2e/flows/contract-draft-steps.e2e.ts（用預設的正式建置。next dev 走到簽名框那一項時記憶體超過排程的上限）

const SCREENSHOT_DIR = process.env.DS_SCREENSHOT_DIR;
const VIEWPORT = { width: 1440, height: 900 };
const NARROW = { width: 900, height: 900 };

async function openContext(browser: Browser, storageState: Awaited<ReturnType<BrowserContext['storageState']>>, baseURL: string | undefined): Promise<BrowserContext> {
  const context = await browser.newContext({ baseURL, viewport: VIEWPORT, timezoneId: 'Asia/Taipei', locale: 'zh-TW', colorScheme: 'light', storageState, deviceScaleFactor: SCREENSHOT_DIR ? 2 : 1 });
  await muteDevServerReload(context);
  return context;
}

/** 存一張圖。內容或資訊欄比視窗長時先把視窗拉高，整個畫面都截得到；截完還原。 */
async function shoot(page: Page, name: string, viewport = VIEWPORT) {
  if (!SCREENSHOT_DIR) return;
  await page.addStyleTag({ content: 'nextjs-portal { display: none !important; }' });
  // 量焦點時按過 Tab，焦點可能停在側欄並帶出提示框：截圖前把滑鼠移開，焦點在側欄時放掉
  await page.mouse.move(700, 5);
  await page.evaluate(() => {
    const active = document.activeElement;
    if (active instanceof HTMLElement && active.closest('[data-sidebar]')) active.blur();
  });
  const overflow = await page.evaluate(() =>
    Math.max(0, ...Array.from(document.querySelectorAll('[data-ds="linear"] [data-scroll-region="workspace"], [data-ds="linear"] [data-slot="page-aside"]')).map((el) => el.scrollHeight - el.clientHeight)),
  );
  if (overflow > 0) await page.setViewportSize({ width: viewport.width, height: viewport.height + overflow });
  await page.screenshot({ path: `${SCREENSHOT_DIR}/${name}` });
  if (overflow > 0) await page.setViewportSize(viewport);
}

const heading = (page: Page) => page.getByRole('heading', { level: 1 });
const stepList = (page: Page) => page.getByRole('navigation', { name: '要完成的項目' });
const stepRow = (page: Page, title: string) => stepList(page).getByRole('button', { name: new RegExp(`^${title}`) });
const saved = (page: Page) => expect(page.getByRole('banner').getByText('已儲存').or(page.locator('header').getByText('已儲存')).first()).toBeVisible({ timeout: 20_000 });

async function openEdit(page: Page, contractId: string, hash = '') {
  await page.goto(`/contracts/${contractId}/edit${hash}`, { timeout: 120_000 });
  await expect(heading(page)).toBeVisible({ timeout: 120_000 });
  await page.evaluate(() => document.fonts.ready);
}

async function goToStep(page: Page, title: string) {
  await clickUntil(stepRow(page, title), page.getByRole('heading', { level: 1, name: title, exact: true }));
}

/** 設計系統的數值、外框、axe 與焦點都必須是 0。 */
async function expectClean(page: Page, what: string, minRows: number) {
  const sections = await page.evaluate(() => Array.from(document.querySelectorAll('main section > div > h2')).map((el) => (el.textContent ?? '').trim()));
  const violations = await designSystemViolations(page, { minRows, sections });
  expect.soft(violations, `${what} 不符合設計系統的數值：\n${violations.join('\n')}`).toEqual([]);
  const counts: Record<string, number> = { ...(await axeCounts(page)), ...(await frameViolations(page)) };
  const focus = await invisibleFocusCount(page);
  if (focus > 0) counts['focus-not-visible'] = focus;
  expect.soft(counts, `${what} 的可用性量測要是空的`).toEqual({});
}

test('租賃草稿：一次一項，從缺項跳到欄位，補齊後到確認送簽', async ({ page: seedPage, browser }, testInfo) => {
  test.setTimeout(900_000);
  await muteDevServerReload(seedPage.context());
  const property = await seedVerifiedProperty(seedPage, browser, `E2E 步驟引導 ${uniqueSuffix()}`);
  const contractId = await seedDraft(seedPage, property.id);
  await must(seedPage, '補當事人', 'PUT', `/api/contracts/${contractId}`, {
    data: { fields: { landlordName: '林房東', landlordEmail: 'landlord@example.com', tenantName: '王租客', tenantEmail: 'tenant@example.com' } },
  });

  const context = await openContext(browser, await seedPage.context().storageState(), testInfo.project.use.baseURL);
  const page = await context.newPage();

  // 打開草稿：第一項，右欄列出全部項目
  await openEdit(page, contractId);
  await expect(heading(page)).toHaveText('當事人與標的');
  await expect(page.getByText(/^第 1 項，共 \d+ 項$/)).toBeVisible();
  const rows = stepList(page).getByRole('button');
  const total = await rows.count();
  expect(total).toBeGreaterThanOrEqual(7);
  await expect(rows.first()).toHaveAttribute('aria-current', 'step');
  await expect(rows.last()).toContainText('確認送簽');
  await expect(rows.last()).toContainText('補齊後才能送簽');

  // 下一項的按鈕寫出下一項的名稱；換過去之後大標題換掉、右欄選到那一項
  const next = page.getByRole('button', { name: /^下一項：租賃期間/ });
  await clickUntil(next, page.getByRole('heading', { level: 1, name: /^租賃期間/ }));
  await expect(page.getByText(new RegExp(`^第 2 項，共 ${total} 項$`))).toBeVisible();
  await expect(stepRow(page, '租賃期間')).toHaveAttribute('aria-current', 'step');

  // 填欄位：說明在欄位旁，填完自動存檔
  await expect(page.locator('#f-startDate-hint')).toBeVisible();
  await page.locator('#f-startDate').fill('2027-01-01');
  await page.locator('#f-startDate').blur();
  await saved(page);

  // 從文件頁的缺項「繼續編輯」跳到欄位：打開那個欄位所在的項目，焦點在欄位上，欄位旁寫還沒填
  await page.goto(`/contracts/${contractId}`, { timeout: 120_000 });
  const link = page.locator(`a[href*="/contracts/${contractId}/edit#f-endDate"]`).first();
  await expect(link).toBeVisible({ timeout: 120_000 });
  await link.click();
  await expect(page.getByRole('heading', { level: 1, name: /^租賃期間/ })).toBeVisible({ timeout: 120_000 });
  await expect(page.locator('#f-endDate')).toBeFocused();
  await expect(page.locator('#f-endDate-msg')).toHaveText('租期迄日還沒填');
  await expect(page.locator('#f-startDate')).toHaveValue('2027-01-01');
  await page.locator('#f-endDate').fill('2027-12-31');
  await page.locator('#f-endDate').blur();
  await saved(page);
  await expect(stepRow(page, '租賃期間')).toContainText('已填');

  // 點右欄任一項就換過去，不用照順序。缺的欄位寫在欄位旁與右欄
  await goToStep(page, '租金與押金');
  await page.locator('#f-rent').fill('');
  await page.locator('#f-rent').blur();
  await expect(page.locator('#f-rent-msg')).toHaveText('月租金還沒填');
  await expect(stepRow(page, '租金與押金')).toContainText('缺 1 項');
  await saved(page);
  await shoot(page, '20-建立合約-租賃-租金與押金.png');
  await expectClean(page, '草稿續編（租金與押金，有缺項）', total);

  // 窄螢幕：右欄收進頁首的按鈕，打開是同一份清單
  await page.setViewportSize(NARROW);
  await expect(page.locator('[data-slot="page-aside"]')).toBeHidden();
  await shoot(page, '20e-建立合約-窄螢幕.png', NARROW);
  await page.getByRole('button', { name: /^要完成的項目，目前第 3 項/ }).click();
  const sheet = page.getByRole('dialog', { name: '要完成的項目' });
  await expect(sheet.getByRole('button', { name: /^租金與押金/ })).toHaveAttribute('aria-current', 'step');
  await sheet.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
  await shoot(page, '20e2-建立合約-窄螢幕-打開項目清單.png', NARROW);
  await sheet.getByRole('button', { name: /^租賃期間/ }).click();
  await expect(sheet).toBeHidden();
  await expect(page.getByRole('heading', { level: 1, name: /^租賃期間/ })).toBeVisible();
  await page.setViewportSize(VIEWPORT);

  await goToStep(page, '租金與押金');
  await page.locator('#f-rent').fill('28000');
  await page.locator('#f-rent').blur();
  await saved(page);
  await expect(stepRow(page, '租金與押金')).not.toContainText('缺');

  // 確認送簽：還不能送簽時列出每一項還差什麼，送簽按鈕停用；「前往〈項目〉」跳到那一項的欄位
  await goToStep(page, '確認送簽');
  await expect(page.getByRole('heading', { level: 2, name: /^送簽前還差/ })).toBeVisible();
  const send = page.getByRole('button', { name: '送簽', exact: true });
  await expect(send).toBeDisabled();
  await shoot(page, '20d2-建立合約-確認送簽-還差幾項.png');
  await page.getByRole('button', { name: '前往審閱期' }).click();
  await expect(page.getByRole('heading', { level: 1, name: '審閱期', exact: true })).toBeVisible();
  await expect(page.locator('#f-review-delivery')).toBeFocused();

  // 重新打開回到上次那一項
  await openEdit(page, contractId);
  await expect(heading(page)).toHaveText('審閱期');

  // 補齊簽名框與交付日（資料準備走 API），確認送簽就能送
  await must(seedPage, '補簽名框', 'PUT', `/api/contracts/${contractId}`, {
    data: {
      signature_fields: [
        { id: 'f1', signer: 'party_a', page: 0, x: 0.6, y: 0.8, w: 0.2, h: 0.1 },
        { id: 'f2', signer: 'party_b', page: 0, x: 0.1, y: 0.8, w: 0.2, h: 0.1 },
      ],
    },
  });
  await deliverReview(seedPage, contractId);
  await openEdit(page, contractId);
  await goToStep(page, '簽署方式與簽名框');
  await expect(page.locator('#signature-area canvas, #signature-area img').first()).toBeVisible({ timeout: 120_000 });
  await shoot(page, '20c-建立合約-簽名位置.png');
  await expectClean(page, '草稿續編（簽署方式與簽名框）', total);

  await goToStep(page, '確認送簽');
  await expect(page.getByRole('heading', { level: 2, name: /^送簽前還差/ })).toHaveCount(0);
  await expect(stepRow(page, '確認送簽')).toContainText('可以送簽');
  await expect(send).toBeEnabled();
  await shoot(page, '20d-建立合約-確認送簽.png');
  await expectClean(page, '草稿續編（確認送簽）', total);
  await send.click();
  const dialog = page.getByRole('alertdialog').or(page.getByRole('dialog'));
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: '取消' }).click();
  await expect(dialog).toBeHidden();

  await context.close();
});

test('委託管理草稿：項目分組後不超過一個畫面', async ({ browser }, testInfo) => {
  test.setTimeout(900_000);
  const sfx = uniqueSuffix();
  const owner = await startOwner(browser, 'steps');
  const practice = await startPractice(browser, { tag: 'steps', kinds: ['management'] });
  await addPractitioner(browser, practice, 'rental_housing_manager');
  const managerId = await managerEmploymentId(practice);
  const property = await ownerProperty(browser, owner, `E2E 步驟引導委託 ${sfx}`);
  const { requestId } = await acceptedRequest(owner, practice, { kind: 'management', property, employmentId: managerId });
  const { contractId } = await createDraft(practice.page, { case_kind: 'management', request_id: requestId });

  const context = await openContext(browser, await practice.context.storageState(), testInfo.project.use.baseURL);
  const page = await context.newPage();
  await openEdit(page, contractId);
  const rows = stepList(page).getByRole('button');
  await expect(rows).toHaveCount(10);
  // 右欄不用捲就看得到全部項目
  const aside = page.locator('[data-slot="page-aside"]');
  const lastRow = await rows.last().boundingBox();
  const asideBox = await aside.boundingBox();
  expect(lastRow && asideBox && lastRow.y + lastRow.height <= asideBox.y + asideBox.height).toBe(true);

  await goToStep(page, '委託期間與報酬');
  await page.locator('#f-termStart').fill('2027-01-01');
  await page.locator('#f-termStart').blur();
  await saved(page);
  await shoot(page, '20b-建立合約-委託管理.png');
  await expectClean(page, '草稿續編（委託管理）', 10);

  await context.close();
  await owner.context.close();
  await practice.context.close();
});
