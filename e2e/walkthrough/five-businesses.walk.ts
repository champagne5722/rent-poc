import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { FILLED_MASTER_ANNEXES } from '../../src/lib/master-lease-annex/filled.fixture';
import { LETTING } from '../../src/lib/letting-mandate/fixtures';
import { createRecorder, draftPrepOnApi, fromSnapshots, missingShots, renderWalkthroughSummary } from '../../scripts/ci/demo-walkthrough-core.mjs';
import { flattenFields } from '../../scripts/ci/walkthrough-fields.mjs';
import { uniqueSuffix } from '../helpers/api';
import {
  acceptedRequest,
  addPractitioner,
  assignPractitioner,
  brokerEmploymentId,
  createDraft,
  managerEmploymentId,
  must,
  ownerProperty,
  practitionerSeat,
  signBox,
  startOwner,
  startPractice,
  taipeiDate,
  type Actor,
  type PracticeActor,
} from '../helpers/business';
import { visit } from '../helpers/ui';
import {
  backToDocument, chooseOnline, expectAssigned, expectOldReviewDateBlocked, expectReviewCleared, expectSendable, fillConditionAnnex, fillFields, fillRepairAnnex, finishDraft, openEditor, pickAll, pickEntityOnly,
  placeSignatureBoxes, recordReviewDate, unitEntries, type FieldEntry,
} from './draft-ui';
import { loadTarget, type WalkTarget } from './target';

// 五種業務走查（#1278，地圖 #845 的完成標準）：租賃、委託管理、包租、轉租、委託租賃，各從正式入口走到合約生效，每一步留截圖。
// 與 e2e/flows/five-businesses.e2e.ts 的差別：
// - 它驗證行為、失敗就停；這裡是「看畫面」：每個業務各自記結果，一個業務停在哪一步、缺什麼畫面，寫進摘要，其他業務繼續。
// - 被驗收的步驟必須走畫面（資產列表與詳情的「發起流動」、建立案件的對話框、送簽的確認、案件頁）。某一步沒有畫面或走不通時記成失敗，
//   不得改用 API 繞過後算通過。資料準備（組織、業別核對、物件核對、申請接受、委託人聯絡資料、轉租的前置包租）走 API，步驟的方式欄標明 api。
// - 草稿四步（填契約欄位、指派執業人員、放簽名框、記錄交付契約全文的日期）全部走畫面（draft-ui.ts），彙整測試檢查沒有任何一步用 API。
// - 簽署的差異集中在 target.ts：local 走 mock，demo 走點點簽沙盒。
// 不在 npm run e2e 裡（playwright.config.ts 的 walkthrough 專案），由 scripts/e2e/run-e2e.sh walkthrough 與 .github/workflows/walkthrough.yml 啟動。

test.use({ storageState: { cookies: [], origins: [] } });
test.describe.configure({ mode: 'default' });

const OUT = process.env.WALK_OUT ?? 'walkthrough-out';
const sfx = uniqueSuffix();
// 帳號的顯示名稱取自 email 的前段（沒有改名的 API），所以給像人名的值，截圖才看得出是誰。
// 示範站的帳號會留著，所以加尾碼避免重名。本機：Playwright 在測試失敗或逾時後會換行程（TEST_WORKER_INDEX 大於 0），
// 同一個資料庫已經有第一個行程建的帳號，所以換行程後也加尾碼，建立帳號的準備才能重做。
const nameTail = process.env.WALK_TARGET === 'demo' || process.env.TEST_WORKER_INDEX !== '0' ? `.${sfx.toLowerCase()}` : '';
/** 每個物件各用一個地址：資產列表的列顯示地址，不顯示物件名稱，用地址才找得到列。 */
const addressOf = (n: number) => `台北市大安區和平東路二段 ${100 + n} 號 3 樓`;

let target: WalkTarget;
let owner: Actor;
let practice: PracticeActor;
let managerId: string;
let brokerId: string;
/** 截圖用的頁面：每個步驟開頭指定。 */
let screen: Page;

/** 截圖用的視窗高度：內容在內層捲動區時，fullPage 截不到，所以用很高的視窗讓捲動區展開。 */
const SHOT_HEIGHT = 2600;
const NORMAL_VIEWPORT = { width: 1440, height: 900 };

/** 等到載入中的骨架與忙碌標示都消失，再拍：骨架的截圖看不出畫面做了什麼。 */
async function waitContentReady(page: Page): Promise<void> {
  await page.locator('h1').first().waitFor({ timeout: 30_000 }).catch(() => undefined);
  // 骨架等不到消失就拋出：這一步的截圖記成沒存到，列進缺少的截圖並讓彙整失敗
  await page.locator('.animate-pulse, [data-slot="skeleton"], [aria-busy="true"]').first().waitFor({ state: 'hidden', timeout: 20_000 }).catch(() => {
    throw new Error('載入中的骨架 20 秒內沒有消失，不拍截圖');
  });
}

/** 每個業務的紀錄存在 OUT/results/<業務>.json：Playwright 在測試失敗或逾時後會換行程，記憶體裡的紀錄會消失，彙整從檔案讀。 */
const RESULTS_DIR = path.join(OUT, 'results');

/** 失敗原因寫進紀錄前遮掉的值。帳號建好之後才知道 email，ensureSetup 會補進來（遮罩每次都讀當下的內容）。 */
const SECRETS: string[] = [process.env.DEMO_VERIFY_PASSWORD ?? ''];

const recorder = createRecorder({
  secrets: SECRETS,
  // 步驟逾時時，逾時的操作還在原來的頁面上跑。換掉兩個帳號的頁面（舊頁面關掉，操作隨之失敗），後面的業務才不受干擾
  onTimeout: async () => {
    for (const actor of [owner, practice]) {
      if (!actor) continue;
      const stale = actor.page;
      actor.page = await actor.context.newPage();
      await stale.close().catch(() => undefined);
    }
  },
  onUpdate: (key: string, snapshot: unknown) => {
    mkdirSync(RESULTS_DIR, { recursive: true });
    writeFileSync(path.join(RESULTS_DIR, `${key}.json`), JSON.stringify(snapshot));
  },
  shoot: async (file: string) => {
    const full = path.join(OUT, 'screens', file);
    mkdirSync(path.dirname(full), { recursive: true });
    await waitContentReady(screen);
    await screen.setViewportSize({ width: NORMAL_VIEWPORT.width, height: SHOT_HEIGHT });
    try {
      await waitContentReady(screen);
      await screen.screenshot({ path: full });
    } finally {
      await screen.setViewportSize(NORMAL_VIEWPORT).catch(() => undefined);
    }
  },
});

/** 帳號與業者的準備。每個行程做一次（換行程後重做，帳號加尾碼），放在第一個用到的業務測試裡，彙整測試不需要它。 */
let setup: Promise<void> | undefined;
function ensureSetup(browser: Browser): Promise<void> {
  setup ??= (async () => {
    target = await loadTarget();
    owner = await startOwner(browser, 'walk', `lin.zhiming${nameTail}`);
    practice = await startPractice(browser, { tag: 'walk', kinds: ['management', 'master_lease', 'brokerage'], emailLocal: `chen.daming${nameTail}` });
    SECRETS.push(owner.email, practice.email);
    await addPractitioner(browser, practice, 'rental_housing_manager');
    await addPractitioner(browser, practice, 'real_estate_broker');
    managerId = await managerEmploymentId(practice);
    brokerId = await brokerEmploymentId(practice);
  })();
  return setup;
}

// 測試逾時：每個業務測試 600 秒（含這個行程的準備），彙整 60 秒。加總 51 分鐘，小於 workflow 逾時（70 分鐘）扣掉安裝與建置的 15 分鐘。
// workflows-walkthrough.test.mjs 會檢查這個加總。

test.afterAll(async () => {
  for (const actor of [owner, practice]) await actor?.context.close().catch(() => undefined);
});

// ---------------------------------------------------------------------------
// 共用的畫面操作。選擇器只用角色、文字與 label（畫面文字見各元件的原始檔）。


/** 一個業務的步驟記錄器（scripts/ci/demo-walkthrough-core.mjs 的 business 回呼參數）。 */
interface Walk {
  step(label: string, mode: 'screen' | 'api', run: () => Promise<void>, options?: { shot?: boolean; shotId?: string; gap?: string; timeoutMs?: number }): Promise<void>;
}

/** 簽署步驟：在摘要列為「用 API 代替」，說明依對象而定；示範站的簽署最長等 30 分鐘。 */
const signOptions = () => ({ gap: target.signingGap, ...(target.name === 'demo' ? { timeoutMs: 35 * 60_000 } : {}) });

/** 讓步驟的截圖用這個頁面。 */
const on = (page: Page) => {
  screen = page;
  return page;
};

/** 案件詳情載入完成：「文件項目」區出現。 */
async function openCase(page: Page, caseId: string): Promise<void> {
  await visit(on(page), `/cases/${caseId}`);
  await expect(page.getByText('文件項目').first()).toBeVisible({ timeout: 60_000 });
}

async function contractIdFromUrl(page: Page): Promise<string> {
  await page.waitForURL(/\/contracts\/[^/?#]+/, { timeout: 60_000 });
  return new URL(page.url()).pathname.split('/')[2];
}

/** 合約所屬的案件編號（讀回，不是被驗收的步驟）。 */
async function caseOfContract(page: Page, contractId: string): Promise<string> {
  const list = await must<{ data: Array<{ id: string }> }>(page, '案件列表', 'GET', '/api/cases');
  for (const row of list.data) {
    const detail = await must<{ data: { contracts?: Array<{ id: string }> } }>(page, '讀案件', 'GET', `/api/cases/${row.id}`);
    if ((detail.data.contracts ?? []).some((c) => c.id === contractId)) return row.id;
  }
  throw new Error(`找不到合約 ${contractId} 所屬的案件`);
}

async function caseState(page: Page, caseId: string): Promise<string> {
  return (await must<{ data: { case: { state: string } } }>(page, '讀案件', 'GET', `/api/cases/${caseId}`)).data.case.state;
}

/** 資產列表：列尾的「發起流動」選單。回傳選單打開的狀態；選項由呼叫端點。 */
async function openListFlowMenu(page: Page, address: string): Promise<void> {
  await visit(on(page), '/properties');
  const row = page.locator('[data-list-row]').filter({ hasText: address }).first();
  await expect(row).toBeVisible({ timeout: 60_000 });
  await row.getByRole('button', { name: /^發起流動/ }).click();
  await expect(page.getByRole('menuitem').first()).toBeVisible();
}

/** 資產詳情：頁首的「發起流動」選單。 */
async function openDetailFlowMenu(page: Page, assetId: string): Promise<void> {
  await visit(on(page), `/properties/${assetId}`);
  await page.getByRole('button', { name: '發起流動', exact: true }).click();
  await expect(page.getByRole('menuitem').first()).toBeVisible();
}

/** 選選單項目，打開「新增案件」對話框。 */
async function openCreateDialog(page: Page, kindLabel: string): Promise<void> {
  const item = page.getByRole('menuitem', { name: `新增${kindLabel}` });
  await expect(item, `選單沒有「新增${kindLabel}」`).toBeVisible();
  await item.click();
  await expect(page.getByRole('dialog', { name: '新增案件' })).toBeVisible();
  await expect(page.getByRole('dialog', { name: '新增案件' }).getByRole('button', { name: `新增${kindLabel}`, exact: true }), `「新增${kindLabel}」按鈕沒有啟用`).toBeEnabled({ timeout: 60_000 });
}

/** 在對話框按建立，導到新草稿的文件頁，回傳合約編號。 */
async function submitCreate(page: Page, kindLabel: string): Promise<string> {
  await page.getByRole('dialog', { name: '新增案件' }).getByRole('button', { name: `新增${kindLabel}`, exact: true }).click();
  const id = await contractIdFromUrl(page);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 60_000 });
  return id;
}

/** 文件頁按「送簽」，打開確認視窗（截圖要看得到視窗）。 */
async function openSendConfirm(page: Page, contractId: string): Promise<void> {
  await visit(on(page), `/contracts/${contractId}`);
  await page.getByRole('button', { name: '送簽', exact: true }).click();
  await expect(page.getByRole('alertdialog').getByRole('button', { name: '確認送簽' })).toBeVisible();
}

/** 按「確認送簽」，案件進入簽署中，文件頁換成送出後的畫面。 */
async function confirmSend(page: Page, caseId: string): Promise<void> {
  await page.getByRole('alertdialog').getByRole('button', { name: '確認送簽' }).click();
  await expect.poll(() => caseState(page, caseId), { timeout: 60_000 }).toBe('signing');
  await expect(page.getByRole('alertdialog')).toHaveCount(0, { timeout: 30_000 });
}

/** 案件頁寫「生效中」。 */
async function expectActiveOnScreen(page: Page, caseId: string): Promise<void> {
  await expect.poll(() => caseState(page, caseId), { timeout: 60_000 }).toBe('active');
  await openCase(page, caseId);
  // 只比對案件自己的狀態標示（頁首的標籤，整段文字就是「生效中」）：全頁文字比對會被其他處的「生效中」蓋過，
  // 例如轉租頁的前提案件。標籤必須在頁面上方，在「文件項目」之前。
  const badge = page.getByText('生效中', { exact: true }).first();
  await expect(badge).toBeVisible();
  const [badgeBox, itemsBox] = [await badge.boundingBox(), await page.getByText('文件項目').first().boundingBox()];
  expect(badgeBox && itemsBox && badgeBox.y < itemsBox.y, '案件自己的狀態標示在「文件項目」之前').toBe(true);
}

// ---------------------------------------------------------------------------
// 草稿四步走畫面（draft-ui.ts）。交付日用早於今天的日期：線上送簽要滿三個曆日。

const REVIEW_DATE = () => taipeiDate(-60);
const TENANT_NAME = '李小姐';

/** 畫面上沒有的欄位（略過）：記下是哪個業務的。Playwright 換行程後記憶體會消失，所以寫檔，彙整時讀來併進 summary.md。 */
function recordSkipped(business: string, fields: string[]): void {
  mkdirSync(OUT, { recursive: true });
  appendFileSync(path.join(OUT, 'skipped-fields.jsonl'), `${JSON.stringify({ business, fields })}\n`);
}

/** 欄位的截圖：含頁首狀態與「送簽前還差」。 */
const fieldsStep = (business: string, page: Page, entries: () => Promise<FieldEntry[]>) => async () => {
  const left = await fillFields(page, await entries());
  if (left.length > 0) recordSkipped(business, left);
};

// 簽署區專用：包租的草稿備齊後，轉租的前置也用到它（API 版，只給轉租的前置包租，標示 gap）
async function prepareMasterLease(pp: Page, contractId: string): Promise<void> {
  const seat = await practitionerSeat(pp, contractId);
  await assignPractitioner(pp, contractId, seat);
  const b = { page: 0, x: 0.1, y: 0.1, ...signBox };
  await must(pp, '補包租契約欄位', 'PUT', `/api/contracts/${contractId}`, {
    data: {
      fields: { startDate: taipeiDate(0), endDate: taipeiDate(3 * 365), rent: 30000, deposit: 60000, payDay: 5, ...FILLED_MASTER_ANNEXES, contractDate: taipeiDate(0), terms: { partyB: { representative: '王代表' } } },
      signing_method: 'online',
      signature_fields: [
        { id: 'a', signer: 'party_a', ...b },
        { id: 'b', signer: 'party_b', ...b, y: 0.3 },
        { id: 'p', signer: 'practitioner', slot: seat.ruleId, ...b, y: 0.5 },
      ],
    },
  });
}

const STATUS_ANNEX: FieldEntry = { path: ['statusAnnex'], value: 'all-normal', kind: 'status-annex' };

// ---------------------------------------------------------------------------
// 1. 租賃（自管）：屋主從資產列表與資產詳情的「發起流動」建立案件

test('租賃', async ({ browser }) => {
  test.setTimeout(600_000);
  await ensureSetup(browser);
  const page = owner.page;
  await recorder.business('lease', async (b: Walk) => {
    on(page);
    const name = `走查 租賃物件 ${sfx}`;
    let assetId = '';
    await b.step('備物件：登錄並通過平台核對', 'api', async () => {
      assetId = (await ownerProperty(browser, owner, name, addressOf(1))).id;
    });
    await b.step('資產列表：列尾的「發起流動」選單', 'screen', async () => {
      await openListFlowMenu(page, addressOf(1));
      await expect(page.getByRole('menuitem', { name: '新增租賃案件' })).toBeVisible();
    }, { shot: true, shotId: 'asset-list-flow-menu' });
    await page.keyboard.press('Escape');
    await b.step('資產詳情：頁首的「發起流動」選單', 'screen', async () => {
      await openDetailFlowMenu(page, assetId);
      await expect(page.getByRole('menuitem', { name: '新增租賃案件' })).toBeVisible();
    }, { shot: true, shotId: 'asset-detail-flow-menu' });
    let contractId = '';
    await b.step('選「新增租賃案件」：新增案件對話框', 'screen', () => openCreateDialog(page, '租賃案件'), { shot: true });
    await b.step('按「新增租賃案件」：進入合約草稿', 'screen', async () => {
      contractId = await submitCreate(page, '租賃案件');
    }, { shot: true });
    const caseId = await caseOfContract(page, contractId);
    await b.step('草稿：進入續編頁', 'screen', () => openEditor(page, contractId), { shot: true });
    await b.step('草稿：選線上簽署', 'screen', () => chooseOnline(page, { reviewRequired: true }), { shot: true });
    await b.step('草稿：填契約欄位', 'screen', fieldsStep('lease', page, async () => [
      { path: ['tenantName'], value: '王租客' },
      { path: ['tenantEmail'], value: `walk-lease-tenant-${sfx}@example.com` },
      { path: ['startDate'], value: taipeiDate(0) },
      { path: ['endDate'], value: taipeiDate(364) },
      { path: ['rent'], value: 20000 },
      { path: ['deposit'], value: 40000 },
      { path: ['payDay'], value: 5 },
      STATUS_ANNEX,
    ]), { shot: true, timeoutMs: 240_000 });
    await b.step('草稿：放簽名框', 'screen', () => placeSignatureBoxes(page), { shot: true, timeoutMs: 240_000 });
    await b.step('草稿：記錄交付契約全文的日期', 'screen', () => recordReviewDate(page, REVIEW_DATE()), { shot: true });
    await b.step('草稿：沒有缺項，儲存並回到文件頁', 'screen', async () => {
      await expectSendable(page);
      await finishDraft(page, contractId);
    }, { shot: true });
    await b.step('送簽：按「送簽」，確認視窗', 'screen', () => openSendConfirm(page, contractId), { shot: true });
    await b.step('送簽：按「確認送簽」，送出後的畫面', 'screen', () => confirmSend(page, caseId), { shot: true });
    await b.step('簽署：模擬簽署完成', 'api', () => target.completeContract(page, contractId), signOptions());
    await b.step('案件頁：生效中', 'screen', () => expectActiveOnScreen(page, caseId), { shot: true });
  });
});

// ---------------------------------------------------------------------------
// 2. 委託管理：業者直接建立案件

test('委託管理', async ({ browser }) => {
  test.setTimeout(600_000);
  await ensureSetup(browser);
  const pp = practice.page;
  await recorder.business('management', async (b: Walk) => {
    on(pp);
    let request: Awaited<ReturnType<typeof acceptedRequest>>;
    await b.step('備申請：屋主送出、業者接受', 'api', async () => {
      const property = await ownerProperty(browser, owner, `走查 委託管理物件 ${sfx}`, addressOf(2));
      request = await acceptedRequest(owner, practice, { kind: 'management', property, employmentId: managerId });
    });
    let contractId = '';
    await b.step('業者在資產詳情選「新增委託管理案件」：新增案件對話框', 'screen', async () => {
      await openDetailFlowMenu(pp, request.practicePropertyId);
      await openCreateDialog(pp, '委託管理案件');
    }, { shot: true, shotId: 'management-created-by-practice' });
    await b.step('按「新增委託管理案件」：進入合約草稿', 'screen', async () => {
      contractId = await submitCreate(pp, '委託管理案件');
    }, { shot: true });
    const caseId = await caseOfContract(pp, contractId);
    // 委託人本人在自己的案件頁填聯絡資料、選電子通知的同意（#1321）：業者不能代選，所以走屋主的畫面
    await b.step('委託人：在自己的案件頁填聯絡資料，選是否同意以電子方式收受通知', 'screen', async () => {
      const op = on(owner.page);
      await op.goto(`/owner/cases/${caseId}`);
      // 只用角色、文字與 label 找（docs/agents/implementing.md「寫新測試的規則」）。這一頁只有委託人資料卡能填，欄位名稱不重複
      const registered = op.getByLabel('戶籍地址', { exact: true });
      await expect(registered, '委託人資料卡的欄位出現').toBeEditable({ timeout: 30_000 });
      await registered.fill('台北市中正區某路 1 號');
      await op.getByLabel('通訊地址', { exact: true }).fill('台北市中正區某路 2 號');
      await op.getByLabel('聯絡電話', { exact: true }).fill('0912-345-678');
      // antd 的單選：原生 input 隱藏在樣式之下，照 e2e/flows/ownership-review.e2e.ts 用角色加名稱 check()
      await op.getByRole('radiogroup', { name: '以契約記載的電子郵件信箱收受通知' }).getByRole('radio', { name: '同意', exact: true }).check();
      await op.getByRole('radiogroup', { name: '以平台的站內通知收受通知' }).getByRole('radio', { name: '不同意', exact: true }).check();
      await op.getByRole('button', { name: /儲\s?存/ }).click();
      await expect(op.getByRole('status').filter({ hasText: '已儲存' }), '存檔後顯示已儲存').toBeVisible({ timeout: 30_000 });
    }, { shot: true, shotId: 'management-mandator-notice-owner' });
    on(pp);
    await b.step('草稿：進入續編頁', 'screen', () => openEditor(pp, contractId), { shot: true });
    await b.step('草稿：業者看到委託人的選擇與時間，不能改', 'screen', async () => {
      const readout = pp.getByRole('region', { name: '委託人填寫的資料' });
      await expect(readout.getByText('電子郵件信箱：同意；平台站內通知：不同意'), '業者看到委託人的選擇').toBeVisible({ timeout: 30_000 });
      await expect(readout.getByText('委託人選擇的時間'), '業者看到選擇的時間').toBeVisible();
      await expect(pp.getByText('委託人同意以契約記載的電子郵件信箱作為書面通知'), '業者沒有委託人的勾選框').toHaveCount(0);
      await readout.scrollIntoViewIfNeeded();
    }, { shot: true, shotId: 'management-mandator-notice-practice' });
    await b.step('草稿：選線上簽署', 'screen', () => chooseOnline(pp, { reviewRequired: true }), { shot: true });
    await b.step('草稿：填契約欄位', 'screen', fieldsStep('management', pp, async () => [
      { path: ['termStart'], value: taipeiDate(0) },
      { path: ['termEnd'], value: taipeiDate(364) },
      { path: ['feeMode'], value: 'rent_percentage' },
      { path: ['feeValue'], value: 8 },
      { path: ['managementTerms', 'feePeriodMonths'], value: 1 },
      { path: ['managementTerms', 'feePayDay'], value: 5 },
      { path: ['managementTerms', 'feePayMethods'], value: ['other'], kind: 'checks' },
      { path: ['managementTerms', 'feeOtherNote'], value: '現金給付' },
      { path: ['managementTerms', 'dunningDays'], value: 7 },
      { path: ['managementTerms', 'reviewDays'], value: 3 },
      { path: ['mandatary', 'representative'], value: '陳代表' },
      { path: ['mandatary', 'registeredAddress'], value: '台北市信義區某路 2 號' },
      { path: ['mandatary', 'phone'], value: '0223456789' },
      { path: ['manager', 'mailingAddress'], value: '台北市信義區某路 2 號' },
      { path: ['manager', 'phone'], value: '0223456789' },
      ...(await unitEntries(pp)),
      STATUS_ANNEX,
    ]), { shot: true, timeoutMs: 240_000 });
    await b.step('草稿：指派執業人員，只選執業主體，按「儲存並回到文件頁」：提醒在按鈕旁', 'screen', async () => {
      await pickEntityOnly(pp);
      await pp.getByRole('button', { name: '儲存並回到文件頁' }).click();
      const notice = pp.getByRole('button', { name: '儲存並回到文件頁' }).locator('xpath=..').getByRole('alert');
      await expect(notice, '離開提醒在「儲存並回到文件頁」旁').toBeVisible({ timeout: 30_000 });
      await expect(pp, '提醒時留在續編頁').toHaveURL(/\/edit/);
    }, { shot: true, shotId: 'leave-notice-footer' });
    await b.step('草稿：指派執業人員，選完並存好，離開提醒消失', 'screen', async () => {
      await pickAll(pp);
      await expect(pp.getByRole('button', { name: '儲存並回到文件頁' }).locator('xpath=..').getByRole('alert')).toHaveCount(0);
    }, { shot: true, timeoutMs: 240_000 });
    await b.step('草稿：放簽名框', 'screen', () => placeSignatureBoxes(pp), { shot: true, timeoutMs: 240_000 });
    await b.step('草稿：記錄交付契約全文的日期', 'screen', () => recordReviewDate(pp, REVIEW_DATE()), { shot: true });
    await b.step('草稿：沒有缺項，儲存並回到文件頁', 'screen', async () => {
      await expectSendable(pp);
      await finishDraft(pp, contractId);
    }, { shot: true });
    await b.step('送簽：按「送簽」，確認視窗', 'screen', () => openSendConfirm(pp, contractId), { shot: true });
    await b.step('送簽：按「確認送簽」，送出後的畫面', 'screen', () => confirmSend(pp, caseId), { shot: true });
    await b.step('簽署：模擬簽署完成', 'api', () => target.completeContract(pp, contractId), signOptions());
    await b.step('案件頁：生效中', 'screen', () => expectActiveOnScreen(pp, caseId), { shot: true });
  });
});

// ---------------------------------------------------------------------------
// 3. 包租：契約書與附件二都完成才生效

/** 包租案件走到生效（用在轉租的前置，走 API）。 */
async function masterLeaseActiveViaApi(browser: Browser, label: string, addressNo: number) {
  const pp = practice.page;
  const property = await ownerProperty(browser, owner, `走查 ${label} ${sfx}`, addressOf(addressNo));
  const request = await acceptedRequest(owner, practice, { kind: 'master_lease', property, employmentId: managerId });
  const { contractId, caseId } = await createDraft(pp, { case_kind: 'master_lease', property_id: request.practicePropertyId, request_id: request.requestId });
  await prepareMasterLease(pp, contractId);
  await must(pp, '合約送簽', 'POST', `/api/contracts/${contractId}/send`);
  await target.completeContract(pp, contractId);
  await target.completeDocument(pp, caseId, 'sublease_consent');
  await expect.poll(() => caseState(pp, caseId), { timeout: 60_000 }).toBe('active');
  return { practicePropertyId: request.practicePropertyId, caseId };
}

test('包租', async ({ browser }) => {
  test.setTimeout(600_000);
  await ensureSetup(browser);
  const pp = practice.page;
  await recorder.business('master_lease', async (b: Walk) => {
    on(pp);
    let request: Awaited<ReturnType<typeof acceptedRequest>>;
    await b.step('備申請：屋主送出、業者接受', 'api', async () => {
      const property = await ownerProperty(browser, owner, `走查 包租物件 ${sfx}`, addressOf(3));
      request = await acceptedRequest(owner, practice, { kind: 'master_lease', property, employmentId: managerId });
    });
    let contractId = '';
    await b.step('業者在資產詳情選「新增包租案件」：新增案件對話框', 'screen', async () => {
      await openDetailFlowMenu(pp, request.practicePropertyId);
      await openCreateDialog(pp, '包租案件');
    }, { shot: true });
    await b.step('按「新增包租案件」：進入合約草稿', 'screen', async () => {
      contractId = await submitCreate(pp, '包租案件');
    }, { shot: true });
    const caseId = await caseOfContract(pp, contractId);
    await b.step('草稿：進入續編頁', 'screen', () => openEditor(pp, contractId), { shot: true });
    await b.step('草稿：選線上簽署', 'screen', () => chooseOnline(pp, { reviewRequired: false }), { shot: true });
    await b.step('草稿：填契約欄位', 'screen', fieldsStep('master_lease', pp, async () => [
      { path: ['startDate'], value: taipeiDate(0) },
      { path: ['endDate'], value: taipeiDate(3 * 365) },
      { path: ['rent'], value: 30000 },
      { path: ['deposit'], value: 60000 },
      { path: ['payDay'], value: 5 },
      { path: ['contractDate'], value: taipeiDate(0) },
      { path: ['terms', 'partyB', 'representative'], value: '王代表' },
      STATUS_ANNEX,
    ]), { shot: true, timeoutMs: 240_000 });
    // 包租的交付日是選填（DraftFields 的 review 區，spec.ts 第 599 到 610 行），先記錄，再指派：指派存檔把業者與租賃住宅管理人員帶入合約欄位
    // （practitioners/route.ts 第 126 到 133 行，practice-platform-fields.ts 的 refreshLeaseFamilyTerms），欄位內容改動，資料庫觸發器清空交付日
    // （db/migrations/0350_review_delivery_content_only.sql）。這個行為和必填的業務相同，提示文字也相同（DraftFields.tsx 的 ReviewDeliveryField）
    await b.step('草稿：記錄交付契約全文的日期（包租選填，先記，再指派）', 'screen', () => recordReviewDate(pp, REVIEW_DATE()), { shot: true });
    await b.step('草稿：指派執業人員，只選執業主體：頁首與「送簽前還差」', 'screen', () => pickEntityOnly(pp), { shot: true, shotId: 'practitioner-incomplete' });
    await b.step('草稿：指派沒選完，點「送簽前還差」的離開連結：提醒在連結旁', 'screen', async () => {
      const list = pp.getByRole('region', { name: '送簽前還差' });
      await list.locator('a[href*="/attachments/"]').first().click();
      await expect(list.getByRole('alert'), '離開提醒在「送簽前還差」的連結旁').toBeVisible({ timeout: 30_000 });
      await expect(pp, '提醒時留在續編頁').toHaveURL(/\/edit/);
    }, { shot: true, shotId: 'leave-notice-list' });
    await b.step('草稿：指派執業人員，選完並存好', 'screen', () => pickAll(pp), { shot: true, shotId: 'practitioner-saved', timeoutMs: 240_000 });
    await b.step('草稿：指派存完後，交付日被清空，畫面跟著更新（清空就是通過，沒清空就是失敗；選填，不重填）', 'screen', () => expectReviewCleared(pp), { shot: true, shotId: 'review-cleared-after-assign' });
    // 清空之後不得填回舊日期（#1312）：對方沒有看過改動後的條款。畫面寫原因與最早能填的日期，欄位維持空白，沒有替代分支
    await b.step('草稿：填回改動前的舊日期，被擋下並說明最早能填的日期', 'screen', () => expectOldReviewDateBlocked(pp, REVIEW_DATE()), { shot: true, shotId: 'review-old-date-blocked' });
    await b.step('草稿：記錄交付契約全文的日期（包租選填，改動日當天）', 'screen', () => recordReviewDate(pp, taipeiDate(0)), { shot: true });
    // 改租期迄日（欄位內容改動），資料庫觸發器清空交付日，畫面寫「內容已改動，請重新記錄交付日」；重填改動日當天可以記錄
    await b.step('草稿：改租期迄日後，交付日被清空，畫面跟著更新', 'screen', async () => {
      await fillFields(pp, [{ path: ['endDate'], value: taipeiDate(3 * 365 + 1) }]);
      await expectReviewCleared(pp);
    }, { shot: true, shotId: 'review-cleared-after-edit', timeoutMs: 300_000 });
    await b.step('草稿：記錄交付契約全文的日期（改動後重填）', 'screen', () => recordReviewDate(pp, taipeiDate(0)), { shot: true });
    await b.step('草稿：重新整理後指派還在', 'screen', async () => {
      await pp.reload();
      await expect(pp.getByRole('heading', { name: '簽署區與預覽' })).toBeVisible({ timeout: 60_000 });
      await expectAssigned(pp);
    }, { shot: true, shotId: 'practitioner-after-reload' });
    await b.step('草稿：放簽名框', 'screen', () => placeSignatureBoxes(pp), { shot: true, timeoutMs: 240_000 });
    await b.step('草稿：填契約欄位，附件一現況確認書', 'screen', async () => {
      await pp.getByRole('region', { name: '送簽前還差' }).locator('a[href$="/attachments/condition"]').first().click();
      await fillConditionAnnex(pp, FILLED_MASTER_ANNEXES.conditionAnnex!);
    }, { shot: true, timeoutMs: 240_000 });
    await b.step('草稿：填契約欄位，附件三修繕費用確認書（存完，停在附件頁）', 'screen', async () => {
      await pp.getByRole('region', { name: '同一份契約的文件' }).getByRole('link', { name: /附件三/ }).click();
      await fillRepairAnnex(pp, FILLED_MASTER_ANNEXES.repairAnnex!);
    }, { shot: true, timeoutMs: 240_000 });
    await b.step('草稿：附件三存完，回到文件頁，再進續編頁', 'screen', async () => {
      await backToDocument(pp);
      await openEditor(pp, contractId);
    }, { shot: true });
    await b.step('草稿：沒有缺項，儲存並回到文件頁（包租的交付日是選填，清空後不重填）', 'screen', async () => {
      await expectSendable(pp);
      await finishDraft(pp, contractId);
    }, { shot: true });
    await b.step('送簽：按「送簽」，確認視窗', 'screen', () => openSendConfirm(pp, contractId), { shot: true });
    await b.step('送簽：按「確認送簽」，送出後的畫面', 'screen', () => confirmSend(pp, caseId), { shot: true });
    await b.step('簽署：契約書模擬簽署完成', 'api', () => target.completeContract(pp, contractId), signOptions());
    await b.step('案件頁：契約書完成、轉租同意確認書還在簽署中', 'screen', async () => {
      await openCase(pp, caseId);
      await expect(pp.getByRole('listitem').filter({ hasText: '出租人同意轉租範圍、租賃期間及終止租約事由確認書' })).toContainText('簽署中');
    }, { shot: true });
    await b.step('簽署：附件二模擬簽署完成', 'api', async () => void (await target.completeDocument(pp, caseId, 'sublease_consent')), signOptions());
    await b.step('案件頁：生效中', 'screen', () => expectActiveOnScreen(pp, caseId), { shot: true });
  });
});

// ---------------------------------------------------------------------------
// 4. 轉租：附件二交給每一位承租人，整戶分租

test('轉租', async ({ browser }) => {
  test.setTimeout(600_000);
  await ensureSetup(browser);
  const pp = practice.page;
  await recorder.business('sublease', async (b: Walk) => {
    on(pp);
    let master: { practicePropertyId: string; caseId: string };
    await b.step('備包租：走到生效（含附件二）', 'api', async () => {
      master = await masterLeaseActiveViaApi(browser, '轉租物件', 4);
    }, { gap: '包租業務已另走畫面（轉租的前置條件，這裡用 API 備）' });
    // 待轉租（#1323）。前提：這間包租的物件沒有公開刊登（有刊登時業者看到招租中）。包租生效、還沒有轉租也還沒招租，承租的包租業者在資產列表看到「待轉租」，不是「出租中」
    await b.step('資產列表：包租生效、還沒轉租、物件沒有公開刊登，業者看到待轉租', 'screen', async () => {
      await visit(on(pp), '/properties');
      const row = pp.locator('[data-list-row]').filter({ hasText: addressOf(4) });
      await expect(row).toHaveCount(1, { timeout: 60_000 });
      await expect(row).toContainText('待轉租');
    }, { shot: true, shotId: 'sublease-awaiting-in-list' });
    let contractId = '';
    await b.step('業者在資產詳情選「新增轉租案件」：新增案件對話框', 'screen', async () => {
      await openDetailFlowMenu(pp, master.practicePropertyId);
      await openCreateDialog(pp, '轉租案件');
    }, { shot: true });
    await b.step('按「新增轉租案件」：進入合約草稿', 'screen', async () => {
      contractId = await submitCreate(pp, '轉租案件');
    }, { shot: true });
    const caseId = await caseOfContract(pp, contractId);
    const coLessee = { name: `共同承租人${sfx}`, email: `walk-co-lessee-${sfx}@example.com` };
    await b.step('案件成員：加入共同承租人', 'screen', async () => {
      await openCase(pp, caseId);
      const region = pp.getByRole('region', { name: '案件成員' });
      await region.getByRole('button', { name: '加入共同承租人' }).click();
      const dialog = pp.getByRole('dialog', { name: '加入共同承租人' });
      await dialog.getByLabel('姓名').fill(coLessee.name);
      await dialog.getByLabel('Email').fill(coLessee.email);
      await dialog.getByRole('button', { name: '加入', exact: true }).click();
      await expect(region.getByText(coLessee.name)).toBeVisible({ timeout: 30_000 });
    }, { shot: true });
    await b.step('草稿：進入續編頁', 'screen', () => openEditor(pp, contractId), { shot: true });
    await b.step('草稿：選線上簽署', 'screen', () => chooseOnline(pp, { reviewRequired: true }), { shot: true });
    await b.step('草稿：填契約欄位', 'screen', fieldsStep('sublease', pp, async () => [
      { path: ['tenantName'], value: TENANT_NAME },
      { path: ['tenantEmail'], value: `walk-sub-tenant-${sfx}@example.com` },
      { path: ['startDate'], value: taipeiDate(1) },
      { path: ['endDate'], value: taipeiDate(365) },
      { path: ['rent'], value: 20000 },
      { path: ['deposit'], value: 40000 },
      { path: ['payDay'], value: 5 },
      { path: ['terms', 'scope'], value: 'whole' },
      { path: ['terms', 'partyB', 'mailingAddress'], value: '台北市士林區某路 3 號' },
      { path: ['terms', 'partyA', 'representative'], value: '王代表' },
      STATUS_ANNEX,
    ]), { shot: true, timeoutMs: 240_000 });
    await b.step('草稿：指派執業人員，選完並存好', 'screen', () => pickAll(pp), { shot: true, timeoutMs: 240_000 });
    await b.step('草稿：放簽名框', 'screen', () => placeSignatureBoxes(pp), { shot: true, timeoutMs: 240_000 });
    await b.step('草稿：記錄交付契約全文的日期', 'screen', () => recordReviewDate(pp, REVIEW_DATE()), { shot: true });
    await b.step('草稿：沒有缺項，儲存並回到文件頁', 'screen', async () => {
      await expectSendable(pp);
      await finishDraft(pp, contractId);
    }, { shot: true });
    await b.step('送簽：按「送簽」，確認視窗', 'screen', () => openSendConfirm(pp, contractId), { shot: true });
    await b.step('送簽：按「確認送簽」，送出後的畫面', 'screen', () => confirmSend(pp, caseId), { shot: true });
    await b.step('案件頁：轉租同意確認書的交付，每位承租人一列', 'screen', async () => {
      await openCase(pp, caseId);
      const region = pp.getByRole('region', { name: '轉租同意確認書的交付' });
      await expect(region).toBeVisible({ timeout: 60_000 });
      // 每位承租人（次承租人與共同承租人）各自的那一列都要有狀態標示與能做的動作；預期值依對象而定（target.consentDelivery）
      const expected = target.consentDelivery;
      for (const name of [TENANT_NAME, coLessee.name]) {
        const row = region.getByRole('listitem').filter({ hasText: name });
        await expect(row, `「${name}」那一列`).toHaveCount(1);
        await expect(row.getByText(expected.status, { exact: true }), `「${name}」的狀態標示`).toBeVisible();
        await expect(row.getByRole('button', { name: new RegExp(`^${expected.action}`) }), `「${name}」的「${expected.action}」`).toBeVisible();
      }
    }, { shot: true, shotId: 'sublease-consent-delivery' });
    await b.step('簽署：模擬簽署完成', 'api', () => target.completeContract(pp, contractId), signOptions());
    await b.step('案件頁：生效中', 'screen', () => expectActiveOnScreen(pp, caseId), { shot: true });
    await b.step('資產詳情：新增分租單位（整戶分租）', 'screen', async () => {
      await visit(on(pp), `/properties/${master.practicePropertyId}`);
      await pp.getByRole('button', { name: '新增分租單位' }).click();
      const dialog = pp.getByRole('dialog', { name: '新增分租單位' });
      await dialog.getByLabel('房號').fill('301');
      await dialog.getByRole('button', { name: '新增', exact: true }).click();
      // 整戶仍在租期內時，伺服端回應後才多一層確認：等「對話框關閉」或「仍要新增出現」其中之一
      const again = dialog.getByRole('button', { name: '仍要新增' });
      await expect(async () => {
        if (await again.isVisible()) {
          await again.click();
          return;
        }
        expect(await pp.getByRole('dialog').count()).toBe(0);
      }).toPass({ timeout: 60_000 });
      await expect(pp.getByRole('dialog')).toHaveCount(0, { timeout: 30_000 });
      // 只看「租賃單位」這一區：新增的分租單位列在這裡
      await expect(pp.getByRole('region', { name: '租賃單位' }).getByRole('listitem').filter({ hasText: '301' })).toHaveCount(1, { timeout: 30_000 });
    }, { shot: true, shotId: 'sublet-asset-detail' });
    await b.step('資產列表：整戶分租之後仍看得到整戶上的案件', 'screen', async () => {
      await visit(on(pp), '/properties');
      // 用地址找到這件資產那一列，列內要看得到整戶上的案件（包租或轉租），不是只看有任一列
      const row = pp.locator('[data-list-row]').filter({ hasText: addressOf(4) });
      await expect(row).toHaveCount(1, { timeout: 60_000 });
      await expect(row).toContainText(/包租|轉租/);
    }, { shot: true, shotId: 'sublet-asset-list' });
  });
});

// ---------------------------------------------------------------------------
// 5. 委託租賃：業者直接建立案件

test('委託租賃', async ({ browser }) => {
  test.setTimeout(600_000);
  await ensureSetup(browser);
  const pp = practice.page;
  await recorder.business('letting_mandate', async (b: Walk) => {
    on(pp);
    let request: Awaited<ReturnType<typeof acceptedRequest>>;
    await b.step('備申請：屋主送出、業者接受', 'api', async () => {
      const property = await ownerProperty(browser, owner, `走查 委託租賃物件 ${sfx}`, addressOf(6));
      request = await acceptedRequest(owner, practice, { kind: 'letting_mandate', property, employmentId: brokerId });
    });
    let contractId = '';
    await b.step('業者在資產詳情選「新增委託租賃案件」：新增案件對話框', 'screen', async () => {
      await openDetailFlowMenu(pp, request.practicePropertyId);
      await openCreateDialog(pp, '委託租賃案件');
    }, { shot: true, shotId: 'letting-mandate-created-by-practice' });
    await b.step('按「新增委託租賃案件」：進入合約草稿', 'screen', async () => {
      contractId = await submitCreate(pp, '委託租賃案件');
    }, { shot: true });
    const caseId = await caseOfContract(pp, contractId);
    await b.step('草稿：進入續編頁', 'screen', () => openEditor(pp, contractId), { shot: true });
    await b.step('草稿：選線上簽署', 'screen', () => chooseOnline(pp, { reviewRequired: true }), { shot: true });
    await b.step('草稿：填契約欄位', 'screen', fieldsStep('letting_mandate', pp, async () => {
      const base = flattenFields(LETTING as unknown as Record<string, unknown>, {
        period: [['collectEvery'], ['leaseTerm']],
        items: [['equipment']],
        presence: [['parking']],
      }) as FieldEntry[];
      return base.map((e) => (e.path.join('.') === 'termStart' ? { ...e, value: taipeiDate(0) } : e.path.join('.') === 'termEnd' ? { ...e, value: taipeiDate(180) } : e));
    }), { shot: true, timeoutMs: 360_000 });
    await b.step('草稿：指派執業人員，選完並存好', 'screen', () => pickAll(pp), { shot: true, timeoutMs: 240_000 });
    await b.step('草稿：放簽名框', 'screen', () => placeSignatureBoxes(pp), { shot: true, timeoutMs: 240_000 });
    // 內容都填完才記錄交付日：記錄之後再改內容，交付日會被清空，重新記錄不得早於改動日（#1312）。清空與重填的驗證在包租
    await b.step('草稿：記錄交付契約全文的日期', 'screen', () => recordReviewDate(pp, REVIEW_DATE()), { shot: true });
    await b.step('草稿：沒有缺項，儲存並回到文件頁', 'screen', async () => {
      await expectSendable(pp);
      await finishDraft(pp, contractId);
    }, { shot: true });
    await b.step('送簽：按「送簽」，確認視窗', 'screen', () => openSendConfirm(pp, contractId), { shot: true });
    await b.step('送簽：按「確認送簽」，送出後的畫面', 'screen', () => confirmSend(pp, caseId), { shot: true });
    await b.step('簽署：模擬簽署完成', 'api', () => target.completeContract(pp, contractId), signOptions());
    await b.step('案件頁：生效中', 'screen', () => expectActiveOnScreen(pp, caseId), { shot: true });
  });
});

// ---------------------------------------------------------------------------
// 彙整：寫摘要與結果檔；任何業務失敗或缺必備截圖，這個測試失敗（CI 的結果就是失敗）

test('彙整：五種業務都通過，截圖都在', async () => {
  test.setTimeout(60_000);
  mkdirSync(OUT, { recursive: true });
  // 從檔案讀：業務測試失敗或逾時後 Playwright 會換行程，這個行程的記憶體裡沒有任何紀錄
  const snapshots = existsSync(RESULTS_DIR)
    ? readdirSync(RESULTS_DIR).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(readFileSync(path.join(RESULTS_DIR, f), 'utf8')))
    : [];
  const all = fromSnapshots(snapshots);
  const skippedFile = path.join(OUT, 'skipped-fields.jsonl');
  const skippedRows: Array<{ business: string; fields: string[] }> = existsSync(skippedFile)
    ? readFileSync(skippedFile, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line))
    : [];
  // 同一個業務在不同行程可能各記一次，合併成一列
  const skipped = [...new Set(skippedRows.map((r) => r.business))].map((business) => ({
    business,
    fields: [...new Set(skippedRows.filter((r) => r.business === business).flatMap((r) => r.fields))],
  }));
  const summary = renderWalkthroughSummary(all, { target: process.env.WALK_TARGET === 'demo' ? 'demo' : 'local', commit: process.env.WALK_COMMIT?.slice(0, 9) ?? process.env.GITHUB_SHA?.slice(0, 9) ?? '', skipped });
  writeFileSync(path.join(OUT, 'summary.md'), summary);
  writeFileSync(path.join(OUT, 'results.json'), JSON.stringify({ businesses: all.businesses(), steps: all.steps() }, null, 2));
  console.log(summary);
  const failed = all.businesses().filter((x: { ok: boolean }) => !x.ok).map((x: { label: string; stoppedAt: { n: number; label: string } }) => `${x.label}（第 ${x.stoppedAt.n} 步「${x.stoppedAt.label}」）`);
  expect(failed, '停在這些步驟').toEqual([]);
  expect(draftPrepOnApi(all.steps()).map((x: { business: string; label: string }) => `${x.business}：${x.label}`), '草稿四步用 API 做的步驟').toEqual([]);
  expect(all.businesses().length, '五種業務都有執行').toBe(5);
  expect(missingShots(all.steps()).map((m: { description: string }) => m.description), '缺少的截圖').toEqual([]);
});
