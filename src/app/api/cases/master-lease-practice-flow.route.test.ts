import fs from 'node:fs';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { loadAssetDetail } from '@/lib/asset-detail/load';
import { loadAssetList } from '@/lib/asset-list/live-load';
import type { PropertyAssetRow } from '@/lib/asset-list/row';
import { resolveRequestContext } from '@/lib/auth/login-flow';
import { loadCaseDetailNext } from '@/lib/case-detail/server';
import type { CaseHistoryEntry } from '@/lib/case-history';
import { loadCaseListNext } from '@/lib/case-list/load';
import { DATA_DIR } from '@/lib/db';
import type { FileStore } from '@/lib/file-store';
import { INQUIRY_NOTICE_VERSION } from '@/lib/inquiries/notice';
import { setMailer } from '@/lib/mailer';
import { createMockMailer } from '@/lib/mailer/mock-mailer';
import { FILLED_MASTER_ANNEXES } from '@/lib/master-lease-annex/filled.fixture';
import { actAsAccount, cookieOf, json, jsonRequest, loginNow, ownerAccount, sampleDraft, setupPracticeKit, verifiedPractice, type Account, type OwnerAccount, type PracticeKit } from '@/lib/mandate-requests/test-kit';
import { row, roster } from '@/lib/ownership/outcome-cases';
import { advanceOwnership, verifyProperty } from '@/lib/ownership/test-kit';
import { withTx } from '@/lib/pg/database';
import { defaultStatusAnnex } from '@/lib/status-annex';
import { activateCase } from '@/lib/case-store/entry-test-kit';
import { statusAnnexPageMap } from '@/lib/status-annex/server';
import { getContract } from '@/lib/contracts';
import { actAsContext, actAsError, nextAnchorKey } from '@/lib/pg/route-test-kit';
import { Unauthenticated } from '@/lib/request-context';
import { newUlid } from '@/lib/pg/ulid';
import { taipeiDateOf } from '@/lib/review-period';
import { createTaskHook } from '../contracts/create-task-hook-test-kit';
import { GET as listContracts, POST as postContract } from '../contracts/route';
import { GET as getContractRoute, PUT as putContract } from '../contracts/[id]/route';
import { GET as getPractitioners, PUT as putPractitioners } from '../contracts/[id]/practitioners/route';
import { POST as postReviewDelivery } from '../contracts/[id]/review-delivery/route';
import { GET as getAuditTrail } from '../contracts/[id]/audit-trail/route';
import { GET as getConditionAnnex } from '../contracts/[id]/condition-annex/route';
import { GET as getContractEvents } from '../contracts/[id]/events/route';
import { GET as getContractFiles } from '../contracts/[id]/files/route';
import { GET as getContractPdf } from '../contracts/[id]/pdf/route';
import { GET as getSignatureRecords } from '../contracts/[id]/signature-records/route';
import { GET as getSignedPdf } from '../contracts/[id]/signed-pdf/route';
import { POST as sendContract } from '../contracts/[id]/send/route';
import { POST as voidContract } from '../contracts/[id]/void/route';
import { checkThenSend, sendCodesOf } from '../contracts/send-check-test-kit';
import { POST as deskDecision } from '../desk/ownership/[id]/decision/route';
import { GET as listInquiries } from '../inquiries/route';
import { POST as publishListing } from '../listings/[id]/publish/route';
import { POST as postCreateRequest } from '../mandate-requests/route';
import { GET as getRequest } from '../mandate-requests/[id]/route';
import { POST as postClaim } from '../mandate-requests/link/[code]/claim/route';
import { POST as postAccept } from '../mandate-requests/[id]/accept/route';
import { postSubmit } from '../mandate-requests/submit-test-kit';
import { POST as advanceContract } from '../mock/advance/route';
import { GET as listPaymentAccounts, POST as postPaymentAccount } from '../payment-accounts/route';
import { GET as getCaseHistory } from '../properties/[id]/case-history/route';
import { GET as getListing, POST as postListing } from '../properties/[id]/listing/route';
import { GET as getPropertyRoute } from '../properties/[id]/route';
import { POST as postSubletUnit } from '../properties/[id]/sublet-units/route';
import { GET as getPropertiesRoute, POST as postProperty } from '../properties/route';
import { GET as getPublicListing } from '../rent/listings/[id]/route';
import { POST as submitInquiry } from '../rent/listings/[id]/inquiries/route';
import { POST as tenantConfirm } from '../tenant/cases/[id]/inspections/[inspectionId]/confirm/route';
import { GET as getOwnCaseHistory } from './[id]/case-history/route';
import { POST as advanceDocument } from './[id]/documents/[documentId]/advance/route';
import { GET as getDocumentFile } from './[id]/documents/[documentId]/file/route';
import { GET as listInspections, POST as postInspection } from './[id]/inspections/route';
import { PATCH as patchInspection } from './[id]/inspections/[inspectionId]/route';
import { GET as getExternalCompletion, POST as postExternalCompletion } from './[id]/inspections/[inspectionId]/external-completion/route';
import { GET as getCompletionScan } from './[id]/inspections/[inspectionId]/external-completion/scan/route';
import { POST as postOnSiteConfirm } from './[id]/inspections/[inspectionId]/on-site-confirm/route';
import { POST as postInspectionPhoto } from './[id]/inspections/[inspectionId]/photos/route';
import { GET as getInspectionPhoto } from './[id]/inspections/[inspectionId]/photos/[photoId]/route';
import { POST as submitInspection } from './[id]/inspections/[inspectionId]/submit/route';
import { GET as getLedger } from './[id]/ledger/route';
import { POST as postMoveOut } from './[id]/move-out/route';
import { POST as cancelMoveOut } from './[id]/move-out/cancel/route';
import { POST as postReceipt } from './[id]/receipts/route';
import { POST as postRelease } from './[id]/release/route';
import { GET as listRepairs, POST as postRepair } from './[id]/repairs/route';
import { GET as getRepair } from './[id]/repairs/[repairId]/route';
import { POST as postRepairPhoto } from './[id]/repairs/[repairId]/photos/route';
import { GET as exportRepairs } from './[id]/repairs/export/route';
import { GET as getRepairPhoto } from './[id]/repairs/[repairId]/photos/[photoId]/route';
import { POST as transitionRepair } from './[id]/repairs/[repairId]/transition/route';
import { GET as getCase } from './[id]/route';
import { GET as getSettlement, POST as postSettlement } from './[id]/settlement/route';
import { POST as postCancelPeriods } from './[id]/ledger/cancel-periods/route';
import { GET as getSettlementEvidence } from './[id]/settlement/evidence/route';
import { GET as consentDelivery } from './[id]/sublease-consent-delivery/route';
import { POST as issueConsentLink } from './[id]/sublease-consent-delivery/link/route';
import { GET as lessorNotice } from './[id]/sublease-owner-notice/route';
import { GET as listCases } from './route';

// 包租給業者的整條商業邏輯（#1456，上層 #1234，地圖 #845）。使用者 2026-12-24：「你只要先讓後端確保商業邏輯是通了就好」（原話是簡體，這裡改用繁體）。
// 第一個 describe 的第 1 到 9 步照票 #1456；第 5a 步照 #1454；第 6a 步與第 10 到 13 步照 #1576（結案後查閱舊紀錄）。每一步都經過正式的 route handler（業者、屋主、次承租人各用自己的身分），對回應下斷言，不直接改資料表的狀態。
// 資料準備走既有的測試工具：登入與建組織（mandate-requests/test-kit.ts）、物件核對（verifyProperty 走謄本與營運者判定）。
// 下列兩項直接寫 registry，不經過營運者的核對流程：業者的業別核對（verifiedPractice 把許可改成已驗證）、
// 管理人員的證書與任職（同 mandate-requests-decisions.route.test.ts 的 seedManager）。簽署走模擬（POST /api/mock/advance 與文件的 advance）。
// 讓合約結束不改時間：轉租與包租都用「提前終止」，終止日是今天（伺服器照常檢查在租期內）。轉租的交付合約全文日期填 4 天前（審閱期滿 3 日才能線上送簽）。
// 從詢問擬約（#1454，PR 1510 之後）：請求照舊送 case_kind: 'lease'，伺服端對包租業者改建轉租案件。第 5a 步建出的這份草稿，第 5 步直接填完送簽，同一個租賃單位不留兩份草稿。
// 第二個 describe 是包租取消退租之後（#1455）：轉租同意重新登錄，同一個租賃單位的新轉租走到生效。
// 第三個 describe 是包租生效後才分間（#1576）：分租單位的轉租結案後，履歷從那件轉租案件讀。
// 步驟之間共用狀態，所以同一個 describe 依序執行；前一步失敗時後面的步驟跟著失敗，第一個失敗的就是走不通的那一步。

vi.mock('@/lib/current-request-context', async () => ({ requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext }));
vi.mock('@/lib/signing-module/mock-adapter', async (importOriginal) =>
  (await import('../contracts/create-task-hook-test-kit')).withCreateTaskHook(await importOriginal<typeof import('@/lib/signing-module/mock-adapter')>()),
);
vi.mock('@/lib/db', async (importOriginal) => {
  const os = await import('node:os');
  const fsMod = await import('node:fs');
  const pathMod = await import('node:path');
  return { ...(await importOriginal<typeof import('@/lib/db')>()), DATA_DIR: fsMod.mkdtempSync(pathMod.join(os.tmpdir(), 'master-lease-flow-')) };
});
// 簽署模組在載入時就取檔案儲存，那時 pk 還沒建好：用 hoisted 的容器，每次讀寫才轉給 pk.store（同 src/lib/ownership/co-owner-desk-load.test.ts）
const held = vi.hoisted(() => ({ pk: undefined as unknown as PracticeKit }));
vi.mock('@/lib/file-store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/file-store')>()),
  getFileStore: () => ({
    write: (...args: Parameters<FileStore['write']>) => held.pk.store.write(...args),
    read: (...args: Parameters<FileStore['read']>) => held.pk.store.read(...args),
    exists: (...args: Parameters<FileStore['exists']>) => held.pk.store.exists(...args),
    delete: (...args: Parameters<FileStore['delete']>) => held.pk.store.delete(...args),
  }),
}));
let pk: PracticeKit;

beforeAll(async () => {
  vi.stubEnv('PRACTICE_REGISTRY', 'live');
  setMailer(createMockMailer());
  pk = await setupPracticeKit();
  held.pk = pk;
  // 測試庫在第一次 reset() 才建立（practice-entities/test-kit.ts）。兩個 describe 各用自己的帳號與物件，只在開頭 reset 一次
  await pk.reset();
}, 60_000);
afterAll(async () => {
  vi.unstubAllEnvs();
  await pk.close();
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const inspectionCtx = (id: string, inspectionId: string) => ({ params: Promise.resolve({ id, inspectionId }) });
const req = (method: string, body?: unknown, url = '/x') => jsonRequest(url, method, body);
/** 臺北日期（YYYY-MM-DD），今天加上 days 天。 */
const taipeiDate = (days = 0) => taipeiDateOf(new Date(Date.now() + days * 86_400_000));
const ADDRESS = '台北市大安區和平東路二段 168 號 6 樓';
const TENANT = { name: '李小姐', email: 'sub-tenant@example.com', phone: '0912-345-678' };
/** 詢問人在前台填的 Email 含大寫。平台存成小寫，也就是 TENANT.email。 */
const TYPED_EMAIL = 'Sub-Tenant@Example.com';
const box = { page: 0, x: 0.1, y: 0.1, w: 0.2, h: 0.05 };

let managerSerial = 300000;
/** 業者的租賃住宅管理人員：證書與任職直接寫 registry（同 mandate-requests-decisions.route.test.ts 的 seedManager）。回傳任職編號。 */
async function seedManager(account: Account): Promise<string> {
  const party = newUlid();
  const practitioner = newUlid();
  const employment = newUlid();
  managerSerial += 1;
  const serial = String(managerSerial);
  const key = `rental_housing_manager:112:內授營:${serial}`;
  await pk.kit.asOwner(async (db) => {
    await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, '林管理')`, [party, `mgr-${serial}@example.com`]);
    await db.query(
      `INSERT INTO registry.practitioners (id, party_id, certificate_kind, cert_year, cert_word, cert_serial, certificate_key, issued_on, valid_until, state)
       VALUES ($1, $2, 'rental_housing_manager', '112', '內授營', $3, $4, '2024-03-01', '2036-03-01', 'verified')`,
      [practitioner, party, serial, key],
    );
    await db.query(
      `INSERT INTO registry.practitioner_employments (id, practitioner_id, certificate_key, certificate_kind, entity_id, state, started_on)
       VALUES ($1, $2, $3, 'rental_housing_manager', (SELECT id FROM registry.practice_entities WHERE org_id = $4), 'verified', '2026-01-01')`,
      [employment, practitioner, key, account.orgId],
    );
  });
  return employment;
}

/** 合約的執業人員席位都指派第一位可選的人（PUT /api/contracts/[id]/practitioners）。回傳席位編號。 */
async function assignAll(contractId: string): Promise<string> {
  const { options } = (await json(await getPractitioners(req('GET'), ctx(contractId)))).data;
  const seat = options.seats[0];
  const entity = seat.entities.find((e: { practitioners: unknown[]; partySigners: unknown[] }) => e.practitioners.length > 0 && e.partySigners.length > 0);
  expect(entity, JSON.stringify(options).slice(0, 400)).toBeTruthy();
  const res = await putPractitioners(req('PUT', { assignments: [{ slot: seat.ruleId, entityId: entity.id, practitionerId: entity.practitioners[0].id, partySignerId: entity.partySigners[0].id }] }), ctx(contractId));
  expect(res.status, await res.clone().text()).toBe(200);
  return seat.ruleId as string;
}

/**
 * 業者填包租業代表人姓名（#1287：包租業是公司時，合約要寫代表人）。包租的業者是乙方，轉租的業者是甲方。
 * 先讀存好的條款再合併，不蓋掉平台帶入的簽署人（同 contracts/[id]/practitioners/route.test.ts 的補填代表人）。
 */
async function fillRepresentative(contractId: string, side: 'partyA' | 'partyB'): Promise<void> {
  const terms = ((await json(await getContractRoute(req('GET'), ctx(contractId)))).data.fields.terms ?? {}) as Record<string, Record<string, unknown> | undefined>;
  const res = await putContract(req('PUT', { fields: { terms: { ...terms, [side]: { ...terms[side], representative: '陳代表' } } } }), ctx(contractId));
  expect(res.status, await res.clone().text()).toBe(200);
}

async function sendOk(contractId: string): Promise<void> {
  const { res } = await checkThenSend(contractId, 'online');
  expect(res.status, await res.clone().text()).toBe(200);
}

const caseOf = async (caseId: string) => (await json(await getCase(req('GET'), ctx(caseId)))).data;
const stateOf = async (caseId: string) => (await caseOf(caseId)).case.state as string;
/** 合約由簽署人全部簽完（模擬簽署）。 */
async function completeContract(contractId: string): Promise<void> {
  const advance = (event: string) => advanceContract(req('POST', { contract_id: contractId, event }));
  // 每一位各自簽名，沒有人要簽時回 409。只送「全部完成」的話沒有當事人的簽署時間，之後不能登錄入帳（#1793）
  while ((await advance('signed')).status === 200);
  const res = await advance('completed');
  expect(res.status, await res.clone().text()).toBe(200);
}

/** 案件的某一份簽署文件（附件二）簽到完成：每打一次 advance 簽一位（同 e2e/walkthrough/target.ts 的 completeDocument）。 */
async function completeDocument(caseId: string, type: string): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    const doc = ((await caseOf(caseId)).documents as Array<{ type: string; id: string | null; status: string | null }>).find((d) => d.type === type);
    expect(doc?.id, `${type} 已送簽`).toBeTruthy();
    if (doc!.status === 'completed') return;
    expect((await advanceDocument(req('POST', { event: 'signed' }), { params: Promise.resolve({ id: caseId, documentId: doc!.id! }) })).status).toBe(200);
  }
  throw new Error(`${type} 簽了 6 次仍沒有完成`);
}

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 9]);
const PDF = new TextEncoder().encode('%PDF-1.4\n點交證明掃描檔');
/** multipart 的請求：文字欄位加一個檔案。 */
function formReq(fields: Record<string, string>, file: { field: string; name: string; type: string; bytes: Uint8Array }): NextRequest {
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) form.append(key, value);
  form.append(file.field, new File([new Uint8Array(file.bytes)], file.name, { type: file.type }));
  return new NextRequest('http://localhost/x', { method: 'POST', body: form });
}

/** 點交：建立、上傳一張照片、填日期度數與每一列設備、送出。回傳點交編號。 */
async function submittedInspection(caseId: string, kind: 'move_in' | 'move_out', meter: number): Promise<string> {
  const created = await postInspection(req('POST', { kind }), ctx(caseId));
  expect(created.status, await created.clone().text()).toBe(201);
  const view = (await json(created)).data as { record: { id: string; rows: Array<{ rowNo: number }> } };
  const id = view.record.id;
  const photo = await postInspectionPhoto(formReq({ caption: `${kind} 照片` }, { field: 'photo', name: 'a.jpg', type: 'image/jpeg', bytes: JPEG }), inspectionCtx(caseId, id));
  expect(photo.status, await photo.clone().text()).toBe(201);
  const patched = await patchInspection(
    req('PATCH', { inspectedOn: taipeiDate(0), meters: { electricity: meter, gas: meter }, rows: view.record.rows.map((r) => ({ rowNo: r.rowNo, condition: '正常' })) }),
    inspectionCtx(caseId, id),
  );
  expect(patched.status, await patched.clone().text()).toBe(200);
  const submitted = await submitInspection(req('POST'), inspectionCtx(caseId, id));
  expect(submitted.status, await submitted.clone().text()).toBe(200);
  expect((await json(submitted)).data.record.state).toBe('pending_lessee_confirmation');
  return id;
}

const inspectionState = async (caseId: string, id: string) =>
  ((await json(await listInspections(req('GET'), ctx(caseId)))).data as Array<{ record: { id: string; state: string } }>).find((v) => v.record.id === id)?.record.state;

const repairCtx = (id: string, repairId: string) => ({ params: Promise.resolve({ id, repairId }) });

/** 案件生效中的錢與修繕：業者登錄一筆租金入帳，記一筆修繕、附照片並完成。 */
async function recordRentAndRepair(caseId: string, amount: number): Promise<void> {
  const account = await postPaymentAccount(req('POST', { name: `收租帳戶 ${caseId}`, holderKind: 'other', holderName: '安心代管', method: 'bank', bankCode: '812', accountLast4: '0123' }));
  expect(account.status, await account.clone().text()).toBe(201);
  const paymentAccountId = (await json(account)).data.id as string;
  const receipt = await postReceipt(req('POST', { idempotencyKey: `flow-${caseId}`, purpose: 'rent', amount, valueDate: taipeiDate(0), paymentAccountId }), ctx(caseId));
  expect(receipt.status, await receipt.clone().text()).toBe(201);
  const created = await postRepair(req('POST', { description: `水龍頭漏水 ${caseId}` }), ctx(caseId));
  expect(created.status, await created.clone().text()).toBe(201);
  const repairId = (await json(created)).data.record.id as string;
  const photo = await postRepairPhoto(formReq({}, { field: 'photo', name: 'r.jpg', type: 'image/jpeg', bytes: JPEG }), repairCtx(caseId, repairId));
  expect(photo.status, await photo.clone().text()).toBe(201);
  expect((await transitionRepair(req('POST', { type: 'start' }), repairCtx(caseId, repairId))).status).toBe(200);
  const completed = await transitionRepair(req('POST', { type: 'complete', cost: 800, payer: 'lessor' }), repairCtx(caseId, repairId));
  expect(completed.status, await completed.clone().text()).toBe(200);
}

/**
 * 契約與附屬文件的其他讀取：讀取的名稱對到內容或狀態碼。生效期間讀一次、結案後再讀一次，兩次必須相同。
 * 契約內容比對 fields（當事人、標的、金額、附件）；其他只比對狀態碼，內容含時間與進度。
 * 不是 200 時連同代碼或訊息一起記，分得出「這份契約沒有這個檔」和「契約不存在」。
 */
const outcome = async (res: Response): Promise<number | string> => {
  if (res.status === 200) return 200;
  const { code, error } = await json(res);
  return `${res.status} ${code ?? error}`;
};
async function documentReads(caseId: string, contractId: string, kind: 'master_lease' | 'sublease'): Promise<Record<string, unknown>> {
  const list = (await json(await listContracts())).data as Array<{ id: string }>;
  return {
    契約欄位: (await json(await getContractRoute(req('GET'), ctx(contractId)))).data?.fields,
    契約清單有這一份: list.some((c) => c.id === contractId),
    契約預覽: await outcome(await getContractPdf(req('GET'), ctx(contractId))),
    契約檔案: await outcome(await getContractFiles(req('GET'), ctx(contractId))),
    現況確認書: await outcome(await getConditionAnnex(req('GET'), ctx(contractId))),
    簽署紀錄檔: await outcome(await getAuditTrail(req('GET'), ctx(contractId))),
    ...(kind === 'sublease' ? { 附件二的交付: await outcome(await consentDelivery(req('GET'), ctx(caseId))), 通知出租人的筆數: (await json(await lessorNotice(req('GET'), ctx(caseId)))).data.notices.length } : {}),
  };
}

/** 屋主對兩件案件的每一種讀取：讀取的名稱對到狀態碼與內容。讀完換回業者。 */
type OwnerReads = Record<string, { status: number; body: Awaited<ReturnType<typeof json>> }>;
async function ownerReads(w: World, sub: { contractId: string; caseId: string }, masterContractId: string): Promise<OwnerReads> {
  actAsAccount(w.owner, 'owner');
  const reads: OwnerReads = {};
  const keep = async (name: string, res: Response) => {
    reads[name] = { status: res.status, body: await json(res) };
  };
  for (const [label, caseId, contractId] of [['包租', w.masterCaseId, masterContractId], ['轉租', sub.caseId, sub.contractId]] as const) {
    for (const [name, read] of [['詳情', getCase], ['帳務', getLedger], ['點交', listInspections], ['修繕', listRepairs], ['結算', getSettlement], ['案件的履歷', getOwnCaseHistory]] as const) await keep(`${label}${name}`, await read(req('GET'), ctx(caseId)));
    for (const [name, read] of [['契約', getContractRoute], ['契約檔案', getContractFiles], ['已簽契約書', getSignedPdf]] as const) await keep(`${label}${name}`, await read(req('GET'), ctx(contractId)));
  }
  actAsAccount(w.practice, 'practice');
  return reads;
}

/**
 * 屋主後來讀到的，和兩件案件都生效時讀到的（baseline）比對狀態碼與全部內容。只有下列欄位因為案件往前走而必然不同，其他欄位一個都不能變：
 * - 兩件案件詳情的 state、stateVersion、updatedAt：狀態每轉換一次就改寫。stateVersion 必須比生效時大。
 * - 包租詳情的 events：每次狀態轉換多一筆。原有的事件必須原樣在前，多出來的只能是 added 列的狀態，而且沒有 endSource（結束的來源只給主辦組織，#1556）。
 * - 包租點交：退租點交確認之後，出租人多看到那一筆（moveOutInspection）。生效時還沒有點交，是空的。
 * - 包租帳務（#1784）：包租結案後，終止日之後才開始的應收期別已取消，配在上面的租金轉成預收租金。
 */
function expectOwnerReadsUnchanged(now: OwnerReads, baseline: OwnerReads, progress: { master: string; sublease: string; added: string[]; moveOutInspection: boolean }): void {
  const expected = structuredClone(baseline);
  const advanced = (state: string) => ({ state, stateVersion: expect.any(Number), updatedAt: expect.any(String) });
  Object.assign(expected.包租詳情.body.data.case, advanced(progress.master));
  Object.assign(expected.轉租詳情.body.data.case, advanced(progress.sublease));
  expected.包租詳情.body.data.events.push(...progress.added.map((toState) => expect.objectContaining({ toState })));
  if (progress.moveOutInspection) expected.包租點交.body.data.push(expect.objectContaining({ record: expect.objectContaining({ kind: 'move_out', state: 'confirmed' }) }));
  if (progress.master === 'closed') {
    // #1784：包租提前終止，結算前先取消終止日（當天）之後才開始的應收期別。配在上面的租金轉成預收租金，合計不變
    const today = taipeiDate(0);
    const ledger = expected.包租帳務.body.data as { prepaidBalance: number; periods: Array<{ periodStart: string; state: string; status: string; allocated: number; outstanding: number }> };
    for (const period of ledger.periods.filter((p) => p.periodStart > today)) {
      ledger.prepaidBalance += period.allocated;
      Object.assign(period, { state: 'cancelled', status: 'cancelled', allocated: 0, outstanding: 0 });
    }
    expect(ledger.periods.some((p) => p.state === 'cancelled'), '包租有被取消的期別').toBe(true);
  }
  expect(now).toEqual(expected);
  for (const name of ['包租詳情', '轉租詳情']) expect(now[name].body.data.case.stateVersion, `${name}的 stateVersion`).toBeGreaterThan(baseline[name].body.data.case.stateVersion);
  const addedEvents = now.包租詳情.body.data.events.slice(baseline.包租詳情.body.data.events.length) as Array<{ toState: string; payload: Record<string, unknown> }>;
  for (const event of addedEvents) expect(event.payload, `屋主讀到的事件（${event.toState}）`).not.toHaveProperty('endSource');
}
/** 兩件案件都結案之後，屋主的讀取和生效時的差別。 */
const BOTH_CLOSED = { master: 'closed', sublease: 'closed', added: ['move_out', 'settling', 'closed'], moveOutInspection: true };

/**
 * 退租點交確認之後到結案：點交證明在系統外完成，案件進結算中，記錄系統外結算，結案。
 * 整條流程只記租金的入帳，沒有在平台記押金的收付，所以沒有未結押金。回傳結案事件當天的臺北日期。
 */
async function settleAndClose(caseId: string, inspectionId: string): Promise<string> {
  const external = await postExternalCompletion(
    formReq({ completedOn: taipeiDate(0), note: '點交證明已在系統外由雙方簽章' }, { field: 'scan', name: '點交證明.pdf', type: 'application/pdf', bytes: PDF }),
    inspectionCtx(caseId, inspectionId),
  );
  expect(external.status, await external.clone().text()).toBe(201);
  expect(await stateOf(caseId)).toBe('settling');
  // #1784：提前終止的案件必須先取消終止日之後的應收期別，才能記錄結算。照畫面的做法：結算的讀取結果有終止日、而且能取消時才取消
  const { meta } = await json(await getSettlement(new NextRequest('http://localhost/api/x', { method: 'GET' }), ctx(caseId)));
  if (meta.canCancelPeriods && meta.terminationDate) {
    const cancelled = await postCancelPeriods(
      new NextRequest('http://localhost/api/x', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ terminationDate: meta.terminationDate }) }),
      ctx(caseId),
    );
    expect(cancelled.status, await cancelled.clone().text()).toBe(200);
  }
  const settled = await postSettlement(
    formReq({ settledOn: taipeiDate(0), note: '系統外結算，押金已結清' }, { field: 'evidence', name: '結算證明.png', type: 'image/png', bytes: PNG }),
    ctx(caseId),
  );
  expect(settled.status, await settled.clone().text()).toBe(201);
  expect((await json(settled)).data, '沒有未結押金').toMatchObject({ state: 'closed', unsettledDeposit: false });
  const { case: record, events } = await caseOf(caseId);
  expect(record.state).toBe('closed');
  return taipeiDateOf(new Date((events as Array<{ toState: string; occurredAt: string }>).find((e) => e.toState === 'closed')!.occurredAt));
}

/** 從物件讀履歷（屋主的入口；業者讀得到房子時也走這條）。 */
const historyOfProperty = async (propertyId: string): Promise<CaseHistoryEntry[]> => {
  const res = await getCaseHistory(req('GET'), ctx(propertyId));
  expect(res.status, await res.clone().text()).toBe(200);
  return (await json(res)).data as CaseHistoryEntry[];
};
/** 從自己主辦的案件讀履歷（#1576）：不必讀得到房子。 */
const historyOfCase = async (caseId: string): Promise<Array<CaseHistoryEntry & { rentalUnitId: string }>> => {
  const res = await getOwnCaseHistory(req('GET'), ctx(caseId));
  expect(res.status, await res.clone().text()).toBe(200);
  return (await json(res)).data as Array<CaseHistoryEntry & { rentalUnitId: string }>;
};

/** 轉租同意（出租權源）的狀態：讀業者組織的 org.leasing_authorities，只讀不寫。 */
const subleaseConsentAuthority = (orgId: string, caseId: string) =>
  withTx({ kind: 'org', orgId }, async (tx) =>
    (await tx.query<{ status: string; lapse_reason: string | null }>(`SELECT status, lapse_reason FROM org.leasing_authorities WHERE kind = 'sublease_consent' AND source_case_id = $1 ORDER BY registered_at`, [caseId])).rows,
  );

/** 業者建立並發布這間房子的刊登。回傳刊登編號。 */
async function publishedListing(w: World): Promise<string> {
  const created = await postListing(req('POST', { title: '大安區包租轉租套房', rent: 20000, deposit: 40000, marked_lat: 25.0262, marked_lng: 121.5435 }), ctx(w.practicePropertyId));
  expect(created.status, await created.clone().text()).toBe(201);
  const listingId = (await json(created)).data.id as string;
  const published = await publishListing(req('POST'), ctx(listingId));
  expect(published.status, await published.clone().text()).toBe(200);
  return listingId;
}

interface World {
  practice: Account;
  owner: OwnerAccount;
  ownerPropertyId: string;
  /** 這間房子的建號。換屋主時，新屋主登錄同一個建號。 */
  anchorKey: ReturnType<typeof nextAnchorKey>;
  requestId: string;
  practicePropertyId: string;
  masterCaseId: string;
  /** 第 2 步實際送出的包租合約起日。第 9 步用它比對，不重算今天（跨臺北午夜會差一天）。 */
  masterStartDate: string;
}

type OwnedProperty = Pick<World, 'owner' | 'ownerPropertyId' | 'anchorKey'>;

/** 屋主的帳號與已核對的物件。 */
async function ownerWithProperty(tag: string): Promise<OwnedProperty> {
  const owner = await ownerAccount(pk, `owner-${tag}@example.com`, '王大明');
  actAsAccount(owner, 'owner');
  const anchorKey = nextAnchorKey();
  const registered = await postProperty(req('POST', sampleDraft({ name: `包租物件 ${tag}`, address: ADDRESS, anchor: { key: anchorKey } }), '/api/properties'));
  expect(registered.status).toBe(201);
  const ownerPropertyId = (await json(registered)).data.id as string;
  await verifyProperty(pk.kit, ownerPropertyId, { orgId: owner.orgId, partyId: owner.partyId, roster: roster('sole', [row('王○明', '0001', null, true)]) });
  return { owner, ownerPropertyId, anchorKey };
}

/**
 * 第 1 步：業者產生住宅包租申請連結，屋主綁定、同意送出者資料告知、選租賃單位送出，業者接受並指派管理人員。
 * 帶 owned 時用既有的屋主與物件（同一間房子再包租給另一家業者），沒帶時新建。
 */
async function acceptedMasterLeaseRequest(tag: string, owned?: OwnedProperty): Promise<Omit<World, 'masterCaseId' | 'masterStartDate'>> {
  const practice = await verifiedPractice(pk, `practice-${tag}@example.com`);
  const manager = await seedManager(practice);
  const { owner, ownerPropertyId, anchorKey } = owned ?? (await ownerWithProperty(tag));

  actAsAccount(practice, 'practice');
  const created = await postCreateRequest(req('POST', { kind: 'master_lease' }, '/api/mandate-requests'));
  expect(created.status).toBe(201);
  const { id: requestId, link_path } = (await json(created)).data as { id: string; link_path: string };

  actAsAccount(owner, 'owner');
  const claim = await postClaim(jsonRequest('/x', 'POST', {}, cookieOf(owner.token)),{ params: Promise.resolve({ code: link_path.replace('/request/', '') }) });
  expect(claim.status).toBe(200);
  expect((await json(await getRequest(req('GET'), ctx(requestId)))).data.status, '屋主綁定連結後，申請仍等屋主送出').toBe('pending_owner');
  const units = (await json(await getPropertiesRoute(new NextRequest('http://localhost/api/properties')))).data as Array<{ id: string; rental_unit_id: string }>;
  const ownerUnitId = units.find((p) => p.id === ownerPropertyId)!.rental_unit_id;
  const submitted = await postSubmit(req('POST', { unit_ids: [ownerUnitId] }), ctx(requestId));
  expect(submitted.status, await submitted.clone().text()).toBe(200);

  actAsAccount(practice, 'practice');
  expect((await json(await getRequest(req('GET'), ctx(requestId)))).data.status, '屋主送出後，申請等業者處理').toBe('pending_practice');
  const accepted = await postAccept(req('POST', { manager_employment_id: manager }), ctx(requestId));
  expect(accepted.status, await accepted.clone().text()).toBe(200);
  expect((await json(await getRequest(req('GET'), ctx(requestId)))).data.status, '業者接受後，申請變成已接受').toBe('accepted');
  const mine = (await json(await getPropertiesRoute(new NextRequest('http://localhost/api/properties')))).data as Array<{ id: string; source: { request_id: string } | null }>;
  const practicePropertyId = mine.find((p) => p.source?.request_id === requestId)?.id ?? '';
  expect(practicePropertyId, '業者接受後有來源是這份申請的物件').not.toBe('');
  return { practice, owner, ownerPropertyId, anchorKey, requestId, practicePropertyId };
}

/** 從申請建立包租案件、填契約書與附件、指派。回傳可以送簽的草稿。 */
async function readyMasterLease(base: Omit<World, 'masterCaseId' | 'masterStartDate'>): Promise<{ masterContractId: string; masterCaseId: string; masterStartDate: string }> {
  actAsAccount(base.practice, 'practice');
  const created = await postContract(req('POST', { property_id: base.practicePropertyId, case_kind: 'master_lease', request_id: base.requestId }));
  expect(created.status, await created.clone().text()).toBe(201);
  const { id: masterContractId, case_id: masterCaseId } = (await json(created)).data as { id: string; case_id: string };
  const slot = await assignAll(masterContractId);
  const masterStartDate = taipeiDate(0);
  const put = await putContract(
    req('PUT', {
      fields: { startDate: masterStartDate, endDate: taipeiDate(3 * 365), rent: 30000, deposit: 60000, payDay: 5, ...FILLED_MASTER_ANNEXES },
      signing_method: 'online',
      signature_fields: [{ id: 'a', signer: 'party_a', ...box }, { id: 'b', signer: 'party_b', ...box, y: 0.3 }, { id: 'p', signer: 'practitioner', slot, ...box, y: 0.5 }],
    }),
    ctx(masterContractId),
  );
  expect(put.status, await put.clone().text()).toBe(200);
  await fillRepresentative(masterContractId, 'partyB');
  return { masterContractId, masterCaseId, masterStartDate };
}

/** 第 2 步：建立並填好包租案件、送簽，契約書與附件二模擬簽署完成。回傳生效中的包租案件。 */
async function activeMasterLease(base: Omit<World, 'masterCaseId' | 'masterStartDate'>): Promise<World> {
  const { masterContractId, masterCaseId, masterStartDate } = await readyMasterLease(base);
  await sendOk(masterContractId);
  expect(await stateOf(masterCaseId)).toBe('signing');
  await completeContract(masterContractId);
  // 契約書完成、附件二還沒簽：案件仍在簽署中
  expect(await stateOf(masterCaseId)).toBe('signing');
  await completeDocument(masterCaseId, 'sublease_consent');
  expect(await stateOf(masterCaseId)).toBe('active');
  return { ...base, masterCaseId, masterStartDate };
}

/** 轉租的現況確認附件每一項都填「正常」（同 contracts.master-lease-consent.route.test.ts 的 readySublease）。 */
function filledStatusAnnex() {
  const annex = defaultStatusAnnex();
  return { ...annex, rows: annex.rows.map((r) => ({ ...r, status: 'normal' as const })) };
}

/**
 * 轉租草稿：建立（或接手已建好的草稿 existing）、填次承租人與租期、指派、簽名框、交付日（4 天前）。回傳合約與案件。
 * 接手時不重送承租人姓名與 Email，並保留草稿裡已帶入的 terms（例如承租人手機），只補 scope 與通訊地址：送簽用的就是詢問帶入的值。
 */
async function subleaseDraft(w: World, existing?: { contractId: string; caseId: string }, term: { startDate: string; endDate: string } = { startDate: taipeiDate(0), endDate: taipeiDate(365) }): Promise<{ contractId: string; caseId: string }> {
  actAsAccount(w.practice, 'practice');
  let contractId: string;
  let caseId: string;
  if (existing) ({ contractId, caseId } = existing);
  else {
    const created = await postContract(req('POST', { property_id: w.practicePropertyId, case_kind: 'sublease' }));
    expect(created.status, await created.clone().text()).toBe(201);
    ({ id: contractId, case_id: caseId } = (await json(created)).data as { id: string; case_id: string });
  }
  const terms = ((await json(await getContractRoute(req('GET'), ctx(contractId)))).data.fields.terms ?? {}) as Record<string, Record<string, unknown> | undefined>;
  const slot = await assignAll(contractId);
  const put = await putContract(
    req('PUT', {
      fields: { ...(existing ? {} : { tenantName: TENANT.name, tenantEmail: TENANT.email }), ...term, rent: 20000, deposit: 40000, payDay: 5, terms: { ...terms, scope: 'whole', partyB: { ...terms.partyB, mailingAddress: '台北市士林區某路 3 號' } }, statusAnnex: filledStatusAnnex() },
      signing_method: 'online',
    }),
    ctx(contractId),
  );
  expect(put.status, await put.clone().text()).toBe(200);
  // 現況確認附件頁的管理人員簽名框：頁碼由 PDF 版面算出（只讀，同 contracts.management-flow.route.test.ts 的 placeSignatureBoxes），框由業者放
  const pages = await withTx({ kind: 'org', orgId: w.practice.orgId, partyId: w.practice.partyId }, async (tx) => statusAnnexPageMap((await getContract(tx, contractId))!));
  expect(pages?.statusAnnexPage, '轉租合約有現況確認附件頁').toEqual(expect.any(Number));
  const boxes = await putContract(
    req('PUT', { signature_fields: [{ id: 'a', signer: 'party_a', ...box }, { id: 'b', signer: 'party_b', ...box, y: 0.3 }, { id: 'p', signer: 'practitioner', slot, ...box, y: 0.5 }, { id: 'p-annex', signer: 'practitioner', slot, ...box, page: pages!.statusAnnexPage!, y: 0.8 }] }),
    ctx(contractId),
  );
  expect(boxes.status, await boxes.clone().text()).toBe(200);
  await fillRepresentative(contractId, 'partyA');
  const review = await postReviewDelivery(req('POST', { delivered_on: taipeiDate(-4) }), ctx(contractId));
  expect(review.status, await review.clone().text()).toBe(200);
  return { contractId, caseId };
}

const assetRowOf = async (account: { orgId: string; partyId: string; userId: string }, kind: 'owner' | 'practice', propertyId: string) => {
  actAsAccount(account, kind);
  const load = await loadAssetList();
  expect(load.kind).toBe('ok');
  return (load.kind === 'ok' ? load.rows : []).find((r) => r.id === propertyId) as PropertyAssetRow | undefined;
};

/** 提前終止、終止日今天的發起退租本文。包租要說明是不是屋主提前終止。 */
const earlyTermination = (reason: string, masterLease: boolean, terminationDate = taipeiDate(0)) => ({ endReason: 'early_termination', terminationDate, reason, ...(masterLease ? { terminatedByLessor: false } : {}) });

describe('包租給業者：從屋主同意申請到轉租與包租結案（#1456）', () => {
  let w: World;
  let listingId = '';
  let sub: { contractId: string; caseId: string };
  /** 第 5a 步從詢問建出的轉租草稿，第 5 步接手。 */
  let inquiryDraft: { contractId: string; caseId: string };
  let tenant: { partyId: string; userId: string };
  let masterContractId = '';
  /** 第 6a 步（兩件案件都生效中）讀到的契約與附屬文件。第 10 步結案後再讀一次比對。 */
  let readsWhileActive: { master: Record<string, unknown>; sub: Record<string, unknown> };
  /** 第 6a 步屋主的每一種讀取的狀態碼與內容。退租中、結案後與換屋主後再讀一次比對。 */
  let ownerReadsWhileActive: OwnerReads;
  /** 第 8 步實際送出的包租終止日。第 9 步用它比對，不重算今天。 */
  let masterTerminationDate = '';
  /** 第 8 步結案事件當天的日期。執行中跨過臺北午夜時，它比終止日晚一天。 */
  let masterClosedOn = '';
  const asPractice = () => actAsAccount(w.practice, 'practice');

  it('1. 業者產生住宅包租申請，屋主選租賃單位並送出，業者接受並指派管理人員', async () => {
    const base = await acceptedMasterLeaseRequest('main');
    w = { ...base, masterCaseId: '', masterStartDate: '' };
  }, 120_000);

  it('2. 從申請建立包租案件、填合約、送簽；契約書與附件二完成後生效，轉租同意有效', async () => {
    w = await activeMasterLease(w);
    expect(await subleaseConsentAuthority(w.practice.orgId, w.masterCaseId)).toEqual([{ status: 'verified', lapse_reason: null }]);
  }, 120_000);

  // #1323（併入 dev 後）：包租生效、還沒有轉租與招租時，承租的包租業者看到「待轉租」；屋主看到「出租中」
  it('3. 業者讀到這間房子的租賃單位是「待轉租」、屋主讀到「出租中」，案件是包租', async () => {
    for (const [account, kind, propertyId, flow] of [[w.practice, 'practice', w.practicePropertyId, 'awaiting_sublease'], [w.owner, 'owner', w.ownerPropertyId, 'renting']] as const) {
      const row = await assetRowOf(account, kind, propertyId);
      expect(row, `${kind} 的資產列表有這間`).toBeTruthy();
      expect(row!.units.map((u) => u.flow), kind).toEqual([flow]);
      expect(row!.currentFlow, kind).toContain('包租');
      // 資產詳情是另一條讀取路徑（loadAssetDetail），列表正確不代表詳情正確
      const detail = await loadAssetDetail(propertyId, taipeiDate(0));
      expect(detail.kind, `${kind} 讀得到資產詳情`).toBe('ok');
      expect(detail.kind === 'ok' ? detail.detail.units.map((u) => u.flow) : [], `${kind} 的資產詳情`).toEqual([flow]);
    }
  });

  it('4. 業者建立並發布刊登；前台的詢問人送出詢問，業者的詢問列表有這筆', async () => {
    asPractice();
    listingId = await publishedListing(w);
    // 前台的詢問人沒有登入
    actAsError(new Unauthenticated('未登入'));
    expect((await getPublicListing(req('GET'), { params: Promise.resolve({ id: listingId }) })).status, '前台讀得到公開中的刊登').toBe(200);
    const sent = await submitInquiry(req('POST', { ...TENANT, email: TYPED_EMAIL, viewing_note: '平日晚上', message: '想約看屋', consent: true, notice_version: INQUIRY_NOTICE_VERSION }), ctx(listingId));
    expect(sent.status, await sent.clone().text()).toBe(201);
    asPractice();
    const rows = (await json(await listInquiries())).data as Array<{ listing_id: string; name: string }>;
    expect(rows).toEqual([expect.objectContaining({ listing_id: listingId, name: TENANT.name })]);
  });

  // #1454（PR 1510 之後）：請求照舊送 case_kind: 'lease'，包租業者的詢問改建成轉租案件，連到第 2 步的包租案件，承租人資料從詢問帶入
  it('5a. 業者用這筆詢問擬約：建出轉租草稿，連到包租案件，承租人從詢問帶入（#1454）', async () => {
    asPractice();
    const inquiry = ((await json(await listInquiries())).data as Array<{ id: string; listing_id: string }>).find((r) => r.listing_id === listingId);
    expect(inquiry, '業者的詢問列表有第 4 步刊登的詢問').toBeTruthy();
    const res = await postContract(req('POST', { property_id: w.practicePropertyId, case_kind: 'lease', inquiry_id: inquiry!.id }));
    expect(res.status, await res.clone().text()).toBe(201);
    const created = (await json(res)).data as { id: string; case_id: string; case_kind: string };
    expect(created.case_kind, '請求送 lease，伺服端對包租業者改建轉租').toBe('sublease');
    inquiryDraft = { contractId: created.id, caseId: created.case_id };
    const [row] = await withTx({ kind: 'org', orgId: w.practice.orgId, partyId: w.practice.partyId }, async (tx) =>
      (await tx.query<{ case_kind: string; org_id: string; state: string; master: string | null }>(
        `SELECT case_kind, org_id, state, org.case_prerequisite_id(org_id, id, 'sublet_under') AS master FROM org.cases WHERE id = $1`,
        [inquiryDraft.caseId],
      )).rows,
    );
    expect(row, '案件種類、主辦、狀態、連到的包租案件').toEqual({ case_kind: 'sublease', org_id: w.practice.orgId, state: 'draft', master: w.masterCaseId });
    const contract = (await json(await getContractRoute(req('GET'), ctx(created.id)))).data;
    expect(contract.contract_type).toBe('sublease');
    expect(contract.fields).toMatchObject({ tenantName: TENANT.name, tenantEmail: 'sub-tenant@example.com' });
    expect(contract.fields.terms.partyB.phone, '承租人手機從詢問帶入').toBe(TENANT.phone);
  });

  it('5. 接手 5a 的轉租草稿、送簽（刊登自動下架）、轉租同意確認書交付次承租人、簽署後生效，通知出租人', async () => {
    sub = await subleaseDraft(w, inquiryDraft);
    await sendOk(sub.contractId);
    expect(await stateOf(sub.caseId)).toBe('signing');
    // 轉租送簽時，這個租賃單位的刊登自動下架
    expect((await json(await getListing(req('GET'), ctx(w.practicePropertyId)))).data).toMatchObject({ id: listingId, status: 'unlisted' });
    // 附件二交付：每位承租人一列；取得下載連結後狀態跟著改
    const delivery = (await json(await consentDelivery(req('GET'), ctx(sub.caseId)))).data;
    expect(delivery).toMatchObject({ applicable: true, recipients: [expect.objectContaining({ relation: 'lessee', name: TENANT.name })] });
    const issued = await issueConsentLink(req('POST', { recipient_party_id: delivery.recipients[0].partyId }), ctx(sub.caseId));
    expect(issued.status, await issued.clone().text()).toBe(201);
    expect((await json(issued)).data.link_path).toMatch(/\/sublease-consent\//);
    // 取得下載連結後，這位收件人的交付狀態跟著改成已取得連結
    const afterLink = (await json(await consentDelivery(req('GET'), ctx(sub.caseId)))).data;
    expect(afterLink.recipients[0], '取得連結後的交付狀態').toMatchObject({ partyId: delivery.recipients[0].partyId, state: 'link_issued' });
    tenant = { partyId: delivery.recipients[0].partyId, userId: '' };
    // 業者與次承租人簽完：轉租生效，通知出租人那一區適用
    await completeContract(sub.contractId);
    expect(await stateOf(sub.caseId)).toBe('active');
    const notice = (await json(await lessorNotice(req('GET'), ctx(sub.caseId)))).data;
    expect(notice).toMatchObject({ applicable: true, hasOwner: true });
    expect(notice.notices.map((n: { recipientEmail: string }) => n.recipientEmail), '收件人是屋主').toEqual([w.owner.email]);
    // 轉租生效後，業者的資產列表從「待轉租」變成「出租中」
    expect((await assetRowOf(w.practice, 'practice', w.practicePropertyId))!.units.map((u) => u.flow)).toEqual(['renting']);
  }, 120_000);

  it('6. 轉租的入住點交：業者送出，次承租人用自己的帳號確認', async () => {
    asPractice();
    const id = await submittedInspection(sub.caseId, 'move_in', 100);
    // 次承租人用 email 驗證碼登入（送簽時已是案件成員），在承租人端確認
    await loginNow(pk, TENANT.email);
    const users = await pk.registry<{ id: string; party_id: string }>(`SELECT u.id, u.party_id FROM control.users u JOIN control.parties p ON p.id = u.party_id WHERE p.email = $1`, [TENANT.email]);
    expect(users.map((u) => u.party_id), '登入的帳號就是案件上的次承租人').toEqual([tenant.partyId]);
    tenant.userId = users[0].id;
    actAsContext({ kind: 'party', userId: tenant.userId, partyId: tenant.partyId, requestId: 't' });
    const confirmed = await tenantConfirm(req('POST'), inspectionCtx(sub.caseId, id));
    expect(confirmed.status, await confirmed.clone().text()).toBe(200);
    expect((await json(confirmed)).data.completed).toBe(true);
    asPractice();
    expect(await inspectionState(sub.caseId, id)).toBe('confirmed');
  }, 120_000);

  it('6a. 生效期間的錢與修繕：業者在包租案件與轉租案件各登錄一筆租金入帳、一筆附照片的修繕', async () => {
    asPractice();
    await recordRentAndRepair(w.masterCaseId, 30000);
    await recordRentAndRepair(sub.caseId, 20000);
    expect(await historyOfProperty(w.practicePropertyId), '沒有結束的案件，沒有履歷').toEqual([]);
    expect(await historyOfCase(w.masterCaseId)).toEqual([]);
    masterContractId = (await caseOf(w.masterCaseId)).contracts[0].id as string;
    readsWhileActive = { master: await documentReads(w.masterCaseId, masterContractId, 'master_lease'), sub: await documentReads(sub.caseId, sub.contractId, 'sublease') };
    // 釘住生效時的結果：之後的比對以它為準，前後都讀不到時在這裡就失敗
    const { 契約欄位: masterFields, ...masterOutcomes } = readsWhileActive.master;
    const { 契約欄位: subFields, ...subOutcomes } = readsWhileActive.sub;
    expect(masterFields).toMatchObject({ rent: 30000, deposit: 60000 });
    expect(subFields).toMatchObject({ rent: 20000, deposit: 40000, tenantName: TENANT.name });
    // 簽署紀錄檔：模擬簽署不提供這個檔
    const noAuditTrail = '409 這份文件目前沒有簽署紀錄檔可提供';
    expect(masterOutcomes).toEqual({ 契約清單有這一份: true, 契約預覽: 200, 契約檔案: 200, 現況確認書: 200, 簽署紀錄檔: noAuditTrail });
    // 現況確認書（附件一）：這份轉租契約的範本沒有附件一，用的是現況確認附件（statusAnnex，在契約欄位裡）
    expect(subOutcomes).toEqual({ 契約清單有這一份: true, 契約預覽: 200, 契約檔案: 200, 現況確認書: '404 no_condition_annex', 簽署紀錄檔: noAuditTrail, 附件二的交付: 200, 通知出租人的筆數: 1 });

    ownerReadsWhileActive = await ownerReads(w, sub, masterContractId);
    expect(Object.entries(ownerReadsWhileActive).filter(([, r]) => r.status === 200).map(([name]) => name), '屋主讀得到的').toEqual(['包租詳情', '包租帳務', '包租點交', '包租修繕', '轉租詳情']);
    expect(Object.values(ownerReadsWhileActive).filter((r) => r.status !== 200).map((r) => r.status), '其餘 13 項都和不存在相同').toEqual(Array(13).fill(404));
    // 屋主讀得到業者登錄的每一筆入帳，內容和業者讀到的相同，只有收款帳戶名稱是空值（#1591）
    asPractice();
    const hostReceipts = (await json(await getLedger(req('GET'), ctx(w.masterCaseId)))).data.receipts as Array<Record<string, unknown>>;
    expect(hostReceipts).toEqual([expect.objectContaining({ purpose: 'rent', amount: 30000, accountName: `收租帳戶 ${w.masterCaseId}` })]);
    expect(ownerReadsWhileActive.包租帳務.body.data.receipts).toEqual(hostReceipts.map((r) => ({ ...r, accountName: null })));
    expect((ownerReadsWhileActive.包租帳務.body.data.periods as Array<{ allocated: number }>).reduce((sum, p) => sum + p.allocated, 0)).toBe(30000);
    expect(ownerReadsWhileActive.包租修繕.body.data).toHaveLength(1);
  });

  it('7. 轉租結束：提前終止發起退租、退租點交與次承租人確認、點交證明（系統外完成）、結算、結案', async () => {
    asPractice();
    const started = await postMoveOut(req('POST', earlyTermination('次承租人提前退租', false)), ctx(sub.caseId));
    expect(started.status, await started.clone().text()).toBe(200);
    expect(await stateOf(sub.caseId)).toBe('move_out');
    const id = await submittedInspection(sub.caseId, 'move_out', 200);
    actAsContext({ kind: 'party', userId: tenant.userId, partyId: tenant.partyId, requestId: 't' });
    const confirmed = await tenantConfirm(req('POST'), inspectionCtx(sub.caseId, id));
    expect(confirmed.status, await confirmed.clone().text()).toBe(200);
    // 轉租要等點交證明：承租人確認後案件仍在退租中
    expect((await json(confirmed)).data.caseAdvanced).toBe(false);
    asPractice();
    expect(await stateOf(sub.caseId)).toBe('move_out');
    await settleAndClose(sub.caseId, id);
  }, 120_000);

  it('8. 包租結束：業者提前終止發起退租、退租點交、記錄承租人（業者）的現場確認、點交證明、結算、結案', async () => {
    asPractice();
    masterTerminationDate = taipeiDate(0);
    const started = await postMoveOut(req('POST', earlyTermination('包租業者與屋主合意提前結束', true, masterTerminationDate)), ctx(w.masterCaseId));
    expect(started.status, await started.clone().text()).toBe(200);
    expect((await json(started)).data).toEqual({ state: 'move_out', subleaseNotice: null });
    // 退租中業者還讀得到房子：兩個入口都有第 7 步結束的轉租，含自己填的原因文字（#1576）
    const ownSublease = expect.objectContaining({ caseId: sub.caseId, own: true, caseKind: 'sublease', endReasonText: '次承租人提前退租' });
    expect(await historyOfProperty(w.practicePropertyId)).toEqual([ownSublease]);
    expect(await historyOfCase(w.masterCaseId)).toEqual([ownSublease]);
    expect(await documentReads(w.masterCaseId, masterContractId, 'master_lease'), '退租中業者讀得到的不變').toEqual(readsWhileActive.master);
    expectOwnerReadsUnchanged(await ownerReads(w, sub, masterContractId), ownerReadsWhileActive, { master: 'move_out', sublease: 'closed', added: ['move_out'], moveOutInspection: false });
    // 包租離開生效中：轉租同意改成失效
    expect(await subleaseConsentAuthority(w.practice.orgId, w.masterCaseId)).toEqual([{ status: 'lapsed', lapse_reason: 'case_ended' }]);
    const id = await submittedInspection(w.masterCaseId, 'move_out', 300);
    const onSite = await postOnSiteConfirm(req('POST', {}), inspectionCtx(w.masterCaseId, id));
    expect(onSite.status, await onSite.clone().text()).toBe(200);
    expect((await json(onSite)).data).toMatchObject({ completed: true, caseAdvanced: false });
    expect(await stateOf(w.masterCaseId)).toBe('move_out');
    masterClosedOn = await settleAndClose(w.masterCaseId, id);
  }, 120_000);

  it('9. 結束之後：刊登仍是下架、轉租同意失效、不能再建新的轉租、屋主的出租履歷有這次包租的期間與結束原因', async () => {
    asPractice();
    expect(await subleaseConsentAuthority(w.practice.orgId, w.masterCaseId)).toEqual([{ status: 'lapsed', lapse_reason: 'case_ended' }]);
    // 這裡測的是建立轉租（POST /api/contracts），不是送簽：包租已結案，沒有有效的包租可以連
    const again = await postContract(req('POST', { property_id: w.practicePropertyId, case_kind: 'sublease' }));
    expect(again.status, `包租結案後不能再建轉租：${await again.clone().text()}`).toBeGreaterThanOrEqual(400);
    // 定案（#1576）：包租結案後，業者讀不到房子現在的資料。資產列表沒有這間，讀房子、刊登與房子的履歷，回應和物件不存在相同。
    // 自己經手的舊紀錄從案件進入，見第 10 步
    expect(again.status, '建立轉租：讀不到物件').toBe(404);
    for (const [label, read] of [['房子', getPropertyRoute], ['刊登', getListing], ['房子的履歷', getCaseHistory]] as const) {
      expect((await read(req('GET'), ctx(w.practicePropertyId))).status, `讀${label}`).toBe(404);
    }
    expect(await assetRowOf(w.practice, 'practice', w.practicePropertyId), '業者的資產列表沒有這間').toBeUndefined();
    // 刊登仍是下架：前台讀不到
    actAsError(new Unauthenticated('未登入'));
    expect((await getPublicListing(req('GET'), { params: Promise.resolve({ id: listingId }) })).status).toBe(404);

    actAsAccount(w.owner, 'owner');
    const entries = await historyOfProperty(w.ownerPropertyId);
    // 包租的期間從第 2 步送出的合約起日開始；提前終止時期間的最後一天是第 8 步送出的終止日，結束日是結案當天（case-history/index.ts）
    expect(entries.filter((e) => e.caseKind === 'master_lease')).toEqual([
      expect.objectContaining({ periodStart: w.masterStartDate, periodEnd: masterTerminationDate, endedOn: masterClosedOn, endReason: 'early_termination', endReasonText: '包租業者與屋主合意提前結束' }),
    ]);
    // #1470、ADR-0112 決議 8：屋主不是轉租契約的當事人，讀不到業者在第 7 步填的原因文字。業務、期間、結束日與原因的類別照給
    expect(entries.filter((e) => e.caseKind === 'sublease')).toEqual([expect.objectContaining({ endReason: 'early_termination', endReasonText: null })]);
    expect(JSON.stringify(entries), '整段回應都沒有業者填的原因').not.toContain('次承租人提前退租');
    const ownerRow = await assetRowOf(w.owner, 'owner', w.ownerPropertyId);
    expect(ownerRow!.units.map((u) => u.flow)).toEqual(['idle']);
  }, 120_000);

  // #1576：包租結案後，業者讀得到自己經手的舊紀錄。逐項讀，每一項都從案件或案件的契約進入，不經過房子
  describe('10. 兩件案件都結案後，業者逐項讀自己經手的紀錄（#1576）', () => {
    const cases = () => [
      { label: '包租', caseId: w.masterCaseId, rent: 30000, documentType: 'sublease_consent', inspections: ['move_out'] },
      { label: '轉租', caseId: sub.caseId, rent: 20000, documentType: null, inspections: ['move_in', 'move_out'] },
    ];
    const ok = async (label: string, res: Response) => {
      expect(res.status, `${label}：${res.headers.get('content-type')?.includes('json') ? await res.clone().text() : ''}`).toBe(200);
      return res;
    };
    const fileBytes = async (label: string, res: Response) => new Uint8Array(await (await ok(label, res)).arrayBuffer());

    it('案件清單（API 與列表頁）有兩件，狀態是已結案', async () => {
      asPractice();
      const rows = (await json(await ok('案件清單', await listCases(new NextRequest('http://localhost/api/cases'))))).data as Array<{ id: string; state: string; isHost: boolean }>;
      const page = await loadCaseListNext();
      expect(page.kind).toBe('ok');
      for (const { label, caseId } of cases()) {
        expect(rows.find((r) => r.id === caseId), label).toMatchObject({ state: 'closed', isHost: true });
        expect(page.kind === 'ok' ? page.rows.some((r) => JSON.stringify(r).includes(caseId)) : false, `列表頁有${label}案件`).toBe(true);
      }
    });

    it('案件詳情（API 與詳情頁）與案件事件', async () => {
      asPractice();
      for (const { label, caseId } of cases()) {
        const detail = (await json(await ok(label, await getCase(req('GET'), ctx(caseId))))).data;
        expect(detail.case, label).toMatchObject({ id: caseId, state: 'closed' });
        expect(detail.members.length, `${label}的成員`).toBeGreaterThan(0);
        expect(detail.contracts, `${label}的契約`).toHaveLength(1);
        const reachedStates = (detail.events as Array<{ toState: string }>).map((e) => e.toState);
        for (const state of ['signing', 'active', 'move_out', 'settling', 'closed']) expect(reachedStates, `${label}的案件事件`).toContain(state);
        expect((await loadCaseDetailNext(caseId)).kind, `${label}的詳情頁`).toBe('ok');
      }
    });

    it('契約內容、契約事件、簽署紀錄、已簽的契約書與附件二', async () => {
      asPractice();
      for (const { label, caseId, documentType } of cases()) {
        const detail = await caseOf(caseId);
        const contractId = detail.contracts[0].id as string;
        const contract = (await json(await ok(`${label}契約`, await getContractRoute(req('GET'), ctx(contractId))))).data;
        expect(contract, label).toMatchObject({ id: contractId, status: 'completed' });
        expect((await json(await ok(`${label}契約事件`, await getContractEvents(req('GET'), ctx(contractId))))).data.length).toBeGreaterThan(0);
        await ok(`${label}簽署紀錄`, await getSignatureRecords(req('GET'), ctx(contractId)));
        expect((await fileBytes(`${label}已簽契約書`, await getSignedPdf(req('GET'), ctx(contractId)))).byteLength).toBeGreaterThan(0);
        if (documentType) {
          const doc = (detail.documents as Array<{ type: string; id: string }>).find((d) => d.type === documentType)!;
          expect((await fileBytes(`${label}附件二`, await getDocumentFile(req('GET'), { params: Promise.resolve({ id: caseId, documentId: doc.id }) }))).byteLength).toBeGreaterThan(0);
        }
      }
    });

    it('契約內容、契約清單、預覽、檔案、現況確認書、附件二的交付與通知出租人，和生效期間讀到的相同', async () => {
      asPractice();
      expect(await documentReads(w.masterCaseId, masterContractId, 'master_lease')).toEqual(readsWhileActive.master);
      expect(await documentReads(sub.caseId, sub.contractId, 'sublease')).toEqual(readsWhileActive.sub);
    });

    it('收付只有這件案件自己的入帳', async () => {
      asPractice();
      for (const { label, caseId, rent } of cases()) {
        const ledger = (await json(await ok(label, await getLedger(req('GET'), ctx(caseId))))).data;
        expect(ledger.receipts, label).toEqual([expect.objectContaining({ purpose: 'rent', amount: rent })]);
        expect(ledger.periods.length, `${label}的應收期別`).toBeGreaterThan(0);
        expect(ledger, `${label}已結案，不能再登錄`).toMatchObject({ canRecordPayment: false, canConfigure: false });
      }
    });

    it('點交紀錄、點交照片、系統外完成的紀錄與掃描檔', async () => {
      asPractice();
      for (const { label, caseId, inspections } of cases()) {
        const views = (await json(await ok(label, await listInspections(req('GET'), ctx(caseId))))).data as Array<{ record: { id: string; kind: string; state: string }; photos: Array<{ id: string }> }>;
        expect(views.map((v) => v.record.kind).sort(), label).toEqual([...inspections].sort());
        for (const view of views) {
          expect(view.record.state).toBe('confirmed');
          expect(view.photos, `${label} ${view.record.kind} 的照片`).toHaveLength(1);
          const photo = await getInspectionPhoto(req('GET'), { params: Promise.resolve({ id: caseId, inspectionId: view.record.id, photoId: view.photos[0].id }) });
          expect(await fileBytes(`${label}點交照片`, photo)).toEqual(JPEG);
        }
        const moveOutId = views.find((v) => v.record.kind === 'move_out')!.record.id;
        const completion = (await json(await ok(label, await getExternalCompletion(req('GET'), inspectionCtx(caseId, moveOutId))))).data;
        expect(completion).toMatchObject({ note: '點交證明已在系統外由雙方簽章', hasScan: true });
        expect(await fileBytes(`${label}點交證明掃描檔`, await getCompletionScan(req('GET'), inspectionCtx(caseId, moveOutId)))).toEqual(PDF);
      }
    });

    it('修繕紀錄與修繕照片', async () => {
      asPractice();
      for (const { label, caseId } of cases()) {
        const repairs = (await json(await ok(label, await listRepairs(req('GET'), ctx(caseId))))).data as Array<{ record: { id: string; description: string; state: string }; photos: Array<{ id: string }> }>;
        expect(repairs.map((r) => r.record), label).toEqual([expect.objectContaining({ description: `水龍頭漏水 ${caseId}`, state: 'completed', cost: 800 })]);
        const repairId = repairs[0].record.id;
        const one = (await json(await ok(label, await getRepair(req('GET'), repairCtx(caseId, repairId))))).data;
        const photo = await getRepairPhoto(req('GET'), { params: Promise.resolve({ id: caseId, repairId, photoId: one.photos[0].id }) });
        expect(await fileBytes(`${label}修繕照片`, photo)).toEqual(JPEG);
        // 匯出給承租人的修繕紀錄只有轉租案件有
        if (label === '轉租') expect((await fileBytes(`${label}修繕紀錄匯出`, await exportRepairs(req('GET'), ctx(caseId)))).byteLength).toBeGreaterThan(0);
      }
    });

    it('結算紀錄、結束原因與結算證明檔', async () => {
      asPractice();
      for (const { label, caseId } of cases()) {
        const settlement = await json(await ok(label, await getSettlement(req('GET'), ctx(caseId))));
        expect(settlement.data, label).toMatchObject({ note: '系統外結算，押金已結清' });
        expect(settlement.meta, label).toMatchObject({ canClose: false, canCancelPeriods: false, terminationDate: masterTerminationDate });
        expect(await fileBytes(`${label}結算證明檔`, await getSettlementEvidence(req('GET'), ctx(caseId)))).toEqual(PNG);
        const moveOut = ((await caseOf(caseId)).events as Array<{ type: string; payload: Record<string, unknown> }>).find((e) => e.type === 'move_out_started');
        expect(moveOut?.payload, `${label}的結束原因`).toMatchObject({ endReason: 'early_termination', endReasonText: label === '包租' ? '包租業者與屋主合意提前結束' : '次承租人提前退租' });
      }
    });

    it('出租履歷：從自己主辦的案件讀，兩件都有自己填的原因文字，每一筆都是自己主辦的', async () => {
      asPractice();
      const expected = [
        expect.objectContaining({ caseId: w.masterCaseId, own: true, caseKind: 'master_lease', periodStart: w.masterStartDate, periodEnd: masterTerminationDate, endReason: 'early_termination', endReasonText: '包租業者與屋主合意提前結束' }),
        expect.objectContaining({ caseId: sub.caseId, own: true, caseKind: 'sublease', endReason: 'early_termination', endReasonText: '次承租人提前退租' }),
      ];
      for (const { label, caseId } of cases()) {
        const entries = await historyOfCase(caseId);
        expect(entries, label).toHaveLength(2);
        expect(entries, label).toEqual(expect.arrayContaining(expected));
      }
    });

    it('案件的履歷只給主辦組織：屋主（出租人）得到 404，次承租人得到 403，都和案件不存在時的回應相同', async () => {
      const missing = await (await getOwnCaseHistory(req('GET'), ctx(newUlid()))).text();
      actAsAccount(w.owner, 'owner');
      for (const caseId of [w.masterCaseId, sub.caseId, 'bad-id']) {
        const res = await getOwnCaseHistory(req('GET'), ctx(caseId));
        expect(res.status).toBe(404);
        expect(await res.text()).toBe(missing);
      }
      actAsContext({ kind: 'party', userId: tenant.userId, partyId: tenant.partyId, requestId: 't' });
      // 次承租人用個人身分登入，沒有組織脈絡：查案件之前就擋下
      const [own, unknown] = [await getOwnCaseHistory(req('GET'), ctx(sub.caseId)), await getOwnCaseHistory(req('GET'), ctx(newUlid()))];
      expect([own.status, unknown.status]).toEqual([403, 403]);
      expect(await own.text()).toBe(await unknown.text());
    });

    it('屋主讀得到的不變：兩件案件的每一種讀取，狀態碼與內容都和生效中相同，只差案件往前走的欄位', async () => {
      expectOwnerReadsUnchanged(await ownerReads(w, sub, masterContractId), ownerReadsWhileActive, BOTH_CLOSED);
    });
  });

  it('11. 結案後業者不能寫入：改契約、送簽、收款、點交、修繕、退租與結算都被拒絕，內容不變', async () => {
    asPractice();
    const paymentAccountId = ((await json(await listPaymentAccounts())).data as Array<{ id: string }>)[0].id;
    for (const [label, caseId, contractId, kind] of [['包租', w.masterCaseId, masterContractId, 'master_lease'], ['轉租', sub.caseId, sub.contractId, 'sublease']] as const) {
      const inspectionId = ((await json(await listInspections(req('GET'), ctx(caseId)))).data as Array<{ record: { id: string } }>)[0].record.id;
      const repairId = ((await json(await listRepairs(req('GET'), ctx(caseId)))).data as Array<{ record: { id: string } }>)[0].record.id;
      const snapshot = async () => JSON.stringify([
        await documentReads(caseId, contractId, kind),
        await caseOf(caseId),
        (await json(await getLedger(req('GET'), ctx(caseId)))).data,
        (await json(await listInspections(req('GET'), ctx(caseId)))).data,
        (await json(await listRepairs(req('GET'), ctx(caseId)))).data,
        (await json(await getSettlement(req('GET'), ctx(caseId)))).data,
      ]);
      const before = await snapshot();
      const jpeg = (field: string) => formReq({}, { field, name: 'x.jpg', type: 'image/jpeg', bytes: JPEG });
      const writes: Array<[string, Response]> = [
        ['改契約', await putContract(req('PUT', { fields: { rent: 1 } }), ctx(contractId))],
        ['送簽', await sendContract(req('POST', { method: 'online' }), ctx(contractId))],
        ['作廢契約', await voidContract(req('POST'), ctx(contractId))],
        ['收款', await postReceipt(req('POST', { idempotencyKey: `after-${caseId}`, purpose: 'rent', amount: 1, valueDate: taipeiDate(0), paymentAccountId }), ctx(caseId))],
        ['建立點交', await postInspection(req('POST', { kind: 'move_out' }), ctx(caseId))],
        ['改點交', await patchInspection(req('PATCH', { inspectedOn: taipeiDate(-1) }), inspectionCtx(caseId, inspectionId))],
        ['加點交照片', await postInspectionPhoto(jpeg('photo'), inspectionCtx(caseId, inspectionId))],
        ['送出點交', await submitInspection(req('POST'), inspectionCtx(caseId, inspectionId))],
        ['記錄系統外完成', await postExternalCompletion(req('POST', { completedOn: taipeiDate(0), note: '再記一次' }), inspectionCtx(caseId, inspectionId))],
        ['報修', await postRepair(req('POST', { description: '結案後報修' }), ctx(caseId))],
        ['加修繕照片', await postRepairPhoto(jpeg('photo'), repairCtx(caseId, repairId))],
        ['改修繕狀態', await transitionRepair(req('POST', { type: 'cancel' }), repairCtx(caseId, repairId))],
        ['退租', await postMoveOut(req('POST', earlyTermination('再退一次', kind === 'master_lease')), ctx(caseId))],
        ['取消退租', await cancelMoveOut(req('POST'), ctx(caseId))],
        ['結算', await postSettlement(req('POST', { settledOn: taipeiDate(0), note: '再結一次' }), ctx(caseId))],
      ];
      // 沒有寫入權限時，回應和資料不存在相同。只有退租中或結算中才能做的兩項，以及登錄收款（#1781），主辦組織看得到原因
      const stateBlocked = ['記錄系統外完成', '結算', '收款'];
      for (const [name, res] of writes) expect(res.status, `${label}：${name} ${await res.clone().text()}`).toBe(stateBlocked.includes(name) ? 409 : 404);
      expect(await json(writes.find(([name]) => name === '收款')![1]), `${label}：收款說明這筆錢沒有記進去`).toMatchObject({ code: 'case_ended', renewalCaseId: null });
      expect(await snapshot(), `${label}案件的內容不變`).toBe(before);
    }
    // 用這間房子建立案件、契約或刊登，都和物件不存在相同；舊的刊登也不能重新發布
    for (const case_kind of ['sublease', 'master_lease', 'lease'] as const) {
      const res = await postContract(req('POST', { property_id: w.practicePropertyId, case_kind, ...(case_kind === 'master_lease' ? { request_id: w.requestId } : {}) }));
      expect(res.status, `建立 ${case_kind}：${await res.clone().text()}`).toBe(404);
    }
    expect((await postListing(req('POST', { title: '結案後的刊登', rent: 20000, deposit: 40000, marked_lat: 25.0262, marked_lng: 121.5435 }), ctx(w.practicePropertyId))).status).toBe(404);
    expect((await publishListing(req('POST'), ctx(listingId))).status).toBe(404);
  }, 120_000);

  // 同一間房子包租給第二家業者，走到結案。兩家互相讀不到對方的案件、契約與履歷
  describe('12. 後來接手的包租業者（#1576）', () => {
    let next: World;
    let nextContractId = '';
    const caseReads = [getCase, getLedger, listInspections, listRepairs, getSettlement, getSettlementEvidence, getOwnCaseHistory] as const;
    const expectHidden = async (caseIds: string[], contractIds: string[]) => {
      for (const caseId of caseIds) for (const read of caseReads) expect((await read(req('GET'), ctx(caseId))).status, `${read.name} ${caseId}`).toBe(404);
      for (const contractId of contractIds) for (const read of [getContractRoute, getContractEvents, getSignedPdf]) expect((await read(req('GET'), ctx(contractId))).status, contractId).toBe(404);
      const lists = JSON.stringify([
        (await json(await listCases(new NextRequest('http://localhost/api/cases')))).data,
        (await json(await listContracts())).data,
      ]);
      for (const id of [...caseIds, ...contractIds]) expect(lists).not.toContain(id);
    };

    it('申請有效、還沒有案件時：看得到房子，履歷是空的，看不出前一家業者的案件', async () => {
      const base = await acceptedMasterLeaseRequest('next', w);
      actAsAccount(base.practice, 'practice');
      expect((await getPropertyRoute(req('GET'), ctx(base.practicePropertyId))).status).toBe(200);
      expect(await historyOfProperty(base.practicePropertyId)).toEqual([]);
      next = { ...base, masterCaseId: '', masterStartDate: '' };
    }, 120_000);

    it('後一家的包租生效後，讀不到前一家的案件、契約與履歷；前一家也讀不到後一家的', async () => {
      next = await activeMasterLease(next);
      nextContractId = (await caseOf(next.masterCaseId)).contracts[0].id as string;
      expect(await historyOfProperty(next.practicePropertyId)).toEqual([]);
      expect(await historyOfCase(next.masterCaseId)).toEqual([]);
      await expectHidden([w.masterCaseId, sub.caseId], [masterContractId, sub.contractId]);
      asPractice();
      await expectHidden([next.masterCaseId], [nextContractId]);
      expect((await getPropertyRoute(req('GET'), ctx(next.practicePropertyId))).status).toBe(404);
    }, 120_000);

    it('後一家也結案後：兩家的履歷各自只有自己主辦的，屋主三筆都有', async () => {
      actAsAccount(next.practice, 'practice');
      expect((await postMoveOut(req('POST', earlyTermination('後一家提前結束', true)), ctx(next.masterCaseId))).status).toBe(200);
      const id = await submittedInspection(next.masterCaseId, 'move_out', 400);
      expect((await postOnSiteConfirm(req('POST', {}), inspectionCtx(next.masterCaseId, id))).status).toBe(200);
      await settleAndClose(next.masterCaseId, id);
      expect((await historyOfCase(next.masterCaseId)).map((e) => [e.caseId, e.endReasonText])).toEqual([[next.masterCaseId, '後一家提前結束']]);
      asPractice();
      expect((await historyOfCase(w.masterCaseId)).map((e) => e.caseId).sort()).toEqual([w.masterCaseId, sub.caseId].sort());
      await expectHidden([next.masterCaseId], [nextContractId]);
      actAsAccount(w.owner, 'owner');
      expect((await historyOfProperty(w.ownerPropertyId)).map((e) => e.caseKind).sort()).toEqual(['master_lease', 'master_lease', 'sublease']);
    }, 120_000);
  });

  // 新屋主在前面的案件都結束之後登錄同一個建號，營運者確認所有權變更。他有自己的租賃單位，履歷以租賃單位為準，所以讀不到前一位屋主的
  it('13. 房子換了屋主：新屋主讀不到前面的包租案件與履歷；原業者與原屋主照舊讀得到自己的（#1576）', async () => {
    const buyer = await ownerAccount(pk, 'buyer-main@example.com', '陳先生');
    actAsAccount(buyer, 'owner');
    const registered = await postProperty(req('POST', sampleDraft({ name: '買下的房子', address: ADDRESS, anchor: { key: w.anchorKey } }), '/api/properties'));
    expect(registered.status, await registered.clone().text()).toBe(201);
    const buyerPropertyId = (await json(registered)).data.id as string;
    await advanceOwnership(pk.kit, buyerPropertyId, 'pending_verification', { orgId: buyer.orgId, partyId: buyer.partyId, claimedOwner: '陳大生' });
    const items = await pk.registry<{ id: string; org: string }>(`SELECT id, payload->>'claimant_org_id' AS org FROM registry.review_items WHERE type = 'leasing_authority' AND status = 'open'`);
    const operator = await pk.operatorAccount();
    actAsContext(await resolveRequestContext(operator.token, new Date(Date.now() + 120_000), 'test'));
    const sold = roster('sole', [row('陳○生', '0001', null, true)], taipeiDate(0));
    const decided = await deskDecision(
      new Request('http://localhost/x', { method: 'POST', body: JSON.stringify({ key_match: true, holder_match: true, reason: '謄本相符', roster: sold, confirm_ownership_change: true }) }),
      ctx(items.find((i) => i.org === buyer.orgId)!.id),
    );
    expect(decided.status, await decided.clone().text()).toBe(200);
    const sellerNodes = await withTx({ kind: 'org', orgId: w.owner.orgId, partyId: w.owner.partyId }, async (tx) => (await tx.query<{ status: string }>('SELECT status FROM org.ownership_nodes')).rows);
    expect(sellerNodes, '前一位屋主的權源失效，這是所有權變更').toEqual([{ status: 'lapsed' }]);

    actAsAccount(buyer, 'owner');
    expect(await historyOfProperty(buyerPropertyId)).toEqual([]);
    expect((await getCaseHistory(req('GET'), ctx(w.ownerPropertyId))).status, '前一位屋主的物件').toBe(404);
    for (const caseId of [w.masterCaseId, sub.caseId]) {
      for (const read of [getCase, getLedger, listInspections, listRepairs, getSettlement, getOwnCaseHistory]) expect((await read(req('GET'), ctx(caseId))).status, read.name).toBe(404);
    }
    for (const contractId of [masterContractId, sub.contractId]) expect((await getContractRoute(req('GET'), ctx(contractId))).status).toBe(404);
    expect(((await json(await listCases(new NextRequest('http://localhost/api/cases')))).data as unknown[])).toEqual([]);

    asPractice();
    expect((await historyOfCase(w.masterCaseId)).map((e) => e.caseId).sort()).toEqual([w.masterCaseId, sub.caseId].sort());
    expect(await documentReads(w.masterCaseId, masterContractId, 'master_lease')).toEqual(readsWhileActive.master);
    expect(await documentReads(sub.caseId, sub.contractId, 'sublease')).toEqual(readsWhileActive.sub);
    // 前一位屋主是當時的案件成員，讀得到的不變
    expectOwnerReadsUnchanged(await ownerReads(w, sub, masterContractId), ownerReadsWhileActive, BOTH_CLOSED);
  }, 120_000);
});

describe('包租取消退租之後（#1455）', () => {
  let w: World;
  let listingId = '';
  const listingStatus = async () => (await json(await getListing(req('GET'), ctx(w.practicePropertyId)))).data.status as string;
  /** 前台的詢問人沒有登入，讀這筆刊登的狀態碼。讀完換回業者。 */
  const publicStatus = async () => {
    actAsError(new Unauthenticated('未登入'));
    const { status } = await getPublicListing(req('GET'), { params: Promise.resolve({ id: listingId }) });
    actAsAccount(w.practice, 'practice');
    return status;
  };

  it('包租發起退租：刊登自動下架，轉租同意失效，退租前建好的轉租草稿不能送簽', async () => {
    w = await activeMasterLease(await acceptedMasterLeaseRequest('cancel'));
    listingId = await publishedListing(w);
    const early = await subleaseDraft(w);
    expect((await postMoveOut(req('POST', { endReason: 'expiry' }), ctx(w.masterCaseId))).status).toBe(200);
    expect(await stateOf(w.masterCaseId)).toBe('move_out');
    expect(await listingStatus()).toBe('unlisted');
    expect(await subleaseConsentAuthority(w.practice.orgId, w.masterCaseId)).toEqual([{ status: 'lapsed', lapse_reason: 'case_ended' }]);
    const { res } = await checkThenSend(early.contractId, 'online');
    expect(res.status, await res.clone().text()).toBe(400);
    expect(sendCodesOf(await res.json())).toContain('no_valid_master_lease');
  }, 180_000);

  it('取消退租：回到生效中，另外登錄一筆有效的轉租同意，原本那一筆維持已失效', async () => {
    actAsAccount(w.practice, 'practice');
    expect((await cancelMoveOut(req('POST'), ctx(w.masterCaseId))).status).toBe(200);
    expect(await stateOf(w.masterCaseId)).toBe('active');
    expect(await subleaseConsentAuthority(w.practice.orgId, w.masterCaseId)).toEqual([
      { status: 'lapsed', lapse_reason: 'case_ended' },
      { status: 'verified', lapse_reason: null },
    ]);
  });

  it('取消退租不自動重新上架刊登；業者自己重新發布後，前台讀得到', async () => {
    actAsAccount(w.practice, 'practice');
    expect(await listingStatus()).toBe('unlisted');
    expect(await publicStatus()).toBe(404);
    const published = await publishListing(req('POST'), ctx(listingId));
    expect(published.status, await published.clone().text()).toBe(200);
    expect(await listingStatus()).toBe('published');
    expect(await publicStatus()).toBe(200);
  });

  it('同一個租賃單位的新轉租能建立、送簽、生效', async () => {
    const sub = await subleaseDraft(w);
    await sendOk(sub.contractId);
    expect(await stateOf(sub.caseId)).toBe('signing');
    await completeContract(sub.contractId);
    expect(await stateOf(sub.caseId)).toBe('active');
  }, 120_000);
});

describe('包租生效後才分出的分租單位（#1576）', () => {
  it('分租單位的轉租結案後，履歷從那件轉租案件讀得到；包租案件只讀得到自己的標的。包租結案後照舊', async () => {
    const w = await activeMasterLease(await acceptedMasterLeaseRequest('split'));
    const split = await postSubletUnit(req('POST', { label: '301', confirmed: true }), ctx(w.practicePropertyId));
    expect(split.status, await split.clone().text()).toBe(201);
    const roomPropertyId = (await json(split)).data.id as string;
    const units = (await json(await getPropertiesRoute(new NextRequest('http://localhost/api/properties')))).data as Array<{ id: string; rental_unit_id: string }>;
    const unitOf = (propertyId: string) => units.find((p) => p.id === propertyId)!.rental_unit_id;
    const [roomUnitId, wholeUnitId] = [unitOf(roomPropertyId), unitOf(w.practicePropertyId)];
    expect(roomUnitId).not.toBe(wholeUnitId);

    const room = await subleaseDraft({ ...w, practicePropertyId: roomPropertyId });
    await sendOk(room.contractId);
    await completeContract(room.contractId);
    expect(await stateOf(room.caseId)).toBe('active');
    const endCase = async (caseId: string, reason: string, masterLease: boolean) => {
      const started = await postMoveOut(req('POST', earlyTermination(reason, masterLease)), ctx(caseId));
      expect(started.status, await started.clone().text()).toBe(200);
      const inspectionId = await submittedInspection(caseId, 'move_out', 100);
      const confirmed = await postOnSiteConfirm(req('POST', {}), inspectionCtx(caseId, inspectionId));
      expect(confirmed.status, await confirmed.clone().text()).toBe(200);
      await settleAndClose(caseId, inspectionId);
    };
    await endCase(room.caseId, '301 房提前退租', false);
    const roomEntry = expect.objectContaining({ caseId: room.caseId, own: true, caseKind: 'sublease', endReasonText: '301 房提前退租', rentalUnitId: roomUnitId });
    expect(await historyOfCase(room.caseId)).toEqual([roomEntry]);
    expect(await historyOfCase(w.masterCaseId), '分租單位不是包租案件的標的').toEqual([]);

    await endCase(w.masterCaseId, '包租提前結束', true);
    expect((await getPropertyRoute(req('GET'), ctx(roomPropertyId))).status, '包租結案後，業者讀不到分租單位').toBe(404);
    expect(await historyOfCase(room.caseId)).toEqual([roomEntry]);
    expect(await historyOfCase(w.masterCaseId)).toEqual([expect.objectContaining({ caseId: w.masterCaseId, caseKind: 'master_lease', rentalUnitId: wholeUnitId })]);
  }, 180_000);
});

describe('整戶與分租單位的轉租期間重疊，送簽前擋下（#1260、#1605）', () => {
  /** 檢查只剩期間重疊一個原因，送簽回同一句，而且沒有走到簽署服務商。 */
  async function expectOverlap(w: World, contractId: string, message: string, blockedBy: 'whole_unit' | 'sublet_unit'): Promise<void> {
    const { res, check } = await checkThenSend(contractId, 'online');
    expect(check.reasons).toEqual([{ code: 'term_overlap', message }]);
    expect(res.status).toBe(409);
    expect(await json(res)).toMatchObject({ error: message, code: 'term_overlap', blocked_by: blockedBy });
    // 送簽建立任務之前先寫送出佇列並提交，一列都沒有代表在服務商建立任務之前就擋下
    const outbox = await withTx({ kind: 'org', orgId: w.practice.orgId, partyId: w.practice.partyId }, (tx) => tx.query('SELECT 1 FROM org.outbox WHERE subject_id = $1', [contractId]));
    expect(outbox.rows).toEqual([]);
  }

  it('兩個方向都擋，說是哪一邊佔著；分租單位彼此之間、期間不重疊照舊能送簽', async () => {
    const w = await activeMasterLease(await acceptedMasterLeaseRequest('overlap'));
    const splitRoom = async (label: string): Promise<World> => {
      const split = await postSubletUnit(req('POST', { label, confirmed: true }), ctx(w.practicePropertyId));
      expect(split.status, await split.clone().text()).toBe(201);
      return { ...w, practicePropertyId: (await json(split)).data.id as string };
    };
    const [r301, r302] = [await splitRoom('301'), await splitRoom('302')];
    const term = (from: number, to: number) => ({ startDate: taipeiDate(from), endDate: taipeiDate(to) });

    // 分租單位先佔著：另一個分租單位能送簽，整戶擋下
    const first = term(0, 365);
    await sendOk((await subleaseDraft(r301, undefined, first)).contractId);
    await sendOk((await subleaseDraft(r302, undefined, term(0, 300))).contractId);
    const overlapping = term(365, 700);
    await expectOverlap(w, (await subleaseDraft(w, undefined, overlapping)).contractId, `這個物件的分租單位「301」在 ${overlapping.startDate} 到 ${first.endDate} 已經有轉租，期間不得重疊`, 'sublet_unit');

    // 接在隔天的整戶能送簽，之後換成整戶佔著，分租單位擋下
    const whole = term(366, 700);
    // 整戶還在送簽處理中時就擋下，說明和送簽成立之後相同（#1639）
    const late = term(600, 900);
    const lateDraft = (await subleaseDraft(r301, undefined, late)).contractId;
    const wholeTaken = `這個物件的整戶在 ${late.startDate} 到 ${whole.endDate} 已經有轉租，期間不得重疊`;
    const wholeDraft = (await subleaseDraft(w, undefined, whole)).contractId;
    let blockedWhileSending = false;
    createTaskHook.during = async () => {
      await expectOverlap(w, lateDraft, wholeTaken, 'whole_unit');
      blockedWhileSending = true;
    };
    await sendOk(wholeDraft);
    expect(blockedWhileSending).toBe(true);
    await expectOverlap(w, lateDraft, wholeTaken, 'whole_unit');
  }, 180_000);
});

describe('租賃與包租之間，房子還沒點交歸還（#1710）', () => {
  /** 屋主自己出租的草稿，可以送簽。 */
  async function ownerLeaseDraft(owned: OwnedProperty): Promise<{ id: string; caseId: string }> {
    actAsAccount(owned.owner, 'owner');
    const created = await postContract(req('POST', { property_id: owned.ownerPropertyId, case_kind: 'lease' }));
    expect(created.status, await created.clone().text()).toBe(201);
    const { id, case_id: caseId } = (await json(created)).data as { id: string; case_id: string };
    const put = await putContract(
      req('PUT', {
        fields: { landlordName: '王大明', landlordEmail: owned.owner.email, tenantName: TENANT.name, tenantEmail: TENANT.email, startDate: taipeiDate(10), endDate: taipeiDate(375), rent: 21000 },
        signing_method: 'online',
        signature_fields: [{ id: 'a', signer: 'party_a', ...box }, { id: 'b', signer: 'party_b', ...box, y: 0.3 }],
      }),
      ctx(id),
    );
    expect(put.status, await put.clone().text()).toBe(200);
    const review = await postReviewDelivery(req('POST', { delivered_on: taipeiDate(-4) }), ctx(id));
    expect(review.status, await review.clone().text()).toBe(200);
    return { id, caseId };
  }
  /** 案件生效中，租期昨天屆滿。 */
  async function expire(orgId: string, caseId: string): Promise<void> {
    await activateCase(pk.kit, orgId, caseId);
    await pk.kit.asOwner(async (db) => {
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [orgId]);
      await db.query('UPDATE org.cases SET term_start = $2, term_end = $3 WHERE id = $1', [caseId, taipeiDate(-366), taipeiDate(-1)]);
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    });
  }
  async function expectBlocked(contractId: string, message: string): Promise<void> {
    const { res, check } = await checkThenSend(contractId, 'online');
    expect(check.reasons).toContainEqual({ code: 'term_overlap', message });
    expect(res.status).toBe(409);
    if (check.reasons.length === 1) expect(await json(res)).toMatchObject({ error: message, code: 'term_overlap', blocked_by: 'whole_unit' });
  }

  it('包租期滿、業者還沒歸還：屋主的新租約擋下；屋主結束此案件之後能送簽', async () => {
    const w = await activeMasterLease(await acceptedMasterLeaseRequest('master-holdover'));
    await expire(w.practice.orgId, w.masterCaseId);
    const lease = await ownerLeaseDraft(w);
    await expectBlocked(lease.id, '這個物件的整戶，原包租已到期或終止，房子還沒點交歸還，不能再租給別人。原包租由業者完成退租點交，或登錄催告後推進到結算中，或期滿且沒有進行中的轉租時由屋主結束此案件，才能送簽');
    const released = await postRelease(req('POST'), ctx(w.masterCaseId));
    expect(released.status, await released.clone().text()).toBe(200);
    await sendOk(lease.id);
  }, 120_000);

  it('屋主的租約到期、承租人還沒搬走：業者的包租擋下', async () => {
    const base = await acceptedMasterLeaseRequest('lease-holdover');
    const old = await ownerLeaseDraft(base);
    await expire(base.owner.orgId, old.caseId);
    const { masterContractId } = await readyMasterLease(base);
    await expectBlocked(masterContractId, '這個物件的整戶，原租約已到期或終止，房子還沒點交歸還，不能包租給業者。原租約完成退租點交，或登錄催告後推進到結算中，才能送簽');
  }, 120_000);
});
