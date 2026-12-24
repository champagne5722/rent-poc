import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { createRecorder, fromSnapshots, missingShots, renderWalkthroughSummary, scrubWalkthroughText } from '../../scripts/ci/demo-walkthrough-core.mjs';
import { newUserContext, signIn } from '../baseline/session';
import { uniqueBuildingNo, uniqueSuffix } from '../helpers/api';
import { advanceContract, addPractitioner, managerEmploymentId, must, startOwner, startPractice, taipeiDate, type Actor, type PracticeActor } from '../helpers/business';
import { clickUntil, visit } from '../helpers/ui';
import { chooseOnline, expectSendable, fillFields, finishDraft, openEditor, pickAll, placeSignatureBoxes, recordReviewDate, type FieldEntry } from './draft-ui';
import { caseOfContract, createFlowSteps, fillMandatorContact, managementFieldEntries, runOperatorVerification, runPropertyRegistration, screenGroup, STATUS_ANNEX, type Walk } from './shared-steps';

// 委託代管走查（#1431，使用者 2026-12-24：「目標先把這三種做完，從自租開始」的第二種）：屋主把房子委託業者代管，業者替屋主出租，
// 從屋主登錄物件走到業者完成入住點交證明，每一步留截圖。步驟的來源是 #1431 的本文與主控的範圍補充留言。
// 規則：
// - 被驗收的步驟全部走畫面，只用角色、文字與 label 找元素（草稿沿用 draft-ui.ts，登錄與核對、案件的建立入口沿用 shared-steps.ts）。
// - 只有資料準備走 API，步驟的方式欄標明 api：屋主與業者的組織、業別核對、管理人員的證書與任職核對。
// - 簽署走 mock（POST /api/mock/advance，點交證明走 .../certificates/<id>/simulate），標成 api，摘要的「用 API 代替」寫明。
//   送簽後另外確認畫面上有「取得簽署連結」並照實記錄簽署人。
// - 某一步走不通：這一步仍記成失敗，再用標明「用 API 接續」的步驟往下走（屋主自租走查的做法）；沒有接續辦法的步驟，業務停在那一步。
// - 申請連結的網址畫面不顯示（#980），所以從「產生申請連結」那一步送出的請求回應讀出連結的路徑，屋主再用瀏覽器開它。
// - 這條走查只改走查與支援檔，不改任何業務規則或畫面。走不通的原因由主控判斷開票。
// 不在 npm run e2e 裡（playwright.config.ts 的 walkthrough 專案），由 scripts/e2e/run-e2e.sh walkthrough 與 .github/workflows/walkthrough.yml 啟動。
// 手動只跑這一條：gh workflow run walkthrough.yml --ref <分支> -f only=委託代管。每一次執行的資料庫都是全新的，名稱帶隨機尾碼，重跑不依賴上一次的資料。

test.use({ storageState: { cookies: [], origins: [] } });
test.describe.configure({ mode: 'default' });

const OUT = path.join(process.env.WALK_OUT ?? 'walkthrough-out', 'managed-lease');
const SCREENS = path.join(process.env.WALK_OUT ?? 'walkthrough-out', 'screens');
const RESULTS_DIR = path.join(OUT, 'results');
const OBSERVED = path.join(OUT, 'observed.jsonl');
const OPERATOR_EMAIL = process.env.BASELINE_OPERATOR_EMAIL ?? 'e2e-operator@example.com';
const MAIN_TEST = '委託代管：從屋主登錄物件到業者完成點交證明';
const sfx = uniqueSuffix();

const BUSINESS = { key: 'managed_lease', label: '委託代管' };
/** 這條走查的必備截圖。 */
const REQUIRED = [
  { id: 'managed-register-form', business: BUSINESS.key, description: 'A1. 屋主登錄物件頁填好資料' },
  { id: 'managed-transcript-sent', business: BUSINESS.key, description: 'A1. 同意個資告知、上傳謄本之後' },
  { id: 'managed-desk-confirm', business: BUSINESS.key, description: 'A2. 審核台的判定確認視窗' },
  { id: 'managed-link-generated', business: BUSINESS.key, description: 'B1. 業者產生申請連結之後' },
  { id: 'managed-owner-submitted', business: BUSINESS.key, description: 'B2. 屋主送出申請之後' },
  { id: 'managed-practice-accepted', business: BUSINESS.key, description: 'B3. 業者接受並指派專任管理人員之後' },
  { id: 'managed-mandate-dialog', business: BUSINESS.key, description: 'C1. 業者建立委託管理案件的對話框' },
  { id: 'managed-mandator-contact', business: BUSINESS.key, description: 'C2. 委託人在案件頁填聯絡資料' },
  { id: 'managed-mandate-active', business: BUSINESS.key, description: 'C3. 委託管理案件生效中' },
  { id: 'managed-lease-dialog', business: BUSINESS.key, description: '1. 業者建立租賃案件的對話框（經營方式是代管）' },
  { id: 'managed-lease-draft-readout', business: BUSINESS.key, description: '2. 租賃草稿：出租人帶入屋主、沒有指派專任管理人員的區塊' },
  { id: 'managed-lease-sent', business: BUSINESS.key, description: '3. 租賃送簽之後' },
  { id: 'managed-owner-view', business: BUSINESS.key, description: '4. 屋主看這件租賃案件與簽署進度' },
  { id: 'managed-lease-active', business: BUSINESS.key, description: '4. 租賃案件生效中' },
  { id: 'managed-handover-submitted', business: BUSINESS.key, description: '5. 業者送出入住點交' },
  { id: 'managed-handover-confirmed', business: BUSINESS.key, description: '5. 承租人確認入住點交' },
  { id: 'managed-certificate-generated', business: BUSINESS.key, description: '6. 業者產出點交證明、選專任管理人員' },
  { id: 'managed-certificate-sent', business: BUSINESS.key, description: '6. 點交證明送簽之後' },
  { id: 'managed-certificate-completed', business: BUSINESS.key, description: '6. 點交證明簽署完成' },
];

// 假資料：名稱與地址帶「測試」，email 用保留網域，姓名不用真人
const PROPERTY_NAME = `測試 代管套房 ${sfx}`;
const ADDRESS = `台北市大安區和平東路二段 161 號 3 樓（測試 ${sfx}）`;
const BUILDING_NO = uniqueBuildingNo();
const TENANT = { name: `測試承租人${sfx}`, email: `walk-mgd-tenant-${sfx}@example.com` };
const REVIEW_DATE = () => taipeiDate(-60);

const SHOT_HEIGHT = 2600;
const NORMAL_VIEWPORT = { width: 1440, height: 900 };
const SECRETS: string[] = [OPERATOR_EMAIL, TENANT.email];

let owner: Actor;
let practice: PracticeActor;
let operator: { context: BrowserContext; page: Page } | undefined;
let tenant: { context: BrowserContext; page: Page } | undefined;
/** 截圖用的頁面：每個步驟開頭指定。 */
let screen: Page;
/** 屋主、業者、營運者、承租人目前用的頁面。步驟逾時時 onTimeout 會換新頁，所以每次讀當下的值。 */
const ownerPage = () => owner.page;
const practicePage = () => practice.page;

const on = (page: Page) => {
  screen = page;
  return page;
};
const { openCase, openDetailFlowMenu, openCreateDialog, submitCreate, openSendConfirm, confirmSend, expectActiveOnScreen } = createFlowSteps(on);

/** 等到載入中的骨架與忙碌標示都消失，再拍（同 five-businesses.walk.ts）。 */
async function waitContentReady(page: Page): Promise<void> {
  await page.locator('h1').first().waitFor({ timeout: 30_000 }).catch(() => undefined);
  await page.locator('.animate-pulse, [data-slot="skeleton"], [aria-busy="true"]').first().waitFor({ state: 'hidden', timeout: 20_000 }).catch(() => {
    throw new Error('載入中的骨架 20 秒內沒有消失，不拍截圖');
  });
}

const recorder = createRecorder({
  businesses: [BUSINESS],
  secrets: SECRETS,
  // 步驟逾時時，逾時的操作還在原來的頁面上跑。四個帳號的頁面都換成新頁（舊頁面關掉，操作隨之失敗），後面的步驟才不受干擾
  onTimeout: async () => {
    for (const actor of [owner, practice, operator, tenant]) {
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

/** 畫面上看到的事實（例如屋主從哪一頁看到案件），寫進摘要的「畫面觀察」。先遮掉 email、連結與驗證碼。 */
function observe(step: string, text: string): void {
  mkdirSync(OUT, { recursive: true });
  appendFileSync(OBSERVED, `${JSON.stringify({ step, text: scrubWalkthroughText(text.replace(/\s+/g, ' ').trim()).slice(0, 300) })}\n`);
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

test.afterAll(async () => {
  for (const actor of [owner, practice, operator, tenant]) await actor?.context.close().catch(() => undefined);
});

/** 案件詳情的頁籤。 */
async function openCaseTab(page: Page, caseId: string, tab: string): Promise<void> {
  await openCase(page, caseId);
  await page.getByRole('tab', { name: new RegExp(`^${escapeRegExp(tab)}`) }).click();
}

/** 屋主以案件成員的身分看案件：先從總覽找通往案件的連結；找不到時記成失敗，再直接開網址（照實記錄屋主從哪一頁看得到）。 */
async function ownerViewsCase(b: Walk, caseId: string, stage: string, shotId: string | undefined, expected: RegExp): Promise<void> {
  const viaOverview = await b.step(`4. 屋主從總覽（/owner）點進這件${stage}案件`, 'screen', async () => {
    const page = on(ownerPage());
    await visit(page, '/owner');
    // 照實記錄總覽上所有通往案件的連結（路徑把案件編號換成代號），看得出總覽連到哪一件
    const hrefs = await page.locator('a[href*="/cases/"]').evaluateAll((nodes) => nodes.map((n) => n.getAttribute('href') ?? ''));
    observe(`4. 屋主的總覽（${stage}）`, `通往案件的連結 ${hrefs.length} 個：${hrefs.map((h) => h.replace(caseId, '<這件租賃案件>').replace(/[0-9A-Z]{26}/g, '<其他案件>')).join('、') || '沒有'}`);
    const link = page.locator(`a[href$="/cases/${caseId}"]`).first();
    await expect(link, '屋主的總覽沒有通往這件案件的連結').toBeVisible({ timeout: 30_000 });
    await link.click();
    await page.waitForURL(new RegExp(`/cases/${caseId}`), { timeout: 60_000 });
    observe(`4. 屋主看${stage}案件`, `從總覽進入，網址路徑：${new URL(page.url()).pathname.replace(caseId, '<案件編號>')}`);
    await expect(page.getByText(expected).first(), `案件頁寫著「${expected.source}」`).toBeVisible({ timeout: 60_000 });
  }, { shot: true, keepGoing: true, ...(shotId ? { shotId } : {}) });
  if (viaOverview) return;
  await b.step(`用網址接續：屋主直接開 /owner/cases/<案件編號>（${stage}）`, 'screen', async () => {
    const page = on(ownerPage());
    await visit(page, `/owner/cases/${caseId}`);
    observe(`4. 屋主看${stage}案件`, '總覽沒有連結，改直接開 /owner/cases/<案件編號>');
    await expect(page.getByText(expected).first(), `案件頁寫著「${expected.source}」`).toBeVisible({ timeout: 60_000 });
  }, { shot: true, gap: '總覽沒有通往案件的連結，改直接開網址（上一步仍記成失敗）' });
}

// 測試逾時：這一條 2400 秒（含兩個組織的準備與三段案件）。workflows-walkthrough.test.mjs 檢查所有 .walk.ts 的逾時加總
test(MAIN_TEST, async ({ browser }) => {
  test.setTimeout(2_400_000);
  test.skip(process.env.WALK_TARGET === 'demo', '委託代管走查只在 PR 當下的程式上執行，不對示範站執行');
  // 同一個輸出資料夾跑第二次時，不讓上一次的紀錄與觀察混進這一次的摘要（資料庫每次都是全新的，名稱也帶新的尾碼）
  rmSync(RESULTS_DIR, { recursive: true, force: true });
  rmSync(OBSERVED, { force: true });

  await recorder.business(BUSINESS.key, async (b: Walk) => {
    let propertyId = '';
    let buildingNo = BUILDING_NO;
    let requestId = '';
    let linkPath = '';
    let practicePropertyId = '';
    let mandateContractId = '';
    let mandateCaseId = '';
    let leaseContractId = '';
    let leaseCaseId = '';

    // ---- 資料準備（走 API）：屋主與業者的組織、業別核對、管理人員的證書與任職核對 ----
    await b.step('備組織：屋主組織；業者組織、代管業別核對、專任管理人員的證書與任職核對', 'api', async () => {
      owner = await startOwner(browser, '委託代管', `walk.mgd.owner.${sfx.toLowerCase()}`);
      SECRETS.push(owner.email);
      practice = await startPractice(browser, { tag: 'walk-mgd', kinds: ['management'], emailLocal: `chen.daming.mgd.${sfx.toLowerCase()}` });
      SECRETS.push(practice.email);
      await addPractitioner(browser, practice, 'rental_housing_manager');
    }, { timeoutMs: 600_000 });

    // ---- A. 屋主登錄物件、平台營運者核對（沿用屋主自租走查的步驟） ----
    await runPropertyRegistration(b, {
      on,
      ownerPage,
      propertyName: PROPERTY_NAME,
      address: ADDRESS,
      buildingNo: BUILDING_NO,
      shotIds: { form: 'managed-register-form', sent: 'managed-transcript-sent' },
      onRegistered: (property) => {
        propertyId = property.id;
        buildingNo = property.buildingNo;
      },
      current: () => ({ id: propertyId, buildingNo }),
    });
    // 不是被驗收的步驟：營運者用 email 驗證碼登入
    const ctx = await newUserContext(browser);
    operator = { context: ctx, page: await ctx.newPage() };
    await signIn(operator.page, OPERATOR_EMAIL);
    const desk = operator;
    await runOperatorVerification(b, { on, deskPage: () => desk.page, owner: () => owner, current: () => ({ buildingNo }), confirmShotId: 'managed-desk-confirm' });

    // ---- B. 申請：業者產生連結、屋主送出、業者接受並指派專任管理人員 ----
    await screenGroup(b, [
      ['B1. 業者的申請列表按「產生申請連結」：產生申請連結頁', async () => {
        const page = on(practicePage());
        await visit(page, '/requests');
        const entry = page.getByRole('button', { name: '產生申請連結' }).or(page.getByRole('link', { name: '產生申請連結' })).first();
        await clickUntil(entry, page.getByRole('heading', { name: '產生申請連結' }));
        await expect(page).toHaveURL(/\/requests\/new/);
      }],
      ['B1. 按「產生申請連結」：連結只顯示這一次（網址畫面不顯示，取回應的路徑）', async () => {
        const page = practicePage();
        const response = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/mandate-requests' && r.request().method() === 'POST', { timeout: 60_000 });
        await page.getByRole('button', { name: '產生申請連結' }).click();
        const body = (await (await response).json()) as { data?: { id: string; link_path: string } };
        if (!body.data?.link_path) throw new Error('產生申請連結的回應沒有連結路徑');
        requestId = body.data.id;
        linkPath = body.data.link_path;
        await expect(page.getByText('離開這一頁後不能再顯示連結，需要時重新產生')).toBeVisible({ timeout: 30_000 });
        await expect(page.getByRole('button', { name: '取得屋主的申請連結' })).toBeVisible();
      }, { shotId: 'managed-link-generated' }],
      ['B1. 按「查看這份申請」：申請詳情，待屋主確認', async () => {
        const page = practicePage();
        await page.getByRole('button', { name: '查看這份申請' }).click();
        await page.waitForURL(/\/requests\/[0-9A-Z]{26}$/, { timeout: 60_000 });
        await expect(page.getByText('待屋主確認').first()).toBeVisible({ timeout: 60_000 });
      }],
    ], {
      label: '產生申請連結',
      run: async () => {
        if (requestId) return;
        const created = await must<{ data: { id: string; link_path: string } }>(practicePage(), '產生申請連結', 'POST', '/api/mandate-requests', { data: { kind: 'management' } });
        requestId = created.data.id;
        linkPath = created.data.link_path;
      },
    });

    await screenGroup(b, [
      ['B2. 屋主開申請連結：自動綁定，進到確認頁', async () => {
        const page = on(ownerPage());
        await visit(page, linkPath);
        await expect(page.getByRole('heading', { name: /的委託管理申請/ }).first()).toBeVisible({ timeout: 60_000 });
        await expect(page.getByText('選擇要交出的租賃單位')).toBeVisible({ timeout: 60_000 });
      }],
      ['B2. 同意申請送出者資料告知', async () => {
        const page = ownerPage();
        await page.getByRole('button', { name: /^同\s?意$/ }).click();
        await expect(page.getByText('你已同意這份告知。')).toBeVisible({ timeout: 30_000 });
      }],
      ['B2. 勾租賃單位，按「送出申請」：待業者接受', async () => {
        const page = ownerPage();
        await page.getByRole('checkbox', { name: new RegExp(escapeRegExp(PROPERTY_NAME)) }).check();
        await expect(page.getByText('已選 1 個租賃單位')).toBeVisible();
        await page.getByRole('button', { name: '送出申請' }).click();
        await expect(page.getByText('待業者接受').first()).toBeVisible({ timeout: 60_000 });
      }, { shotId: 'managed-owner-submitted' }],
    ], {
      label: '屋主綁定、同意告知、送出申請',
      run: async () => {
        const page = ownerPage();
        const code = linkPath.split('/').pop() as string;
        await must(page, '屋主綁定連結', 'POST', `/api/mandate-requests/link/${code}/claim`, { data: {} });
        const notice = await must<{ data: { version: number } }>(page, '讀送出者資料告知', 'GET', `/api/mandate-requests/${requestId}/principal-notice`);
        await must(page, '同意送出者資料告知', 'POST', `/api/mandate-requests/${requestId}/principal-notice`, { data: { decision: 'agree', version: notice.data.version } });
        const groups = await must<{ data: Array<{ units: Array<{ name: string; rental_unit_id: string }> }> }>(page, '屋主的物件列表', 'GET', '/api/properties?group=object');
        const unit = groups.data.flatMap((g) => g.units).find((u) => u.name === PROPERTY_NAME);
        if (!unit) throw new Error(`屋主的物件列表找不到 ${PROPERTY_NAME}`);
        await must(page, '屋主送出申請', 'POST', `/api/mandate-requests/${requestId}/submit`, { data: { unit_ids: [unit.rental_unit_id] } });
      },
    });

    await screenGroup(b, [
      ['B3. 業者開申請詳情：屋主已送出，等業者回覆', async () => {
        const page = on(practicePage());
        await visit(page, `/requests/${requestId}`);
        await expect(page.getByRole('button', { name: /^接\s?受$/ })).toBeEnabled({ timeout: 60_000 });
      }],
      ['B3. 按「接受」，選專任管理人員，按「接受申請」：已接受', async () => {
        const page = practicePage();
        await clickUntil(page.getByRole('button', { name: /^接\s?受$/ }), page.getByRole('dialog', { name: /接受申請並指派/ }));
        const dialog = page.getByRole('dialog', { name: /接受申請並指派/ });
        await dialog.getByRole('radio').first().check();
        await dialog.getByRole('button', { name: '接受申請' }).click();
        await expect(page.getByText('申請已接受')).toBeVisible({ timeout: 60_000 });
        await expect(page.getByText('委託人與管理人員')).toBeVisible();
        await expect(page.getByText('已接受').first()).toBeVisible();
      }, { shotId: 'managed-practice-accepted' }],
    ], {
      label: '業者接受申請並指派專任管理人員',
      run: async () => {
        await must(practicePage(), '業者接受申請', 'POST', `/api/mandate-requests/${requestId}/accept`, { data: { manager_employment_id: await managerEmploymentId(practice) } });
      },
    });
    // 不是被驗收的步驟：讀回業者組織自己的物件編號（接受申請後出現，來源是這份申請）
    {
      const list = await must<{ data: Array<{ id: string; source: { request_id: string } | null }> }>(practicePage(), '業者的物件列表', 'GET', '/api/properties');
      practicePropertyId = list.data.find((p) => p.source?.request_id === requestId)?.id ?? '';
      if (!practicePropertyId) throw new Error(`業者的物件列表沒有來源是申請 ${requestId} 的物件`);
    }

    // ---- C. 委託管理案件：業者建立、委託人填聯絡資料、草稿、送簽、生效（沿用五種業務走查「委託管理」的步驟） ----
    await b.step('C1. 業者在資產詳情選「新增委託管理案件」：新增案件對話框', 'screen', async () => {
      await openDetailFlowMenu(practicePage(), practicePropertyId);
      await openCreateDialog(practicePage(), '委託管理案件');
    }, { shot: true, shotId: 'managed-mandate-dialog' });
    await b.step('C1. 按「新增委託管理案件」：進入合約草稿', 'screen', async () => {
      mandateContractId = await submitCreate(practicePage(), '委託管理案件');
    }, { shot: true });
    mandateCaseId = await caseOfContract(practicePage(), mandateContractId);
    await b.step('C2. 委託人從申請詳情按「前往案件」，填聯絡資料，選是否同意以電子方式收受通知', 'screen', async () => {
      const page = on(ownerPage());
      await visit(page, `/requests/${requestId}`);
      await page.getByRole('link', { name: '前往案件' }).click();
      await page.waitForURL(new RegExp(`/cases/${mandateCaseId}`), { timeout: 60_000 });
      await fillMandatorContact(page);
    }, { shot: true, shotId: 'managed-mandator-contact' });
    on(practicePage());
    await b.step('C3. 草稿：進入續編頁', 'screen', () => openEditor(practicePage(), mandateContractId), { shot: true });
    await b.step('C3. 草稿：業者看到委託人的選擇與時間，不能改', 'screen', async () => {
      const readout = practicePage().getByRole('region', { name: '委託人填寫的資料' });
      await expect(readout.getByText('電子郵件信箱：同意；平台站內通知：不同意'), '業者看到委託人的選擇').toBeVisible({ timeout: 30_000 });
      await readout.scrollIntoViewIfNeeded();
    }, { shot: true });
    await b.step('C3. 草稿：選線上簽署', 'screen', () => chooseOnline(practicePage(), { reviewRequired: true }), { shot: true });
    await b.step('C3. 草稿：填契約欄位', 'screen', async () => {
      const left = await fillFields(practicePage(), await managementFieldEntries(practicePage()));
      if (left.length > 0) observe('C3. 委託管理草稿：填契約欄位', `畫面上沒有的欄位（略過）：${left.join('、')}`);
    }, { shot: true, timeoutMs: 240_000 });
    await b.step('C3. 草稿：指派專任管理人員，選完並存好', 'screen', () => pickAll(practicePage()), { shot: true, timeoutMs: 240_000 });
    await b.step('C3. 草稿：放簽名框', 'screen', () => placeSignatureBoxes(practicePage()), { shot: true, timeoutMs: 240_000 });
    await b.step('C3. 草稿：記錄交付契約全文的日期', 'screen', () => recordReviewDate(practicePage(), REVIEW_DATE()), { shot: true });
    await b.step('C3. 草稿：沒有缺項，儲存並回到文件頁', 'screen', async () => {
      await expectSendable(practicePage());
      await finishDraft(practicePage(), mandateContractId);
    }, { shot: true });
    await b.step('C3. 送簽：按「送簽」，確認視窗', 'screen', () => openSendConfirm(practicePage(), mandateContractId), { shot: true });
    await b.step('C3. 送簽：按「確認送簽」，送出後的畫面', 'screen', () => confirmSend(practicePage(), mandateCaseId), { shot: true });
    await b.step('C3. 簽署：模擬簽署完成', 'api', () => advanceContract(practicePage(), mandateContractId, 'completed'), { gap: '模擬簽署（POST /api/mock/advance）' });
    await b.step('C3. 案件頁：委託管理案件生效中', 'screen', () => expectActiveOnScreen(practicePage(), mandateCaseId), { shot: true, shotId: 'managed-mandate-active' });

    // ---- 1 到 4. 代管的租賃案件：建立、草稿、送簽、生效，屋主看案件 ----
    await b.step('1. 業者在資產詳情選「新增租賃案件」：新增案件對話框（經營方式由系統判定為代管）', 'screen', async () => {
      await openDetailFlowMenu(practicePage(), practicePropertyId);
      await openCreateDialog(practicePage(), '租賃案件');
    }, { shot: true, shotId: 'managed-lease-dialog' });
    await b.step('1. 按「新增租賃案件」：進入合約草稿', 'screen', async () => {
      leaseContractId = await submitCreate(practicePage(), '租賃案件');
    }, { shot: true });
    leaseCaseId = await caseOfContract(practicePage(), leaseContractId);
    await b.step('2. 草稿：進入續編頁', 'screen', () => openEditor(practicePage(), leaseContractId), { shot: true });
    await b.step('2. 草稿：出租人由建立案件時帶入屋主、業者不能改；沒有指派專任管理人員的區塊', 'screen', async () => {
      const page = practicePage();
      await expect(page.getByText(/由建立案件時帶入，草稿不能修改/).first(), '當事人區寫明出租人由建立案件時帶入、草稿不能改').toBeVisible({ timeout: 60_000 });
      await expect(page.getByText(owner.email).first(), '出租人的 Email 是屋主').toBeVisible();
      // 簽章規則 lease.managed 的席位只有承租人與出租人（§32 第 2 款，代管不適用）：沒有席位時整個區塊不畫
      await expect(page.locator('#practitioner-area'), '代管的租賃草稿沒有指派專任管理人員的區塊').toHaveCount(0);
      await page.getByText(/由建立案件時帶入，草稿不能修改/).first().scrollIntoViewIfNeeded();
    }, { shot: true, shotId: 'managed-lease-draft-readout' });
    await b.step('2. 草稿：選線上簽署', 'screen', () => chooseOnline(practicePage(), { reviewRequired: true }), { shot: true });
    await b.step('2. 草稿：填契約欄位', 'screen', async () => {
      const entries: FieldEntry[] = [
        { path: ['tenantName'], value: TENANT.name },
        { path: ['tenantEmail'], value: TENANT.email },
        { path: ['startDate'], value: taipeiDate(0) },
        { path: ['endDate'], value: taipeiDate(364) },
        { path: ['rent'], value: 18000 },
        { path: ['deposit'], value: 36000 },
        { path: ['payDay'], value: 5 },
        STATUS_ANNEX,
      ];
      const left = await fillFields(practicePage(), entries);
      if (left.length > 0) observe('2. 租賃草稿：填契約欄位', `畫面上沒有的欄位（略過）：${left.join('、')}`);
    }, { shot: true, timeoutMs: 240_000 });
    await b.step('2. 草稿：放簽名框（只有出租人與承租人）', 'screen', () => placeSignatureBoxes(practicePage()), { shot: true, timeoutMs: 240_000 });
    await b.step('2. 草稿：記錄交付契約全文的日期', 'screen', () => recordReviewDate(practicePage(), REVIEW_DATE()), { shot: true });
    await b.step('2. 草稿：沒有缺項，儲存並回到文件頁', 'screen', async () => {
      await expectSendable(practicePage());
      await finishDraft(practicePage(), leaseContractId);
    }, { shot: true });
    await b.step('3. 送簽：按「送簽」，確認視窗', 'screen', () => openSendConfirm(practicePage(), leaseContractId), { shot: true });
    await b.step('3. 送簽：按「確認送簽」，送出後的畫面', 'screen', () => confirmSend(practicePage(), leaseCaseId), { shot: true, shotId: 'managed-lease-sent' });
    await b.step('3. 送簽後的文件頁：看得到出租人（屋主）與承租人各一個「取得簽署連結」', 'screen', async () => {
      const page = on(practicePage());
      await visit(page, `/contracts/${leaseContractId}`);
      const links = page.getByRole('button', { name: /^取得.+的簽署連結$/ });
      await expect(links.first()).toBeVisible({ timeout: 60_000 });
      observe('3. 取得簽署連結的入口', `按鈕：${(await links.allInnerTexts()).join('、')}`);
    }, { shot: true, keepGoing: true });
    await ownerViewsCase(b, leaseCaseId, '簽署中的租賃', 'managed-owner-view', /簽署中/);
    await b.step('3. 簽署：出租人（屋主）與承租人模擬簽署完成', 'api', () => advanceContract(practicePage(), leaseContractId, 'completed'), { gap: '模擬簽署（POST /api/mock/advance）' });
    await b.step('4. 案件頁：租賃案件生效中', 'screen', () => expectActiveOnScreen(practicePage(), leaseCaseId), { shot: true, shotId: 'managed-lease-active' });
    await ownerViewsCase(b, leaseCaseId, '生效中的租賃', undefined, /生效中/);

    // ---- 5. 入住點交：業者送出，承租人確認 ----
    const handover = () => practicePage().getByRole('region', { name: '入住點交', exact: true });
    await b.step('5. 業者的案件頁「點交與修繕」：按「建立入住點交」', 'screen', async () => {
      await openCaseTab(on(practicePage()), leaseCaseId, '點交與修繕');
      await clickUntil(handover().getByRole('button', { name: '建立入住點交' }), handover().getByLabel('點交日期'));
    }, { shot: true });
    await b.step('5. 填點交日期、電表與瓦斯表度數、設備狀態，按「送出」並確認：待承租人確認', 'screen', async () => {
      const section = handover();
      await section.getByLabel('點交日期').fill(taipeiDate(0));
      await section.getByLabel('電表度數', { exact: true }).fill('1234.5');
      await section.getByLabel('瓦斯表度數', { exact: true }).fill('567.8');
      const conditions = section.getByPlaceholder('例如：正常、損壞');
      for (let i = 0; i < (await conditions.count()); i += 1) await conditions.nth(i).fill('正常');
      await section.getByRole('button', { name: '送出', exact: true }).click();
      await practicePage().getByRole('alertdialog').getByRole('button', { name: '確認送出' }).click();
      await expect(section.getByText('待承租人確認').first()).toBeVisible({ timeout: 60_000 });
    }, { shot: true, shotId: 'managed-handover-submitted' });

    // 不是被驗收的步驟：承租人用自己的 email 驗證碼登入
    const tctx = await newUserContext(browser);
    tenant = { context: tctx, page: await tctx.newPage() };
    const tenantActor = tenant;
    const tenantConfirmed = await b.step('5. 承租人登入，在「/tenant/cases/<案件編號>」的「點交」頁籤按「確認入住點交紀錄」', 'screen', async () => {
      await signIn(tenantActor.page, TENANT.email);
      const page = on(tenantActor.page);
      await visit(page, `/tenant/cases/${leaseCaseId}`);
      await page.getByRole('tab', { name: /^點交/ }).click();
      await clickUntil(page.getByRole('button', { name: '確認入住點交紀錄' }), page.getByRole('dialog', { name: '確認這份點交紀錄？' }));
      await page.getByRole('dialog', { name: '確認這份點交紀錄？' }).getByRole('button', { name: /^確\s?認$/ }).click();
      await expect(page.getByRole('button', { name: '確認入住點交紀錄' })).toHaveCount(0, { timeout: 60_000 });
    }, { shot: true, shotId: 'managed-handover-confirmed', keepGoing: true });
    if (!tenantConfirmed) {
      // 退路：承租人的畫面走不通時，業者在畫面記錄現場確認（這一步仍是畫面，但承租人那一步記成失敗）
      await b.step('用現場確認接續：業者按「記錄現場確認」', 'screen', async () => {
        await openCaseTab(on(practicePage()), leaseCaseId, '點交與修繕');
        await handover().getByRole('button', { name: /^記錄現場確認：/ }).click();
        await practicePage().getByRole('alertdialog').getByRole('button', { name: '記錄現場確認', exact: true }).click();
        await expect(handover().getByText('已確認', { exact: true }).first()).toBeVisible({ timeout: 60_000 });
      }, { shot: true, gap: '承租人的畫面走不通，由業者記錄現場確認（上一步仍記成失敗）' });
    }

    // ---- 6. 點交證明：業者產出、選專任管理人員、送簽，管理人員簽章後完成 ----
    const certificate = () => practicePage().getByRole('region', { name: '點交證明', exact: true });
    await b.step('6. 業者重新整理案件頁：入住點交已確認，有「點交證明」區', 'screen', async () => {
      await openCaseTab(on(practicePage()), leaseCaseId, '點交與修繕');
      await expect(handover().getByText('已確認').first()).toBeVisible({ timeout: 60_000 });
      await expect(certificate()).toBeVisible({ timeout: 60_000 });
    }, { shot: true });
    await b.step('6. 按「產出點交證明」，選專任管理人員', 'screen', async () => {
      await certificate().getByRole('button', { name: '產出點交證明' }).click();
      await expect(certificate().getByText('待送簽').first()).toBeVisible({ timeout: 60_000 });
      // 租賃代管案件的合約沒有專任管理人員席位，必須在這裡選（#1100）：每個選單依序選第一個可選的人
      const selects = certificate().locator('select');
      await expect(selects.first()).toBeVisible({ timeout: 60_000 });
      for (let round = 0; round < 8; round += 1) {
        let chose = false;
        for (let k = 0; k < (await selects.count()); k += 1) {
          const select = selects.nth(k);
          if ((await select.inputValue()) !== '' || !(await select.isEnabled())) continue;
          const value = await select.evaluate((el) => [...(el as HTMLSelectElement).options].find((o) => o.value && !o.disabled)?.value ?? '');
          if (!value) throw new Error('點交證明的專任管理人員選單沒有可選的人');
          await select.selectOption(value);
          chose = true;
          break; // 選了執業主體之後其他選單才會啟用，重新讀一次
        }
        if (!chose) break;
      }
      await expect(certificate().getByRole('button', { name: '送簽', exact: true }), '選完人之後「送簽」可以按').toBeEnabled({ timeout: 60_000 });
    }, { shot: true, shotId: 'managed-certificate-generated' });
    await b.step('6. 按「送簽」並確認：簽署中', 'screen', async () => {
      await certificate().getByRole('button', { name: '送簽', exact: true }).click();
      await practicePage().getByRole('alertdialog', { name: '確認送簽' }).getByRole('button', { name: '送簽', exact: true }).click();
      await expect(certificate().getByText('簽署中', { exact: true }).first()).toBeVisible({ timeout: 60_000 });
    }, { shot: true, shotId: 'managed-certificate-sent' });
    await b.step('6. 簽署：管理人員簽章，點交證明模擬簽署完成', 'api', async () => {
      const page = practicePage();
      const inspections = await must<{ data: Array<{ record: { id: string; kind: string } }> }>(page, '讀點交紀錄', 'GET', `/api/cases/${leaseCaseId}/inspections`);
      const inspectionId = inspections.data.find((v) => v.record.kind === 'move_in')?.record.id;
      if (!inspectionId) throw new Error('找不到入住點交紀錄');
      const certificates = await must<{ data: Array<{ id: string; state: string }> }>(page, '讀點交證明', 'GET', `/api/cases/${leaseCaseId}/inspections/${inspectionId}/certificates`);
      const signing = certificates.data.find((c) => c.state === 'signing');
      if (!signing) throw new Error(`沒有簽署中的點交證明：${JSON.stringify(certificates.data).slice(0, 200)}`);
      await must(page, '模擬點交證明簽署完成', 'POST', `/api/cases/${leaseCaseId}/inspections/${inspectionId}/certificates/${signing.id}/simulate`, { data: { event: 'completed' } });
    }, { gap: '模擬簽署（POST /api/cases/<案件>/inspections/<點交>/certificates/<證明>/simulate）' });
    await b.step('6. 業者的案件頁：點交證明已完成', 'screen', async () => {
      await openCaseTab(on(practicePage()), leaseCaseId, '點交與修繕');
      await expect(certificate().getByText('全部簽署人已完成簽署。')).toBeVisible({ timeout: 60_000 });
      await expect(certificate().getByText('已完成', { exact: true }).first()).toBeVisible();
    }, { shot: true, shotId: 'managed-certificate-completed' });
  });
});

// 彙整：寫摘要與結果檔；任何一步失敗或缺必備截圖，這個測試失敗
test('委託代管：彙整摘要，每一步都通過，截圖都在', async () => {
  test.setTimeout(60_000);
  mkdirSync(OUT, { recursive: true });
  const snapshots = existsSync(RESULTS_DIR)
    ? readdirSync(RESULTS_DIR).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(readFileSync(path.join(RESULTS_DIR, f), 'utf8')))
    : [];
  const all = fromSnapshots(snapshots);
  const observed: Array<{ step: string; text: string }> = existsSync(OBSERVED)
    ? readFileSync(OBSERVED, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line))
    : [];
  const apiSteps = all.steps().filter((s: { mode: string; ok: boolean }) => s.mode === 'api');
  const notes = [
    '資料準備走 API（步驟的方式欄標明）：屋主與業者的組織、代管業別核對、專任管理人員的證書與任職核對',
    '簽署走模擬：委託管理與租賃的契約書用 POST /api/mock/advance，點交證明用 .../certificates/<證明>/simulate；沒有對點點簽發任何請求',
    '申請連結的網址畫面不顯示（#980），從「產生申請連結」送出的請求回應讀出連結路徑，屋主用瀏覽器開它',
    `用 API 的步驟：${apiSteps.length === 0 ? '沒有' : apiSteps.map((s: { n: number; label: string }) => `第 ${s.n} 步「${s.label}」`).join('；')}`,
  ];
  let summary = renderWalkthroughSummary(all, {
    target: 'local',
    commit: process.env.WALK_COMMIT?.slice(0, 9) ?? process.env.GITHUB_SHA?.slice(0, 9) ?? '',
    title: '委託代管走查：從屋主登錄物件到業者完成點交證明',
    businesses: [BUSINESS],
    requiredShots: REQUIRED,
    notes,
  });
  if (observed.length > 0) summary += `\n### 畫面觀察\n\n${observed.map((o) => `- ${o.step}：${o.text.replaceAll('|', '\\|')}`).join('\n')}\n`;
  writeFileSync(path.join(OUT, 'summary.md'), summary);
  writeFileSync(path.join(OUT, 'results.json'), JSON.stringify({ businesses: all.businesses(), steps: all.steps() }, null, 2));
  console.log(summary);
  const failed = all.steps().filter((s: { ok: boolean }) => !s.ok).map((s: { n: number; label: string }) => `第 ${s.n} 步「${s.label}」`);
  expect(all.businesses().length, '委託代管有執行').toBe(1);
  expect(failed, '失敗的步驟').toEqual([]);
  expect(missingShots(all.steps(), REQUIRED, [BUSINESS]).map((m: { description: string }) => m.description), '缺少的截圖').toEqual([]);
});
