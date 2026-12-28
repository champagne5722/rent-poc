import fs from 'node:fs';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { DATA_DIR } from '@/lib/db';
import { setMailer } from '@/lib/mailer';
import { createMockMailer } from '@/lib/mailer/mock-mailer';
import { filledManagementAnnexWithContent } from '@/lib/management-notice-fixtures';
import { MANDATOR_NOTICE_TEXT_VERSION } from '@/lib/mandator-notice-choice';
import { loadRequestDetail } from '@/lib/mandate-requests/page-load';
import { actAsAccount, cookieOf, json, jsonRequest, ownerAccount, sampleDraft, setupPracticeKit, verifiedPractice, type Account, type OwnerAccount, type PracticeKit } from '@/lib/mandate-requests/test-kit';
import { FILLED_MASTER_ANNEXES } from '@/lib/master-lease-annex/filled.fixture';
import { loadMyTodo } from '@/lib/my-todo/load';
import { roster, row } from '@/lib/ownership/outcome-cases';
import { verifyProperty } from '@/lib/ownership/test-kit';
import { withTx } from '@/lib/pg/database';
import { nextAnchorKey } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import { taipeiDateOf } from '@/lib/review-period';
import type { SignatureField } from '@/lib/types';
import { POST as abandonCase } from '../cases/[id]/abandon/route';
import { POST as advanceDocument } from '../cases/[id]/documents/[documentId]/advance/route';
import { GET as getCaseItems } from '../cases/[id]/mandate-items/route';
import { PUT as putMandatorContact } from '../cases/[id]/mandator-contact/route';
import { GET as getCase } from '../cases/[id]/route';
import { POST as terminateCase } from '../cases/[id]/terminate/route';
import { GET as getMandateItems, PUT as putMandateItems } from '../contracts/[id]/mandate-items/route';
import { GET as getPractitioners, PUT as putPractitioners } from '../contracts/[id]/practitioners/route';
import { GET as getContractRoute, PUT as putContract } from '../contracts/[id]/route';
import { POST as sendContract } from '../contracts/[id]/send/route';
import { POST as voidContract } from '../contracts/[id]/void/route';
import { deliverDraft } from '../contracts/review-delivery-test-kit';
import { POST as postContract } from '../contracts/route';
import { checkSend } from '../contracts/send-check-test-kit';
import { POST as advanceContract } from '../mock/advance/route';
import { GET as getProperties, POST as postProperty } from '../properties/route';
import { POST as postAccept } from './[id]/accept/route';
import { POST as postEnd } from './[id]/end/route';
import { GET as getRequest } from './[id]/route';
import { POST as postClaim } from './link/[code]/claim/route';
import { POST as postCreateRequest } from './route';
import { postSubmit } from './submit-test-kit';

// #1720 第 3 項的重現：已接受的申請被結束（registry.end_mandate_request）之後，從它長出來的案件怎麼樣。
//
// 這個檔是「描述現況」的測試：產品規則還沒定，所以每一項都寫成現在的實際行為並通過，不寫成預期失敗。
// 斷言旁標「現況（非定案）」的，描述的是目前的行為，不是定案的規則；規則定了之後，照規則改這些斷言。
// 標「前置」的只是確認情境搭起來了。
//
// 全程經過正式的 route handler（業者、屋主各用自己的身分）：產生申請連結、綁定、送出、接受、建立案件與草稿、送簽、模擬簽署、結束申請。
// 資料準備照既有測試（cases/master-lease-practice-flow.route.test.ts、cases/case-managed-lease-end-to-end.route.test.ts）：
// 業別核對、登記證字號、管理人員的證書與任職直接寫 registry；物件核對走 verifyProperty（謄本與營運者判定）；簽署走模擬。
// 申請失效那一項把接受時間往前撥 31 天（同 contracts/contracts.practice-gate.route.test.ts）。
//
// 沒有涵蓋：
// - 委託租賃申請（letting_mandate）。
// - 未接受（declined）與已收回（withdrawn）：兩者只能從「待業者接受」轉入，那時還不能建案件（cases_source_guard 要求申請有效），所以沒有案件可談。
// 連線是 PGlite 的 app_rw，RLS、觸發器與 authorize() 都生效。

vi.mock('@/lib/current-request-context', async () => ({ requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext }));
// 簽署模組把文件寫在 DATA_DIR。換成暫存目錄，測試不碰 repo 的 data/
vi.mock('@/lib/db', async (importOriginal) => {
  const os = await import('node:os');
  const fsMod = await import('node:fs');
  const pathMod = await import('node:path');
  return { ...(await importOriginal<typeof import('@/lib/db')>()), DATA_DIR: fsMod.mkdtempSync(pathMod.join(os.tmpdir(), 'request-ended-case-')) };
});
// 簽署模組在載入時就取 FileStore，所以用 vi.hoisted 備好容器，store 在 beforeAll 建好後才接上
const held = vi.hoisted(() => ({ pk: undefined as undefined | { store: import('@/lib/file-store').FileStore } }));
vi.mock('@/lib/file-store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/file-store')>()),
  getFileStore: () => new Proxy({}, { get: (_t, key) => (held.pk!.store as unknown as Record<string | symbol, unknown>)[key] }) as import('@/lib/file-store').FileStore,
}));

let pk: PracticeKit;
/** 第一家業者：接受申請、建立案件的那一家。 */
let practice: Account;
/** 第二家業者：申請結束之後，屋主把同一個租賃單位再送給它。 */
let practice2: Account;
let owner: OwnerAccount;
let manager: string;
let manager2: string;

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (method: string, body?: unknown) => jsonRequest('/api/x', method, body);
const taipeiDate = (days = 0) => taipeiDateOf(new Date(Date.now() + days * 86_400_000));
const asPractice = (account: Account = practice) => actAsAccount(account, 'practice');
const asOwner = () => actAsAccount(owner, 'owner');
const ADDRESS = '台北市大安區和平東路二段 168 號 6 樓';
const MANDATOR_CONTACT = { registeredAddress: '台北市中正區某路 1 號', mailingAddress: '台北市中正區某路 2 號', phone: '0912-345-678' };
const ELECTRONIC_NOTICE = { email: true, platform: false, textVersion: MANDATOR_NOTICE_TEXT_VERSION };

let managerSerial = 400000;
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

beforeAll(async () => {
  // 指派與送簽用真實的登錄 adapter（讀資料庫）。vitest 預設是假資料，假資料的執業人員不在這個資料庫裡
  vi.stubEnv('PRACTICE_REGISTRY', 'live');
  setMailer(createMockMailer());
  pk = await setupPracticeKit();
  held.pk = pk;
  await pk.reset();
  practice = await verifiedPractice(pk, 'practice-ended@example.com');
  practice2 = await verifiedPractice(pk, 'practice-second@example.com');
  owner = await ownerAccount(pk, 'owner-ended@example.com', '王大明');
  // 登記證字號由業者在業別送件時填，委託管理合約的受託人登記證字號取自它，這裡直接寫（同 case-managed-lease-end-to-end.route.test.ts）
  await pk.kit.asOwner((db) => db.query(`UPDATE registry.practice_licenses SET permit_no = '測試字第123456號' WHERE kind = 'management'`));
  manager = await seedManager(practice);
  manager2 = await seedManager(practice2);
}, 180_000);
afterAll(async () => {
  vi.unstubAllEnvs();
  setMailer(undefined);
  await pk.close();
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

// ---- 情境的搭建（每一步都是正式的 route）----

/** 屋主登錄一個物件並通過核對。回傳屋主的物件與租賃單位。 */
async function ownerUnit(tag: string): Promise<{ propertyId: string; unitId: string }> {
  asOwner();
  const registered = await postProperty(jsonRequest('/api/properties', 'POST', sampleDraft({ name: `物件 ${tag}`, address: ADDRESS, anchor: { key: nextAnchorKey() } })));
  expect(registered.status, await registered.clone().text()).toBe(201);
  const propertyId = (await json(registered)).data.id as string;
  await verifyProperty(pk.kit, propertyId, { orgId: owner.orgId, partyId: owner.partyId, roster: roster('sole', [row('王○明', '0001', null, true)]) });
  asOwner();
  const list = (await json(await getProperties(new NextRequest('http://localhost/api/properties')))).data as Array<{ id: string; rental_unit_id: string }>;
  return { propertyId, unitId: list.find((p) => p.id === propertyId)!.rental_unit_id };
}

/** 業者產生申請連結，屋主綁定、同意送出者資料告知、選這個租賃單位送出。回傳送出的回應，由呼叫端下斷言。 */
async function submitRequest(kind: 'management' | 'master_lease', unitId: string, to: Account): Promise<{ requestId: string; submitted: Response }> {
  asPractice(to);
  const created = await postCreateRequest(jsonRequest('/api/mandate-requests', 'POST', { kind }));
  expect(created.status, await created.clone().text()).toBe(201);
  const { id: requestId, link_path } = (await json(created)).data as { id: string; link_path: string };
  asOwner();
  const claim = await postClaim(jsonRequest('/x', 'POST', {}, cookieOf(owner.token)), { params: Promise.resolve({ code: link_path.replace('/request/', '') }) });
  expect(claim.status, await claim.clone().text()).toBe(200);
  return { requestId, submitted: await postSubmit(req('POST', { unit_ids: [unitId] }), ctx(requestId)) };
}

/** 業者接受申請並指派管理人員。回傳業者組織裡來源是這份申請的物件。 */
async function acceptRequest(requestId: string, by: Account, managerId: string): Promise<string> {
  asPractice(by);
  const accepted = await postAccept(req('POST', { manager_employment_id: managerId }), ctx(requestId));
  expect(accepted.status, await accepted.clone().text()).toBe(200);
  const propertyId = (await sourcePropertyIds(requestId))[0] ?? '';
  expect(propertyId, '前置：業者接受後有來源是這份申請的物件').not.toBe('');
  return propertyId;
}

/** 屋主送出、業者接受。回傳申請與業者的物件。 */
async function acceptedRequest(kind: 'management' | 'master_lease', unitId: string, by: Account = practice, managerId: string = manager): Promise<{ requestId: string; practicePropertyId: string }> {
  const { requestId, submitted } = await submitRequest(kind, unitId, by);
  expect(submitted.status, await submitted.clone().text()).toBe(200);
  return { requestId, practicePropertyId: await acceptRequest(requestId, by, managerId) };
}

/** 業者從申請建立委託管理案件與草稿，填到可以線上送簽（委託人的聯絡資料由屋主自己填）。 */
async function managementDraft(by: Account, requestId: string): Promise<{ contractId: string; caseId: string }> {
  asPractice(by);
  const res = await postContract(jsonRequest('/api/contracts', 'POST', { case_kind: 'management', request_id: requestId }));
  expect(res.status, await res.clone().text()).toBe(201);
  const { id: contractId, case_id: caseId } = (await json(res)).data as { id: string; case_id: string };
  const items = (await json(await getMandateItems(req('GET'), ctx(contractId)))).data.items as Array<{ propertyId: string }>;
  const unit = items[0].propertyId;
  expect((await putMandateItems(req('PUT', { items: [{ propertyId: unit, scopes: ['repair', 'handover'] }] }), ctx(contractId))).status).toBe(200);
  const seat = (await json(await getPractitioners(req('GET'), ctx(contractId)))).data.options.seats.find((s: { ruleId: string }) => s.ruleId.endsWith('.practitioner'));
  const entity = seat.entities[0];
  const assigned = await putPractitioners(req('PUT', { assignments: [{ slot: seat.ruleId, entityId: entity.id, practitionerId: entity.practitioners[0].id, partySignerId: entity.partySigners[0].id }] }), ctx(contractId));
  expect(assigned.status, await assigned.clone().text()).toBe(200);
  const fields = {
    termStart: '2026-12-01',
    termEnd: '2027-11-30',
    feeMode: 'rent_percentage',
    feeValue: 8,
    mandatary: { representative: '陳代表', registeredAddress: '台北市信義區某路 2 號', phone: '0223456789' },
    manager: { mailingAddress: '台北市信義區某路 2 號', phone: '0223456789' },
    managementTerms: { feePeriodMonths: 1, feePayDay: 5, feePayMethods: ['other'], feeOtherNote: '現金給付', dunningDays: 7, optionalItems: [], reviewDays: 3 },
    units: { [unit]: { lotNo: '示範段 1 地號', totalArea: 45.5, mainBuilding: '五層 45.5 平方公尺，用途住家', hasParking: false, hasEncumbrance: false, hasSeizure: false, range: 'whole' } },
    statusAnnex: filledManagementAnnexWithContent(),
  };
  const put = await putContract(req('PUT', { fields, signing_method: 'online' }), ctx(contractId));
  expect(put.status, await put.clone().text()).toBe(200);
  asOwner();
  const filled = await putMandatorContact(req('PUT', { ...MANDATOR_CONTACT, electronicNotice: ELECTRONIC_NOTICE }), ctx(caseId));
  expect(filled.status, await filled.clone().text()).toBe(200);
  asPractice(by);
  // 簽署區域：每個席位在本文有框，專任管理人員在附件頁也有框（頁碼由 PDF 版面算出，同 contracts.management-flow.route.test.ts）
  const { statusAnnexPageMap } = await import('@/lib/status-annex/server');
  const pages = await withTx({ kind: 'org', orgId: by.orgId, partyId: by.partyId }, async (tx) => {
    const { getContract: load } = await import('@/lib/contracts');
    const { getMandateItems: loadItems } = await import('@/lib/mandate-schedule/repository');
    return statusAnnexPageMap((await load(tx, contractId))!, await loadItems(tx, contractId));
  });
  const field = (slot: string, signer: SignatureField['signer'], page: number, n: number): SignatureField => ({ id: `${slot}-${page}-${n}`, signer, slot, page, x: 0.1 + n * 0.2, y: 0.8, w: 0.18, h: 0.08 });
  const signatureFields: SignatureField[] = [
    field('management.managed.party_a', 'party_a', pages!.signaturePage, 0),
    field('management.managed.practitioner', 'practitioner', pages!.signaturePage, 1),
    field('management.managed.party_b', 'party_b', pages!.signaturePage, 2),
    field('management.managed.practitioner', 'practitioner', pages!.statusAnnexPage!, 1),
  ];
  expect((await putContract(req('PUT', { signature_fields: signatureFields }), ctx(contractId))).status).toBe(200);
  // 審閱期（MIL-242）：交付日早得多，三個曆日已滿
  await deliverDraft(contractId);
  return { contractId, caseId };
}

const box = { page: 0, x: 0.1, y: 0.1, w: 0.2, h: 0.05 };
/** 業者從申請建立包租案件與草稿，填到可以線上送簽（同 master-lease-practice-flow.route.test.ts 的 readyMasterLease）。 */
async function masterLeaseDraft(by: Account, requestId: string, propertyId: string): Promise<{ contractId: string; caseId: string }> {
  asPractice(by);
  const created = await postContract(req('POST', { property_id: propertyId, case_kind: 'master_lease', request_id: requestId }));
  expect(created.status, await created.clone().text()).toBe(201);
  const { id: contractId, case_id: caseId } = (await json(created)).data as { id: string; case_id: string };
  const { options } = (await json(await getPractitioners(req('GET'), ctx(contractId)))).data;
  const seat = options.seats[0];
  const entity = seat.entities.find((e: { practitioners: unknown[]; partySigners: unknown[] }) => e.practitioners.length > 0 && e.partySigners.length > 0);
  const assigned = await putPractitioners(req('PUT', { assignments: [{ slot: seat.ruleId, entityId: entity.id, practitionerId: entity.practitioners[0].id, partySignerId: entity.partySigners[0].id }] }), ctx(contractId));
  expect(assigned.status, await assigned.clone().text()).toBe(200);
  const put = await putContract(
    req('PUT', {
      fields: { startDate: taipeiDate(0), endDate: taipeiDate(3 * 365), rent: 30000, deposit: 60000, payDay: 5, ...FILLED_MASTER_ANNEXES },
      signing_method: 'online',
      signature_fields: [{ id: 'a', signer: 'party_a', ...box }, { id: 'b', signer: 'party_b', ...box, y: 0.3 }, { id: 'p', signer: 'practitioner', slot: seat.ruleId, ...box, y: 0.5 }],
    }),
    ctx(contractId),
  );
  expect(put.status, await put.clone().text()).toBe(200);
  // 包租業是公司時，合約要寫代表人（#1287）。先讀存好的條款再合併，不蓋掉平台帶入的簽署人
  const terms = ((await json(await getContractRoute(req('GET'), ctx(contractId)))).data.fields.terms ?? {}) as Record<string, Record<string, unknown> | undefined>;
  const representative = await putContract(req('PUT', { fields: { terms: { ...terms, partyB: { ...terms.partyB, representative: '陳代表' } } } }), ctx(contractId));
  expect(representative.status, await representative.clone().text()).toBe(200);
  return { contractId, caseId };
}

// ---- 讀取 ----

/** 送簽，用草稿選的簽署方式。 */
const send = (id: string) => sendContract(new NextRequest('http://localhost/api/contracts/x/send', { method: 'POST' }), ctx(id));
const mockAdvance = (contractId: string, event: string) => advanceContract(req('POST', { contract_id: contractId, event }));
const end = (requestId: string) => postEnd(req('POST'), ctx(requestId));
const abandon = (caseId: string) => abandonCase(req('POST', {}), ctx(caseId));
const caseData = async (caseId: string) => (await json(await getCase(req('GET'), ctx(caseId)))).data;
const caseState = async (caseId: string) => (await caseData(caseId))?.case?.state as string | undefined;
const contractStatus = async (contractId: string) => (await json(await getContractRoute(req('GET'), ctx(contractId)))).data?.status as string | undefined;
const requestView = async (requestId: string) => (await json(await getRequest(req('GET'), ctx(requestId)))).data as { status: string; closed_by: string | null; units?: unknown[] };
const reasonCodes = async (contractId: string) => (await checkSend(contractId)).reasons.map((r) => r.code);
/** 目前身分的物件列表裡，來源是這份申請的物件。 */
const sourcePropertyIds = async (requestId: string) =>
  ((await json(await getProperties(new NextRequest('http://localhost/api/properties')))).data as Array<{ id: string; source: { request_id: string } | null }>).filter((p) => p.source?.request_id === requestId).map((p) => p.id);
/** 「我的待辦」裡指向這件案件的列。 */
const todoActionsOf = async (caseId: string) => {
  const todo = await loadMyTodo();
  return todo.kind === 'ok' ? todo.rows.filter((r) => r.caseId === caseId).map((r) => r.action) : [];
};

/** 申請列的資料庫狀態（app_rw 讀不到 registry，用 app_owner 觀察）。 */
const requestRow = (requestId: string) =>
  pk.kit.asOwner(async (db) => (await db.query<{ status: string; contract_sent_at: Date | null; closed_by: string | null }>('SELECT status, contract_sent_at, closed_by FROM registry.mandate_requests WHERE id = $1', [requestId])).rows[0]);
/** 案件在 registry 的鏡像（申請的有效判定讀它）。 */
const mirrorState = (caseId: string) => pk.kit.asOwner(async (db) => (await db.query<{ state: string }>('SELECT state FROM registry.request_cases WHERE case_id = $1', [caseId])).rows[0]?.state);

/** 送簽被擋時，原因裡有沒有任何一項的代碼指出和申請有關。 */
const mentionsRequest = (codes: string[]) => codes.some((code) => code.includes('request'));

describe('申請結束之後，從它建立的案件：現在的實際行為（#1720）', () => {
  it('委託管理、案件還是草稿時屋主結束申請：案件留在草稿，業者仍能改草稿，線上與紙本送簽都被送簽前檢查擋下，放棄案件走得通', async () => {
    const unit = await ownerUnit('management-draft');
    const { requestId, practicePropertyId } = await acceptedRequest('management', unit.unitId);
    const { contractId, caseId } = await managementDraft(practice, requestId);
    asPractice();
    expect(await checkSend(contractId), '前置：結束之前草稿可以送簽').toMatchObject({ sendable: true, reasons: [] });
    expect(await todoActionsOf(caseId), '前置：業者的待辦有這件草稿').toHaveLength(1);

    asOwner();
    const ended = await end(requestId);
    expect(ended.status, await ended.clone().text()).toBe(200);
    expect((await json(ended)).data).toMatchObject({ status: 'ended', closed_by: 'owner' });

    // 案件與合約：結束申請不動它們
    asPractice();
    expect(await caseState(caseId)).toBe('draft'); // 現況（非定案）：結束申請沒有連帶放棄案件
    expect(await mirrorState(caseId)).toBe('draft'); // 現況（非定案）
    expect(await contractStatus(contractId)).toBe('draft'); // 現況（非定案）：業者仍讀得到自己的草稿
    expect(await sourcePropertyIds(requestId)).not.toContain(practicePropertyId); // 現況（非定案）：業者讀不到屋主的物件（ADR-0029 決議 6 寫明）

    // 送簽：被擋下，原因是「物件沒有通過核對」那一組，沒有一項的代碼直接說申請已結束
    const codes = await reasonCodes(contractId);
    expect(codes).toEqual(expect.arrayContaining(['owner_name_missing', 'property_not_verified'])); // 現況（非定案）
    expect(mentionsRequest(codes)).toBe(false); // 現況（非定案）：原因碼沒有「申請已結束」
    const online = await send(contractId);
    expect({ status: online.status, code: (await json(online)).code }).toEqual({ status: 409, code: 'owner_name_missing' }); // 現況（非定案）
    // 紙本：先在草稿改選紙本再送出。不在送出時才指定紙本，那樣被擋下時草稿的簽署方式已經被改掉，是 #1720 第 5 項的另一個問題
    expect((await putContract(req('PUT', { signing_method: 'paper' }), ctx(contractId))).status).toBe(200); // 現況（非定案）：草稿仍能改簽署方式
    const paper = await send(contractId);
    expect({ status: paper.status, code: (await json(paper)).code }).toEqual({ status: 409, code: 'owner_name_missing' }); // 現況（非定案）：紙本送出同樣被擋
    expect(await caseState(caseId)).toBe('draft'); // 現況（非定案）
    expect((await requestRow(requestId)).contract_sent_at).toBeNull(); // 現況（非定案）

    // 草稿仍然能改，待辦仍然在
    expect((await putContract(req('PUT', { fields: { feeValue: 9 } }), ctx(contractId))).status).toBe(200); // 現況（非定案）：送不出去的草稿仍能存檔
    expect(await todoActionsOf(caseId)).toHaveLength(1); // 現況（非定案）：業者的待辦仍叫他準備這份契約
    // 申請頁：狀態是已結束，頁面不載入案件，所以沒有通往這件草稿的連結
    const practicePage = await loadRequestDetail(requestId);
    expect(practicePage.kind).toBe('practice');
    if (practicePage.kind === 'practice') {
      expect(practicePage.request.status).toBe('ended'); // 現況（非定案）
      expect(practicePage.cases).toEqual([]); // 現況（非定案）：案件還在，申請頁卻不列
      expect(practicePage.request.units).toEqual([]); // 現況（非定案）
    }
    // 同一份申請不能再建新的草稿
    const again = await postContract(jsonRequest('/api/contracts', 'POST', { case_kind: 'management', request_id: requestId }));
    expect({ status: again.status, code: (await json(again)).code }).toEqual({ status: 409, code: 'source_request_invalid' }); // 現況（非定案）

    // 屋主：仍是案件成員，讀得到草稿案件，也仍能改自己的聯絡資料
    asOwner();
    expect(await caseState(caseId)).toBe('draft'); // 現況（非定案）
    const contact = await putMandatorContact(req('PUT', { ...MANDATOR_CONTACT, phone: '0911-111-111', electronicNotice: ELECTRONIC_NOTICE }), ctx(caseId));
    expect(contact.status).toBe(200); // 現況（非定案）：申請已結束，屋主仍能在案件上填委託人資料
    const ownerPage = await loadRequestDetail(requestId);
    expect(ownerPage.kind).toBe('owner');
    if (ownerPage.kind === 'owner') {
      expect(ownerPage.request.status).toBe('ended'); // 現況（非定案）
      expect(ownerPage.caseId).toBeNull(); // 現況（非定案）：屋主的申請頁沒有通往案件的連結
    }

    // 出口：業者放棄案件
    asPractice();
    const abandoned = await abandon(caseId);
    expect({ status: abandoned.status, state: (await json(abandoned)).data?.state }).toEqual({ status: 200, state: 'aborted' }); // 現況（非定案）
  }, 120_000);

  it('委託管理、合約簽署中時業者結束申請：簽署人照常簽完，案件變成生效中，申請停在已結束；業者讀不到物件；同一個單位得再送給第二家，第二家送簽被期間重疊擋下，屋主終止舊案件後才送得出去', async () => {
    const unit = await ownerUnit('management-signing');
    const { requestId, practicePropertyId } = await acceptedRequest('management', unit.unitId);
    const { contractId, caseId } = await managementDraft(practice, requestId);
    asPractice();
    expect((await send(contractId)).status, '前置：送簽成功').toBe(200);
    expect(await caseState(caseId), '前置：案件進入簽署中').toBe('signing');
    expect(await requestRow(requestId), '前置：申請記下合約已送出，仍是已接受').toMatchObject({ status: 'accepted', contract_sent_at: expect.any(Date) });

    // 簽署中仍然能結束申請（end_mandate_request 的條件是「合約全員完成之前」）
    const ended = await end(requestId);
    expect(ended.status, await ended.clone().text()).toBe(200); // 現況（非定案）
    expect((await json(ended)).data).toMatchObject({ status: 'ended', closed_by: 'practice' }); // 現況（非定案）
    expect(await caseState(caseId)).toBe('signing'); // 現況（非定案）：簽署任務沒有被撤回
    expect(await contractStatus(contractId)).not.toBe('voided'); // 現況（非定案）

    // 簽署人繼續簽：每一步都成功，簽完後案件生效
    for (const event of ['signed', 'signed', 'completed']) expect((await mockAdvance(contractId, event)).status, event).toBe(200); // 現況（非定案）
    expect(await contractStatus(contractId)).toBe('completed'); // 現況（非定案）
    expect(await caseState(caseId)).toBe('active'); // 現況（非定案）：申請已結束，案件照常生效
    expect(await mirrorState(caseId)).toBe('active'); // 現況（非定案）
    // 申請沒有轉成已完成：complete_request_for_case 回 not_accepted，呼叫端不看結果，簽署結果照常寫入
    expect(await requestRow(requestId)).toMatchObject({ status: 'ended', closed_by: 'practice' }); // 現況（非定案）
    const snapshots = await pk.kit.asOwner(async (db) => (await db.query<{ n: number }>('SELECT count(*)::int AS n FROM registry.request_mandate_scopes WHERE request_id = $1', [requestId])).rows[0].n);
    expect(snapshots).toBe(0); // 現況（非定案）：委託範圍的快照只在申請完成時寫，所以這件生效的委託沒有代操作的範圍

    // 業者：有一件生效中的委託管理案件，卻讀不到受託的物件，也建不了代管的租賃案件
    expect(await sourcePropertyIds(requestId)).toEqual([]); // 現況（非定案）
    expect((await requestView(requestId)).units).toEqual([]); // 現況（非定案）
    const managedLease = await postContract(jsonRequest('/api/contracts', 'POST', { case_kind: 'lease', property_id: practicePropertyId }));
    expect({ status: managedLease.status, error: (await json(managedLease)).error }).toEqual({ status: 404, error: '物件不存在' }); // 現況（非定案）

    // 屋主：讀得到生效中的案件與委託標的清單，申請頁沒有通往案件的連結
    asOwner();
    expect(await caseState(caseId)).toBe('active'); // 現況（非定案）
    const items = await getCaseItems(req('GET'), ctx(caseId));
    expect({ status: items.status, count: (await json(items)).data?.items?.length }).toEqual({ status: 200, count: 1 }); // 現況（非定案）
    const ownerPage = await loadRequestDetail(requestId);
    expect(ownerPage.kind === 'owner' ? { status: ownerPage.request.status, caseId: ownerPage.caseId } : ownerPage.kind).toEqual({ status: 'ended', caseId: null }); // 現況（非定案）

    // 同一個租賃單位再送給第二家業者：已結束的申請不佔用單位，舊案件生效中也不擋
    const second = await submitRequest('management', unit.unitId, practice2);
    expect(second.submitted.status, await second.submitted.clone().text()).toBe(200); // 現況（非定案）
    await acceptRequest(second.requestId, practice2, manager2);
    const secondDraft = await managementDraft(practice2, second.requestId);
    asPractice(practice2);
    // 第二家擬好約，送簽時才被擋：同一種委託的期間重疊（資料庫的 case_terms，跨組織）。第二家看不到第一家的案件
    expect(await reasonCodes(secondDraft.contractId)).toEqual(['term_overlap']); // 現況（非定案）
    const blocked = await send(secondDraft.contractId);
    expect({ status: blocked.status, code: (await json(blocked)).code }).toEqual({ status: 409, code: 'term_overlap' }); // 現況（非定案）

    // 出口：屋主（委託人）終止舊的委託管理案件，第二家才送得出去
    asOwner();
    const terminated = await terminateCase(req('POST', { reason: '申請已結束' }), ctx(caseId));
    expect({ status: terminated.status, state: (await json(terminated)).data?.state }).toEqual({ status: 200, state: 'terminated' }); // 現況（非定案）
    asPractice(practice2);
    expect(await checkSend(secondDraft.contractId)).toMatchObject({ sendable: true, reasons: [] }); // 現況（非定案）
  }, 180_000);

  it('委託管理、合約簽署中時屋主結束申請：業者要停下來，得先撤回送簽再放棄案件；直接放棄被擋', async () => {
    const unit = await ownerUnit('management-void');
    const { requestId } = await acceptedRequest('management', unit.unitId);
    const { contractId, caseId } = await managementDraft(practice, requestId);
    asPractice();
    expect((await send(contractId)).status, '前置：送簽成功').toBe(200);
    asOwner();
    expect((await end(requestId)).status).toBe(200); // 現況（非定案）：屋主在簽署中結束申請

    asPractice();
    const direct = await abandon(caseId);
    expect({ status: direct.status, code: (await json(direct)).code }).toEqual({ status: 409, code: 'document_in_signing' }); // 現況（非定案）
    expect((await voidContract(req('POST', { reason: '屋主已結束申請' }), ctx(contractId))).status).toBe(200); // 現況（非定案）
    expect(await caseState(caseId)).toBe('draft'); // 現況（非定案）：撤回後案件回到草稿
    const abandoned = await abandon(caseId);
    expect({ status: abandoned.status, state: (await json(abandoned)).data?.state }).toEqual({ status: 200, state: 'aborted' }); // 現況（非定案）
    expect(await requestRow(requestId)).toMatchObject({ status: 'ended', closed_by: 'owner' }); // 現況（非定案）
  }, 120_000);

  it('住宅包租、案件還是草稿時屋主結束申請：案件留在草稿，業者仍能改草稿，線上與紙本送簽都被擋下，待辦仍在', async () => {
    const unit = await ownerUnit('master-lease-draft');
    const { requestId, practicePropertyId } = await acceptedRequest('master_lease', unit.unitId);
    const { contractId, caseId } = await masterLeaseDraft(practice, requestId, practicePropertyId);
    asPractice();
    expect(await checkSend(contractId), '前置：結束之前草稿可以送簽').toMatchObject({ sendable: true, reasons: [] });
    const before = await loadRequestDetail(requestId);
    expect(before.kind === 'practice' ? before.cases.map((c) => c.id) : before.kind, '前置：結束之前申請頁列出這件案件').toEqual([caseId]);

    asOwner();
    expect((await end(requestId)).status).toBe(200);

    asPractice();
    expect(await caseState(caseId)).toBe('draft'); // 現況（非定案）
    const codes = await reasonCodes(contractId);
    expect(codes).toEqual(expect.arrayContaining(['owner_name_missing', 'property_not_verified'])); // 現況（非定案）
    expect(mentionsRequest(codes)).toBe(false); // 現況（非定案）
    // 線上與紙本各送一次。紙本先在草稿改選紙本再送出（理由見上一項測試）
    for (const method of ['online', 'paper'] as const) {
      expect((await putContract(req('PUT', { signing_method: method }), ctx(contractId))).status).toBe(200); // 現況（非定案）
      const res = await send(contractId);
      expect({ method, status: res.status, code: (await json(res)).code }).toEqual({ method, status: 409, code: 'owner_name_missing' }); // 現況（非定案）
    }
    expect(await caseState(caseId)).toBe('draft'); // 現況（非定案）
    expect((await putContract(req('PUT', { fields: { rent: 31000 } }), ctx(contractId))).status).toBe(200); // 現況（非定案）
    expect(await todoActionsOf(caseId)).toHaveLength(1); // 現況（非定案）
    const after = await loadRequestDetail(requestId);
    expect(after.kind === 'practice' ? { status: after.request.status, cases: after.cases, principal: after.principal.access } : after.kind).toEqual({ status: 'ended', cases: [], principal: 'hidden' }); // 現況（非定案）
  }, 120_000);

  it('住宅包租、合約簽署中時屋主結束申請：契約書與附件二照常簽完，案件生效，轉租同意仍有效，業者卻建不了轉租；同一個單位再委託第二家代管，兩件案件同時生效', async () => {
    const unit = await ownerUnit('master-lease-signing');
    const { requestId, practicePropertyId } = await acceptedRequest('master_lease', unit.unitId);
    const { contractId, caseId } = await masterLeaseDraft(practice, requestId, practicePropertyId);
    asPractice();
    expect((await send(contractId)).status, '前置：送簽成功').toBe(200);
    expect(await requestRow(requestId), '前置：申請記下合約已送出').toMatchObject({ status: 'accepted', contract_sent_at: expect.any(Date) });

    asOwner();
    expect((await end(requestId)).status).toBe(200); // 現況（非定案）：簽署中仍能結束

    // 契約書簽完、附件二還沒簽：案件留在簽署中；附件二簽完後生效
    asPractice();
    expect((await mockAdvance(contractId, 'completed')).status).toBe(200); // 現況（非定案）
    expect(await caseState(caseId)).toBe('signing');
    const consent = ((await caseData(caseId)).documents as Array<{ type: string; id: string | null }>).find((d) => d.type === 'sublease_consent');
    expect((await advanceDocument(req('POST', { event: 'signed' }), { params: Promise.resolve({ id: caseId, documentId: consent!.id! }) })).status).toBe(200); // 現況（非定案）
    expect(await caseState(caseId)).toBe('active'); // 現況（非定案）：申請已結束，包租案件照常生效
    expect(await requestRow(requestId)).toMatchObject({ status: 'ended', closed_by: 'owner' }); // 現況（非定案）：申請沒有轉成已完成

    // 業者：轉租同意（出租權源）有效，卻讀不到物件，建不了轉租案件
    const authorities = await withTx({ kind: 'org', orgId: practice.orgId }, async (tx) =>
      (await tx.query<{ status: string; lapse_reason: string | null }>(`SELECT status, lapse_reason FROM org.leasing_authorities WHERE kind = 'sublease_consent' AND source_case_id = $1`, [caseId])).rows,
    );
    expect(authorities).toEqual([{ status: 'verified', lapse_reason: null }]); // 現況（非定案）
    expect(await sourcePropertyIds(requestId)).toEqual([]); // 現況（非定案）
    const sublease = await postContract(req('POST', { property_id: practicePropertyId, case_kind: 'sublease' }));
    expect({ status: sublease.status, error: (await json(sublease)).error }).toEqual({ status: 404, error: '物件不存在' }); // 現況（非定案）
    asOwner();
    expect(await caseState(caseId)).toBe('active'); // 現況（非定案）：屋主（出租人）讀得到生效中的包租案件

    // 同一個單位再交給第二家代管：送出不被擋（包租申請已結束，不算佔用），第二家的委託管理一路簽到生效
    const second = await submitRequest('management', unit.unitId, practice2);
    expect(second.submitted.status, await second.submitted.clone().text()).toBe(200); // 現況（非定案）
    await acceptRequest(second.requestId, practice2, manager2);
    const secondDraft = await managementDraft(practice2, second.requestId);
    asPractice(practice2);
    expect(await checkSend(secondDraft.contractId)).toMatchObject({ sendable: true, reasons: [] }); // 現況（非定案）：包租與委託管理不同種，期間重疊的檢查不擋
    expect((await send(secondDraft.contractId)).status).toBe(200); // 現況（非定案）
    for (const event of ['signed', 'signed', 'completed']) expect((await mockAdvance(secondDraft.contractId, event)).status, event).toBe(200); // 現況（非定案）
    expect(await caseState(secondDraft.caseId)).toBe('active'); // 現況（非定案）
    expect((await requestRow(second.requestId)).status).toBe('completed'); // 現況（非定案）
    // 同一個租賃單位上，第一家的包租與第二家的委託管理同時生效（申請送出時兩種是互斥的，ADR-0106 決議 5）
    const terms = await pk.kit.asOwner(async (db) => (await db.query<{ case_kind: string; state: string }>('SELECT case_kind, state FROM registry.case_terms WHERE rental_unit_id = $1 ORDER BY case_kind', [unit.unitId])).rows);
    expect(terms).toEqual([{ case_kind: 'management', state: 'active' }, { case_kind: 'master_lease', state: 'active' }]); // 現況（非定案）
  }, 180_000);

  it('申請失效（接受後 30 天沒送出合約）：草稿案件的情況和申請被結束相同；失效的申請不能再按結束', async () => {
    const unit = await ownerUnit('management-expired');
    const { requestId } = await acceptedRequest('management', unit.unitId);
    const { contractId, caseId } = await managementDraft(practice, requestId);
    await pk.kit.asOwner((db) => db.query(`UPDATE registry.mandate_requests SET accepted_at = accepted_at - interval '31 days' WHERE id = $1`, [requestId]));

    asPractice();
    expect((await requestView(requestId)).status).toBe('expired'); // 現況（非定案）：讀取時判定失效
    expect((await requestRow(requestId)).status).toBe('accepted'); // 現況（非定案）：資料庫存的狀態不變
    expect(await caseState(caseId)).toBe('draft'); // 現況（非定案）
    const codes = await reasonCodes(contractId);
    expect(codes).toEqual(expect.arrayContaining(['owner_name_missing', 'property_not_verified'])); // 現況（非定案）
    const sent = await send(contractId);
    expect({ status: sent.status, code: (await json(sent)).code }).toEqual({ status: 409, code: 'owner_name_missing' }); // 現況（非定案）
    const ended = await end(requestId);
    expect({ status: ended.status, code: (await json(ended)).code }).toEqual({ status: 409, code: 'not_pending' }); // 現況（非定案）
    // 失效的申請不佔用單位：屋主得把同一個單位送給第二家
    const second = await submitRequest('management', unit.unitId, practice2);
    expect(second.submitted.status, await second.submitted.clone().text()).toBe(200); // 現況（非定案）
    asPractice();
    const abandoned = await abandon(caseId);
    expect({ status: abandoned.status, state: (await json(abandoned)).data?.state }).toEqual({ status: 200, state: 'aborted' }); // 現況（非定案）
  }, 120_000);

  it('反方向，業者放棄草稿案件：申請不受影響，仍是已接受，仍佔用租賃單位，業者得從同一份申請再建草稿', async () => {
    const unit = await ownerUnit('management-abandon');
    const { requestId } = await acceptedRequest('management', unit.unitId);
    const { caseId } = await managementDraft(practice, requestId);
    asPractice();
    const abandoned = await abandon(caseId);
    expect({ status: abandoned.status, state: (await json(abandoned)).data?.state }).toEqual({ status: 200, state: 'aborted' });
    expect(await requestRow(requestId)).toMatchObject({ status: 'accepted', closed_by: null }); // 現況（非定案）：放棄案件沒有連帶結束申請
    expect((await requestView(requestId)).status).toBe('accepted'); // 現況（非定案）

    const second = await submitRequest('management', unit.unitId, practice2);
    expect({ status: second.submitted.status, code: (await json(second.submitted)).code }).toEqual({ status: 409, code: 'units_unavailable' }); // 現況（非定案）：單位仍被這份申請佔用
    asPractice();
    const again = await postContract(jsonRequest('/api/contracts', 'POST', { case_kind: 'management', request_id: requestId }));
    expect(again.status).toBe(201); // 現況（非定案）
  }, 120_000);
});
