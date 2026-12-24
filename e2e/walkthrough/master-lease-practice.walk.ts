import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { INQUIRY_NOTICE_VERSION } from '../../src/lib/inquiries/notice';
import { FILLED_MASTER_ANNEXES } from '../../src/lib/master-lease-annex/filled.fixture';
import { createRecorder, fromSnapshots, missingShots, renderWalkthroughSummary, scrubWalkthroughText } from '../../scripts/ci/demo-walkthrough-core.mjs';
import { newUserContext, signIn } from '../baseline/session';
import { uniqueSuffix } from '../helpers/api';
import {
  acceptedRequest,
  addPractitioner,
  assignPractitioner,
  call,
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
  backToDocument, chooseOnline, expectSendable, fillConditionAnnex, fillFields, fillRepairAnnex, finishDraft, openEditor, pickAll, placeSignatureBoxes, recordReviewDate, type FieldEntry,
} from './draft-ui';
import { loadTarget, type WalkTarget } from './target';

// 包租給業者走查（#1456，上層 #1234，地圖 #845）。使用者 2026-12-24：「目標先把這三種做完，從自租開使」，這是第三種：屋主把房子包租給業者。
// 從屋主的房子核對完成開始，走到轉租與包租都結案，每一步留截圖。做法照屋主自租走查（self-rental.walk.ts）：
// - 九步都先走畫面，只用角色、文字與 label 找元素（草稿四步沿用 draft-ui.ts）。
// - 某一步走不通：這一步記成失敗、留失敗截圖，再用標明「用 API 接續」的步驟補完這一段，後面的段照走。接續的步驟不讓失敗的那一步變成通過。
// - 資料準備（組織、業別核對、執業人員、物件登錄與核對）走 API，步驟的方式欄標明 api。簽署走模擬（target.ts 的 local）。
// - 讓租約結束不改系統時間，也不繞過審閱期、租期與結算的規則：轉租與包租都用「提前終止」，終止日是今天（在租期內，規則照常檢查）。
//   轉租草稿的交付契約全文日期填 4 天前（審閱期滿 3 日才能線上送簽），只限這次執行自己建的假資料，摘要寫明。
// - 「用這筆詢問擬約」對包租業者一定失敗（#1454）：第 5 步記成一個預期失敗的觀察步驟，畫面原文寫進「畫面觀察」；轉租改從資產詳情的「發起流動」建立。
// - 包租業者看到的資產狀態（#1323 正在改）只截圖並記下畫面原文，不對文字下斷言。
// 不在 npm run e2e 裡（playwright.config.ts 的 walkthrough 專案），由 scripts/e2e/run-e2e.sh walkthrough 與 .github/workflows/walkthrough.yml 啟動。
// 只跑這一條：gh workflow run walkthrough.yml --ref <分支> -f only=包租給業者

test.use({
  storageState: { cookies: [], origins: [] },
  // 刊登要在地圖上標位置，前台找租屋頁也有地圖：執行機沒有顯示卡，地圖要用軟體繪圖才有 WebGL（同 self-rental.walk.ts）
  launchOptions: { args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] },
});
test.describe.configure({ mode: 'default' });

const OUT = path.join(process.env.WALK_OUT ?? 'walkthrough-out', 'master-lease-practice');
const SCREENS = path.join(process.env.WALK_OUT ?? 'walkthrough-out', 'screens');
const RESULTS_DIR = path.join(OUT, 'results');
const OBSERVED = path.join(OUT, 'observed.jsonl');
const MAIN_TEST = '包租給業者：從屋主同意申請到轉租與包租結案';
const sfx = uniqueSuffix();

const BUSINESS = { key: 'master_lease_practice', label: '包租給業者' };
const shot = (id: string, description: string) => ({ id, business: BUSINESS.key, description });
/** 必備截圖：九步各至少一張；第 3 步與第 9 步各有業者與屋主兩個身分。 */
const REQUIRED = [
  shot('ml-request-link', '1. 業者產生住宅包租申請連結'),
  shot('ml-owner-submitted', '1. 屋主選租賃單位、同意告知並送出'),
  shot('ml-request-accepted', '1. 業者接受並指派管理人員'),
  shot('ml-master-created', '2. 從申請建立包租案件（新增案件對話框）'),
  shot('ml-master-sent', '2. 包租契約書送簽後'),
  shot('ml-master-active', '2. 包租案件頁：生效中'),
  shot('ml-practice-asset-list', '3. 業者的資產列表'),
  shot('ml-practice-asset-detail', '3. 業者的資產詳情'),
  shot('ml-owner-asset-list', '3. 屋主的資產列表'),
  shot('ml-owner-asset-detail', '3. 屋主的資產詳情'),
  shot('ml-listing-published', '4. 業者的刊登已發布'),
  shot('ml-inquiry-done', '4. 房客在前台送出詢問'),
  shot('ml-inquiry-draft-1454', '5. 業者按「用這筆詢問擬約」的結果（#1454）'),
  shot('ml-sublease-created', '5. 從資產詳情建立轉租案件'),
  shot('ml-consent-delivered', '5. 轉租同意確認書交付給次承租人'),
  shot('ml-listing-unlisted-on-send', '5. 轉租送簽後，業者的刊登已自動下架'),
  shot('ml-sublease-active', '5. 轉租案件頁：生效中'),
  shot('ml-lessor-notice', '5. 轉租案件頁：通知出租人的狀態'),
  shot('ml-move-in-submitted', '6. 業者送出入住點交'),
  shot('ml-move-in-confirmed', '6. 次承租人確認入住點交'),
  shot('ml-sublease-move-out', '7. 轉租：退租點交確認'),
  shot('ml-sublease-certificate', '7. 轉租：點交證明完成'),
  shot('ml-sublease-closed', '7. 轉租：結算並結案'),
  shot('ml-master-move-out', '8. 包租：退租點交'),
  shot('ml-master-closed', '8. 包租：結算並結案'),
  shot('ml-practice-listing-ended', '9. 業者：刊登已下架'),
  shot('ml-practice-no-sublease', '9. 業者：資產詳情不能再建轉租'),
  shot('ml-owner-history', '9. 屋主：不動產的出租履歷'),
  shot('ml-owner-asset-list-after', '9. 屋主：結束後的資產列表'),
];

// 假資料：名稱與地址帶「測試」或保留網域，姓名不用真人
const PROPERTY_NAME = `測試 包租物件 ${sfx}`;
const ADDRESS = `台北市大安區和平東路二段 ${200 + Math.floor(Math.random() * 700)} 號 6 樓`;
const LISTING_TITLE = `測試 大安區包租轉租套房 ${sfx}`;
const TENANT = { name: `測試次承租人${sfx}`, phone: '0912-345-678', email: `walk-ml-tenant-${sfx}@example.com` };
/** 轉租草稿的交付契約全文日期：線上送簽要滿三個曆日，所以填 4 天前（只限這次執行自己建的假資料）。 */
const REVIEW_DATE = () => taipeiDate(-4);
const SHOT_HEIGHT = 2600;
const NORMAL_VIEWPORT = { width: 1440, height: 900 };
const SECRETS: string[] = [TENANT.email];

let target: WalkTarget;
let owner: Actor;
let practice: PracticeActor;
let tenant: { context: BrowserContext; page: Page } | undefined;
/** 截圖用的頁面：每個步驟開頭指定。 */
let screen: Page;

async function waitContentReady(page: Page): Promise<void> {
  await page.locator('h1').first().waitFor({ timeout: 30_000 }).catch(() => undefined);
  await page.locator('.animate-pulse, [data-slot="skeleton"], [aria-busy="true"]').first().waitFor({ state: 'hidden', timeout: 20_000 }).catch(() => {
    throw new Error('載入中的骨架 20 秒內沒有消失，不拍截圖');
  });
}

const recorder = createRecorder({
  businesses: [BUSINESS],
  secrets: SECRETS,
  // 步驟逾時時，逾時的操作還在原來的頁面上跑：三個身分的頁面都換新頁（同 self-rental.walk.ts）
  onTimeout: async () => {
    for (const actor of [owner, practice, tenant]) {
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
    const full = path.join(SCREENS, file);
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

/** 畫面上看到的文字，寫進摘要的「畫面觀察」。先遮掉 email、連結與驗證碼。 */
function observe(step: string, text: string): void {
  mkdirSync(OUT, { recursive: true });
  appendFileSync(OBSERVED, `${JSON.stringify({ step, text: scrubWalkthroughText(text.replace(/\s+/g, ' ').trim()).slice(0, 400) })}\n`);
}

/** 畫面上沒有的欄位（略過），寫進畫面觀察。 */
function noteSkipped(step: string, left: string[]): void {
  if (left.length > 0) observe(step, `畫面上沒有的欄位（略過）：${left.join('、')}`);
}

/** 地圖圖資改成空的，結果不受外部服務影響（同 self-rental.walk.ts）。 */
async function stubMapTiles(context: BrowserContext): Promise<void> {
  await context.route('https://tiles.openfreemap.org/**', (route) =>
    route.request().url().endsWith('/planet')
      ? route.fulfill({ json: { tilejson: '3.0.0', tiles: ['https://tiles.openfreemap.org/empty/{z}/{x}/{y}.pbf'], minzoom: 0, maxzoom: 14, attribution: '' } })
      : route.fulfill({ body: '' }),
  );
}

const on = (page: Page) => {
  screen = page;
  return page;
};
const pp = () => practice.page;
const op = () => owner.page;
const tp = () => (tenant as { page: Page }).page;
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

type StepOptions = { shotId?: string; timeoutMs?: number; shot?: boolean };
interface Walk {
  skip(label: string, reason: string): void;
  step(label: string, mode: 'screen' | 'api', run: () => Promise<void>, options?: { shot?: boolean; shotId?: string; gap?: string; timeoutMs?: number; keepGoing?: boolean }): Promise<boolean>;
}

/** 一段畫面步驟：依序走，任一步失敗就記成失敗，接著用 API 補完這一段（標明「用 API 接續」），後面的段照走（同 self-rental.walk.ts）。 */
async function screenGroup(b: Walk, steps: Array<[label: string, run: () => Promise<void>, options?: StepOptions]>, fallback: { label: string; run: () => Promise<void> }): Promise<boolean> {
  for (const [label, run, options] of steps) {
    if (!(await b.step(label, 'screen', run, { shot: true, keepGoing: true, ...options }))) {
      await b.step(`用 API 接續：${fallback.label}`, 'api', fallback.run, { gap: `「${label}」在畫面上走不通，用 API 接續（這一步仍記成失敗）` });
      return false;
    }
  }
  return true;
}

async function caseState(page: Page, caseId: string): Promise<string> {
  return (await must<{ data: { case: { state: string } } }>(page, '讀案件', 'GET', `/api/cases/${caseId}`)).data.case.state;
}

async function caseOfContract(page: Page, contractId: string): Promise<string> {
  const list = await must<{ data: Array<{ id: string }> }>(page, '案件列表', 'GET', '/api/cases');
  for (const row of list.data) {
    const detail = await must<{ data: { contracts?: Array<{ id: string }> } }>(page, '讀案件', 'GET', `/api/cases/${row.id}`);
    if ((detail.data.contracts ?? []).some((c) => c.id === contractId)) return row.id;
  }
  throw new Error(`找不到合約 ${contractId} 所屬的案件`);
}

async function openCase(page: Page, caseId: string): Promise<void> {
  await visit(on(page), `/cases/${caseId}`);
  await expect(page.getByText('文件項目').first()).toBeVisible({ timeout: 60_000 });
}

/** 案件頁切到頁籤（點頁籤名稱）。頁籤沒有出現就失敗，寫出現有的頁籤（同 scripts/ci/demo-acceptance-lifecycle.mjs 的 openTab）。 */
async function openTab(page: Page, caseId: string, name: string): Promise<void> {
  // 退租中的案件頁預設停在「點交與修繕」，看不到「文件項目」（CI run 51612836562），所以只等頁首
  await visit(on(page), `/cases/${caseId}`);
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible({ timeout: 60_000 });
  const tab = page.getByRole('tab', { name, exact: true });
  if (!(await tab.waitFor({ timeout: 20_000 }).then(() => true, () => false))) {
    throw new Error(`案件頁沒有「${name}」頁籤（現有：${(await page.getByRole('tab').allInnerTexts()).join('、') || '沒有頁籤列'}）`);
  }
  await tab.click();
}

/** 案件頁寫「生效中」，而且是頁首自己的狀態標示（在「文件項目」之前，同 five-businesses.walk.ts）。 */
async function expectActiveOnScreen(page: Page, caseId: string): Promise<void> {
  await expect.poll(() => caseState(page, caseId), { timeout: 60_000 }).toBe('active');
  await openCase(page, caseId);
  const badge = page.getByText('生效中', { exact: true }).first();
  await expect(badge).toBeVisible();
  const [badgeBox, itemsBox] = [await badge.boundingBox(), await page.getByText('文件項目').first().boundingBox()];
  expect(badgeBox && itemsBox && badgeBox.y < itemsBox.y, '案件自己的狀態標示在「文件項目」之前').toBe(true);
}

async function openDetailFlowMenu(page: Page, assetId: string): Promise<void> {
  await visit(on(page), `/properties/${assetId}`);
  await page.getByRole('button', { name: '發起流動', exact: true }).click();
  await expect(page.getByRole('menuitem').first()).toBeVisible();
}

/** 「新增案件」對話框按建立，導到新草稿的文件頁，回傳合約編號（同 five-businesses.walk.ts 的 submitCreate）。 */
async function submitCreate(page: Page, kindLabel: string): Promise<string> {
  const dialog = page.getByRole('dialog', { name: '新增案件' });
  const button = dialog.getByRole('button', { name: `新增${kindLabel}`, exact: true });
  await expect(button, `「新增${kindLabel}」按鈕沒有啟用`).toBeEnabled({ timeout: 60_000 });
  await button.click();
  await page.waitForURL(/\/contracts\/[^/?#]+/, { timeout: 60_000 });
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 60_000 });
  return new URL(page.url()).pathname.split('/')[2];
}

async function openSendConfirm(page: Page, contractId: string): Promise<void> {
  await visit(on(page), `/contracts/${contractId}`);
  await page.getByRole('button', { name: '送簽', exact: true }).click();
  await expect(page.getByRole('alertdialog').getByRole('button', { name: '確認送簽' })).toBeVisible();
}

async function confirmSend(page: Page, caseId: string): Promise<void> {
  await page.getByRole('alertdialog').getByRole('button', { name: '確認送簽' }).click();
  await expect.poll(() => caseState(page, caseId), { timeout: 60_000 }).toBe('signing');
  await expect(page.getByRole('alertdialog')).toHaveCount(0, { timeout: 30_000 });
}

// ---------------------------------------------------------------------------
// 點交、退租、點交證明、結算：畫面文字照 src/lib/labels/inspection-labels.ts、src/lib/case-detail/handover.ts、
// src/lib/labels/inspection-external-completion-labels.ts、src/components/case-detail/settlement/CaseSettlement.tsx

const region = (page: Page, name: string) => page.getByRole('region', { name, exact: true });

/** 在「入住點交」或「退租點交」區建立點交、填日期與度數、每一列設備填狀態、送出並確認。 */
async function createAndSubmitInspection(page: Page, regionName: '入住點交' | '退租點交', meter: string): Promise<void> {
  const area = region(page, regionName);
  await area.getByRole('button', { name: `建立${regionName}`, exact: true }).click();
  await area.getByLabel('點交日期').waitFor({ timeout: 30_000 });
  await area.getByLabel('點交日期').fill(taipeiDate(0));
  await area.getByLabel('電表度數', { exact: true }).fill(meter);
  await area.getByLabel('瓦斯表度數', { exact: true }).fill(meter);
  for (const input of await area.getByPlaceholder('例如：正常、損壞').all()) await input.fill('正常');
  await area.getByRole('button', { name: '送出', exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: '確認送出', exact: true }).click();
  await expect(page.getByRole('alertdialog')).toHaveCount(0, { timeout: 30_000 });
  await expect(area.getByText('尚未確認').first(), '送出後每位承租人一列「尚未確認」').toBeVisible({ timeout: 30_000 });
}

/** 次承租人用自己的 email 登入承租人端，在「點交」分頁確認這份點交紀錄（src/lib/labels/tenant-inspection-labels.ts）。 */
async function tenantConfirms(caseId: string, kindLabel: '入住點交' | '退租點交'): Promise<void> {
  const page = on(tp());
  await visit(page, `/tenant/cases/${caseId}`);
  await page.getByRole('tab', { name: /^點交/ }).first().click();
  await page.getByRole('button', { name: `確認${kindLabel}紀錄`, exact: true }).click();
  await page.getByRole('dialog').or(page.getByRole('alertdialog')).getByRole('button', { name: /^確\s?認$/ }).click();
  await expect(page.getByText(/已確認/).first()).toBeVisible({ timeout: 30_000 });
}

interface InspectionApiView {
  record: { id: string; kind: string; state: string; rows: Array<{ rowNo: number }> };
}

async function inspectionOf(page: Page, caseId: string, kind: 'move_in' | 'move_out'): Promise<InspectionApiView | undefined> {
  const list = await must<{ data: InspectionApiView[] }>(page, '讀點交紀錄', 'GET', `/api/cases/${caseId}/inspections`);
  return list.data.find((v) => v.record.kind === kind && v.record.state !== 'withdrawn');
}

/** 用 API 接續：點交建立、填寫、送出，並由業者記錄承租人的現場確認。已完成的部分略過。 */
async function inspectionViaApi(page: Page, caseId: string, kind: 'move_in' | 'move_out', meter: number): Promise<void> {
  let view = await inspectionOf(page, caseId, kind);
  if (!view) view = (await must<{ data: InspectionApiView }>(page, '建立點交', 'POST', `/api/cases/${caseId}/inspections`, { data: { kind } })).data;
  const id = view.record.id;
  if (view.record.state === 'draft') {
    // 改草稿是 PATCH（helpers/business.ts 的 call 沒有 PATCH），直接用 page.request
    const patched = await page.request.patch(`/api/cases/${caseId}/inspections/${id}`, {
      data: { inspectedOn: taipeiDate(0), meters: { electricity: meter, gas: meter }, rows: view.record.rows.map((r) => ({ rowNo: r.rowNo, condition: '正常' })) },
      timeout: 120_000,
    });
    if (!patched.ok()) throw new Error(`填點交：${patched.status()} ${(await patched.text()).slice(0, 300)}`);
    await must(page, '送出點交', 'POST', `/api/cases/${caseId}/inspections/${id}/submit`);
  }
  const now = await inspectionOf(page, caseId, kind);
  if (now?.record.state === 'pending_lessee_confirmation') await must(page, '記錄現場確認', 'POST', `/api/cases/${caseId}/inspections/${id}/on-site-confirm`, { data: {} });
}

/** 發起退租：提前終止，終止日是今天（必須在租期內，伺服器照常檢查）。包租另選「不是屋主提前終止」。 */
async function startMoveOutOnScreen(page: Page, caseId: string, reason: string, isMasterLease: boolean): Promise<void> {
  await openTab(page, caseId, '點交與修繕');
  await region(page, '發起退租').getByRole('button', { name: '發起退租', exact: true }).click();
  const dialog = page.getByRole('dialog').filter({ has: page.getByRole('button', { name: '發起退租', exact: true }) });
  await dialog.getByLabel(/^結束原因/).selectOption({ label: '提前終止' });
  await dialog.getByLabel(/^終止日/).fill(taipeiDate(0));
  await dialog.getByLabel(/^提前終止的原因/).fill(reason);
  if (isMasterLease) await dialog.getByLabel(/^是不是屋主提前終止/).selectOption({ label: '否' });
  await dialog.getByRole('button', { name: '發起退租', exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: '確認發起', exact: true }).click();
  await expect.poll(() => caseState(page, caseId), { timeout: 60_000 }).toBe('move_out');
  // 發起後頁面在重新讀取，截圖等不到載入完成（CI run 51615218915）：重開頁籤再拍
  await openTab(page, caseId, '點交與修繕');
  await expect(region(page, '退租點交')).toBeVisible({ timeout: 30_000 });
}

async function startMoveOutViaApi(page: Page, caseId: string, reason: string, isMasterLease: boolean): Promise<void> {
  if ((await caseState(page, caseId)) !== 'active') return;
  await must(page, '發起退租', 'POST', `/api/cases/${caseId}/move-out`, {
    data: { endReason: 'early_termination', terminationDate: taipeiDate(0), reason, ...(isMasterLease ? { terminatedByLessor: false } : {}) },
  });
}

/**
 * 退租點交確認之後：案件已進結算中就照實記下；還在退租中時，在「點交證明」區按「記錄證明在系統外完成」，填備註並記錄。
 * 線上產出證明要執業人員簽章，local 沒有畫面上的模擬簽署，所以走系統外完成（MIL-254 的出口），寫進畫面觀察。
 */
async function certificateOnScreen(page: Page, caseId: string, step: string): Promise<void> {
  await openTab(page, caseId, '點交與修繕');
  if ((await caseState(page, caseId)) === 'settling') {
    observe(step, '退租點交確認後，案件直接進入結算中，沒有要求點交證明');
    return;
  }
  // 入住點交與退租點交各有一區「點交證明」，退租的在後面
  const area = region(page, '點交證明').last();
  await area.getByRole('button', { name: '記錄證明在系統外完成', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '記錄證明在系統外完成' });
  await dialog.getByLabel('備註', { exact: true }).fill('測試資料：點交證明已在系統外由雙方簽章');
  await dialog.getByRole('button', { name: '記錄', exact: true }).click();
  await expect.poll(() => caseState(page, caseId), { timeout: 60_000 }).toBe('settling');
  // 記錄後頁面重新讀取，區塊會換掉：重開頁籤再讀畫面上的結果
  await openTab(page, caseId, '點交與修繕');
  const done = page.getByText('證明在系統外完成').first();
  await expect(done).toBeVisible({ timeout: 30_000 });
  observe(step, `記錄後的畫面：${(await page.getByText(/點交證明在系統外完成/).first().innerText()).slice(0, 200)}`);
}

async function certificateViaApi(page: Page, caseId: string): Promise<void> {
  if ((await caseState(page, caseId)) !== 'move_out') return;
  const view = await inspectionOf(page, caseId, 'move_out');
  if (!view) throw new Error('沒有退租點交，不能記錄點交證明');
  await must(page, '記錄點交證明在系統外完成', 'POST', `/api/cases/${caseId}/inspections/${view.record.id}/external-completion`, {
    data: { completedOn: taipeiDate(0), note: '測試資料：點交證明已在系統外由雙方簽章' },
  });
}

/** 結算頁籤：填備註，押金餘額不是 0 時填未結原因，按「記錄並結案」並確認。 */
async function settleOnScreen(page: Page, caseId: string, step: string): Promise<void> {
  await openTab(page, caseId, '結算');
  await page.getByRole('textbox', { name: '備註', exact: true }).fill('測試資料：系統外結算，押金已結清');
  const reason = page.getByLabel('未結原因');
  if ((await reason.count()) > 0) {
    await reason.fill('測試資料：示範用假資料，押金不實際收付');
    observe(step, '押金餘額不是 0，畫面要求填未結原因');
  }
  await page.getByRole('button', { name: '記錄並結案', exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: '記錄並結案', exact: true }).click();
  await expect(page.getByText('已記錄系統外結算，案件已結案。').first()).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => caseState(page, caseId), { timeout: 60_000 }).toBe('closed');
}

async function settleViaApi(page: Page, caseId: string): Promise<void> {
  if ((await caseState(page, caseId)) !== 'settling') return;
  await must(page, '記錄並結案', 'POST', `/api/cases/${caseId}/settlement`, {
    data: { settledOn: taipeiDate(0), note: '測試資料：系統外結算，押金已結清', unsettledReason: '測試資料：示範用假資料，押金不實際收付' },
  });
}

/** 業者在資產列表找到這件資產那一列（列顯示地址）。 */
async function assetRow(page: Page) {
  await visit(on(page), '/properties');
  const row = page.locator('[data-list-row]').filter({ hasText: ADDRESS }).first();
  await expect(row, `資產列表有地址「${ADDRESS}」那一列`).toBeVisible({ timeout: 60_000 });
  return row;
}

test.afterAll(async () => {
  for (const actor of [owner, practice, tenant]) await actor?.context.close().catch(() => undefined);
});

// 1800 秒：九步走畫面（兩份合約、刊登、詢問、四次點交、兩次結算），加上這個行程的帳號準備。workflows-walkthrough.test.mjs 檢查所有 .walk.ts 的逾時加總
test(MAIN_TEST, async ({ browser }) => {
  test.setTimeout(1_800_000);
  target = await loadTarget();

  await recorder.business(BUSINESS.key, async (b: Walk) => {
    // ---- 資料準備（API）：屋主組織與核對過的物件、業者組織（委託管理與包租業別）與租賃住宅管理人員 ----
    let ownerPropertyId = '';
    let managerId = '';
    await b.step('備資料：屋主組織、物件登錄並通過平台核對', 'api', async () => {
      owner = await startOwner(browser, '包租給業者', `walk.ml.owner.${sfx.toLowerCase()}`);
      SECRETS.push(owner.email);
      ownerPropertyId = (await ownerProperty(browser, owner, PROPERTY_NAME, ADDRESS)).id;
    });
    await b.step('備資料：業者組織、業別核對、租賃住宅管理人員', 'api', async () => {
      practice = await startPractice(browser, { tag: '包租給業者', kinds: ['management', 'master_lease'], emailLocal: `walk.ml.practice.${sfx.toLowerCase()}` });
      SECRETS.push(practice.email);
      await addPractitioner(browser, practice, 'rental_housing_manager');
      managerId = await managerEmploymentId(practice);
      // 申請連結只複製到剪貼簿，畫面不顯示網址（#980）：讓業者的頁面能讀剪貼簿
      await practice.context.grantPermissions(['clipboard-read', 'clipboard-write']);
      await stubMapTiles(practice.context);
    });

    // ---- 1. 住宅包租申請：業者產生連結，屋主選租賃單位、同意並送出，業者接受並指派管理人員 ----
    let requestId = '';
    let linkPath = '';
    await screenGroup(b, [
      ['1. 業者在「/requests/new」選「住宅包租申請」，按「產生申請連結」', async () => {
        await visit(on(pp()), '/requests/new');
        await pp().getByRole('radio', { name: '住宅包租申請' }).check();
        await pp().getByRole('button', { name: '產生申請連結' }).click();
        await expect(pp().getByText('已產生住宅包租申請連結')).toBeVisible({ timeout: 60_000 });
      }, { shotId: 'ml-request-link' }],
      ['1. 業者按「取得屋主的申請連結」，再按「查看這份申請」', async () => {
        await pp().getByRole('button', { name: '取得屋主的申請連結' }).click();
        await expect(pp().getByText('已複製屋主的申請連結').first()).toBeVisible({ timeout: 30_000 });
        const copied = await pp().evaluate(() => navigator.clipboard.readText());
        linkPath = new URL(copied, 'http://localhost').pathname;
        expect(linkPath, '剪貼簿是申請連結').toMatch(/^\/request\/[^/]+$/);
        await pp().getByRole('link', { name: '查看這份申請' }).or(pp().getByRole('button', { name: '查看這份申請' })).first().click();
        // 現在在 /requests/new，要等換到申請詳情（/requests/<編號>）
        await pp().waitForURL(/\/requests\/(?!new$)[^/?#]+$/, { timeout: 60_000 });
        requestId = new URL(pp().url()).pathname.split('/')[2];
      }],
      ['1. 屋主開申請連結，選租賃單位、同意送出者資料告知', async () => {
        await visit(on(op()), linkPath);
        await expect(op().getByText('選擇要交出的租賃單位')).toBeVisible({ timeout: 60_000 });
        await op().getByRole('checkbox', { name: new RegExp(escape(PROPERTY_NAME)) }).check();
        // antd 在兩個字的按鈕中間補空白（「同 意」），所以用 /^同\s?意$/，不會比到「不同意」
        await op().getByRole('button', { name: /^同\s?意$/ }).click();
        await expect(op().getByText('你已同意這份告知。')).toBeVisible({ timeout: 30_000 });
      }],
      ['1. 屋主按「送出申請」：待業者接受', async () => {
        await op().getByRole('button', { name: '送出申請' }).click();
        await expect(op().getByText('待業者接受').first()).toBeVisible({ timeout: 60_000 });
      }, { shotId: 'ml-owner-submitted' }],
      ['1. 業者開申請詳情，按「接受」，指派管理人員，按「接受申請」：已接受', async () => {
        await visit(on(pp()), `/requests/${requestId}`);
        await pp().getByRole('button', { name: /^接\s?受$/ }).click();
        const dialog = pp().getByRole('dialog', { name: '接受申請並指派管理人員' });
        await dialog.getByRole('radiogroup', { name: '管理人員' }).getByRole('radio').first().check();
        await dialog.getByRole('button', { name: '接受申請' }).click();
        await expect(pp().getByText('下一步是擬定契約').first()).toBeVisible({ timeout: 60_000 });
      }, { shotId: 'ml-request-accepted' }],
    ], {
      label: '包租申請送出並接受',
      run: async () => {
        if (!requestId) {
          const property = { id: ownerPropertyId, name: PROPERTY_NAME, address: ADDRESS, buildingNo: '' };
          requestId = (await acceptedRequest(owner, practice, { kind: 'master_lease', property, employmentId: managerId })).requestId;
          return;
        }
        // 畫面走到一半：照順序補完，已做過的那一步回錯誤時略過
        const code = linkPath.split('/').pop();
        if (code) await call(op(), 'POST', `/api/mandate-requests/link/${code}/claim`, { data: {} });
        const notice = await call<{ data: { version: number } }>(op(), 'GET', `/api/mandate-requests/${requestId}/principal-notice`);
        if (notice.ok) await call(op(), 'POST', `/api/mandate-requests/${requestId}/principal-notice`, { data: { decision: 'agree', version: notice.body.data.version } });
        const groups = await must<{ data: Array<{ units: Array<{ name: string; rental_unit_id: string }> }> }>(op(), '屋主的物件列表', 'GET', '/api/properties?group=object');
        const unit = groups.data.flatMap((g) => g.units).find((u) => u.name === PROPERTY_NAME);
        if (unit) await call(op(), 'POST', `/api/mandate-requests/${requestId}/submit`, { data: { unit_ids: [unit.rental_unit_id] } });
        await call(pp(), 'POST', `/api/mandate-requests/${requestId}/accept`, { data: { manager_employment_id: managerId } });
        const mine = await must<{ data: Array<{ source: { request_id: string } | null }> }>(pp(), '業者的物件列表', 'GET', '/api/properties');
        if (!mine.data.some((p) => p.source?.request_id === requestId)) throw new Error(`接續之後，業者的物件列表仍沒有來源是申請 ${requestId} 的物件`);
      },
    });
    // 讀回業者這邊的物件（來源是這份申請），不是被驗收的步驟
    const practiceList = await must<{ data: Array<{ id: string; source: { request_id: string } | null }> }>(pp(), '業者的物件列表', 'GET', '/api/properties');
    const practicePropertyId = practiceList.data.find((p) => p.source?.request_id === requestId)?.id ?? '';
    if (!practicePropertyId) throw new Error(`業者的物件列表沒有來源是申請 ${requestId} 的物件`);

    // ---- 2. 包租契約：從申請建立案件、填契約書、送簽；簽署走模擬（契約書與附件二）；案件生效中 ----
    let masterContractId = '';
    let masterCaseId = '';
    const masterFields: FieldEntry[] = [
      { path: ['startDate'], value: taipeiDate(0) },
      { path: ['endDate'], value: taipeiDate(3 * 365) },
      { path: ['rent'], value: 30000 },
      { path: ['deposit'], value: 60000 },
      { path: ['payDay'], value: 5 },
      { path: ['contractDate'], value: taipeiDate(0) },
      { path: ['statusAnnex'], value: 'all-normal', kind: 'status-annex' },
    ];
    await screenGroup(b, [
      ['2. 申請詳情的「受託的租賃單位」按「擬定包租合約」：新增案件對話框', async () => {
        await visit(on(pp()), `/requests/${requestId}`);
        await pp().getByRole('link', { name: /擬定包租合約/ }).first().click();
        await expect(pp().getByRole('dialog', { name: '新增案件' })).toBeVisible({ timeout: 60_000 });
      }, { shotId: 'ml-master-created' }],
      // 這一步不拍：新草稿的文件頁在 CI 等不到載入完成（run 51615218915），下一步的續編頁照拍
      ['2. 按「新增包租案件」：進入合約草稿', async () => {
        masterContractId = await submitCreate(pp(), '包租案件');
        masterCaseId = await caseOfContract(pp(), masterContractId);
      }, { shot: false }],
      ['2. 草稿：進入續編頁', () => openEditor(on(pp()), masterContractId)],
      ['2. 草稿：選線上簽署', () => chooseOnline(pp(), { reviewRequired: false })],
      ['2. 草稿：填契約欄位', async () => noteSkipped('2. 包租草稿', await fillFields(pp(), masterFields)), { timeoutMs: 240_000 }],
      ['2. 草稿：指派執業人員，選完並存好', () => pickAll(pp()), { timeoutMs: 240_000 }],
      ['2. 草稿：放簽名框', () => placeSignatureBoxes(pp()), { timeoutMs: 240_000 }],
      ['2. 草稿：填契約欄位，附件一現況確認書', async () => {
        await pp().getByRole('region', { name: '送簽前還差' }).locator('a[href$="/attachments/condition"]').first().click();
        await fillConditionAnnex(pp(), FILLED_MASTER_ANNEXES.conditionAnnex!);
      }, { timeoutMs: 240_000 }],
      ['2. 草稿：填契約欄位，附件三修繕費用確認書', async () => {
        await pp().getByRole('region', { name: '同一份契約的文件' }).getByRole('link', { name: /附件三/ }).click();
        await fillRepairAnnex(pp(), FILLED_MASTER_ANNEXES.repairAnnex!);
        await backToDocument(pp());
        await openEditor(pp(), masterContractId);
      }, { timeoutMs: 240_000 }],
      ['2. 草稿：沒有缺項，儲存並回到文件頁', async () => {
        await expectSendable(pp());
        await finishDraft(pp(), masterContractId);
      }],
      ['2. 送簽：按「送簽」，確認視窗', () => openSendConfirm(pp(), masterContractId)],
      ['2. 送簽：按「確認送簽」，送出後的畫面', () => confirmSend(pp(), masterCaseId), { shotId: 'ml-master-sent' }],
    ], {
      label: '建立包租草稿、補齊並送簽',
      run: async () => {
        if (!masterContractId) {
          const created = await createDraft(pp(), { case_kind: 'master_lease', property_id: practicePropertyId, request_id: requestId });
          masterContractId = created.contractId;
          masterCaseId = created.caseId;
        }
        if ((await caseState(pp(), masterCaseId)) !== 'draft') return;
        const seat = await practitionerSeat(pp(), masterContractId);
        await assignPractitioner(pp(), masterContractId, seat);
        const box = { page: 0, x: 0.1, y: 0.1, ...signBox };
        await must(pp(), '補包租契約欄位', 'PUT', `/api/contracts/${masterContractId}`, {
          data: {
            fields: { startDate: taipeiDate(0), endDate: taipeiDate(3 * 365), rent: 30000, deposit: 60000, payDay: 5, ...FILLED_MASTER_ANNEXES, contractDate: taipeiDate(0) },
            signing_method: 'online',
            signature_fields: [{ id: 'a', signer: 'party_a', ...box }, { id: 'b', signer: 'party_b', ...box, y: 0.3 }, { id: 'p', signer: 'practitioner', slot: seat.ruleId, ...box, y: 0.5 }],
          },
        });
        await must(pp(), '合約送簽', 'POST', `/api/contracts/${masterContractId}/send`);
      },
    });
    await b.step('2. 簽署：屋主與業者簽包租契約書（模擬簽署）', 'api', () => target.completeContract(pp(), masterContractId), { gap: target.signingGap });
    await b.step('2. 案件頁：契約書完成，附件二（出租人同意轉租確認書）還在簽署中', 'screen', async () => {
      await openCase(pp(), masterCaseId);
      await expect(pp().getByRole('listitem').filter({ hasText: '出租人同意轉租範圍、租賃期間及終止租約事由確認書' })).toContainText('簽署中');
    }, { shot: true, keepGoing: true });
    await b.step('2. 簽署：屋主簽附件二（模擬簽署）', 'api', async () => void (await target.completeDocument(pp(), masterCaseId, 'sublease_consent')), { gap: target.signingGap });
    await b.step('2. 包租案件頁：生效中', 'screen', () => expectActiveOnScreen(pp(), masterCaseId), { shot: true, shotId: 'ml-master-active', keepGoing: true });

    // ---- 3. 資產狀態：業者與屋主各看資產列表與資產詳情（#1323 正在改業者看到的字：只截圖並記下原文，不對文字下斷言） ----
    await b.step('3. 業者的資產列表：這間房子那一列', 'screen', async () => {
      const row = await assetRow(pp());
      observe('3. 業者的資產列表', `那一列的文字：${await row.innerText()}`);
    }, { shot: true, shotId: 'ml-practice-asset-list', keepGoing: true });
    await b.step('3. 業者的資產詳情', 'screen', async () => {
      await visit(on(pp()), `/properties/${practicePropertyId}`);
      const units = pp().getByRole('region', { name: '租賃單位' });
      await expect(units).toBeVisible({ timeout: 60_000 });
      observe('3. 業者的資產詳情', `租賃單位區：${await units.innerText()}`);
    }, { shot: true, shotId: 'ml-practice-asset-detail', keepGoing: true });
    await b.step('3. 屋主的資產列表：這間房子那一列', 'screen', async () => {
      const row = await assetRow(op());
      observe('3. 屋主的資產列表', `那一列的文字：${await row.innerText()}`);
    }, { shot: true, shotId: 'ml-owner-asset-list', keepGoing: true });
    await b.step('3. 屋主的資產詳情', 'screen', async () => {
      await visit(on(op()), `/properties/${ownerPropertyId}`);
      const units = op().getByRole('region', { name: '租賃單位' });
      await expect(units).toBeVisible({ timeout: 60_000 });
      observe('3. 屋主的資產詳情', `租賃單位區：${await units.innerText()}`);
    }, { shot: true, shotId: 'ml-owner-asset-detail', keepGoing: true });

    // ---- 4. 業者建立並發布刊登；房客在租屋前台送出詢問（沒有登入） ----
    const listingRegion = () => pp().getByRole('region', { name: '刊登', exact: true });
    await screenGroup(b, [
      ['4. 業者的資產詳情：刊登區按「建立刊登」，填標題、租金、押金，標位置', async () => {
        await visit(on(pp()), `/properties/${practicePropertyId}`);
        await listingRegion().getByRole('button', { name: '建立刊登' }).click();
        const dialog = pp().getByRole('dialog', { name: '建立刊登' });
        await dialog.getByLabel('標題', { exact: true }).fill(LISTING_TITLE);
        await dialog.getByLabel('租金', { exact: true }).fill('20000');
        await dialog.getByLabel('押金', { exact: true }).fill('40000');
        const suggestion = dialog.getByRole('button', { name: '使用這個位置' });
        if (await suggestion.isVisible().catch(() => false)) await suggestion.click();
        else await dialog.getByRole('button', { name: '標在地圖中心' }).click({ timeout: 60_000 });
        await expect(dialog.getByText('已標位置。再點一次地圖能改位置。')).toBeVisible({ timeout: 30_000 });
      }],
      ['4. 按「儲存」：刊登是草稿', async () => {
        await pp().getByRole('dialog', { name: '建立刊登' }).getByRole('button', { name: '儲存', exact: true }).click();
        await expect(pp().getByRole('dialog', { name: '建立刊登' })).toHaveCount(0, { timeout: 30_000 });
        await expect(listingRegion().getByText('草稿', { exact: true })).toBeVisible({ timeout: 30_000 });
      }],
      ['4. 按「發布」並確認：已發布', async () => {
        await listingRegion().getByRole('button', { name: '發布', exact: true }).click();
        await pp().getByRole('alertdialog', { name: '確定發布這筆刊登？' }).getByRole('button', { name: '發布', exact: true }).click();
        await expect(listingRegion().getByRole('status').filter({ hasText: '已發布' })).toBeVisible({ timeout: 60_000 });
      }, { shotId: 'ml-listing-published' }],
    ], {
      label: '建立並發布刊登',
      run: async () => {
        const current = await must<{ data: { id: string; status: string } | null }>(pp(), '讀刊登', 'GET', `/api/properties/${practicePropertyId}/listing`);
        let id = current.data?.id;
        if (!id) id = (await must<{ data: { id: string } }>(pp(), '建立刊登', 'POST', `/api/properties/${practicePropertyId}/listing`, { data: { title: LISTING_TITLE, rent: 20000, deposit: 40000, marked_lat: 25.0262, marked_lng: 121.5435 } })).data.id;
        if (current.data?.status !== 'published') await must(pp(), '發布刊登', 'POST', `/api/listings/${id}/publish`);
      },
    });
    const listingId = (await must<{ data: { id: string } | null }>(pp(), '讀刊登', 'GET', `/api/properties/${practicePropertyId}/listing`)).data?.id ?? '';

    const tctx = await newUserContext(browser);
    await stubMapTiles(tctx);
    tenant = { context: tctx, page: await tctx.newPage() };
    await screenGroup(b, [
      ['4. 房客在找租屋頁看到這間，點進租屋頁', async () => {
        await visit(on(tp()), '/rent/search');
        await tp().getByRole('link', { name: new RegExp(escape(LISTING_TITLE)) }).first().click();
        await tp().waitForURL(/\/rent\/listings\/[^/]+$/, { timeout: 60_000 });
      }],
      ['4. 按「詢問刊登者」，填資料並勾同意，按「送出詢問」：送出完成', async () => {
        await tp().getByRole('link', { name: '詢問刊登者' }).first().click();
        await tp().waitForURL(/\/inquiry$/, { timeout: 60_000 });
        await tp().getByLabel('姓名（必填）').fill(TENANT.name);
        await tp().getByLabel('手機（必填）').fill(TENANT.phone);
        await tp().getByLabel('Email（必填）').fill(TENANT.email);
        await tp().getByLabel('方便看屋的時間（選填）').fill('平日晚上');
        await tp().getByLabel('想問刊登者的事（選填）').fill('測試留言：想約看屋');
        await tp().getByRole('checkbox', { name: /我已閱讀上方的個人資料告知/ }).check();
        await tp().getByRole('button', { name: '送出詢問' }).click();
        await tp().waitForURL(/\/inquiry\/done$/, { timeout: 60_000 });
      }, { shotId: 'ml-inquiry-done' }],
    ], {
      label: '送出詢問',
      run: async () => {
        await must(tp(), '送出詢問', 'POST', `/api/rent/listings/${listingId}/inquiries`, {
          data: { name: TENANT.name, phone: TENANT.phone, email: TENANT.email, viewing_note: '平日晚上', message: '測試留言', consent: true, notice_version: INQUIRY_NOTICE_VERSION },
        });
      },
    });

    // ---- 5. 轉租：詢問擬約（#1454，預期失敗）、從資產詳情建立轉租、填次承租人資料、送簽、交付附件二、簽署、生效、通知出租人 ----
    await b.step('5. 業者的詢問詳情按「用這筆詢問擬約」（觀察：包租業者預期失敗，#1454）', 'screen', async () => {
      await visit(on(pp()), '/inquiries');
      await pp().getByRole('row').filter({ hasText: TENANT.name }).getByRole('link', { name: '查看' }).click();
      await pp().waitForURL(/\/inquiries\/[^/?#]+/, { timeout: 60_000 });
      await pp().getByRole('button', { name: '用這筆詢問擬約' }).click();
      const error = pp().getByText(/不得建立這種案件|必須連到有效的/).first();
      const outcome = await Promise.race([
        error.waitFor({ timeout: 30_000 }).then(async () => `失敗，畫面訊息：${await error.innerText()}`),
        pp().waitForURL(/\/contracts\/[^/?#]+$/, { timeout: 30_000 }).then(() => '沒有失敗：導到了合約文件頁（#1454 可能已修，請確認擬出的是什麼合約）'),
      ]);
      observe('5. 用這筆詢問擬約（#1454）', `${outcome}。這一步只觀察不算走查失敗：包租業者從詢問擬約固定建租賃案件，會被業別與委託管理的檢查擋下（#1454），轉租改從資產詳情建立`);
    }, { shot: true, shotId: 'ml-inquiry-draft-1454', keepGoing: true });

    let subContractId = '';
    let subCaseId = '';
    const subFields: FieldEntry[] = [
      { path: ['tenantName'], value: TENANT.name },
      { path: ['tenantEmail'], value: TENANT.email },
      { path: ['startDate'], value: taipeiDate(0) },
      { path: ['endDate'], value: taipeiDate(365) },
      { path: ['rent'], value: 20000 },
      { path: ['deposit'], value: 40000 },
      { path: ['payDay'], value: 5 },
      { path: ['terms', 'scope'], value: 'whole' },
      { path: ['terms', 'partyB', 'mailingAddress'], value: '台北市士林區某路 3 號' },
      { path: ['statusAnnex'], value: 'all-normal', kind: 'status-annex' },
    ];
    await screenGroup(b, [
      ['5. 業者的資產詳情選「發起流動」的「新增轉租案件」，按「新增轉租案件」：進入合約草稿', async () => {
        await openDetailFlowMenu(pp(), practicePropertyId);
        await pp().getByRole('menuitem', { name: '新增轉租案件' }).click();
        await expect(pp().getByRole('dialog', { name: '新增案件' })).toBeVisible();
        subContractId = await submitCreate(pp(), '轉租案件');
        subCaseId = await caseOfContract(pp(), subContractId);
      }, { shotId: 'ml-sublease-created' }],
      ['5. 草稿：進入續編頁', () => openEditor(on(pp()), subContractId)],
      ['5. 草稿：選線上簽署', () => chooseOnline(pp(), { reviewRequired: true })],
      ['5. 草稿：填契約欄位（次承租人姓名、Email 與租期）', async () => noteSkipped('5. 轉租草稿', await fillFields(pp(), subFields)), { timeoutMs: 240_000 }],
      ['5. 草稿：指派執業人員，選完並存好', () => pickAll(pp()), { timeoutMs: 240_000 }],
      ['5. 草稿：放簽名框', () => placeSignatureBoxes(pp()), { timeoutMs: 240_000 }],
      ['5. 草稿：最後記錄交付契約全文的日期（4 天前）', () => recordReviewDate(pp(), REVIEW_DATE())],
      ['5. 草稿：沒有缺項，儲存並回到文件頁', async () => {
        await expectSendable(pp());
        await finishDraft(pp(), subContractId);
      }],
      ['5. 送簽：按「送簽」，確認視窗', () => openSendConfirm(pp(), subContractId)],
      ['5. 送簽：按「確認送簽」，送出後的畫面', () => confirmSend(pp(), subCaseId)],
    ], {
      label: '建立轉租草稿、補齊並送簽',
      run: async () => {
        if (!subContractId) {
          const created = await createDraft(pp(), { case_kind: 'sublease', property_id: practicePropertyId });
          subContractId = created.contractId;
          subCaseId = created.caseId;
        }
        if ((await caseState(pp(), subCaseId)) !== 'draft') return;
        const seat = await practitionerSeat(pp(), subContractId);
        await assignPractitioner(pp(), subContractId, seat);
        const box = { page: 0, x: 0.1, y: 0.1, ...signBox };
        await must(pp(), '補轉租契約欄位', 'PUT', `/api/contracts/${subContractId}`, {
          data: {
            fields: { tenantName: TENANT.name, tenantEmail: TENANT.email, startDate: taipeiDate(0), endDate: taipeiDate(365), rent: 20000, deposit: 40000, payDay: 5, terms: { scope: 'whole', partyB: { mailingAddress: '台北市士林區某路 3 號' } } },
            signing_method: 'online',
            signature_fields: [{ id: 'a', signer: 'party_a', ...box }, { id: 'b', signer: 'party_b', ...box, y: 0.3 }, { id: 'p', signer: 'practitioner', slot: seat.ruleId, ...box, y: 0.5 }],
          },
        });
        await must(pp(), '記錄交付日', 'POST', `/api/contracts/${subContractId}/review-delivery`, { data: { delivered_on: REVIEW_DATE() } });
        await must(pp(), '合約送簽', 'POST', `/api/contracts/${subContractId}/send`);
      },
    });
    await b.step('5. 案件頁：轉租同意確認書交付給次承租人（按「取得下載連結」並確認）', 'screen', async () => {
      await openCase(pp(), subCaseId);
      const area = pp().getByRole('region', { name: '轉租同意確認書的交付' });
      await expect(area).toBeVisible({ timeout: 60_000 });
      const row = area.getByRole('listitem').filter({ hasText: TENANT.name });
      await expect(row, '次承租人那一列').toHaveCount(1);
      observe('5. 交付前', `次承租人那一列：${await row.innerText()}`);
      await row.getByRole('button', { name: /^取得下載連結/ }).click();
      await pp().getByRole('button', { name: '取得並複製連結' }).click();
      await expect(row.getByText('已取得連結', { exact: true })).toBeVisible({ timeout: 30_000 });
      observe('5. 交付後', `次承租人那一列：${await row.innerText()}`);
    }, { shot: true, shotId: 'ml-consent-delivered', keepGoing: true });
    await b.step('5. 轉租送簽後，業者的刊登區：刊登已自動下架', 'screen', async () => {
      await visit(on(pp()), `/properties/${practicePropertyId}`);
      await expect(listingRegion().getByText(/下架/).first(), '刊登區寫已下架').toBeVisible({ timeout: 60_000 });
      await listingRegion().scrollIntoViewIfNeeded();
      observe('5. 轉租送簽後的刊登區', await listingRegion().innerText());
    }, { shot: true, shotId: 'ml-listing-unlisted-on-send', keepGoing: true });
    await b.step('5. 簽署：業者與次承租人簽轉租契約書（模擬簽署）', 'api', () => target.completeContract(pp(), subContractId), { gap: target.signingGap });
    await b.step('5. 轉租案件頁：生效中', 'screen', () => expectActiveOnScreen(pp(), subCaseId), { shot: true, shotId: 'ml-sublease-active', keepGoing: true });
    await b.step('5. 轉租案件頁：通知出租人的狀態', 'screen', async () => {
      await openCase(pp(), subCaseId);
      const notice = pp().getByRole('region', { name: '通知出租人' });
      await expect(notice).toBeVisible({ timeout: 60_000 });
      await notice.scrollIntoViewIfNeeded();
      observe('5. 通知出租人', await notice.innerText());
    }, { shot: true, shotId: 'ml-lessor-notice', keepGoing: true });

    // ---- 6. 交屋：業者在轉租案件建立入住點交並送出，次承租人用自己的 email 登入確認 ----
    await b.step('備資料：次承租人用 email 驗證碼登入承租人端（送簽時已成為案件成員）', 'api', async () => void (await signIn(tp(), TENANT.email)));
    await screenGroup(b, [
      ['6. 轉租案件「點交與修繕」頁籤：建立入住點交、填寫並送出', async () => {
        await openTab(pp(), subCaseId, '點交與修繕');
        await createAndSubmitInspection(pp(), '入住點交', '100');
      }, { shotId: 'ml-move-in-submitted' }],
      ['6. 次承租人在承租人端「點交」分頁確認入住點交', async () => {
        await tenantConfirms(subCaseId, '入住點交');
        await expect.poll(async () => (await inspectionOf(pp(), subCaseId, 'move_in'))?.record.state, { timeout: 60_000 }).toBe('confirmed');
      }, { shotId: 'ml-move-in-confirmed' }],
    ], { label: '入住點交送出並確認', run: () => inspectionViaApi(pp(), subCaseId, 'move_in', 100) });

    // ---- 7. 轉租結束：發起退租（提前終止，終止日今天）、退租點交、點交證明、結算、結案 ----
    const SUB_REASON = '測試資料：次承租人提前退租';
    await screenGroup(b, [
      ['7. 轉租：「發起退租」，結束原因選提前終止、終止日今天，確認發起', () => startMoveOutOnScreen(pp(), subCaseId, SUB_REASON, false)],
      ['7. 轉租：建立退租點交、填寫並送出', async () => {
        await openTab(pp(), subCaseId, '點交與修繕');
        await createAndSubmitInspection(pp(), '退租點交', '200');
      }],
      ['7. 轉租：次承租人確認退租點交', async () => {
        await tenantConfirms(subCaseId, '退租點交');
        await expect.poll(async () => (await inspectionOf(pp(), subCaseId, 'move_out'))?.record.state, { timeout: 60_000 }).toBe('confirmed');
        await openTab(pp(), subCaseId, '點交與修繕');
      }, { shotId: 'ml-sublease-move-out' }],
      ['7. 轉租：點交證明（記錄證明在系統外完成）：結算中', () => certificateOnScreen(pp(), subCaseId, '7. 轉租的點交證明'), { shotId: 'ml-sublease-certificate' }],
      ['7. 轉租：「結算」頁籤記錄並結案', () => settleOnScreen(pp(), subCaseId, '7. 轉租的結算'), { shotId: 'ml-sublease-closed' }],
    ], {
      label: '轉租退租到結案',
      run: async () => {
        await startMoveOutViaApi(pp(), subCaseId, SUB_REASON, false);
        await inspectionViaApi(pp(), subCaseId, 'move_out', 200);
        await certificateViaApi(pp(), subCaseId);
        await settleViaApi(pp(), subCaseId);
      },
    });

    // ---- 8. 包租結束：業者在包租案件發起退租（提前終止，不是屋主提前終止）、退租點交、結算、結案 ----
    const MASTER_REASON = '測試資料：包租業者與屋主合意提前結束';
    await screenGroup(b, [
      ['8. 包租：「發起退租」，結束原因選提前終止、終止日今天、不是屋主提前終止，確認發起', () => startMoveOutOnScreen(pp(), masterCaseId, MASTER_REASON, true)],
      ['8. 包租：建立退租點交、填寫並送出', async () => {
        await openTab(pp(), masterCaseId, '點交與修繕');
        await createAndSubmitInspection(pp(), '退租點交', '300');
      }],
      ['8. 包租：記錄承租人（包租業者）的現場確認', async () => {
        const area = region(pp(), '退租點交');
        const onSite = area.getByRole('button', { name: /^記錄現場確認：/ }).first();
        if (!(await onSite.waitFor({ timeout: 20_000 }).then(() => true, () => false))) {
          throw new Error(`退租點交區沒有「記錄現場確認」按鈕：${(await area.innerText()).replace(/\s+/g, ' ').slice(0, 200)}`);
        }
        await onSite.click();
        await pp().getByRole('alertdialog').getByRole('button', { name: '記錄現場確認', exact: true }).click();
        await expect(area.getByText(/現場確認，記錄人/).first()).toBeVisible({ timeout: 30_000 });
      }, { shotId: 'ml-master-move-out' }],
      ['8. 包租：點交證明（已進結算中就照實記下，否則記錄證明在系統外完成）', () => certificateOnScreen(pp(), masterCaseId, '8. 包租的點交證明')],
      ['8. 包租：「結算」頁籤記錄並結案', () => settleOnScreen(pp(), masterCaseId, '8. 包租的結算'), { shotId: 'ml-master-closed' }],
    ], {
      label: '包租退租到結案',
      run: async () => {
        await startMoveOutViaApi(pp(), masterCaseId, MASTER_REASON, true);
        await inspectionViaApi(pp(), masterCaseId, 'move_out', 300);
        await certificateViaApi(pp(), masterCaseId);
        await settleViaApi(pp(), masterCaseId);
      },
    });

    // ---- 9. 結束之後：刊登已下架、不能再建新的轉租、屋主在出租履歷看到期間與結束原因 ----
    await b.step('9. 房客的找租屋頁：沒有這筆刊登', 'screen', async () => {
      await visit(on(tp()), '/rent/search');
      await waitContentReady(tp());
      await expect(tp().getByRole('link', { name: new RegExp(escape(LISTING_TITLE)) }), '前台找租屋頁沒有這筆刊登').toHaveCount(0, { timeout: 30_000 });
    }, { shot: true, keepGoing: true });
    // 包租結案後，業者可能已看不到這間房子（CI run 51612836562 實走看到「找不到物件」）：照實記下畫面，看得到時才看刊登區與「發起流動」
    const practiceDetailGone = async (): Promise<boolean> => {
      await visit(on(pp()), `/properties/${practicePropertyId}`);
      await expect(pp().getByRole('heading', { level: 1 })).toBeVisible({ timeout: 60_000 });
      return pp().getByRole('heading', { name: '找不到物件', level: 1 }).isVisible();
    };
    await b.step('9. 業者的資產詳情：刊登已下架', 'screen', async () => {
      if (await practiceDetailGone()) {
        observe('9. 業者的資產詳情', `包租結案後業者打開這間房子的資產詳情：${(await pp().locator('main').innerText()).replace(/\s+/g, ' ').slice(0, 160)}`);
        return;
      }
      await expect(listingRegion().getByText(/下架/).first(), '刊登區寫已下架').toBeVisible({ timeout: 30_000 });
      await listingRegion().scrollIntoViewIfNeeded();
      observe('9. 業者的刊登區', await listingRegion().innerText());
    }, { shot: true, shotId: 'ml-practice-listing-ended', keepGoing: true });
    await b.step('9. 業者：這間房子不能再建新的轉租', 'screen', async () => {
      if (!(await practiceDetailGone())) {
        const flow = pp().getByRole('button', { name: '發起流動', exact: true });
        if (await flow.isVisible().catch(() => false)) {
          await flow.click();
          await expect(pp().getByRole('menuitem').first()).toBeVisible();
          await expect(pp().getByRole('menuitem', { name: '新增轉租案件' })).toHaveCount(0);
          observe('9. 業者的發起流動', `選單項目：${(await pp().getByRole('menuitem').allInnerTexts()).join('、')}`);
        } else observe('9. 業者的發起流動', '資產詳情沒有「發起流動」按鈕（沒有能建立的案件）');
      } else observe('9. 業者的發起流動', '業者看不到這間房子的資產詳情，畫面上沒有建立轉租的入口');
      // 同時確認建立轉租的請求被擋下（畫面入口已不在，這是讀回，不是被驗收的操作）
      const res = await call<{ error?: string }>(pp(), 'POST', '/api/contracts', { data: { case_kind: 'sublease', property_id: practicePropertyId } });
      observe('9. 建立轉租的請求', `回應 ${res.status}：${JSON.stringify(res.body).slice(0, 200)}`);
      expect(res.ok, '包租結案後不能再建轉租').toBe(false);
    }, { shot: true, shotId: 'ml-practice-no-sublease', keepGoing: true });
    await b.step('9. 屋主的資產詳情「案件」分頁：出租履歷有這次包租的期間與結束原因', 'screen', async () => {
      await visit(on(op()), `/properties/${ownerPropertyId}?tab=cases`);
      const heading = op().getByText('出租履歷', { exact: true }).first();
      await expect(heading).toBeVisible({ timeout: 60_000 });
      const entry = op().getByRole('listitem').filter({ hasText: '包租案件' }).filter({ hasText: '結束日' }).first();
      await expect(entry, '出租履歷有包租案件那一筆').toBeVisible({ timeout: 30_000 });
      await expect(entry, '寫出結束原因').toContainText('提前終止');
      await entry.scrollIntoViewIfNeeded();
      observe('9. 屋主的出租履歷', await entry.innerText());
    }, { shot: true, shotId: 'ml-owner-history', keepGoing: true });
    await b.step('9. 屋主的資產列表：結束之後這間房子那一列', 'screen', async () => {
      const row = await assetRow(op());
      observe('9. 屋主的資產列表', `那一列的文字：${await row.innerText()}`);
    }, { shot: true, shotId: 'ml-owner-asset-list-after', keepGoing: true });
  });
});

// 彙整：寫摘要與結果檔；任何一步失敗或缺必備截圖，這個測試失敗
test('包租給業者：彙整摘要，每一步都通過，截圖都在', async () => {
  test.setTimeout(60_000);
  mkdirSync(OUT, { recursive: true });
  const snapshots = existsSync(RESULTS_DIR)
    ? readdirSync(RESULTS_DIR).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(readFileSync(path.join(RESULTS_DIR, f), 'utf8')))
    : [];
  const all = fromSnapshots(snapshots);
  const observed: Array<{ step: string; text: string }> = existsSync(OBSERVED)
    ? readFileSync(OBSERVED, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line))
    : [];
  const continued = all.steps().filter((s: { label: string }) => s.label.startsWith('用 API 接續：'));
  let summary = renderWalkthroughSummary(all, {
    target: 'local',
    commit: process.env.WALK_COMMIT?.slice(0, 9) ?? process.env.GITHUB_SHA?.slice(0, 9) ?? '',
    title: '包租給業者走查：從屋主同意申請到轉租與包租結案',
    businesses: [BUSINESS],
    requiredShots: REQUIRED,
    notes: [
      `過去的日期：第 5 步轉租草稿的交付契約全文日期填 4 天前（${REVIEW_DATE()}），只限這次執行自己建的假資料；審閱期滿 3 日才能線上送簽的規則沒有修改也沒有繞過`,
      '讓租約結束的做法：轉租與包租都在畫面選「提前終止」，終止日是今天（在租期內），沒有改系統時間，也沒有改租期與結算的規則',
      '簽署：包租契約書、附件二與轉租契約書都走模擬簽署（POST /api/mock/advance 與文件的 advance），沒有對點點簽送出任何請求',
      '第 5 步「用這筆詢問擬約」是觀察步驟：包租業者預期失敗（#1454），畫面原文在「畫面觀察」，不算走查失敗；轉租改從資產詳情的「發起流動」建立',
      continued.length > 0 ? `用 API 接續的步驟（${continued.length} 個）：${continued.map((s: { n: number; label: string }) => `第 ${s.n} 步「${s.label}」`).join('、')}` : '用 API 接續的步驟：沒有',
    ],
  });
  if (observed.length > 0) summary += `\n### 畫面觀察\n\n${observed.map((o) => `- ${o.step}：${o.text.replaceAll('|', '\\|')}`).join('\n')}\n`;
  writeFileSync(path.join(OUT, 'summary.md'), summary);
  writeFileSync(path.join(OUT, 'results.json'), JSON.stringify({ businesses: all.businesses(), steps: all.steps() }, null, 2));
  console.log(summary);
  const failed = all.steps().filter((s: { ok: boolean }) => !s.ok).map((s: { n: number; label: string }) => `第 ${s.n} 步「${s.label}」`);
  expect(all.businesses().length, '包租給業者有執行').toBe(1);
  expect(failed, '失敗的步驟').toEqual([]);
  expect(missingShots(all.steps(), REQUIRED, [BUSINESS]).map((m: { description: string }) => m.description), '缺少的截圖').toEqual([]);
});
