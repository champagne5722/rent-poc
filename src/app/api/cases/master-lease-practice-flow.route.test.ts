import fs from 'node:fs';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { loadAssetDetail } from '@/lib/asset-detail/load';
import { loadAssetList } from '@/lib/asset-list/live-load';
import type { PropertyAssetRow } from '@/lib/asset-list/row';
import { DATA_DIR } from '@/lib/db';
import type { FileStore } from '@/lib/file-store';
import { INQUIRY_NOTICE_VERSION } from '@/lib/inquiries/notice';
import { setMailer } from '@/lib/mailer';
import { createMockMailer } from '@/lib/mailer/mock-mailer';
import { FILLED_MASTER_ANNEXES } from '@/lib/master-lease-annex/filled.fixture';
import { actAsAccount, cookieOf, establishProperty, json, jsonRequest, loginNow, ownerAccount, sampleDraft, setupPracticeKit, verifiedPractice, type Account, type OwnerAccount, type PracticeKit } from '@/lib/mandate-requests/test-kit';
import { withTx } from '@/lib/pg/database';
import { defaultStatusAnnex } from '@/lib/status-annex';
import { statusAnnexPageMap } from '@/lib/status-annex/server';
import { getContract } from '@/lib/contracts';
import { actAsContext, actAsError } from '@/lib/pg/route-test-kit';
import { Unauthenticated } from '@/lib/request-context';
import { newUlid } from '@/lib/pg/ulid';
import { taipeiDateOf } from '@/lib/review-period';
import { POST as postContract } from '../contracts/route';
import { GET as getContractRoute, PUT as putContract } from '../contracts/[id]/route';
import { GET as getPractitioners, PUT as putPractitioners } from '../contracts/[id]/practitioners/route';
import { POST as postReviewDelivery } from '../contracts/[id]/review-delivery/route';
import { checkThenSend, sendCodesOf } from '../contracts/send-check-test-kit';
import { GET as listInquiries } from '../inquiries/route';
import { POST as publishListing } from '../listings/[id]/publish/route';
import { POST as postCreateRequest } from '../mandate-requests/route';
import { GET as getRequest } from '../mandate-requests/[id]/route';
import { POST as postClaim } from '../mandate-requests/link/[code]/claim/route';
import { POST as postAccept } from '../mandate-requests/[id]/accept/route';
import { postSubmit } from '../mandate-requests/submit-test-kit';
import { POST as advanceContract } from '../mock/advance/route';
import { GET as getCaseHistory } from '../properties/[id]/case-history/route';
import { GET as getListing, POST as postListing } from '../properties/[id]/listing/route';
import { GET as getPropertiesRoute, POST as postProperty } from '../properties/route';
import { GET as getPublicListing } from '../rent/listings/[id]/route';
import { POST as submitInquiry } from '../rent/listings/[id]/inquiries/route';
import { POST as tenantConfirm } from '../tenant/cases/[id]/inspections/[inspectionId]/confirm/route';
import { POST as advanceDocument } from './[id]/documents/[documentId]/advance/route';
import { GET as listInspections, POST as postInspection } from './[id]/inspections/route';
import { PATCH as patchInspection } from './[id]/inspections/[inspectionId]/route';
import { POST as postExternalCompletion } from './[id]/inspections/[inspectionId]/external-completion/route';
import { POST as postOnSiteConfirm } from './[id]/inspections/[inspectionId]/on-site-confirm/route';
import { POST as submitInspection } from './[id]/inspections/[inspectionId]/submit/route';
import { POST as postMoveOut } from './[id]/move-out/route';
import { POST as cancelMoveOut } from './[id]/move-out/cancel/route';
import { GET as getCase } from './[id]/route';
import { POST as postSettlement } from './[id]/settlement/route';
import { GET as consentDelivery } from './[id]/sublease-consent-delivery/route';
import { POST as issueConsentLink } from './[id]/sublease-consent-delivery/link/route';
import { GET as lessorNotice } from './[id]/sublease-owner-notice/route';

// 包租給業者的整條商業邏輯（#1456，上層 #1234，地圖 #845）。使用者 2026-12-24：「你只要先讓後端確保商業邏輯是通了就好」（原話是簡體，這裡改用繁體）。
// 九步照票 #1456，每一步都經過正式的 route handler（業者、屋主、次承租人各用自己的身分），對回應下斷言，不直接改資料表的狀態。
// 資料準備走既有的測試工具：登入與建組織（mandate-requests/test-kit.ts）、物件核對（establishProperty 走謄本與營運者判定）。
// 下列兩項直接寫 registry，不經過營運者的核對流程：業者的業別核對（verifiedPractice 把許可改成已驗證）、
// 管理人員的證書與任職（同 mandate-requests-decisions.route.test.ts 的 seedManager）。簽署走模擬（POST /api/mock/advance 與文件的 advance）。
// 讓合約結束不改時間：轉租與包租都用「提前終止」，終止日是今天（伺服器照常檢查在租期內）。轉租的交付合約全文日期填 4 天前（審閱期滿 3 日才能線上送簽）。
// 從詢問擬約（#1454，PR 1510 之後）：請求照舊送 case_kind: 'lease'，伺服端對包租業者改建轉租案件。第 5a 步建出的這份草稿，第 5 步直接填完送簽，同一個租賃單位不留兩份草稿。
// 第二個 describe 是包租取消退租之後（#1455）：轉租同意重新登錄，同一個租賃單位的新轉租走到生效。
// 步驟之間共用狀態，所以同一個 describe 依序執行；前一步失敗時後面的步驟跟著失敗，第一個失敗的就是走不通的那一步。

vi.mock('@/lib/current-request-context', async () => ({ requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext }));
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
  const res = await advanceContract(req('POST', { contract_id: contractId, event: 'completed' }));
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

/** 點交：建立、填日期度數與每一列設備、送出。回傳點交編號。 */
async function submittedInspection(caseId: string, kind: 'move_in' | 'move_out', meter: number): Promise<string> {
  const created = await postInspection(req('POST', { kind }), ctx(caseId));
  expect(created.status, await created.clone().text()).toBe(201);
  const view = (await json(created)).data as { record: { id: string; rows: Array<{ rowNo: number }> } };
  const id = view.record.id;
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

/**
 * 退租點交確認之後到結案：點交證明在系統外完成，案件進結算中，記錄系統外結算，結案。
 * 整條流程沒有在平台記押金的收付，所以沒有未結押金。回傳結案事件當天的臺北日期。
 */
async function settleAndClose(caseId: string, inspectionId: string): Promise<string> {
  const external = await postExternalCompletion(req('POST', { completedOn: taipeiDate(0), note: '點交證明已在系統外由雙方簽章' }), inspectionCtx(caseId, inspectionId));
  expect(external.status, await external.clone().text()).toBe(201);
  expect(await stateOf(caseId)).toBe('settling');
  const settled = await postSettlement(req('POST', { settledOn: taipeiDate(0), note: '系統外結算，押金已結清' }), ctx(caseId));
  expect(settled.status, await settled.clone().text()).toBe(201);
  expect((await json(settled)).data, '沒有未結押金').toMatchObject({ state: 'closed', unsettledDeposit: false });
  const { case: record, events } = await caseOf(caseId);
  expect(record.state).toBe('closed');
  return taipeiDateOf(new Date((events as Array<{ toState: string; occurredAt: string }>).find((e) => e.toState === 'closed')!.occurredAt));
}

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
  requestId: string;
  practicePropertyId: string;
  masterCaseId: string;
  /** 第 2 步實際送出的包租合約起日。第 9 步用它比對，不重算今天（跨臺北午夜會差一天）。 */
  masterStartDate: string;
}

/** 第 1 步：業者產生住宅包租申請連結，屋主綁定、同意送出者資料告知、選租賃單位送出，業者接受並指派管理人員。 */
async function acceptedMasterLeaseRequest(tag: string): Promise<Omit<World, 'masterCaseId' | 'masterStartDate'>> {
  const practice = await verifiedPractice(pk, `practice-${tag}@example.com`);
  const manager = await seedManager(practice);
  const owner = await ownerAccount(pk, `owner-${tag}@example.com`, '王大明');
  actAsAccount(owner, 'owner');
  const registered = await postProperty(req('POST', sampleDraft({ name: `包租物件 ${tag}`, address: ADDRESS }), '/api/properties'));
  expect(registered.status).toBe(201);
  const ownerPropertyId = (await json(registered)).data.id as string;
  await establishProperty(pk, owner, ownerPropertyId);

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
  return { practice, owner, ownerPropertyId, requestId, practicePropertyId };
}

/** 第 2 步：從申請建立包租案件、填契約書與附件、指派、送簽，契約書與附件二模擬簽署完成。回傳生效中的包租案件。 */
async function activeMasterLease(base: Omit<World, 'masterCaseId' | 'masterStartDate'>): Promise<World> {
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
async function subleaseDraft(w: World, existing?: { contractId: string; caseId: string }): Promise<{ contractId: string; caseId: string }> {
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
      fields: { ...(existing ? {} : { tenantName: TENANT.name, tenantEmail: TENANT.email }), startDate: taipeiDate(0), endDate: taipeiDate(365), rent: 20000, deposit: 40000, payDay: 5, terms: { ...terms, scope: 'whole', partyB: { ...terms.partyB, mailingAddress: '台北市士林區某路 3 號' } }, statusAnnex: filledStatusAnnex() },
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
    // 現況，不是定案：包租結案後業者讀不到這間房子（資產列表沒有這一列、刊登讀取與建立都和物件不存在相同的 404）。
    // 業者能不能查自己的舊紀錄，2026-12-25 還在等產品決定；定案後這三行要跟著改
    expect(again.status, '現況：建立轉租回 404（讀不到物件）').toBe(404);
    expect((await getListing(req('GET'), ctx(w.practicePropertyId))).status, '現況：讀刊登回 404').toBe(404);
    expect(await assetRowOf(w.practice, 'practice', w.practicePropertyId), '現況：業者的資產列表沒有這間').toBeUndefined();
    // 刊登仍是下架：前台讀不到
    actAsError(new Unauthenticated('未登入'));
    expect((await getPublicListing(req('GET'), { params: Promise.resolve({ id: listingId }) })).status).toBe(404);

    actAsAccount(w.owner, 'owner');
    const history = await getCaseHistory(req('GET'), ctx(w.ownerPropertyId));
    expect(history.status, await history.clone().text()).toBe(200);
    const entries = (await json(history)).data as Array<{ caseKind: string; periodStart: string; periodEnd: string; endedOn: string; endReason: string; endReasonText: string }>;
    // 包租的期間從第 2 步送出的合約起日開始；提前終止時期間的最後一天是第 8 步送出的終止日，結束日是結案當天（case-history/index.ts）
    expect(entries.filter((e) => e.caseKind === 'master_lease')).toEqual([
      expect.objectContaining({ periodStart: w.masterStartDate, periodEnd: masterTerminationDate, endedOn: masterClosedOn, endReason: 'early_termination', endReasonText: '包租業者與屋主合意提前結束' }),
    ]);
    // #1470、ADR-0112 決議 8：屋主不是轉租契約的當事人。業者在第 7 步填的原因文字不給屋主；業務、期間、結束日與原因的類別照舊
    const subleaseEntries = entries.filter((e) => e.caseKind === 'sublease');
    expect(subleaseEntries).toEqual([expect.objectContaining({ endReason: 'early_termination', endReasonText: null })]);
    expect(JSON.stringify((await json(await getCaseHistory(req('GET'), ctx(w.ownerPropertyId)))).data), 'API 回應整段都沒有業者填的原因').not.toContain('次承租人提前退租');
    const ownerRow = await assetRowOf(w.owner, 'owner', w.ownerPropertyId);
    expect(ownerRow!.units.map((u) => u.flow)).toEqual(['idle']);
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
