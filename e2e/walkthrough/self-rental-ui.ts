import { expect, type Page } from '@playwright/test';
import { deskMissingMessage } from '../../scripts/ci/demo-walkthrough-core.mjs';
import { must, taipeiDate } from '../helpers/business';
import { chooseOption } from '../helpers/ui';
import { openLink, visit } from './draft-ui';

// 屋主自租走查（self-rental.walk.ts、self-rental-rules.ts）共用的畫面操作（#1278、#1767）。
// 只操作畫面，用角色、文字與 label 找元素。每個檢查的錯誤訊息第一行寫中文，摘要與「先失敗」的對照才看得懂。

/** 步驟的選項，對應 scripts/ci/demo-walkthrough-core.mjs 的 step。 */
export interface StepOptions {
  shot?: boolean;
  shotId?: string;
  gap?: string;
  timeoutMs?: number;
  keepGoing?: boolean;
  examples?: string[];
  checks?: string[];
  apiFallback?: boolean;
  broken?: { what: string; because: RegExp };
  knownGap?: { issue: string; what: string; because: RegExp };
}

export interface Walk {
  skip(label: string, reason: string, options?: { examples?: string[]; checks?: string[] }): void;
  step(label: string, mode: 'screen' | 'api', run: () => Promise<void>, options?: StepOptions): Promise<boolean>;
}

/** 一個檢查：同一組檢查在條件具備時必須通過；在改壞的條件下必須因為 because 指定的原因失敗。 */
export interface Example {
  checks: string[];
  label: string;
  /** 改壞模式改壞了什麼，例如「還沒送出就檢查」。 */
  broken: string;
  because: RegExp;
  check: () => Promise<void>;
  shotId?: string;
  timeoutMs?: number;
}

/** 改壞模式才跑：條件還沒具備（或故意給錯的條件）時跑檢查，必須失敗。run 沒給時跑同一個 check。 */
export async function failFirst(b: Walk, enabled: boolean, example: Example, run: () => Promise<void> = example.check): Promise<void> {
  if (!enabled) return;
  await b.step(`先失敗：${example.label}`, 'screen', run, { keepGoing: true, checks: example.checks, broken: { what: example.broken, because: example.because } });
}

/** 正常條件下的檢查：留截圖，失敗時記下並往下走。 */
export function verify(b: Walk, example: Example): Promise<boolean> {
  return b.step(example.label, 'screen', example.check, { shot: true, keepGoing: true, checks: example.checks, shotId: example.shotId, timeoutMs: example.timeoutMs });
}

export const TRANSCRIPT = { name: '測試用第二類謄本.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n%E2E 測試用謄本\n') };
export const CLAIMED_OWNER = '王大明';
export const HOLDER_MASKED = '王○明';

export interface RegistrationForm {
  name: string;
  address: string;
  rent: number;
  /** 空字串：建號留白。 */
  buildingNo: string;
  /** 坪數。有填時，公開的租屋頁才會寫面積。 */
  area?: string;
}

/** 登錄物件頁：填基本資料、縣市、鄉鎮市區、段小段與建號。座標選填，填了，刊登的位置欄才有「使用這個位置」的建議。 */
export async function fillRegistration(page: Page, form: RegistrationForm): Promise<void> {
  await page.getByLabel('物件名稱').fill(form.name);
  await page.getByLabel('完整地址').fill(form.address);
  await page.getByLabel('預設租金（元/月）').fill(String(form.rent));
  if (form.area) await page.getByLabel('坪數').fill(form.area);
  await chooseOption(page.getByLabel('縣市'), '臺北市');
  await chooseOption(page.getByLabel('鄉鎮市區'), '大安區');
  await chooseOption(page.getByLabel('段小段'), /（0021）$/);
  await page.getByLabel('建號').fill(form.buildingNo);
  await page.getByLabel('緯度（選填）').fill('25.0262');
  await page.getByLabel('經度（選填）').fill('121.5435');
  await page.getByLabel('經度（選填）').blur();
}

/** 按「送出登錄申請」，到登錄申請詳情，回傳編號。 */
export async function submitRegistration(page: Page): Promise<string> {
  await page.getByRole('button', { name: '送出登錄申請' }).click();
  await page.waitForURL(/\/registrations\/[^/?#]+/, { timeout: 60_000 });
  await expect(page.getByText('這是一份登錄申請'), '登錄申請詳情寫明這是一份登錄申請').toBeVisible({ timeout: 60_000 });
  return new URL(page.url()).pathname.split('/')[2];
}

/** 選謄本檔，填主張的所有權人與取得時間（還沒送出）。 */
export async function fillTranscript(page: Page): Promise<void> {
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: '選擇檔案' }).click();
  await (await chooser).setFiles(TRANSCRIPT);
  await page.getByLabel('你主張的所有權人').fill(CLAIMED_OWNER);
  // 日期欄位按 Enter 會直接送出表單，所以填完改用失去焦點讓日期生效（同 e2e/flows/ownership-review.e2e.ts）
  await page.getByLabel('謄本取得時間').fill(taipeiDate(-3));
  await page.getByLabel('謄本取得時間').blur();
}

/** 營運者在審核台打開某個組織送的那一筆。待核對最多 200 筆、舊的在前，畫面沒有搜尋：找不到時寫明筆數。 */
export async function openDeskItem(page: Page, orgName: string): Promise<void> {
  await visit(page, '/desk');
  const mine = page.getByRole('listitem').filter({ hasText: orgName }).first();
  if (!(await mine.waitFor({ timeout: 60_000 }).then(() => true, () => false))) {
    const queue = await must<{ data: { items: unknown[] } }>(page, '讀審核台佇列', 'GET', '/api/desk/queue?status=open');
    throw new Error(deskMissingMessage(orgName, queue.data.items.length));
  }
  await openLink(mine.getByRole('link').first());
  await page.waitForURL(/\/desk\/ownership\//, { timeout: 60_000 });
  await expect(page.getByRole('heading', { name: '出租權源核對' })).toBeVisible({ timeout: 60_000 });
}

/** 核對畫面判定並確認送出，回到審核台。keyMatch 是 false 時判定建號不符。 */
export async function decideOnDesk(page: Page, keyMatch: boolean): Promise<void> {
  await page.getByRole('radio', { name: keyMatch ? '建號相符' : '建號不符' }).check();
  await page.getByRole('radio', { name: '名義人相符' }).check();
  if (keyMatch) {
    await page.getByLabel('謄本列印日期').fill(taipeiDate(-3));
    await page.getByRole('radio', { name: '單獨所有' }).check();
    await page.getByLabel('第 1 列的登記次序').fill('0001');
    await page.getByLabel('第 1 列的遮罩姓名').fill(HOLDER_MASKED);
  } else {
    await page.getByLabel('謄本上的登記名義人（已遮罩）').fill(HOLDER_MASKED);
  }
  await page.getByLabel('判定理由').fill(keyMatch ? '測試資料：建號與名義人都和謄本相符' : '測試資料：填的建號和謄本不同');
  await page.getByRole('button', { name: '送出判定' }).click();
  await page.getByRole('dialog', { name: '確認判定結果' }).getByRole('button', { name: '確認送出判定' }).click();
  await page.waitForURL(/\/desk$/, { timeout: 60_000 });
}

/** 資產列表（已成立的不動產）與登錄申請清單上，有沒有這個名稱。 */
export async function expectInRegistrations(page: Page, name: string, state: string | null): Promise<void> {
  await visit(page, '/properties?tab=registrations');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 60_000 });
  const row = page.getByRole('row').filter({ hasText: name });
  if (state === null) {
    // 清單是載入後才有內容，先等清單或空狀態出現再判斷「沒有」
    await page.waitForLoadState('networkidle');
    await expect(row, `登錄申請清單沒有「${name}」`).toHaveCount(0);
    return;
  }
  await expect(row, `登錄申請清單有「${name}」`).toHaveCount(1, { timeout: 10_000 });
  await expect(row.getByText(state, { exact: true }).first(), `登錄申請「${name}」的狀態是「${state}」`).toBeVisible();
}

export async function expectInAssets(page: Page, name: string, present: boolean): Promise<void> {
  await visit(page, '/properties');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 60_000 });
  await page.waitForLoadState('networkidle');
  await expect(page.getByRole('main').getByText(name).first(), present ? `不動產清單有「${name}」` : `不動產清單沒有「${name}」`).toBeVisible({ visible: present, timeout: 10_000 });
}

/** 承租人在租屋前台打開一間租屋，填詢問表單並送出。 */
export async function sendInquiry(page: Page, listingId: string, tenant: { name: string; phone: string; email: string }): Promise<void> {
  await visit(page, `/rent/listings/${listingId}`);
  await openLink(page.getByRole('link', { name: '詢問刊登者' }).first());
  await page.waitForURL(/\/inquiry$/, { timeout: 60_000 });
  await page.getByLabel('姓名（必填）').fill(tenant.name);
  await page.getByLabel('手機（必填）').fill(tenant.phone);
  await page.getByLabel('Email（必填）').fill(tenant.email);
  await page.getByRole('checkbox', { name: /我已閱讀上方的個人資料告知/ }).check();
  await page.getByRole('button', { name: '送出詢問' }).click();
  await page.waitForURL(/\/inquiry\/done$/, { timeout: 60_000 });
}

/** 詢問清單上某位承租人的那一列。 */
export const inquiryRow = (page: Page, tenantName: string) => page.getByRole('row').filter({ hasText: tenantName });

/** 詢問詳情的看屋卡片：填時間與地點，按記下。 */
export async function fillViewing(page: Page, at: string, place: string): Promise<void> {
  await page.getByLabel(/看屋時間/).fill(at);
  await page.getByLabel(/會合地點/).fill(place);
  await page.getByRole('button', { name: '記下並寄信給承租人' }).click();
}
