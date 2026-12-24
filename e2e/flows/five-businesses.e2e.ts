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
  createDraft,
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
import { newUserContext, signIn } from '../baseline/session';
import { reload, visit } from '../helpers/ui';

// 五種業務的端到端測試（#857，地圖 #845）：租賃、委託管理、包租、轉租、委託租賃，另有租賃的仲介成交。
// 每一條都從正式入口開始，走到案件生效。資料準備（登入、組織、業別與證書核對、物件核對、申請的接受）走 API；
// 被測的行為走畫面，或走與畫面相同的 API。簽署走 mock 模式（/api/mock/advance），不呼叫點點簽。
// 附件二與不動產說明書的簽署事件走 API（畫面沒有模擬簽署按鈕，#982）；刊登區、案件成員走新版畫面，選擇器用畫面文字（#969）。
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

async function caseDetail(page: Page, caseId: string): Promise<{ case: { state: string }; [key: string]: any }> { // eslint-disable-line @typescript-eslint/no-explicit-any
  return (await must<{ data: { case: { state: string } } }>(page, '讀案件', 'GET', `/api/cases/${caseId}`)).data;
}


const caseStateOf = async (page: Page, caseId: string) => (await caseDetail(page, caseId)).case.state;

// ---------------------------------------------------------------------------
// 1. 租賃（自管）

test('租賃：屋主從物件建立案件、擬約、送簽，簽完後案件生效', async ({ browser }) => {
  test.setTimeout(480_000);
  const page = owner.page;
  const property = await ownerProperty(browser, owner, `E2E 租賃物件 ${sfx}`);

  // 建立：已核對物件的租賃案件與草稿。新版的建立入口（#946）做好前走與畫面相同的 API（#955）
  const { contractId, caseId } = await createDraft(page, { case_kind: 'lease', property_id: property.id });
  expect(await caseStateOf(page, caseId)).toBe('draft');

  // 案件成員：出租人（屋主組織的管理員）在案件頁加入共同承租人，加入後出現在案件成員區，案件也記下這位成員
  await addCoLesseeOnScreen(page, caseId, { name: `共同承租人${sfx}`, email: `co-lessee-${sfx}@example.com` });

  // 擬約：欄位與簽署區。簽名框要在 PDF 上拖曳放置，測試直接用 API 備好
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
  await deliverReview(page, contractId);

  // 送簽：新版的送簽操作（#945）做好前走與畫面相同的 API（#955）
  await sendContract(page, contractId);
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

  // 申請詳情寫出下一步是擬定契約；擬約的按鈕接到新版的建立入口（#946）之前，走與按鈕相同的 API（#955）
  await visit(pp, `/requests/${requestId}`);
  await expect(pp.getByText('下一步是擬定契約')).toBeVisible();
  const { contractId, caseId } = await createDraft(pp, { case_kind: 'management', request_id: requestId });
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
        units: { [unitId]: { lotNo: '示範段 1 地號', totalArea: 45.5, mainBuilding: '五層 45.5 平方公尺，用途住家', hasParking: false, hasEncumbrance: false, hasSeizure: false, range: 'whole' } },
        statusAnnex: { ...annex, rows: annex.rows.map((row) => ({ ...row, status: 'normal' as const, note: row.id === 'layout' || row.id === 'parking' || row.id === 'bylaws' || row.id === 'fees' || row.id === 'equipment' ? '示範內容：依現況記載' : '' })) },
      },
    },
  });

  // 委託人的戶籍地址、通訊地址與電話只由委託人自己填：屋主組織的帳號走案件頁的同一支 API
  await must(op, '委託人填聯絡資料', 'PUT', `/api/cases/${caseId}/mandator-contact`, {
    // 電子通知的同意也由委託人本人選（#1321），和聯絡資料一起存
    data: { registeredAddress: '台北市中正區某路 1 號', mailingAddress: '台北市中正區某路 2 號', phone: '0912-345-678', electronicNotice: { email: true, platform: true, textVersion: 1 } },
  });

  // 簽署區：本文三個席位，專任管理人員在現況確認附件頁也要有框
  const pages = await pdfPageCount(pp, contractId);
  const box = (slot: string, signer: 'party_a' | 'party_b' | 'practitioner', pageNo: number, n: number) => ({
    id: `${slot}-${pageNo}-${n}`, signer, slot, page: pageNo, x: 0.1 + n * 0.2, y: 0.8, ...signBox,
  });
  await must(pp, '補簽署區', 'PUT', `/api/contracts/${contractId}`, {
    data: {
      signing_method: 'online',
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

/** 開案件頁：新版案件詳情的「文件項目」區出現才算載入完成（#903：舊案件頁的「案件成員」區已移除）。 */
async function openCase(page: Page, caseId: string): Promise<void> {
  await visit(page, `/cases/${caseId}`);
  await expect(page.getByText('文件項目').first()).toBeVisible({ timeout: 60_000 });
}

/** 附件二在新版案件詳情的項目名稱（src/lib/case-model/definitions/master-lease.ts）。 */
const CONSENT_TITLE = '出租人同意轉租範圍、租賃期間及終止租約事由確認書';
/** 不動產說明書在新版案件詳情的項目名稱。 */
const DISCLOSURE_TITLE = '不動產說明書';
/** 承租人端案件頁的名稱（src/components/tenant/TenantEnclosedCopies.tsx）。 */
const SUBLEASE_CONSENT_LABEL = '轉租同意確認書';

type DocumentType = 'sublease_consent' | 'property_disclosure';
const TITLE_OF: Record<DocumentType, string> = { sublease_consent: CONSENT_TITLE, property_disclosure: DISCLOSURE_TITLE };

/** 案件的其他簽署文件（附件二、不動產說明書）。編號與狀態由案件詳情 API 帶出（#903），只用來核對畫面的結果。 */
async function documentOf(page: Page, caseId: string, type: DocumentType): Promise<{ id: string | null; status: string | null }> {
  const detail = await caseDetail(page, caseId);
  const found = (detail.documents as Array<{ type: string; id: string | null; status: string | null }>).find((d) => d.type === type);
  if (!found) throw new Error(`案件 ${caseId} 沒有 ${type} 文件：${JSON.stringify(detail.documents)}`);
  return found;
}

/** 新版案件詳情的文件項目那一列（像子議題的一列）。 */
const itemRow = (page: Page, title: string) => page.getByRole('listitem').filter({ hasText: title });

/**
 * 簽署服務商的簽署事件走 API（POST /api/cases/[id]/documents/[documentId]/advance），畫面沒有模擬簽署按鈕（#982）。
 * 每打一次簽一位簽署人，最後一位簽完時簽署模組自己送完成事件。簽到文件完成為止，不寫死人數；
 * 完成後開新版案件詳情，核對項目寫「已完成」，而且任何環境都沒有模擬按鈕。回傳完成的文件編號。
 */
async function signDocumentViaApi(page: Page, caseId: string, type: DocumentType): Promise<string> {
  const title = TITLE_OF[type];
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const doc = await documentOf(page, caseId, type);
    if (doc.status === 'completed') {
      await openCase(page, caseId);
      await expect(itemRow(page, title)).toContainText('已完成', { timeout: 30_000 });
      await expect(page.getByRole('button', { name: /模擬/ })).toHaveCount(0);
      return doc.id as string;
    }
    if (!doc.id) throw new Error(`${type} 還沒有送簽，不能推進簽署`);
    await openCase(page, caseId);
    await expect(itemRow(page, title)).toContainText('簽署中');
    await expect(page.getByRole('button', { name: /模擬/ })).toHaveCount(0);
    await must(page, `推進 ${type} 簽署`, 'POST', `/api/cases/${caseId}/documents/${doc.id}/advance`, { data: { event: 'signed' } });
  }
  throw new Error(`${type} 簽了 6 次仍沒有完成`);
}

/** 已簽完的文件能下載：新版案件詳情還沒有下載連結（#942 到 #954），先打同一支 API。 */
async function expectDocumentFile(page: Page, caseId: string, documentId: string): Promise<void> {
  const response = await page.request.get(`/api/cases/${caseId}/documents/${documentId}/file`, { timeout: 120_000 });
  expect(response.status()).toBe(200);
  expect((await response.body()).length).toBeGreaterThan(0);
}

/** 附件二簽完：案件生效，已簽檔能下載，新版案件詳情的附件二項目顯示已完成。 */
async function signConsent(page: Page, caseId: string): Promise<void> {
  const documentId = await signDocumentViaApi(page, caseId, 'sublease_consent');
  await expect.poll(() => caseStateOf(page, caseId), { timeout: 30_000 }).toBe('active');
  await expectDocumentFile(page, caseId, documentId);
  await openCase(page, caseId);
  await expect(itemRow(page, CONSENT_TITLE)).toContainText('已完成', { timeout: 30_000 });
}

/** 新版案件詳情的「案件成員」區：加入共同承租人，加入後列在成員區，案件也記下這位成員。 */
async function addCoLesseeOnScreen(page: Page, caseId: string, member: { name: string; email: string }): Promise<void> {
  await openCase(page, caseId);
  const region = page.getByRole('region', { name: '案件成員' });
  await expect(region.getByText(member.name)).toHaveCount(0);
  await region.getByRole('button', { name: '加入共同承租人' }).click();
  const dialog = page.getByRole('dialog', { name: '加入共同承租人' });
  await dialog.getByLabel('姓名').fill(member.name);
  await dialog.getByLabel('Email').fill(member.email);
  await dialog.getByRole('button', { name: '加入', exact: true }).click();
  await expect(region.getByText(member.name)).toBeVisible({ timeout: 30_000 });
  await expect(region.getByText('共同承租人', { exact: true })).toBeVisible();
  const members = (await caseDetail(page, caseId)).members as Array<{ relation: string; email: string }>;
  expect(members.some((m) => m.relation === 'co_lessee' && m.email === member.email)).toBe(true);
}

/** 包租案件生效的前置：業者接受申請、擬約、送簽，契約書已完成但附件二還沒簽。 */
async function masterLeaseUntilConsentPending(browser: Browser, label: string) {
  const pp = practice.page;
  const property = await ownerProperty(browser, owner, `E2E ${label} ${sfx}`);
  const { requestId, practicePropertyId } = await acceptedRequest(owner, practice, { kind: 'master_lease', property, employmentId: managerId });

  // 建立：業者持有的物件與來源申請的包租案件。新版的建立入口（#946）做好前走與畫面相同的 API（#955）
  const { contractId, caseId } = await createDraft(pp, { case_kind: 'master_lease', property_id: practicePropertyId, request_id: requestId });

  const seat = await practitionerSeat(pp, contractId);
  await assignPractitioner(pp, contractId, seat);
  const box = { page: 0, x: 0.1, y: 0.1, ...signBox };
  await must(pp, '補包租契約欄位', 'PUT', `/api/contracts/${contractId}`, {
    data: {
      fields: { startDate: taipeiDate(0), endDate: taipeiDate(3 * 365), rent: 30000, deposit: 60000, payDay: 5, ...FILLED_MASTER_ANNEXES, contractDate: taipeiDate(0), terms: { partyB: { representative: '王代表' } } },
      signing_method: 'online',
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
  await expect(itemRow(pp, CONSENT_TITLE)).toContainText('簽署中');
  expect(await caseStateOf(pp, caseId)).toBe('signing');
  expect(await documentOf(pp, caseId, 'sublease_consent')).toMatchObject({ status: 'signing' });

  // 契約書先完成：只有一項完成，案件仍在簽署中，轉租同意還沒登錄所以不能建轉租案件
  await advanceContract(pp, contractId, 'completed');
  expect(await caseStateOf(pp, caseId)).toBe('signing');
  const early = await call(pp, 'POST', '/api/contracts', { data: { property_id: practicePropertyId, case_kind: 'sublease' } });
  expect(early.status).toBe(409);

  // 附件二簽完：案件生效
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

/** 轉租案件走到簽署中：包租生效後建立、擬約、送簽。回傳次承租人的 email。 */
async function subleaseSent(browser: Browser, label: string) {
  const pp = practice.page;
  const master = await masterLeaseActive(browser, label);
  const tenantEmail = `sub-tenant-${uniqueSuffix()}@example.com`;

  // 建立：包租業者在同一物件的轉租案件。新版的建立入口（#946）做好前走與畫面相同的 API（#955）
  const { contractId, caseId } = await createDraft(pp, { case_kind: 'sublease', property_id: master.practicePropertyId });
  expect(await caseStateOf(pp, caseId)).toBe('draft');

  // 擬約：次承租人、租期在包租期間內、現況確認附件、專任管理人員與簽署區
  const seat = await practitionerSeat(pp, contractId);
  await assignPractitioner(pp, contractId, seat);
  const annex = defaultStatusAnnex();
  await must(pp, '補轉租欄位', 'PUT', `/api/contracts/${contractId}`, {
    data: {
      fields: {
        tenantName: '李小姐',
        tenantEmail,
        startDate: taipeiDate(1),
        endDate: taipeiDate(365),
        rent: 20000,
        deposit: 40000,
        payDay: 5,
        // 轉租合約的租賃範圍與次承租人通訊地址放在 terms
        terms: { scope: 'whole', partyA: { representative: '王代表' }, partyB: { mailingAddress: '台北市士林區某路 3 號' } },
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
      signing_method: 'online',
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
  return { master, contractId, caseId, tenantEmail };
}

test('轉租：包租生效後建立，簽完後通知出租人', async ({ browser }) => {
  test.setTimeout(720_000);
  const pp = practice.page;
  const { contractId, caseId } = await subleaseSent(browser, '轉租物件');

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

test('轉租：送簽後次承租人在自己的案件頁下載出租人的轉租同意確認書', async ({ browser }) => {
  // 條例第 29 條第 2 項：包租業與次承租人簽約時，應提供經出租人同意轉租的書面文件（#929）
  test.setTimeout(720_000);
  const { caseId, tenantEmail } = await subleaseSent(browser, '轉租同意物件');

  // 次承租人送簽時成為案件成員，用 email 驗證碼登入承租人端
  const context = await newUserContext(browser);
  try {
    const tp = await context.newPage();
    await signIn(tp, tenantEmail);
    await visit(tp, `/tenant/cases/${caseId}`);
    const link = tp.getByRole('link', { name: `下載${SUBLEASE_CONSENT_LABEL}` });
    await expect(link).toBeVisible({ timeout: 60_000 });
    const href = await link.getAttribute('href');
    expect(href).toBeTruthy();
    const file = await tp.request.get(href as string);
    expect(file.status()).toBe(200);
    expect(file.headers()['content-type']).toBe('application/pdf');
    expect((await file.body()).subarray(0, 5).toString()).toBe('%PDF-');
  } finally {
    await context.close();
  }
});

// ---------------------------------------------------------------------------
// 5. 委託租賃與租賃的仲介成交

/** 委託租賃案件：業者接受申請、擬約、送簽。回傳還沒簽完的狀態。 */
async function lettingMandateDrafted(browser: Browser, label: string) {
  const pp = practice.page;
  const property = await ownerProperty(browser, owner, `E2E ${label} ${sfx}`);
  const accepted = await acceptedRequest(owner, practice, { kind: 'letting_mandate', property, employmentId: brokerId });

  // 建立：來源申請的委託租賃案件。新版的建立入口（#946）做好前走與畫面相同的 API（#955）
  const { contractId, caseId } = await createDraft(pp, { case_kind: 'letting_mandate', request_id: accepted.requestId });

  const seat = await practitionerSeat(pp, contractId);
  await assignPractitioner(pp, contractId, seat);
  const box = { page: 1, x: 0.1, y: 0.1, ...signBox };
  await must(pp, '補委託租賃契約欄位', 'PUT', `/api/contracts/${contractId}`, {
    data: {
      fields: { ...LETTING, termStart: taipeiDate(0), termEnd: taipeiDate(180) },
      signing_method: 'online',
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

/** 新版資產詳情的「刊登」區。 */
const listingRegion = (page: Page) => page.getByRole('region', { name: '刊登' });

async function openAsset(page: Page, propertyId: string): Promise<void> {
  await visit(page, `/properties/${propertyId}`);
  await expect(listingRegion(page)).toBeVisible({ timeout: 60_000 });
}

const NO_LISTING_RIGHT = '包租案件或委託租賃案件生效後，才能刊登';

test('委託租賃：生效後經紀業者才能刊登', async ({ browser }) => {
  test.setTimeout(600_000);
  const pp = practice.page;
  const made = await lettingMandateDrafted(browser, '委託租賃物件');
  const listing = { title: 'E2E 委託租賃刊登', rent: 18000, deposit: 36000, marked_lat: 25.0337, marked_lng: 121.5435 };

  // 案件還在草稿：經紀業者沒有刊登權，資產詳情的刊登區寫明原因、沒有建立的按鈕，API 回 409
  await openAsset(pp, made.practicePropertyId);
  await expect(listingRegion(pp).getByText(NO_LISTING_RIGHT)).toBeVisible();
  await expect(listingRegion(pp).getByRole('button', { name: '建立刊登' })).toHaveCount(0);
  const before = await call(pp, 'POST', `/api/properties/${made.practicePropertyId}/listing`, { data: listing });
  expect(before.status).toBe(409);
  expect(before.body.code).toBe('lister_not_allowed');

  // 送簽、簽完：案件生效，申請完成
  await sendContract(pp, made.contractId);
  expect(await caseStateOf(pp, made.caseId)).toBe('signing');
  const during = await call(pp, 'POST', `/api/properties/${made.practicePropertyId}/listing`, { data: listing });
  expect(during.status).toBe(409);
  await openAsset(pp, made.practicePropertyId);
  await expect(listingRegion(pp).getByText(NO_LISTING_RIGHT)).toBeVisible();
  await advanceContract(pp, made.contractId, 'completed');
  expect(await caseStateOf(pp, made.caseId)).toBe('active');

  // 生效後：刊登區不再寫沒有刊登權，經紀業者在畫面建立刊登
  await openAsset(pp, made.practicePropertyId);
  await expect(listingRegion(pp).getByText(NO_LISTING_RIGHT)).toHaveCount(0);
  await listingRegion(pp).getByRole('button', { name: '建立刊登' }).click();
  const sheet = pp.getByRole('dialog', { name: '建立刊登' });
  await sheet.getByLabel('標題').fill(listing.title);
  await sheet.getByLabel('租金').fill(String(listing.rent));
  await sheet.getByLabel('押金').fill(String(listing.deposit));
  // 位置：在地圖上標位置。測試不依賴圖資，按「標在地圖中心」標下行政區的中心
  await sheet.getByRole('button', { name: '標在地圖中心' }).click({ timeout: 30_000 });
  await expect(sheet.getByText('已標位置')).toBeVisible();
  await sheet.getByRole('button', { name: '儲存', exact: true }).click();
  await expect(pp.getByRole('dialog')).toHaveCount(0, { timeout: 30_000 });
  await expect(listingRegion(pp)).toContainText(listing.title, { timeout: 30_000 });
  await expect(listingRegion(pp)).toContainText('草稿');
  const draft = await must<{ data: { status: string; title: string; marked_lat: number | null } }>(pp, '讀刊登', 'GET', `/api/properties/${made.practicePropertyId}/listing`);
  expect(draft.data).toMatchObject({ status: 'draft', title: listing.title });
  expect(draft.data.marked_lat).not.toBeNull();

  // 發布前必須指定經紀人：畫面在選好之前不給發布，API 也回 409
  const publishButton = listingRegion(pp).getByRole('button', { name: '發布', exact: true });
  await expect(publishButton).toBeDisabled();
  const listingId = (await must<{ data: { id: string } }>(pp, '讀刊登編號', 'GET', `/api/properties/${made.practicePropertyId}/listing`)).data.id;
  const withoutBroker = await call(pp, 'POST', `/api/listings/${listingId}/publish`);
  expect(withoutBroker.status).toBe(409);
  expect(withoutBroker.body.code).toBe('broker_required');

  // 指定經紀人後在畫面發布，刊登區顯示刊登中，API 的狀態一致
  await listingRegion(pp).getByLabel('廣告稿的經紀人').selectOption(brokerId);
  await publishButton.click();
  await expect(listingRegion(pp)).toContainText('刊登中', { timeout: 30_000 });
  const latest = await must<{ data: { status: string } }>(pp, '讀刊登', 'GET', `/api/properties/${made.practicePropertyId}/listing`);
  expect(latest.data.status).toBe('published');

  // 下架：畫面確認後下架，狀態回到已下架
  await listingRegion(pp).getByRole('button', { name: '下架', exact: true }).click();
  await pp.getByRole('alertdialog').getByRole('button', { name: '下架', exact: true }).click();
  await expect(listingRegion(pp)).toContainText('已下架', { timeout: 30_000 });
  const unlisted = await must<{ data: { status: string } }>(pp, '讀刊登', 'GET', `/api/properties/${made.practicePropertyId}/listing`);
  expect(unlisted.data.status).toBe('unlisted');
});

test('租賃（仲介成交）：經紀人與出租人、承租人簽完不動產說明書，租賃契約書才能送簽，簽完案件生效', async ({ browser }) => {
  test.setTimeout(720_000);
  const pp = practice.page;
  const op = owner.page;
  const mandate = await lettingMandateActive(browser, '仲介成交物件');

  // 屋主在同一個租賃單位建租賃案件：居間由平台帶入，使用者不能勾
  const { contractId, caseId: leaseCaseId } = await createDraft(op, { case_kind: 'lease', property_id: mandate.property.id });
  const draft = await must<{ data: { fields: { routing: { brokerMediated: boolean } } } }>(op, '讀租約草稿', 'GET', `/api/contracts/${contractId}`);
  expect(draft.data.fields.routing.brokerMediated).toBe(true);
  await must(op, '補租約欄位', 'PUT', `/api/contracts/${contractId}`, {
    data: {
      fields: { ...READY_FIELDS, landlordEmail: owner.email, startDate: taipeiDate(0), endDate: taipeiDate(364) },
      signing_method: 'online',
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
  const sentDisclosure = await must<{ data: { id: string } }>(op, '送簽不動產說明書', 'POST', `/api/cases/${leaseCaseId}/documents/property-disclosure/send`);
  await openCase(op, leaseCaseId);
  await expect(itemRow(op, DISCLOSURE_TITLE)).toContainText('簽署中');
  // 每打一次 advance 簽一位簽署人，簽完為止（不寫死人數）
  const disclosureId = await signDocumentViaApi(op, leaseCaseId, 'property_disclosure');
  expect(disclosureId).toBe(sentDisclosure.data.id);
  // 已簽的說明書能下載（新版案件詳情還沒有下載連結，打同一支 API）
  await expectDocumentFile(op, leaseCaseId, disclosureId);
  // 說明書完成不代表案件生效：契約書還沒簽
  expect(await caseStateOf(op, leaseCaseId)).toBe('signing');

  // 租約補完交付日，送簽、簽完，案件生效
  await deliverReview(op, contractId);
  await sendContract(op, contractId);
  await advanceContract(op, contractId, 'completed');
  expect(await caseStateOf(op, leaseCaseId)).toBe('active');
});

