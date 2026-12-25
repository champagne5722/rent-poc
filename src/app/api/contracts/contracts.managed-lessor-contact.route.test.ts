// 業者代管的租賃草稿：出租人的聯絡資料與權利範圍（#1337 第二段 B3、B4）。
// 出租人就是委託人：戶籍地址、通訊地址與電話從同一家業者對這個單位目前有效、已簽完的委託管理契約帶入，草稿上得修改；
// 權利範圍業者讀不到屋主的所有權部，改用委託管理申請的值（registry.request_unit_marks）。
// 資料準備走和 case-managed-lease-end-to-end.route.test.ts 相同的 API：登錄物件、申請、接受、委託管理契約（簽完或沒簽完）。
import { NextRequest } from 'next/server';
import fs from 'node:fs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { resolveRequestContext } from '@/lib/auth/login-flow';
import { managedLessorContactOf } from '@/lib/contracts/managed-lessor-contact';
import { DATA_DIR } from '@/lib/db';
import { filledManagementAnnexWithContent } from '@/lib/management-notice-fixtures';
import {
  actAsAccount,
  cookieOf,
  jsonRequest,
  ownerAccount,
  sampleDraft,
  setupPracticeKit,
  verifiedPractice,
  type Account,
  type OwnerAccount,
  type PracticeKit,
} from '@/lib/mandate-requests/test-kit';
import { seedManager } from '@/lib/proxy-requests/proxy-management-kit';
import { MANDATOR_NOTICE_TEXT_VERSION } from '@/lib/mandator-notice-choice';
import { loadCoOwnerConsentFactsForUnit } from '@/lib/ownership/consent-facts';
import { withTx } from '@/lib/pg/database';
import { actAsContext } from '@/lib/pg/route-test-kit';
import type { OrgTx } from '@/lib/pg/with-tx';
import type { SignatureField } from '@/lib/types';
import { GET as getDeskQueue } from '../desk/queue/route';
import { POST as postDeskDecision } from '../desk/ownership/[id]/decision/route';
import { POST as postMockAdvance } from '../mock/advance/route';
import { GET as getProperties, POST as postProperty } from '../properties/route';
import { POST as postOwnershipConsent } from '../properties/[id]/ownership/consent/route';
import { GET as getOwnership, POST as postOwnership } from '../properties/[id]/ownership/route';
import { POST as postClaim } from '../mandate-requests/link/[code]/claim/route';
import { POST as postAccept } from '../mandate-requests/[id]/accept/route';
import { GET as getPrincipalNotice, POST as postPrincipalNotice } from '../mandate-requests/[id]/principal-notice/route';
import { POST as postSubmitRequest } from '../mandate-requests/[id]/submit/route';
import { POST as postCreateRequest } from '../mandate-requests/route';
import { POST as postCreateContract } from '../contracts/route';
import { GET as getContract, PUT as putContract } from '../contracts/[id]/route';
import { GET as getMandateItems, PUT as putMandateItems } from '../contracts/[id]/mandate-items/route';
import { GET as getPractitioners, PUT as putPractitioners } from '../contracts/[id]/practitioners/route';
import { checkThenSend } from '../contracts/send-check-test-kit';
import { deliverDraft } from '../contracts/review-delivery-test-kit';
import { PUT as putMandatorContact } from '../cases/[id]/mandator-contact/route';

vi.mock('@/lib/db', async (importOriginal) => {
  const os = await import('node:os');
  const fsMod = await import('node:fs');
  const pathMod = await import('node:path');
  return {
    ...(await importOriginal<typeof import('@/lib/db')>()),
    DATA_DIR: fsMod.mkdtempSync(pathMod.join(os.tmpdir(), 'managed-lease-e2e-')),
  };
});
vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));
// 簽署模組在載入時就取 FileStore，所以用 vi.hoisted 備好容器，store 在 beforeAll 建好後才接上
const holder = vi.hoisted(() => ({ pk: undefined as undefined | { store: import('@/lib/file-store').FileStore } }));
vi.mock('@/lib/file-store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/file-store')>()),
  getFileStore: () =>
    new Proxy({}, { get: (_t, key) => (holder.pk!.store as unknown as Record<string | symbol, unknown>)[key] }) as import('@/lib/file-store').FileStore,
}));
let pk: PracticeKit;


const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const linkCtx = (code: string) => ({ params: Promise.resolve({ code }) });
const req = (method: string, payload?: unknown) => jsonRequest('/api/x', method, payload);
const PDF = new TextEncoder().encode('%PDF-1.7\n謄本內容');
const MANDATOR_CONTACT = { registeredAddress: '台北市中正區某路 1 號', mailingAddress: '台北市中正區某路 2 號', phone: '0912-345-678' };
const DELIVERED_LONG_AGO = '2026-01-01';

let practice: Account;
let practice2: Account;
let owner: OwnerAccount;
let owner2: OwnerAccount;
let managerEmployment: string;
let operatorToken: string;

const asOwner = (account: OwnerAccount = owner) => actAsAccount(account, 'owner');
async function asOperator(): Promise<void> {
  actAsContext(await resolveRequestContext(operatorToken, new Date(Date.now() + 120_000), 'test'));
}

/** 屋主登錄物件、同意個資告知、上傳謄本，平台營運者在審核台判定通過。 */
async function registerAndVerifyProperty(account: OwnerAccount & { name: string }): Promise<{ propertyId: string; unitId: string }> {
  asOwner(account);
  const created = await postProperty(jsonRequest('/api/properties', 'POST', sampleDraft()));
  expect({ status: created.status }).toEqual({ status: 201 });
  const propertyId = (await json(created)).data.id as string;
  const info = await json(await getOwnership(req('GET'), ctx(propertyId)));
  const consent = await postOwnershipConsent(req('POST', { decision: 'agree', version: info.data.consent.version }), ctx(propertyId));
  expect(consent.status).toBe(200);
  const form = new FormData();
  form.set('claimed_owner', '王大明');
  form.set('acquired_at', '2026-11-01');
  form.set('file', new File([PDF as BlobPart], '謄本.pdf', { type: 'application/pdf' }));
  const upload = await postOwnership(new NextRequest('http://localhost/x', { method: 'POST', body: form }), ctx(propertyId));
  expect({ status: upload.status }).toEqual({ status: 201 });

  await asOperator();
  const queue = (await json(await getDeskQueue(new NextRequest('http://localhost/api/desk/queue?status=open')))).data.items as Array<{ id: string; type: string; summary: { claimantOrgName?: string } }>;
  const item = queue.find((i) => i.type === 'leasing_authority' && i.summary.claimantOrgName === account.name);
  if (!item) throw new Error(`審核台找不到屋主 ${account.name} 的出租權源項目：${JSON.stringify(queue).slice(0, 400)}`);
  const decision = await postDeskDecision(
    req('POST', {
      key_match: true,
      holder_match: true,
      holder_masked: '王○明',
      reason: '謄本相符',
      roster: { printed_on: '2026-11-01', ownership_type: 'sole', rows: [{ holder_masked: '王○明', is_applicant: true }] },
    }),
    ctx(item.id),
  );
  expect({ status: decision.status }).toEqual({ status: 200 });
  expect((await json(decision)).data.outcome).toBe('verified');

  asOwner(account);
  const list = (await json(await getProperties(new NextRequest('http://localhost/api/properties')))).data as Array<{ id: string; rental_unit_id: string }>;
  const row = list.find((p) => p.id === propertyId);
  if (!row) throw new Error(`屋主的物件列表沒有已核對的物件 ${propertyId}`);
  return { propertyId, unitId: row.rental_unit_id };
}

/** 一份委託管理：屋主的物件登錄並核對、業者接受申請、業者建立委託管理草稿並填好欄位、委託人填聯絡資料。簽不簽完由呼叫端決定。 */
async function mandate(p: Account, o: OwnerAccount, name: string): Promise<{ unitId: string; practicePropertyId: string; contractId: string; caseId: string }> {
  const registered = await registerAndVerifyProperty({ ...o, name });
  actAsAccount(p, 'practice');
  const created = await postCreateRequest(jsonRequest('/api/mandate-requests', 'POST', { kind: 'management' }));
  expect(created.status).toBe(201);
  const requestData = (await json(created)).data;
  const requestId = requestData.id as string;
  expect((await postClaim(jsonRequest('/x', 'POST', {}, cookieOf(o.token)), linkCtx((requestData.link_path as string).replace('/request/', '')))).status).toBe(200);
  actAsAccount(o, 'owner');
  const notice = await json(await getPrincipalNotice(req('GET'), ctx(requestId)));
  expect((await postPrincipalNotice(req('POST', { decision: 'agree', version: notice.data.version }), ctx(requestId))).status).toBe(200);
  expect((await postSubmitRequest(req('POST', { unit_ids: [registered.unitId] }), ctx(requestId))).status).toBe(200);
  actAsAccount(p, 'practice');
  expect((await postAccept(req('POST', { manager_employment_id: managerEmployment }), ctx(requestId))).status).toBe(200);
  const list = (await json(await getProperties(new NextRequest('http://localhost/api/properties')))).data as Array<{ id: string; source: { request_id: string } | null }>;
  const practicePropertyId = list.find((x) => x.source?.request_id === requestId)!.id;
  const res = await postCreateContract(jsonRequest('/api/contracts', 'POST', { case_kind: 'management', request_id: requestId }));
  expect(res.status).toBe(201);
  const data = (await json(res)).data as { id: string; case_id: string };
  const items = (await json(await getMandateItems(req('GET'), ctx(data.id)))).data.items as Array<{ propertyId: string }>;
  const unitProperty = items[0].propertyId;
  expect((await putMandateItems(req('PUT', { items: [{ propertyId: unitProperty, scopes: ['repair', 'handover'] }] }), ctx(data.id))).status).toBe(200);
  const preview = (await json(await getPractitioners(req('GET'), ctx(data.id)))).data;
  const seat = preview.options.seats.find((s: { ruleId: string }) => s.ruleId.endsWith('.practitioner'));
  const entity = seat.entities[0];
  expect(
    (await putPractitioners(req('PUT', { assignments: [{ slot: seat.ruleId, entityId: entity.id, practitionerId: entity.practitioners[0].id, partySignerId: entity.partySigners[0].id }] }), ctx(data.id))).status,
  ).toBe(200);
  const fields = {
    termStart: '2026-12-01',
    termEnd: '2027-11-30',
    feeMode: 'rent_percentage',
    feeValue: 8,
    mandatary: { representative: '陳代表', registeredAddress: '台北市信義區某路 2 號', phone: '0223456789' },
    manager: { mailingAddress: '台北市信義區某路 2 號', phone: '0223456789' },
    managementTerms: { feePeriodMonths: 1, feePayDay: 5, feePayMethods: ['other'], feeOtherNote: '現金給付', dunningDays: 7, optionalItems: [], reviewDays: 3 },
    units: { [unitProperty]: { lotNo: '示範段 1 地號', totalArea: 45.5, mainBuilding: '五層 45.5 平方公尺，用途住家', hasParking: false, hasEncumbrance: false, hasSeizure: false, range: 'whole' } },
    statusAnnex: filledManagementAnnexWithContent(),
  };
  expect((await putContract(req('PUT', { fields, signing_method: 'online' }), ctx(data.id))).status).toBe(200);
  actAsAccount(o, 'owner');
  const filled = await putMandatorContact(req('PUT', { ...MANDATOR_CONTACT, electronicNotice: { email: true, platform: false, textVersion: MANDATOR_NOTICE_TEXT_VERSION } }), ctx(data.case_id));
  expect(filled.status).toBe(200);
  actAsAccount(p, 'practice');
  return { unitId: registered.unitId, practicePropertyId, contractId: data.id, caseId: data.case_id };
}

/** 業者放簽名框、記錄交付日、送簽，三方模擬簽完，案件生效。 */
async function signMandate(p: Account, contractId: string): Promise<void> {
  actAsAccount(p, 'practice');
  const { statusAnnexPageMap } = await import('@/lib/status-annex/server');
  const pages = await withTx({ kind: 'org', orgId: p.orgId, partyId: p.partyId }, async (tx) => {
    const { getContract: load } = await import('@/lib/contracts');
    const { getMandateItems: loadItems } = await import('@/lib/mandate-schedule/repository');
    return statusAnnexPageMap((await load(tx, contractId))!, await loadItems(tx, contractId));
  });
  const box = (slot: string, signer: SignatureField['signer'], page: number, n: number): SignatureField => ({ id: `${slot}-${page}-${n}`, signer, slot, page, x: 0.1 + n * 0.2, y: 0.8, w: 0.18, h: 0.08 });
  const signatureFields: SignatureField[] = [
    box('management.managed.party_a', 'party_a', pages!.signaturePage, 0),
    box('management.managed.practitioner', 'practitioner', pages!.signaturePage, 1),
    box('management.managed.party_b', 'party_b', pages!.signaturePage, 2),
    box('management.managed.practitioner', 'practitioner', pages!.statusAnnexPage!, 1),
  ];
  expect((await putContract(req('PUT', { signature_fields: signatureFields }), ctx(contractId))).status).toBe(200);
  await deliverDraft(contractId, DELIVERED_LONG_AGO);
  const { res } = await checkThenSend(contractId);
  expect(res.status).toBe(200);
  for (const event of ['signed', 'signed', 'completed']) {
    expect((await postMockAdvance(new NextRequest('http://localhost/api/mock/advance', { method: 'POST', body: JSON.stringify({ contract_id: contractId, event }) }))).status).toBe(200);
  }
}

let managedUnit: { unitId: string; practicePropertyId: string; contractId: string; caseId: string };
let unsignedUnit: { unitId: string; practicePropertyId: string; contractId: string; caseId: string };

beforeAll(async () => {
  vi.stubEnv('PRACTICE_REGISTRY', 'live');
  pk = await setupPracticeKit();
  holder.pk = pk;
  await pk.reset();
  practice = await verifiedPractice(pk, 'practice-1337@example.com', { kinds: ['management'] });
  practice2 = await verifiedPractice(pk, 'practice2-1337@example.com', { kinds: ['management'] });
  owner = await ownerAccount(pk, 'wang-1337@example.com', '王先生');
  owner2 = await ownerAccount(pk, 'lee-1337@example.com', '李先生');
  operatorToken = (await pk.operatorAccount()).token;
  for (const a of [practice, practice2]) {
    await pk.kit.asOwner((db) =>
      db.query(`UPDATE registry.practice_licenses SET permit_no = '測試字第123456號' WHERE kind = 'management' AND entity_id = (SELECT id FROM registry.practice_entities WHERE org_id = $1)`, [a.orgId]),
    );
  }
  managerEmployment = await seedManager(pk, practice);
  managedUnit = await mandate(practice, owner, '王先生');
  await signMandate(practice, managedUnit.contractId);
  // 第二個單位：委託管理契約只有草稿，還沒送簽
  unsignedUnit = await mandate(practice, owner2, '李先生');
}, 240_000);
afterAll(async () => {
  vi.unstubAllEnvs();
  await pk.close();
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

const inPractice = <T,>(p: Account, fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: p.orgId, partyId: p.partyId }, fn);
const createLease = async (propertyId: string) => {
  actAsAccount(practice, 'practice');
  const res = await postCreateContract(jsonRequest('/api/contracts', 'POST', { case_kind: 'lease', property_id: propertyId }));
  expect({ status: res.status }).toEqual({ status: 201 });
  return (await json(res)).data as { id: string; case_id: string };
};

describe('業者代管的租賃草稿：出租人的聯絡資料與權利範圍（#1337 第二段）', () => {
  it('建立草稿：出租人的戶籍地址、通訊地址與電話從簽完的委託管理契約帶入；權利範圍用委託管理申請的值（全部）', async () => {
    const lease = await createLease(managedUnit.practicePropertyId);
    const fields = (await json(await getContract(req('GET'), ctx(lease.id)))).data.fields;
    expect(fields.partyA).toEqual(MANDATOR_CONTACT);
    expect(fields.rightsScope).toEqual({ kind: 'whole' });
    expect(fields).not.toHaveProperty('partyB');
  });

  it('草稿上可以修改帶入的出租人聯絡資料；清成空白的那一項不再帶回來', async () => {
    const lease = await createLease(managedUnit.practicePropertyId);
    const edited = { registeredAddress: '台北市大安區改過的路 9 號', mailingAddress: MANDATOR_CONTACT.mailingAddress, phone: '0988-111-222' };
    expect((await putContract(req('PUT', { fields: { partyA: edited } }), ctx(lease.id))).status).toBe(200);
    expect((await json(await getContract(req('GET'), ctx(lease.id)))).data.fields.partyA).toEqual(edited);
    expect((await putContract(req('PUT', { fields: { partyA: { ...edited, phone: null } } }), ctx(lease.id))).status).toBe(200);
    expect((await json(await getContract(req('GET'), ctx(lease.id)))).data.fields.partyA).toEqual({ registeredAddress: edited.registeredAddress, mailingAddress: edited.mailingAddress });
  });

  it('業者讀不到屋主的所有權部：權利範圍只來自委託管理申請，草稿裡沒有其他共有人或所有權部的資料', async () => {
    const facts = await inPractice(practice, (tx) => loadCoOwnerConsentFactsForUnit(tx, managedUnit.unitId));
    expect(facts.status).toBe('not_applicable');
    const lease = await createLease(managedUnit.practicePropertyId);
    const fields = (await json(await getContract(req('GET'), ctx(lease.id)))).data.fields;
    expect(fields.rightsScope).toEqual({ kind: 'whole' });
    expect(JSON.stringify(fields)).not.toMatch(/holder|roster|share|王○明/);
  });

  it('委託管理契約還沒簽完：不帶入出租人聯絡資料（案件沒有生效，建立租賃案件也會被擋下）', async () => {
    expect(await inPractice(practice, (tx) => managedLessorContactOf(tx, unsignedUnit.unitId))).toBeUndefined();
    actAsAccount(practice, 'practice');
    const blocked = await postCreateContract(jsonRequest('/api/contracts', 'POST', { case_kind: 'lease', property_id: unsignedUnit.practicePropertyId }));
    expect(blocked.status).toBe(409);
  });

  it('同一家業者的函式帶得出聯絡資料；別家業者讀不到同一個單位的委託管理契約', async () => {
    expect(await inPractice(practice, (tx) => managedLessorContactOf(tx, managedUnit.unitId))).toEqual(MANDATOR_CONTACT);
    expect(await inPractice(practice2, (tx) => managedLessorContactOf(tx, managedUnit.unitId))).toBeUndefined();
  });
});
