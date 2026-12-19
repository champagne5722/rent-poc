import { expect, test, type Browser, type Page } from '@playwright/test';
import { FILLED_MASTER_ANNEXES } from '../../src/lib/master-lease-annex/filled.fixture';
import { LETTING } from '../../src/lib/letting-mandate/fixtures';
import { defaultManagementStatusAnnex, defaultStatusAnnex } from '../../src/lib/status-annex';
import { READY_FIELDS, uniqueSuffix } from '../helpers/api';
import {
  acceptedRequest,
  addPractitioner,
  advanceContract,
  assignPractitioner,
  blankPdf,
  brokerEmploymentId,
  call,
  deliverReview,
  managerEmploymentId,
  must,
  ownerProperty,
  pdfPageCount,
  practitionerSeat,
  sendContract,
  signBox,
  startOwner,
  startPractice,
  taipeiDate,
  type Actor,
  type PracticeActor,
} from '../helpers/business';
import { clickToUrl, clickUntil, reload, visit } from '../helpers/ui';

const EDIT_URL = /\/contracts\/[^/]+\/edit$/;

// 五種業務的端到端測試（#857，地圖 #845）：租賃、委託管理、包租、轉租、委託租賃，另有租賃的仲介成交。
// 每一條都從正式入口開始，走到案件生效。資料準備（登入、組織、業別與證書核對、物件核對、申請的接受）走 API；
// 被測的行為走畫面，或走與畫面相同的 API。簽署走 mock 模式（/api/mock/advance），不呼叫點點簽。
// 需要示範資料第二批（#856）才走得到的步驟，在對應的測試裡用 test.fixme 標出，並寫明缺哪筆資料。
// 日期都相對於今天計算，不寫死年份。

test.use({ storageState: { cookies: [], origins: [] } });
test.describe.configure({ mode: 'default' });

let owner: Actor;
let practice: PracticeActor;
let managerId: string;
let brokerId: string;
let sfx: string;

test.beforeAll(async ({ browser }) => {
  test.setTimeout(600_000);
  sfx = uniqueSuffix();
  owner = await startOwner(browser, 'five');
  // 一家業者三個業別，專任人員：租賃住宅管理人員與不動產經紀人
  practice = await startPractice(browser, { tag: 'five', kinds: ['management', 'master_lease', 'brokerage'] });
  await addPractitioner(browser, practice, 'rental_housing_manager');
  await addPractitioner(browser, practice, 'real_estate_broker');
  managerId = await managerEmploymentId(practice);
  brokerId = await brokerEmploymentId(practice);
});

test.afterAll(async () => {
  for (const actor of [owner, practice]) await actor?.context.close().catch(() => undefined);
});

/** 合約頁、案件頁的網址取出 ID。 */
function lastId(url: string, pattern: RegExp): string {
  const matched = url.match(pattern);
  if (!matched) throw new Error(`網址不符：${url}`);
  return matched[1];
}

async function caseIdOfContract(page: Page, contractId: string): Promise<string> {
  const body = await must<{ data: { case_id?: string } }>(page, '讀合約', 'GET', `/api/contracts/${contractId}`);
  if (body.data.case_id) return body.data.case_id;
  // 合約的回應沒有案件編號時，從案件列表找掛著這份合約的案件
  const list = await must<{ data: Array<{ id: string }> }>(page, '案件列表', 'GET', '/api/cases');
  for (const row of list.data) {
    const detail = await must<{ data: { contracts: Array<{ id: string }> } }>(page, '讀案件', 'GET', `/api/cases/${row.id}`);
    if (detail.data.contracts.some((c) => c.id === contractId)) return row.id;
  }
  throw new Error(`找不到合約 ${contractId} 所屬的案件`);
}

async function caseDetail(page: Page, caseId: string): Promise<{ case: { state: string }; [key: string]: any }> { // eslint-disable-line @typescript-eslint/no-explicit-any
  return (await must<{ data: { case: { state: string } } }>(page, '讀案件', 'GET', `/api/cases/${caseId}`)).data;
}


/** 這個物件上、草稿狀態的案件與它的合約。畫面導向失敗時用它找回剛建好的草稿。 */
async function draftContractOf(page: Page, propertyId: string): Promise<{ caseId: string; contractId: string }> {
  const list = await must<{ data: Array<{ id: string }> }>(page, '案件列表', 'GET', '/api/cases');
  for (const row of list.data) {
    const detail = await caseDetail(page, row.id);
    if (detail.case.state === 'draft' && JSON.stringify(detail).includes(propertyId)) {
      const contract = (detail.contracts as Array<{ id: string }>)[0];
      if (contract) return { caseId: row.id, contractId: contract.id };
    }
  }
  throw new Error(`找不到物件 ${propertyId} 的草稿案件`);
}

const caseStateOf = async (page: Page, caseId: string) => (await caseDetail(page, caseId)).case.state;

// ---------------------------------------------------------------------------
// 1. 租賃（自管）

test('租賃：屋主從物件建立案件、擬約、送簽，簽完後案件生效', async ({ browser }) => {
  test.setTimeout(480_000);
  const page = owner.page;
  const property = await ownerProperty(browser, owner, `E2E 租賃物件 ${sfx}`);

  // 入口：已核對物件的詳情頁「建立租賃案件」
  await visit(page, `/properties/${property.id}`);
  await clickUntil(page.getByRole('button', { name: '建立租賃案件' }), page.getByRole('button', { name: /下一步/ }));
  await clickToUrl(page, page.getByRole('button', { name: /下一步/ }), EDIT_URL);
  const contractId = lastId(page.url(), /\/contracts\/([^/]+)\/edit$/);
  const caseId = await caseIdOfContract(page, contractId);
  expect(await caseStateOf(page, caseId)).toBe('draft');

  // 擬約：欄位與簽署區。簽名框要在 PDF 上拖曳放置，測試直接用 API 備好
  await must(page, '補欄位與簽署區', 'PUT', `/api/contracts/${contractId}`, {
    data: {
      fields: { ...READY_FIELDS, startDate: taipeiDate(0), endDate: taipeiDate(364) },
      signature_fields: [
        { id: 'f1', signer: 'party_a', page: 0, x: 0.6, y: 0.8, ...signBox },
        { id: 'f2', signer: 'party_b', page: 0, x: 0.1, y: 0.8, ...signBox },
      ],
    },
  });
  await deliverReview(page, contractId);

  // 送簽：精靈最後一步「確認送簽」
  await visit(page, `/contracts/${contractId}/edit`);
  await clickUntil(page.getByRole('button', { name: /確認送簽/ }), page.getByRole('button', { name: '模擬承租人簽署' }));
  await page.waitForURL(new RegExp(`/contracts/${contractId}$`));
  expect(await caseStateOf(page, caseId)).toBe('signing');

  // 簽署服務商回報全員簽完：案件生效
  await advanceContract(page, contractId, 'completed');
  expect(await caseStateOf(page, caseId)).toBe('active');
  await visit(page, `/cases/${caseId}`);
  await expect(page.getByText('生效中').first()).toBeVisible();
});

// ---------------------------------------------------------------------------
// 2. 委託管理

test('委託管理：屋主送出申請，業者接受後擬約，委託人填聯絡資料，簽完後案件生效', async ({ browser }) => {
  test.setTimeout(600_000);
  const pp = practice.page;
  const op = owner.page;
  const property = await ownerProperty(browser, owner, `E2E 委託管理物件 ${sfx}`);
  const { requestId } = await acceptedRequest(owner, practice, { kind: 'management', property, employmentId: managerId });

  // 入口：申請詳情的「擬定委託管理合約」
  await visit(pp, `/requests/${requestId}`);
  await expect(pp.getByText('下一步是擬定契約')).toBeVisible();
  await clickToUrl(pp, pp.getByRole('button', { name: '擬定委託管理合約' }), EDIT_URL);
  await pp.waitForURL(/\/contracts\/[^/]+\/edit$/);
  const contractId = lastId(pp.url(), /\/contracts\/([^/]+)\/edit$/);
  const caseId = await caseIdOfContract(pp, contractId);
  expect(await caseStateOf(pp, caseId)).toBe('draft');

  // 擬約：委託項目、專任管理人員、契約欄位
  const items = await must<{ data: { items: Array<{ propertyId: string }> } }>(pp, '委託項目', 'GET', `/api/contracts/${contractId}/mandate-items`);
  const unitId = items.data.items[0].propertyId;
  await must(pp, '勾選委託範圍', 'PUT', `/api/contracts/${contractId}/mandate-items`, { data: { items: [{ propertyId: unitId, scopes: ['repair', 'handover'] }] } });
  const seat = await practitionerSeat(pp, contractId, (rule) => rule.endsWith('.practitioner'));
  await assignPractitioner(pp, contractId, seat);
  const annex = defaultManagementStatusAnnex();
  await must(pp, '補契約欄位', 'PUT', `/api/contracts/${contractId}`, {
    data: {
      fields: {
        termStart: taipeiDate(0),
        termEnd: taipeiDate(364),
        feeMode: 'rent_percentage',
        feeValue: 8,
        mandatary: { representative: '陳代表', registeredAddress: '台北市信義區某路 2 號', phone: '0223456789' },
        manager: { mailingAddress: '台北市信義區某路 2 號', phone: '0223456789' },
        managementTerms: { feePeriodMonths: 1, feePayDay: 5, feePayMethods: ['other'], feeOtherNote: '現金給付', dunningDays: 7, optionalItems: [], reviewDays: 3 },
        units: { [unitId]: { hasEncumbrance: false, hasSeizure: false, range: 'whole' } },
        statusAnnex: { ...annex, rows: annex.rows.map((row) => ({ ...row, status: 'normal' as const })) },
      },
    },
  });

  // 委託人的戶籍地址、通訊地址與電話只由委託人自己填：屋主組織的帳號走案件頁的同一支 API
  await must(op, '委託人填聯絡資料', 'PUT', `/api/cases/${caseId}/mandator-contact`, {
    data: { registeredAddress: '台北市中正區某路 1 號', mailingAddress: '台北市中正區某路 2 號', phone: '0912-345-678' },
  });

  // 簽署區：本文三個席位，專任管理人員在現況確認附件頁也要有框
  const pages = await pdfPageCount(pp, contractId);
  const box = (slot: string, signer: 'party_a' | 'party_b' | 'practitioner', pageNo: number, n: number) => ({
    id: `${slot}-${pageNo}-${n}`, signer, slot, page: pageNo, x: 0.1 + n * 0.2, y: 0.8, ...signBox,
  });
  await must(pp, '補簽署區', 'PUT', `/api/contracts/${contractId}`, {
    data: {
      signature_fields: [
        box('management.managed.party_a', 'party_a', pages - 2, 0),
        box('management.managed.practitioner', 'practitioner', pages - 2, 1),
        box('management.managed.party_b', 'party_b', pages - 2, 2),
        box('management.managed.practitioner', 'practitioner', pages - 1, 1),
      ],
    },
  });
  await deliverReview(pp, contractId);
  await sendContract(pp, contractId);
  expect(await caseStateOf(pp, caseId)).toBe('signing');

  await advanceContract(pp, contractId, 'completed');
  expect(await caseStateOf(pp, caseId)).toBe('active');
  // 屋主也讀得到案件，狀態一致
  expect(await caseStateOf(op, caseId)).toBe('active');
  await visit(pp, `/cases/${caseId}`);
  await expect(pp.getByText('生效中').first()).toBeVisible();
  await visit(op, `/owner/cases/${caseId}`);
  await expect(op.getByText('生效中').first()).toBeVisible();
});

// ---------------------------------------------------------------------------
// 3. 包租與 4. 轉租

/** 包租案件的狀態與文件：案件頁的「其他簽署文件」。 */
async function openCase(page: Page, caseId: string): Promise<void> {
  await visit(page, `/cases/${caseId}`);
  await expect(page.getByText('案件成員').first()).toBeVisible({ timeout: 60_000 });
}

const CONSENT_NAME = '附件二 轉租同意確認書';

/** 案件頁的「模擬目前的簽署人簽署」：按下後案件頁重新讀取，慢的時候輪詢案件狀態，不靠畫面更新的時間。 */
async function signConsent(page: Page, caseId: string): Promise<void> {
  await expect(async () => {
    if ((await caseStateOf(page, caseId)) === 'active') return;
    await openCase(page, caseId);
    await page.getByRole('button', { name: '模擬目前的簽署人簽署' }).click({ timeout: 10_000 });
    await expect.poll(() => caseStateOf(page, caseId), { timeout: 30_000 }).toBe('active');
  }).toPass({ timeout: 150_000 });
  await openCase(page, caseId);
  await expect(page.getByRole('link', { name: `下載${CONSENT_NAME}` })).toBeVisible({ timeout: 30_000 });
}

/** 包租案件生效的前置：業者接受申請、擬約、送簽，契約書已完成但附件二還沒簽。 */
async function masterLeaseUntilConsentPending(browser: Browser, label: string) {
  const pp = practice.page;
  const property = await ownerProperty(browser, owner, `E2E ${label} ${sfx}`);
  const { requestId, practicePropertyId } = await acceptedRequest(owner, practice, { kind: 'master_lease', property, employmentId: managerId });

  // 入口：申請詳情，租賃單位那一列的「擬定包租合約」
  await visit(pp, `/requests/${requestId}`);
  await clickUntil(pp.getByRole('link', { name: /擬定包租合約/ }).first(), pp.getByRole('button', { name: /下一步/ }));
  await clickToUrl(pp, pp.getByRole('button', { name: /下一步/ }), EDIT_URL);
  const contractId = lastId(pp.url(), /\/contracts\/([^/]+)\/edit$/);
  const caseId = await caseIdOfContract(pp, contractId);

  const seat = await practitionerSeat(pp, contractId);
  await assignPractitioner(pp, contractId, seat);
  const box = { page: 0, x: 0.1, y: 0.1, ...signBox };
  await must(pp, '補包租契約欄位', 'PUT', `/api/contracts/${contractId}`, {
    data: {
      fields: { startDate: taipeiDate(0), endDate: taipeiDate(3 * 365), rent: 30000, deposit: 60000, payDay: 5, ...FILLED_MASTER_ANNEXES, contractDate: taipeiDate(0) },
      signature_fields: [
        { id: 'a', signer: 'party_a', ...box },
        { id: 'b', signer: 'party_b', ...box, y: 0.3 },
        { id: 'p', signer: 'practitioner', slot: seat.ruleId, ...box, y: 0.5 },
      ],
    },
  });
  return { property, requestId, practicePropertyId, contractId, caseId };
}

test('包租：契約書與轉租同意兩項都完成後才生效，並自動登錄出租權源', async ({ browser }) => {
  test.setTimeout(600_000);
  const pp = practice.page;
  const { property, practicePropertyId, contractId, caseId } = await masterLeaseUntilConsentPending(browser, '包租物件');
  expect(property.id).toBeTruthy();

  // 送簽：契約書與附件二同一個動作送出
  await sendContract(pp, contractId);
  await openCase(pp, caseId);
  await expect(pp.getByText(CONSENT_NAME).first()).toBeVisible();
  expect(await caseStateOf(pp, caseId)).toBe('signing');

  // 契約書先完成：只有一項完成，案件仍在簽署中，轉租同意還沒登錄所以不能建轉租案件
  await advanceContract(pp, contractId, 'completed');
  expect(await caseStateOf(pp, caseId)).toBe('signing');
  const early = await call(pp, 'POST', '/api/contracts', { data: { property_id: practicePropertyId, case_kind: 'sublease' } });
  expect(early.status).toBe(409);

  // 附件二簽完：案件生效
  await openCase(pp, caseId);
  await signConsent(pp, caseId);
  await reload(pp);
  await expect(pp.getByText('生效中').first()).toBeVisible();

  // 出租權源已自動登錄：同一個租賃單位的轉租案件建得起來，送簽預覽沒有「沒有轉租同意」的原因
  const sub = await must<{ data: { id: string } }>(pp, '建立轉租草稿', 'POST', '/api/contracts', { data: { property_id: practicePropertyId, case_kind: 'sublease' } });
  const preview = await must<{ data: { evaluation: { reasons: Array<{ code: string }> } } }>(pp, '送簽預覽', 'GET', `/api/contracts/${sub.data.id}/practitioners`);
  expect(preview.data.evaluation.reasons.map((r) => r.code)).not.toContain('no_sublease_consent');
  expect(preview.data.evaluation.reasons.map((r) => r.code)).not.toContain('no_valid_master_lease');
});

/** 包租案件走到生效：送簽、契約書完成、附件二簽完。 */
async function masterLeaseActive(browser: Browser, label: string) {
  const pp = practice.page;
  const made = await masterLeaseUntilConsentPending(browser, label);
  await sendContract(pp, made.contractId);
  await advanceContract(pp, made.contractId, 'completed');
  await signConsent(pp, made.caseId);
  return made;
}

test('轉租：包租生效後建立，簽完後通知出租人', async ({ browser }) => {
  test.setTimeout(720_000);
  const pp = practice.page;
  const master = await masterLeaseActive(browser, '轉租物件');

  // 入口：包租業者的物件詳情「建立轉租案件」
  await visit(pp, `/properties/${master.practicePropertyId}`);
  // 這家業者對這個物件能建的案件種類不只一種，入口是下拉選單
  await clickUntil(pp.getByRole('button', { name: '建立案件' }), pp.getByRole('menuitem', { name: '建立轉租案件' }));
  await pp.getByRole('menuitem', { name: '建立轉租案件' }).click();
  await expect(pp.getByRole('button', { name: /下一步/ })).toBeVisible({ timeout: 120_000 });
  await clickToUrl(pp, pp.getByRole('button', { name: /下一步/ }), EDIT_URL);
  const contractId = lastId(pp.url(), /\/contracts\/([^/]+)\/edit$/);
  const caseId = await caseIdOfContract(pp, contractId);
  expect(await caseStateOf(pp, caseId)).toBe('draft');

  // 擬約：次承租人、租期在包租期間內、現況確認附件、專任管理人員與簽署區
  const seat = await practitionerSeat(pp, contractId);
  await assignPractitioner(pp, contractId, seat);
  const annex = defaultStatusAnnex();
  await must(pp, '補轉租欄位', 'PUT', `/api/contracts/${contractId}`, {
    data: {
      fields: {
        tenantName: '李小姐',
        tenantEmail: `sub-tenant-${sfx}@example.com`,
        startDate: taipeiDate(1),
        endDate: taipeiDate(365),
        rent: 20000,
        deposit: 40000,
        payDay: 5,
        // 轉租合約的租賃範圍與次承租人通訊地址放在 terms
        terms: { scope: 'whole', partyB: { mailingAddress: '台北市士林區某路 3 號' } },
        statusAnnex: { ...annex, rows: annex.rows.map((row) => ({ ...row, status: 'normal' as const })) },
      },
    },
  });
  const pages = await pdfPageCount(pp, contractId);
  const prefix = seat.ruleId.replace(/\.[^.]+$/, '');
  const field = (suffix: string, signer: 'party_a' | 'party_b' | 'practitioner', pageNo: number, n: number) => ({
    id: `${suffix}-${pageNo}-${n}`, signer, slot: `${prefix}.${suffix}`, page: pageNo, x: 0.1 + n * 0.2, y: 0.8, ...signBox,
  });
  await must(pp, '補簽署區', 'PUT', `/api/contracts/${contractId}`, {
    data: {
      signature_fields: [
        field('party_a', 'party_a', 0, 0),
        field('practitioner', 'practitioner', 0, 1),
        field('party_b', 'party_b', 0, 2),
        field('practitioner', 'practitioner', pages - 1, 1),
      ],
    },
  });
  await deliverReview(pp, contractId);
  await sendContract(pp, contractId);
  expect(await caseStateOf(pp, caseId)).toBe('signing');

  // 簽完：轉租案件生效，平台通知出租人（屋主）
  await advanceContract(pp, contractId, 'completed');
  expect(await caseStateOf(pp, caseId)).toBe('active');
  const notice = await must<{ data: { applicable: boolean; hasOwner: boolean; notices: Array<{ recipientEmail: string; subject: string }> } }>(
    pp,
    '通知出租人的狀態',
    'GET',
    `/api/cases/${caseId}/sublease-owner-notice`,
  );
  expect(notice.data.applicable).toBe(true);
  expect(notice.data.hasOwner).toBe(true);
  expect(notice.data.notices.length).toBeGreaterThan(0);
  expect(notice.data.notices[0].recipientEmail).toBe(owner.email);
  expect(notice.data.notices[0].subject).toContain('轉租通知');
  await openCase(pp, caseId);
  await expect(pp.getByText('生效中').first()).toBeVisible();
});

test.fixme('轉租：生效時把轉租同意附給承租人', async () => {
  // 缺的功能，不是缺的資料：案件模型在轉租契約書上宣告 enclosedCopies: ['master_lease.sublease_consent']
  //（src/lib/case-model/definitions/sublease.ts），但承租人端沒有讀取轉租同意副本的畫面或下載，
  // 轉租契約書的 PDF 也沒有附上它（src/app/api/contracts/[id]/pdf/route.ts 只在紙本包租契約書附附件二）。
  // 補上之後，這裡改成：承租人登入，在自己的案件頁看到並下載轉租同意確認書。
});

// ---------------------------------------------------------------------------
// 5. 委託租賃與租賃的仲介成交

/** 委託租賃案件：業者接受申請、擬約、送簽。回傳還沒簽完的狀態。 */
async function lettingMandateDrafted(browser: Browser, label: string) {
  const pp = practice.page;
  const property = await ownerProperty(browser, owner, `E2E ${label} ${sfx}`);
  const accepted = await acceptedRequest(owner, practice, { kind: 'letting_mandate', property, employmentId: brokerId });

  // 入口：申請詳情，租賃單位那一列的「擬定委託租賃合約」
  await visit(pp, `/requests/${accepted.requestId}`);
  const draftButton = pp.getByRole('button', { name: /擬定委託租賃合約/ }).first();
  // dev server 第一次編譯建約精靈時，頁面的程式碼載入會中斷，畫面退回申請頁，但案件與合約已經建好。這時用 API 找出草稿合約，直接開編輯頁
  await expect(async () => {
    if (!EDIT_URL.test(pp.url()) && (await draftButton.isVisible())) await draftButton.click({ timeout: 5_000 });
    await pp.waitForURL(EDIT_URL, { timeout: 30_000 });
  }).toPass({ timeout: 90_000 }).catch(() => undefined);
  if (!EDIT_URL.test(pp.url())) {
    const found = await draftContractOf(pp, accepted.practicePropertyId);
    await visit(pp, `/contracts/${found.contractId}/edit`);
  }
  await expect(pp.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 120_000 });
  const contractId = lastId(pp.url(), /\/contracts\/([^/]+)\/edit$/);
  const caseId = await caseIdOfContract(pp, contractId);

  const seat = await practitionerSeat(pp, contractId);
  await assignPractitioner(pp, contractId, seat);
  const box = { page: 1, x: 0.1, y: 0.1, ...signBox };
  await must(pp, '補委託租賃契約欄位', 'PUT', `/api/contracts/${contractId}`, {
    data: {
      fields: { ...LETTING, termStart: taipeiDate(0), termEnd: taipeiDate(180) },
      signature_fields: [
        { id: 'a', signer: 'party_a', ...box },
        { id: 'p', signer: 'practitioner', slot: seat.ruleId, ...box, y: 0.3 },
        { id: 'b', signer: 'party_b', ...box, y: 0.5 },
      ],
    },
  });
  await deliverReview(pp, contractId);
  return { property, ...accepted, contractId, caseId };
}

/** 委託租賃案件走到生效。 */
async function lettingMandateActive(browser: Browser, label: string) {
  const made = await lettingMandateDrafted(browser, label);
  await sendContract(practice.page, made.contractId);
  await advanceContract(practice.page, made.contractId, 'completed');
  expect(await caseStateOf(practice.page, made.caseId)).toBe('active');
  return made;
}

test('委託租賃：生效後經紀業者才能刊登', async ({ browser }) => {
  test.setTimeout(600_000);
  const pp = practice.page;
  const made = await lettingMandateDrafted(browser, '委託租賃物件');
  const listing = { title: 'E2E 委託租賃刊登', rent: 18000, deposit: 36000, marked_lat: 25.0337, marked_lng: 121.5435 };

  // 案件還在草稿：經紀業者沒有刊登權，畫面寫明原因，API 回 409
  await visit(pp, `/properties/${made.practicePropertyId}`);
  await expect(pp.getByText('包租案件或委託租賃案件生效後，才能刊登').first()).toBeVisible();
  const before = await call(pp, 'POST', `/api/properties/${made.practicePropertyId}/listing`, { data: listing });
  expect(before.status).toBe(409);
  expect(before.body.code).toBe('lister_not_allowed');

  // 送簽、簽完：案件生效，申請完成
  await sendContract(pp, made.contractId);
  expect(await caseStateOf(pp, made.caseId)).toBe('signing');
  const during = await call(pp, 'POST', `/api/properties/${made.practicePropertyId}/listing`, { data: listing });
  expect(during.status).toBe(409);
  await advanceContract(pp, made.contractId, 'completed');
  expect(await caseStateOf(pp, made.caseId)).toBe('active');

  // 生效後：畫面不再寫沒有刊登權，經紀業者建立刊登並指定經紀人發布
  await visit(pp, `/properties/${made.practicePropertyId}`);
  await expect(pp.getByText('包租案件或委託租賃案件生效後，才能刊登')).toHaveCount(0);
  const created = await must<{ data: { id: string } }>(pp, '建立刊登', 'POST', `/api/properties/${made.practicePropertyId}/listing`, { data: listing });
  const withoutBroker = await call(pp, 'POST', `/api/listings/${created.data.id}/publish`);
  expect(withoutBroker.status).toBe(409);
  expect(withoutBroker.body.code).toBe('broker_required');
  await must(pp, '發布刊登', 'POST', `/api/listings/${created.data.id}/publish`, { data: { broker_employment_id: brokerId } });
  const latest = await must<{ data: { status: string } }>(pp, '讀刊登', 'GET', `/api/properties/${made.practicePropertyId}/listing`);
  expect(latest.data.status).toBe('published');
});

test('租賃（仲介成交）：經紀人與出租人、承租人簽完不動產說明書，租賃契約書才能送簽，簽完案件生效', async ({ browser }) => {
  test.setTimeout(720_000);
  const pp = practice.page;
  const op = owner.page;
  const mandate = await lettingMandateActive(browser, '仲介成交物件');

  // 屋主在同一個租賃單位建租賃案件：居間由平台帶入，使用者不能勾
  await visit(op, `/properties/${mandate.property.id}`);
  await clickUntil(op.getByRole('button', { name: '建立租賃案件' }), op.getByRole('button', { name: /下一步/ }));
  await clickToUrl(op, op.getByRole('button', { name: /下一步/ }), EDIT_URL);
  const contractId = lastId(op.url(), /\/contracts\/([^/]+)\/edit$/);
  const leaseCaseId = await caseIdOfContract(op, contractId);
  const draft = await must<{ data: { fields: { routing: { brokerMediated: boolean } } } }>(op, '讀租約草稿', 'GET', `/api/contracts/${contractId}`);
  expect(draft.data.fields.routing.brokerMediated).toBe(true);
  await must(op, '補租約欄位', 'PUT', `/api/contracts/${contractId}`, {
    data: {
      fields: { ...READY_FIELDS, landlordEmail: owner.email, startDate: taipeiDate(0), endDate: taipeiDate(364) },
      signature_fields: [
        { id: 'f1', signer: 'party_a', page: 0, x: 0.6, y: 0.8, ...signBox },
        { id: 'f2', signer: 'party_b', page: 0, x: 0.1, y: 0.8, ...signBox },
        // 仲介成交：經紀人在租約簽署區也有一格（席位 lease.broker）
        { id: 'f3', signer: 'practitioner', slot: 'lease.broker', page: 0, x: 0.35, y: 0.8, ...signBox },
      ],
    },
  });

  // 說明書沒完成：租約不能送簽
  const early = await call(op, 'POST', `/api/contracts/${contractId}/send`);
  expect(early.status).toBe(409);
  expect(early.body.code).toBe('disclosure_required');

  // 經紀業者在自己的委託租賃案件指派經紀人、上傳說明書
  await must(pp, '指派經紀人', 'PUT', `/api/cases/${mandate.caseId}/brokering/${leaseCaseId}/broker`, { data: { employment_id: brokerId } });
  await must(pp, '上傳不動產說明書', 'POST', `/api/cases/${mandate.caseId}/brokering/${leaseCaseId}/disclosure`, {
    multipart: { file: { name: '不動產說明書.pdf', mimeType: 'application/pdf', buffer: await blankPdf() } },
  });

  // 屋主送簽說明書，依序簽署：經紀人、出租人、承租人
  await must(op, '送簽不動產說明書', 'POST', `/api/cases/${leaseCaseId}/documents/property-disclosure/send`);
  await openCase(op, leaseCaseId);
  await expect(op.getByText('不動產說明書').first()).toBeVisible();
  // mock 模式的「模擬目前的簽署人簽署」每按一次推進一位簽署人，簽完為止（不寫死人數）
  await expect(async () => {
    await openCase(op, leaseCaseId);
    if (await op.getByRole('link', { name: '下載不動產說明書' }).isVisible()) return;
    await op.getByRole('button', { name: '模擬目前的簽署人簽署' }).click({ timeout: 10_000 });
    await expect(op.getByRole('link', { name: '下載不動產說明書' })).toBeVisible({ timeout: 20_000 }).catch(() => undefined);
    await openCase(op, leaseCaseId);
    await expect(op.getByRole('link', { name: '下載不動產說明書' })).toBeVisible({ timeout: 5_000 });
  }).toPass({ timeout: 180_000 });
  await expect(op.getByRole('link', { name: '下載不動產說明書' })).toBeVisible();
  // 說明書完成不代表案件生效：契約書還沒簽
  expect(await caseStateOf(op, leaseCaseId)).toBe('signing');

  // 租約補完交付日，送簽、簽完，案件生效
  await deliverReview(op, contractId);
  await sendContract(op, contractId);
  await advanceContract(op, contractId, 'completed');
  expect(await caseStateOf(op, leaseCaseId)).toBe('active');
});

