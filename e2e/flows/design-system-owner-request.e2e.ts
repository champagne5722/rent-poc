import fs from 'node:fs';
import path from 'node:path';
import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { createOwnerOrg, newUserContext, signIn } from '../baseline/session';
import { seedProperty, uniqueBuildingNo, uniqueSuffix, verifyPropertyViaApi } from '../helpers/api';
import { loginFromLinkPage, startVerifiedPractice, unknownRequestCode, type PracticeSession } from '../helpers/practice';
import { axeViolations } from '../helpers/usability';

// 屋主申請連結頁（/request/[code]）換成官方元件之後的畫面檢查（#1538）。
// 走真的流程：業者產生連結，屋主登入、建立屋主帳號並綁定、確認代填資料、同意個資告知、上傳謄本；另一位屋主選租賃單位、同意告知、送出、收回。
// 每個主要畫面量四件事：375 與 1280 寬沒有橫向捲動、axe 沒有違規、手機上按鈕與連結至少 44 px（只量 375）、320 寬沒有橫向捲動。
// 鍵盤：名稱表單、租賃單位、告知、送出、收回與對話框只用鍵盤走完，焦點不掉；送出與綁定失敗用固定的回應，檢查提示與焦點。
// 檔名以 design-system- 開頭，CI 的 usability 工作（.github/workflows/ci-deploy.yml）用這個樣式挑檔，所以它在 CI 會跑。
// 環境變數 OWNER_REQUEST_SHOTS_DIR 有值時，每個畫面存成截圖（給主控驗收用，平常不設）。

test.use({ storageState: { cookies: [], origins: [] } });
test.describe.configure({ mode: 'serial' });

const SHOTS_DIR = process.env.OWNER_REQUEST_SHOTS_DIR;
const MOBILE = { width: 375, height: 812 };
const NARROW = { width: 320, height: 640 };
const DESKTOP = { width: 1280, height: 800 };
const PICK_UNIT_HINT = '請先選擇至少一個租賃單位，才能送出申請。';
const INVALID_MESSAGE = '連結無效或已失效，請向業者索取新的連結';
/** 最小的 PDF 檔頭。伺服器端以內容判斷類型，只認開頭的 %PDF。 */
const TRANSCRIPT = { name: '第二類謄本.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n%E2E 測試用謄本\n') };

async function shot(page: Page, name: string): Promise<void> {
  if (!SHOTS_DIR) return;
  fs.mkdirSync(SHOTS_DIR, { recursive: true });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(SHOTS_DIR, `${name}.png`), fullPage: true });
}

const horizontalOverflow = (page: Page): Promise<number> => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

/**
 * 手機上每個能點的元素小於 44 px 的清單。核取方塊看包住它的整列標籤（點文字也能勾選）。
 * 停用的控制項（不能選的租賃單位）也量：它們仍是畫面上的目標。
 */
async function smallTargets(page: Page, min = 44): Promise<string[]> {
  return page.evaluate((minSize) => {
    const out: string[] = [];
    for (const el of Array.from(document.querySelectorAll<HTMLElement>('main :is(button, a[href], input, textarea, [role="checkbox"])'))) {
      const box = el.getAttribute('role') === 'checkbox' ? (el.closest('label') ?? el.closest('[class*="rounded-xl"]') ?? el) : el;
      const rect = box.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      if (el.getAttribute('aria-hidden') === 'true') continue;
      if (el.tagName === 'A' && getComputedStyle(el).display === 'inline' && el.closest('p, li')) continue;
      if (rect.height < minSize || rect.width < minSize) out.push(`${(box.textContent ?? el.getAttribute('name') ?? '').trim().slice(0, 16)} ${Math.round(rect.width)}x${Math.round(rect.height)}`);
    }
    return out;
  }, min);
}

/** 一個畫面的量測：375（含 44 px）、1280、320（只量橫向捲動）。 */
async function measure(page: Page, name: string): Promise<void> {
  for (const [label, size] of [['375', MOBILE], ['1280', DESKTOP], ['320', NARROW]] as const) {
    await page.setViewportSize(size);
    if (label === '375' || label === '1280') await shot(page, `${name}-${label}`);
    expect(await horizontalOverflow(page), `${name}（${label}）：橫向捲動`).toBeLessThanOrEqual(0);
    if (label !== '320') expect(await axeViolations(page), `${name}（${label}）：axe`).toEqual([]);
    if (label === '375') expect(await smallTargets(page), `${name}：小於 44 px 的點擊目標`).toEqual([]);
  }
  await page.setViewportSize(MOBILE);
}

/** 只用鍵盤：一直按 Tab，直到目標拿到焦點（最多 60 次）。 */
async function tabTo(page: Page, target: Locator): Promise<void> {
  for (let i = 0; i < 60; i += 1) {
    await page.keyboard.press('Tab');
    if (await target.evaluate((el) => el === document.activeElement).catch(() => false)) return;
  }
  throw new Error('用 Tab 走不到目標');
}

const focused = (target: Locator) => expect.poll(() => target.evaluate((el) => el === document.activeElement), { timeout: 5_000 }).toBe(true);

/** 謄本表單的必填三欄。 */
async function fillTranscript(page: Page): Promise<void> {
  await page.locator('input[type="file"]').setInputFiles(TRANSCRIPT);
  await page.getByLabel('你主張的所有權人').fill('王大明');
  await page.getByLabel('謄本取得時間').fill('2026-01-15');
}

const contexts: BrowserContext[] = [];
let practice: PracticeSession;
let suffix: string;

async function createLink(draft?: object): Promise<{ id: string; linkPath: string }> {
  const created = await practice.page.request.post('/api/mandate-requests', { data: draft ? { kind: 'management', draft } : { kind: 'management' } });
  expect(created.status(), `產生連結：${await created.text()}`).toBe(201);
  const { id, link_path: linkPath } = ((await created.json()) as { data: { id: string; link_path: string } }).data;
  return { id, linkPath };
}

test.beforeAll(async ({ browser }) => {
  test.setTimeout(300_000);
  suffix = uniqueSuffix();
  practice = await startVerifiedPractice(browser, { email: `e2e-owner-req-practice-${suffix}@example.com`, name: `E2E 屋主連結業者 ${suffix}` });
  contexts.push(practice.context);
});

test.afterAll(async () => {
  for (const context of contexts) await context.close().catch(() => undefined);
});

test('登入之前：連結頁只有業者的公開資訊；業者開自己的連結與無效的連結：固定畫面', async ({ browser }) => {
  test.setTimeout(240_000);
  const { linkPath } = await createLink();
  const ctx = await newUserContext(browser, { viewport: MOBILE });
  contexts.push(ctx);
  const page = await ctx.newPage();

  await page.goto(linkPath);
  await expect(page.getByRole('heading', { level: 1, name: `${practice.name} 的委託管理申請` })).toBeVisible();
  await expect(page.getByText(practice.taxId)).toBeVisible();
  await expect(page.getByRole('link', { name: '登入並繼續' })).toBeVisible();
  await expect(page.getByText('業者代填的物件資料')).toHaveCount(0);
  await measure(page, '連結頁-登入前');

  // 只用鍵盤：Tab 到「登入並繼續」，Enter 前往登入頁
  await tabTo(page, page.getByRole('link', { name: '登入並繼續' }));
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/login\?next=/);

  // 業者的帳號開自己的連結：綁定得到 404，畫面是固定的無效連結畫面（登入的不是屋主的固定訊息畫面，由 OwnerRequestScreen.test.ts 驗）
  await practice.page.goto(linkPath);
  await expect(practice.page.getByText(INVALID_MESSAGE)).toBeVisible();
  await expect(practice.page.getByRole('button', { name: '送出申請' })).toHaveCount(0);

  // 無效的連結：格式合法但沒有的碼
  const invalid = await ctx.newPage();
  await invalid.goto(`/request/${unknownRequestCode()}`);
  await expect(invalid.getByText(INVALID_MESSAGE)).toBeVisible();
  await expect(invalid.getByRole('heading', { level: 1, name: '連結無法使用' })).toBeVisible();
  await measure(invalid, '連結頁-連結無效');
});

test('代填資料：第一次登入建立屋主帳號，確認代填資料，同意個資告知並上傳謄本', async ({ browser }) => {
  test.setTimeout(480_000);
  const draftName = `E2E 代填物件 ${suffix}`;
  const { linkPath } = await createLink({
    name: draftName,
    address: '台北市大安區和平東路二段 100 號 3 樓',
    default_rent: 20000,
    anchor: { key: { city: 'A', town: '02', section: '0021', buildingNo: uniqueBuildingNo(), subNo: '' } },
  });
  const ctx = await newUserContext(browser, { viewport: MOBILE });
  contexts.push(ctx);
  const owner = await ctx.newPage();
  await owner.goto(linkPath);
  await loginFromLinkPage(owner, `e2e-owner-req-first-${suffix}@example.com`);

  // 還沒有組織：先建立屋主帳號，與綁定一起完成。只用鍵盤填名稱並按 Enter 送出
  const nameInput = owner.getByLabel('屋主名稱');
  await expect(nameInput).toBeVisible();
  await expect(nameInput).toHaveAttribute('autocomplete', 'name');
  await measure(owner, '屋主-建立屋主帳號');
  await nameInput.focus();
  await owner.keyboard.press('Enter');
  // 沒填：錯誤用文字說明，欄位標為無效並用 aria-describedby 關聯，焦點留在欄位
  await expect(owner.getByText('請填屋主名稱')).toBeVisible();
  await expect(nameInput).toHaveAttribute('aria-invalid', 'true');
  await expect(nameInput).toHaveAttribute('aria-describedby', /owner-name-error/);
  await focused(nameInput);
  await owner.keyboard.type(`E2E 第一次屋主 ${suffix}`);
  await owner.keyboard.press('Enter');

  // 確認頁：代填資料與個資告知
  await expect(owner.getByText('業者代填的物件資料')).toBeVisible();
  await expect(owner.getByText(draftName)).toBeVisible();
  await expect(owner.getByRole('button', { name: '同意並確認資料' })).toBeVisible();
  await measure(owner, '屋主-確認頁-代填資料與告知');
  // 只用鍵盤確認：Tab 到「不同意，仍確認資料」，Enter。不同意時仍能確認資料，核對時要自己上傳謄本，謄本的個資告知也還沒同意
  await tabTo(owner, owner.getByRole('button', { name: '不同意，仍確認資料' }));
  await owner.keyboard.press('Enter');
  await expect(owner.getByText('已確認，登錄申請已建立在你的帳號')).toBeVisible();
  await expect(owner.getByText('你選了不同意，謄本不會轉給平台。需要核對時，請自己上傳謄本。')).toBeVisible();

  // 謄本：先同意個資告知，才能上傳
  await expect(owner.getByRole('heading', { level: 2, name: '謄本' })).toBeVisible();
  const agree = owner.getByRole('button', { name: '同意並繼續' });
  await expect(agree).toBeVisible();
  await expect(owner.locator('fieldset[disabled]')).toHaveCount(1);
  await measure(owner, '屋主-謄本-個資告知');
  await tabTo(owner, agree);
  await owner.keyboard.press('Enter');
  await expect(owner.getByRole('button', { name: '送出謄本' })).toBeEnabled();
  await expect(owner.locator('fieldset[disabled]')).toHaveCount(0);
  await measure(owner, '屋主-謄本-上傳表單');

  // 沒填就送出：每個欄位的錯誤用文字說明，焦點移到第一個有錯的欄位（檔案）
  await owner.getByRole('button', { name: '送出謄本' }).click();
  await expect(owner.getByText('請選擇謄本檔案')).toBeVisible();
  await expect(owner.getByText('請填你主張的所有權人')).toBeVisible();
  await expect(owner.getByText('請填謄本的取得時間')).toBeVisible();
  await focused(owner.getByLabel('謄本檔案'));
  await measure(owner, '屋主-謄本-欄位有錯');

  // 副檔名不對時用固定的文字說明；換成 PDF 後錯誤消失
  await owner.locator('input[type="file"]').setInputFiles({ name: '謄本.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', buffer: Buffer.from('x') });
  await expect(owner.getByText('謄本必須是 PDF、PNG 或 JPG。請換一個檔案')).toBeVisible();
  await fillTranscript(owner);
  await expect(owner.getByText('謄本必須是 PDF、PNG 或 JPG。請換一個檔案')).toHaveCount(0);
  await owner.getByLabel('謄本顯示信託登記').click();
  await expect(owner.getByLabel('登記所有權人')).toBeVisible();
  await measure(owner, '屋主-謄本-信託四項');
  // 信託四項沒填：送出前就擋下，焦點在第一個有錯的信託欄位
  await owner.getByRole('button', { name: '送出謄本' }).click();
  await expect(owner.getByText('請填登記所有權人')).toBeVisible();
  await focused(owner.getByLabel('登記所有權人'));
  await owner.getByLabel('謄本顯示信託登記').click();

  // 送出得到 409（狀態已經變了，例如別的視窗已送出）：重讀之後表單消失，提示仍在標題下方，焦點移到頁面標題
  await owner.route('**/api/properties/*/ownership', async (route) => {
    if (route.request().method() === 'POST') {
      await route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: '已送出' }) });
      return;
    }
    const response = await route.fetch();
    const json = (await response.json()) as { data: { can_submit: boolean } };
    json.data.can_submit = false;
    await route.fulfill({ response, json });
  });
  await owner.getByRole('button', { name: '送出謄本' }).click();
  await expect(owner.getByRole('button', { name: '送出謄本' })).toHaveCount(0);
  const changed = owner.getByRole('alert').filter({ hasText: '已送出。畫面已更新為最新狀態。' });
  await expect(changed).toBeVisible();
  await expect(owner.getByRole('heading', { level: 1 })).toBeFocused();
  const titleBox = await owner.getByRole('heading', { level: 1 }).boundingBox();
  const changedBox = await changed.boundingBox();
  expect(changedBox && titleBox ? changedBox.y - (titleBox.y + titleBox.height) : Infinity, '提示在標題下方，離標題很近（px）').toBeLessThan(120);
  expect(changedBox?.y ?? Infinity, '提示在步驟清單之前').toBeLessThan((await owner.getByRole('list', { name: '申請的步驟' }).boundingBox())?.y ?? 0);
  await measure(owner, '屋主-謄本-送出409之後');
  await owner.unroute('**/api/properties/*/ownership');
  // 重新整理：表單回來（伺服端的狀態沒有真的改變），重填再測失敗與成功
  await owner.reload();
  await expect(owner.getByRole('button', { name: '送出謄本' })).toBeEnabled();
  await fillTranscript(owner);

  // 送出失敗（固定的回應）：375 寬時，失敗提示在送出鈕旁邊（不是卡片最上方），按鈕用 aria-describedby 關聯；再按一次，舊提示先清除
  const submitTranscript = owner.getByRole('button', { name: '送出謄本' });
  await owner.route('**/api/properties/*/ownership', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: '暫時無法送出謄本' }) });
  });
  await submitTranscript.click();
  const failure = owner.getByRole('alert').filter({ hasText: '暫時無法送出謄本。' });
  await expect(failure).toBeVisible();
  const failureId = await failure.getAttribute('id');
  expect(failureId).toBeTruthy();
  await expect(submitTranscript).toHaveAttribute('aria-describedby', failureId as string);
  const failureBox = await failure.boundingBox();
  const buttonBox = await submitTranscript.boundingBox();
  expect(failureBox && buttonBox ? Math.abs(failureBox.y + failureBox.height - buttonBox.y) : Infinity, '失敗提示離送出鈕的距離（px）').toBeLessThan(80);
  expect(await submitTranscript.evaluate((el) => el.getBoundingClientRect().top >= 0 && el.getBoundingClientRect().bottom <= window.innerHeight), '送出鈕與提示同時在 375 寬的視窗內').toBe(true);
  expect(await failure.evaluate((el) => el.getBoundingClientRect().top >= 0 && el.getBoundingClientRect().bottom <= window.innerHeight)).toBe(true);
  await shot(owner, '屋主-謄本-送出失敗-375');
  await owner.setViewportSize(DESKTOP);
  await shot(owner, '屋主-謄本-送出失敗-1280');
  await owner.setViewportSize(MOBILE);
  await owner.unroute('**/api/properties/*/ownership');
  // 再按一次：先清除舊提示；成功之後提示讀屏讀得到，申請走到平台核對
  await submitTranscript.click();
  await expect(failure).toHaveCount(0);
  await expect(owner.getByRole('status').filter({ hasText: /核對/ }).first()).toBeVisible();
  // 表單消失，焦點移到謄本區塊的標題，那裡已有核對中的說明
  await expect(owner.getByRole('heading', { level: 2, name: '謄本' })).toBeFocused();
  await expect(owner.getByText('平台核對中').first()).toBeVisible();
  await expect(owner.getByRole('button', { name: '送出謄本' })).toHaveCount(0);
  await measure(owner, '屋主-平台核對中');
});

test('選租賃單位、同意告知、送出、收回：只用鍵盤走完，送出失敗時提示與焦點', async ({ browser }) => {
  test.setTimeout(480_000);
  const ctx = await newUserContext(browser, { viewport: MOBILE });
  contexts.push(ctx);
  const owner = await ctx.newPage();
  await signIn(owner, `e2e-owner-req-ready-${suffix}@example.com`);
  await createOwnerOrg(owner, `E2E 屋主 ${suffix}`);
  const property = await seedProperty(owner, `E2E 可送出物件 ${suffix}`);
  await verifyPropertyViaApi(owner, browser, property);
  const { linkPath } = await createLink();

  await owner.goto(linkPath);
  await expect(owner.getByRole('heading', { level: 2, name: '選擇要交出的租賃單位' })).toBeVisible();
  const unit = owner.getByRole('checkbox', { name: new RegExp(property.name) });
  await expect(unit).toBeVisible();
  const submit = owner.getByRole('button', { name: '送出申請' });
  // 沒選租賃單位、沒同意告知：不能送出，原因寫在畫面上並用 aria-describedby 關聯
  await expect(submit).toBeDisabled();
  await expect(submit).toHaveAttribute('aria-describedby', /owner-submit-blocked/);
  await measure(owner, '屋主-能送出-告知還沒同意');

  // 只用鍵盤：先同意告知（Enter），還沒選租賃單位。原因換成要先選租賃單位，按鈕仍停用而且關聯到原因（#1699）
  const blockedReason = owner.locator('#owner-submit-blocked');
  await tabTo(owner, owner.getByRole('button', { name: '同意', exact: true }));
  await owner.keyboard.press('Enter');
  await expect(owner.getByText('你已同意這份告知。')).toBeVisible();
  await expect(owner.getByText('已選 0 個租賃單位')).toBeVisible();
  await expect(blockedReason).toBeVisible();
  await expect(blockedReason).toHaveText(PICK_UNIT_HINT);
  await expect(submit).toBeDisabled();
  await expect(submit).toHaveAttribute('aria-describedby', /owner-submit-blocked/);
  await measure(owner, '屋主-能送出-沒選租賃單位');

  // 勾選租賃單位（空白鍵）：原因消失，按鈕可按。取消勾選時原因再出現
  await tabTo(owner, unit);
  await owner.keyboard.press('Space');
  await expect(unit).toBeChecked();
  await expect(owner.getByText('已選 1 個租賃單位')).toBeVisible();
  await expect(blockedReason).toHaveCount(0);
  await expect(submit).toBeEnabled();
  await owner.keyboard.press('Space');
  await expect(unit).not.toBeChecked();
  await expect(blockedReason).toHaveText(PICK_UNIT_HINT);
  await expect(submit).toBeDisabled();
  await owner.keyboard.press('Space');
  await expect(unit).toBeChecked();
  await expect(blockedReason).toHaveCount(0);
  await expect(submit).toBeEnabled();
  await measure(owner, '屋主-能送出-可送出');

  // 送出失敗（固定的回應）：錯誤提示用 alert，按鈕恢復，焦點回到送出鈕；請求本文是選的租賃單位
  const bodies: string[] = [];
  await owner.route('**/api/mandate-requests/*/submit', async (route) => {
    bodies.push(route.request().postData() ?? '');
    await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: '暫時無法送出' }) });
  });
  await tabTo(owner, submit);
  await owner.keyboard.press('Enter');
  await expect(owner.getByRole('alert').filter({ hasText: '暫時無法送出。' }).last()).toBeVisible();
  await focused(submit);
  expect(bodies).toHaveLength(1);
  expect(JSON.parse(bodies[0])).toEqual({ unit_ids: [expect.any(String)] });
  await measure(owner, '屋主-送出失敗');
  await owner.unroute('**/api/mandate-requests/*/submit');

  // 再送一次：成功，焦點移到頁面標題，提示讀屏讀得到
  await submit.focus();
  await owner.keyboard.press('Enter');
  await expect(owner.getByText('待業者接受').first()).toBeVisible();
  await expect(owner.getByRole('status').getByText('申請已送出')).toBeVisible();
  await expect(owner.getByRole('heading', { level: 1 })).toBeFocused();
  await expect(owner.getByRole('button', { name: '收回申請' })).toBeVisible();
  await measure(owner, '屋主-已送出');

  // 收回：對話框用鍵盤。Esc 關閉，焦點回到「收回申請」；再開，取消與確認的文字照舊
  const withdraw = owner.getByRole('button', { name: '收回申請' });
  await tabTo(owner, withdraw);
  await owner.keyboard.press('Enter');
  const dialog = owner.getByRole('alertdialog', { name: '收回這份申請？' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText('收回後，業者會收到通知。這份申請不能恢復，需要時請向業者索取新的連結。')).toBeVisible();
  await expect(dialog.getByRole('button', { name: '先不要' })).toBeVisible();
  await owner.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await focused(withdraw);
  await owner.keyboard.press('Enter');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: '收回申請' }).focus();
  await owner.keyboard.press('Enter');
  await expect(owner.getByText('已收回').first()).toBeVisible();
  await expect(owner.getByRole('status').getByText('申請已收回')).toBeVisible();
  await expect(owner.getByRole('button', { name: '收回申請' })).toHaveCount(0);
  await measure(owner, '屋主-已收回');

  // 收回之後，同一個連結對沒有登入的人是無效的連結
  const anon = await (await newUserContext(browser)).newPage();
  await anon.goto(linkPath);
  await expect(anon.getByText(INVALID_MESSAGE)).toBeVisible();
});

test('對告知按「不同意」與「同意」：標題下方先前的失敗提示消失，告知自己的錯誤留著（#1699）', async ({ browser }) => {
  test.setTimeout(480_000);
  const ctx = await newUserContext(browser, { viewport: MOBILE });
  contexts.push(ctx);
  const owner = await ctx.newPage();
  await signIn(owner, `e2e-owner-req-clear-${suffix}@example.com`);
  await createOwnerOrg(owner, `E2E 清除提示屋主 ${suffix}`);

  /**
   * 走到「標題下方有失敗提示，而且告知區塊已載入」，回傳那個提示。不攔截任何請求：
   * 屋主填好謄本表單還沒送出時，同一個物件的謄本已從別的視窗送出並核對通過。這時按送出，伺服器回真的 409，畫面重讀後走到送出申請那一步。
   */
  const openWithTitleAlert = async (name: string): Promise<Locator> => {
    const address = '台北市大安區和平東路二段 100 號 3 樓';
    const buildingNo = uniqueBuildingNo();
    const { linkPath } = await createLink({ name, address, default_rent: 20000, anchor: { key: { city: 'A', town: '02', section: '0021', buildingNo, subNo: '' } } });
    await owner.goto(linkPath);
    await owner.getByRole('button', { name: '不同意，仍確認資料' }).click();
    await expect(owner.getByText('已確認，登錄申請已建立在你的帳號')).toBeVisible();
    // 個資告知記在使用者身上：第二份申請可能已經同意過，那時表單直接能用
    const consent = owner.getByRole('button', { name: '同意並繼續' });
    const submitTranscript = owner.getByRole('button', { name: '送出謄本' });
    await expect(submitTranscript).toBeVisible();
    if (await consent.isVisible()) await consent.click();
    await expect(submitTranscript).toBeEnabled();
    await fillTranscript(owner);

    // 這時還是登錄申請，不在物件列表裡，所以讀畫面自己用的選單
    const options = (await (await owner.request.get('/api/mandate-requests/unit-options')).json()) as { data: { groups: Array<{ units: Array<{ id: string; name: string }> }> } };
    const id = options.data.groups.flatMap((group) => group.units).find((u) => u.name === name)?.id;
    expect(id, `找不到物件 ${name}`).toBeDefined();
    await verifyPropertyViaApi(owner, browser, { id: id as string, name, address, buildingNo });

    await submitTranscript.click();
    const titleAlert = owner.getByRole('alert').filter({ hasText: '物件已通過核對，不需要再送謄本。畫面已更新為最新狀態。' });
    await expect(titleAlert).toBeVisible();
    // 告知載入完成（階段改變）不清提示，只有表態才清
    await expect(owner.getByRole('button', { name: '同意', exact: true })).toBeEnabled();
    await expect(submitTranscript).toHaveCount(0);
    await expect(titleAlert).toBeVisible();
    return titleAlert;
  };
  const noticeError = owner.locator('#owner-notice-error');

  // 不同意，而且表態失敗（固定的回應）：標題下方的提示已清除，告知區塊自己的錯誤仍在
  const beforeObject = await openWithTitleAlert(`E2E 清除提示甲 ${suffix}`);
  await measure(owner, '屋主-能送出-標題下方有失敗提示');
  const object = owner.getByRole('button', { name: '不同意（申請送出者資料告知）' });
  await owner.route('**/api/mandate-requests/*/principal-notice', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: '暫時無法記錄' }) });
  });
  await object.click();
  await expect(noticeError).toContainText('暫時無法記錄。');
  await expect(beforeObject).toHaveCount(0);
  await expect(noticeError.getByRole('alert')).toBeVisible();
  await owner.unroute('**/api/mandate-requests/*/principal-notice');
  // 再按一次成功：告知的錯誤清除，原因是不同意的說明
  await object.click();
  await expect(owner.locator('#owner-submit-blocked')).toHaveText('你不同意時，本平台不會送出你的申請。要送出時，請改按「同意」。');
  await expect(noticeError).toBeEmpty();

  // 同意：標題下方的提示消失；確認過的租賃單位已預選，可以送出
  const beforeAgree = await openWithTitleAlert(`E2E 清除提示乙 ${suffix}`);
  await owner.getByRole('button', { name: '同意', exact: true }).click();
  await expect(owner.getByText('你已同意這份告知。')).toBeVisible();
  await expect(beforeAgree).toHaveCount(0);
  await expect(noticeError).toBeEmpty();
  await expect(owner.getByText('已選 1 個租賃單位')).toBeVisible();
  await expect(owner.locator('#owner-submit-blocked')).toHaveCount(0);
  await expect(owner.getByRole('button', { name: '送出申請' })).toBeEnabled();
});

test('綁定失敗：提示用 alert，焦點回到送出鈕；請求本文是填的名稱', async ({ browser }) => {
  test.setTimeout(240_000);
  const { linkPath } = await createLink();
  const ctx = await newUserContext(browser, { viewport: MOBILE });
  contexts.push(ctx);
  const owner = await ctx.newPage();
  await owner.goto(linkPath);
  await loginFromLinkPage(owner, `e2e-owner-req-fail-${suffix}@example.com`);
  const nameInput = owner.getByLabel('屋主名稱');
  await expect(nameInput).toBeVisible();

  const bodies: string[] = [];
  await owner.route('**/api/mandate-requests/link/*/claim', async (route) => {
    bodies.push(route.request().postData() ?? '');
    await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: '暫時無法綁定' }) });
  });
  await nameInput.fill(`E2E 失敗屋主 ${suffix}`);
  await owner.getByRole('button', { name: '建立屋主帳號並繼續' }).click();
  await expect(owner.getByRole('alert').filter({ hasText: '暫時無法綁定' }).last()).toBeVisible();
  await focused(owner.getByRole('button', { name: '建立屋主帳號並繼續' }));
  expect(bodies).toEqual([JSON.stringify({ owner_name: `E2E 失敗屋主 ${suffix}` })]);
  await measure(owner, '屋主-綁定失敗');
});
