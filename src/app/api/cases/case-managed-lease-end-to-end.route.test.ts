import { NextRequest } from 'next/server';
import fs from 'node:fs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { resolveRequestContext } from '@/lib/auth/login-flow';
import { DATA_DIR } from '@/lib/db';
import { filledManagementAnnexWithContent } from '@/lib/management-notice-fixtures';
import {
  actAsAccount,
  cookieOf,
  jsonRequest,
  loginNow,
  ownerAccount,
  sampleDraft,
  setupPracticeKit,
  verifiedPractice,
  type Account,
  type OwnerAccount,
  type PracticeKit,
} from '@/lib/mandate-requests/test-kit';
import { MANDATOR_NOTICE_TEXT_VERSION } from '@/lib/mandator-notice-choice';
import { setMailer } from '@/lib/mailer';
import { createMockMailer } from '@/lib/mailer/mock-mailer';
import { certificateSubject, signing } from '@/lib/signing-module';
import { withTx } from '@/lib/pg/database';
import { actAsContext } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import type { SignatureField } from '@/lib/types';
import { GET as getDeskQueue } from '../desk/queue/route';
import { POST as postDeskDecision } from '../desk/ownership/[id]/decision/route';
import { POST as postMockAdvance } from '../mock/advance/route';
import { GET as getProperties, POST as postProperty } from '../properties/route';
import { POST as postOwnershipConsent } from '../properties/[id]/ownership/consent/route';
import { GET as getOwnership, POST as postOwnership } from '../properties/[id]/ownership/route';
import { POST as postClaim } from '../mandate-requests/link/[code]/claim/route';
import { POST as postAccept } from '../mandate-requests/[id]/accept/route';
import { GET as getRequest } from '../mandate-requests/[id]/route';
import { GET as getPrincipalNotice, POST as postPrincipalNotice } from '../mandate-requests/[id]/principal-notice/route';
import { POST as postSubmitRequest } from '../mandate-requests/[id]/submit/route';
import { GET as getManagerCandidates } from '../mandate-requests/manager-candidates/route';
import { POST as postCreateRequest } from '../mandate-requests/route';
import { POST as postCreateContract } from '../contracts/route';
import { GET as getContract, PUT as putContract } from '../contracts/[id]/route';
import { GET as getMandateItems, PUT as putMandateItems } from '../contracts/[id]/mandate-items/route';
import { GET as getPractitioners, PUT as putPractitioners } from '../contracts/[id]/practitioners/route';
import { GET as getCase } from './[id]/route';
import { checkThenSend } from '../contracts/send-check-test-kit';
import { deliverDraft } from '../contracts/review-delivery-test-kit';
import { GET as getMandatorContact, PUT as putMandatorContact } from './[id]/mandator-contact/route';
import { GET as getInspections, POST as postCreateInspection } from './[id]/inspections/route';
import { PATCH as patchInspection } from './[id]/inspections/[inspectionId]/route';
import { POST as postSubmitInspection } from './[id]/inspections/[inspectionId]/submit/route';
import { GET as getCertificates, POST as postGenerateCertificate } from './[id]/inspections/[inspectionId]/certificates/route';
import { POST as postCheckCertificate } from './[id]/inspections/[inspectionId]/certificates/[certId]/check/route';
import { GET as getCertificateOptions } from './[id]/inspections/[inspectionId]/certificates/[certId]/practitioner-options/route';
import { POST as postSendCertificate } from './[id]/inspections/[inspectionId]/certificates/[certId]/send/route';
import { POST as postSimulateCertificate } from './[id]/inspections/[inspectionId]/certificates/[certId]/simulate/route';
import { POST as postTenantConfirm } from '../tenant/cases/[id]/inspections/[inspectionId]/confirm/route';

// 委託代管整條（#1431）：屋主把房子委託業者代管，業者替屋主出租，走到入住點交證明簽完。
// 一支測試只經過 API 的 route handler，每一步用該角色的身分（actAsAccount、營運者、承租人）呼叫。
// 資料準備只有三件直接寫資料庫：建組織（verifiedPractice、ownerAccount）、業別核對與登記證字號（verifiedPractice 內加一句更新）、
// 管理人員的證書與任職核對（seedManager）。簽署走 mock 模式的模擬路徑，不向點點簽發請求。
// 步驟依序執行，前一步失敗時後面的步驟直接回報「前一步失敗」，看得出停在哪一步。
// 連線是 PGlite 的 app_rw，RLS、觸發器與 authorize() 都生效。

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
const inspectionCtx = (id: string, inspectionId: string) => ({ params: Promise.resolve({ id, inspectionId }) });
const certCtx = (id: string, inspectionId: string, certId: string) => ({ params: Promise.resolve({ id, inspectionId, certId }) });
const req = (method: string, payload?: unknown) => jsonRequest('/api/x', method, payload);
const PDF = new TextEncoder().encode('%PDF-1.7\n謄本內容');

const MANDATOR_CONTACT = { registeredAddress: '台北市中正區某路 1 號', mailingAddress: '台北市中正區某路 2 號', phone: '0912-345-678' };
const TENANT_EMAIL = 'tenant-e2e@example.com';
const TODAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei' }).format(new Date());
/** 交付契約全文的日期：早得多，審閱期（三個曆日）已滿。 */
const DELIVERED_LONG_AGO = '2026-01-01';

let practice: Account;
let owner: OwnerAccount;
let stranger: OwnerAccount;
let managerEmployment: string;
let operatorToken: string;

// 各步驟之間傳遞的資料
const flow = {
  ownerPropertyId: '',
  ownerUnitId: '',
  requestId: '',
  code: '',
  practicePropertyId: '',
  mandateContractId: '',
  mandateCaseId: '',
  mandateUnitId: '',
  leaseContractId: '',
  leaseCaseId: '',
  tenantToken: '',
  inspectionId: '',
  certificateId: '',
};

// 前一步失敗時，後面的步驟直接停下，訊息寫明停在哪一步
let brokenAt: string | null = null;
function step(name: string, fn: () => Promise<void>, timeout = 60_000): void {
  it(
    name,
    async () => {
      if (brokenAt) throw new Error(`前一步失敗，沒有執行：${brokenAt}`);
      try {
        await fn();
      } catch (error) {
        brokenAt = name;
        throw error;
      }
    },
    timeout,
  );
}

/** 失敗時在訊息前加上是哪個呼叫，方便看出停在步驟內的哪一個 API。 */
async function at<T>(label: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    throw new Error(`${label}：${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
}

const asPractice = () => actAsAccount(practice, 'practice');
const asOwner = (account: OwnerAccount = owner) => actAsAccount(account, 'owner');
async function asOperator(): Promise<void> {
  actAsContext(await resolveRequestContext(operatorToken, new Date(Date.now() + 120_000), 'test'));
}
async function asTenant(): Promise<void> {
  actAsContext(await resolveRequestContext(flow.tenantToken, new Date(), 'test'));
}

let managerSeq = 0;
/** 資料準備：業者的專任管理人員證書與任職，已核對。證書與任職的核對流程另有測試，這裡直接寫。 */
async function seedManager(account: Account): Promise<string> {
  managerSeq += 1;
  const party = newUlid();
  const practitioner = newUlid();
  const employment = newUlid();
  const kind = 'rental_housing_manager';
  const serial = String(300000 + managerSeq);
  const key = `${kind}:112:內授營:${serial}`;
  await pk.kit.asOwner(async (db) => {
    await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, $3)`, [party, `mgr-e2e-${managerSeq}@example.com`, '陳管理']);
    await db.query(
      `INSERT INTO registry.practitioners (id, party_id, certificate_kind, cert_year, cert_word, cert_serial, certificate_key, issued_on, valid_until, state)
       VALUES ($1, $2, $3, '112', '內授營', $4, $5, '2024-03-01', '2036-03-01', 'verified')`,
      [practitioner, party, kind, serial, key],
    );
    await db.query(
      `INSERT INTO registry.practitioner_employments (id, practitioner_id, certificate_key, certificate_kind, entity_id, state, started_on)
       VALUES ($1, $2, $3, $4, (SELECT id FROM registry.practice_entities WHERE org_id = $5), 'verified', '2026-01-01')`,
      [employment, practitioner, key, kind, account.orgId],
    );
  });
  return employment;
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

beforeAll(async () => {
  // 指派與送簽用真實的登錄 adapter（讀資料庫）。vitest 預設是假資料，假資料的執業人員不在這個資料庫裡
  vi.stubEnv('PRACTICE_REGISTRY', 'live');
  pk = await setupPracticeKit();
  holder.pk = pk;
  await pk.reset();
  setMailer(createMockMailer());
  practice = await verifiedPractice(pk, 'practice-e2e@example.com', { kinds: ['management'] });
  owner = await ownerAccount(pk, 'wang-e2e@example.com', '王先生');
  stranger = await ownerAccount(pk, 'lee-e2e@example.com', '李先生');
  operatorToken = (await pk.operatorAccount()).token;
  // 業別核對時營運者填的登記證字號（委託管理合約的受託人登記證字號取自它），這裡跟著業別核對一起直接寫
  await pk.kit.asOwner((db) =>
    db.query(`UPDATE registry.practice_licenses SET permit_no = '測試字第123456號' WHERE kind = 'management' AND entity_id = (SELECT id FROM registry.practice_entities WHERE org_id = $1)`, [practice.orgId]),
  );
  managerEmployment = await seedManager(practice);
}, 120_000);
afterAll(async () => {
  vi.unstubAllEnvs();
  setMailer(undefined);
  await pk.close();
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});


const mockAdvance = (contractId: string, event: string) =>
  postMockAdvance(new NextRequest('http://localhost/api/mock/advance', { method: 'POST', body: JSON.stringify({ contract_id: contractId, event }) }));

const caseOf = async (caseId: string) => (await json(await getCase(req('GET'), ctx(caseId)))).data;

describe('委託代管整條：屋主登錄物件到入住點交證明簽完', () => {
  // ---- 屋主登錄物件、核對 ----
  step('1. 屋主登錄物件、同意個資告知並上傳謄本，平台營運者核對通過', async () => {
    const registered = await registerAndVerifyProperty({ ...owner, name: '王先生' });
    flow.ownerPropertyId = registered.propertyId;
    flow.ownerUnitId = registered.unitId;
  });

  // ---- 申請：業者產生連結，屋主綁定、同意告知、送出，業者接受 ----
  step('2. 業者產生委託管理的申請連結（POST /api/mandate-requests）', async () => {
    asPractice();
    const created = await postCreateRequest(jsonRequest('/api/mandate-requests', 'POST', { kind: 'management' }));
    expect(created.status).toBe(201);
    const data = (await json(created)).data;
    expect(data).toMatchObject({ kind: 'management', status: 'pending_owner' });
    flow.requestId = data.id;
    flow.code = (data.link_path as string).replace('/request/', '');
  });

  step('3. 屋主綁定連結、同意送出者資料告知、選租賃單位送出申請', async () => {
    const code = flow.code;
    const claim = await postClaim(jsonRequest('/x', 'POST', {}, cookieOf(owner.token)), linkCtx(code));
    expect(claim.status).toBe(200);
    asOwner();
    const notice = await json(await getPrincipalNotice(req('GET'), ctx(flow.requestId)));
    expect(notice.data.agreed).toBe(false);
    expect((await postPrincipalNotice(req('POST', { decision: 'agree', version: notice.data.version }), ctx(flow.requestId))).status).toBe(200);
    const submitted = await postSubmitRequest(req('POST', { unit_ids: [flow.ownerUnitId] }), ctx(flow.requestId));
    expect({ status: submitted.status }).toEqual({ status: 200 });
    expect((await json(await getRequest(req('GET'), ctx(flow.requestId)))).data.status).toBe('pending_practice');
  });

  step('4. 業者列出管理人員候選並接受申請，業者的物件列表多出來源是這份申請的物件', async () => {
    asPractice();
    const candidates = (await json(await getManagerCandidates())).data as Array<{ employment_id: string }>;
    expect(candidates.map((c) => c.employment_id)).toContain(managerEmployment);
    const accepted = await postAccept(req('POST', { manager_employment_id: managerEmployment }), ctx(flow.requestId));
    expect({ status: accepted.status }).toEqual({ status: 200 });
    expect((await json(accepted)).data).toMatchObject({ status: 'accepted', manager_employment_id: managerEmployment });
    const list = (await json(await getProperties(new NextRequest('http://localhost/api/properties')))).data as Array<{ id: string; source: { request_id: string } | null }>;
    const mine = list.find((p) => p.source?.request_id === flow.requestId);
    if (!mine) throw new Error(`業者的物件列表沒有來源是申請 ${flow.requestId} 的物件：${JSON.stringify(list).slice(0, 400)}`);
    flow.practicePropertyId = mine.id;
  });

  step('5. 規則：委託管理案件還沒生效時，業者建不了代管的租賃案件（409 no_valid_mandate）', async () => {
    asPractice();
    const blocked = await postCreateContract(jsonRequest('/api/contracts', 'POST', { case_kind: 'lease', property_id: flow.practicePropertyId }));
    expect(blocked.status).toBe(409);
    expect((await json(blocked)).code).toBe('no_valid_mandate');
  });

  // ---- 委託管理案件：建立、擬約、委託人填聯絡資料、送簽、生效 ----
  step('6. 業者建立委託管理案件與草稿（POST /api/contracts，case_kind=management）', async () => {
    asPractice();
    const res = await postCreateContract(jsonRequest('/api/contracts', 'POST', { case_kind: 'management', request_id: flow.requestId }));
    expect({ status: res.status }).toEqual({ status: 201 });
    const data = (await json(res)).data as { id: string; case_id: string };
    flow.mandateContractId = data.id;
    flow.mandateCaseId = data.case_id;
    const contract = (await json(await getContract(req('GET'), ctx(data.id)))).data;
    expect(contract.fields).toMatchObject({ mandatorName: '王大明', mandatorEmail: 'wang-e2e@example.com' });
  });

  step('7. 業者設委託範圍（修繕、點交）、指派專任管理人員、填契約欄位', async () => {
    asPractice();
    const items = (await json(await getMandateItems(req('GET'), ctx(flow.mandateContractId)))).data.items as Array<{ propertyId: string }>;
    flow.mandateUnitId = items[0].propertyId;
    expect((await at('PUT mandate-items', () => putMandateItems(req('PUT', { items: [{ propertyId: flow.mandateUnitId, scopes: ['repair', 'handover'] }] }), ctx(flow.mandateContractId)))).status).toBe(200);
    const preview = (await json(await getPractitioners(req('GET'), ctx(flow.mandateContractId)))).data;
    const seat = preview.options.seats.find((s: { ruleId: string }) => s.ruleId.endsWith('.practitioner'));
    const entity = seat.entities[0];
    const assigned = await at('PUT practitioners', () =>
      putPractitioners(
        req('PUT', { assignments: [{ slot: seat.ruleId, entityId: entity.id, practitionerId: entity.practitioners[0].id, partySignerId: entity.partySigners[0].id }] }),
        ctx(flow.mandateContractId),
      ),
    );
    expect({ status: assigned.status }).toEqual({ status: 200 });
    const fields = {
      termStart: '2026-12-01',
      termEnd: '2027-11-30',
      feeMode: 'rent_percentage',
      feeValue: 8,
      mandatary: { representative: '陳代表', registeredAddress: '台北市信義區某路 2 號', phone: '0223456789' },
      manager: { mailingAddress: '台北市信義區某路 2 號', phone: '0223456789' },
      managementTerms: { feePeriodMonths: 1, feePayDay: 5, feePayMethods: ['other'], feeOtherNote: '現金給付', dunningDays: 7, optionalItems: [], reviewDays: 3 },
      units: {
        [flow.mandateUnitId]: { lotNo: '示範段 1 地號', totalArea: 45.5, mainBuilding: '五層 45.5 平方公尺，用途住家', hasParking: false, hasEncumbrance: false, hasSeizure: false, range: 'whole' },
      },
      statusAnnex: filledManagementAnnexWithContent(),
    };
    expect((await at('PUT contract', () => putContract(req('PUT', { fields, signing_method: 'online' }), ctx(flow.mandateContractId)))).status).toBe(200);
  });

  step('8. 委託人（屋主）填戶籍地址、通訊地址、電話並選電子通知（PUT /api/cases/[id]/mandator-contact）', async () => {
    asOwner();
    const before = (await json(await getMandatorContact(req('GET'), ctx(flow.mandateCaseId)))).data;
    expect(before).toMatchObject({ contactFilled: false, editable: true });
    const res = await putMandatorContact(req('PUT', { ...MANDATOR_CONTACT, electronicNotice: { email: true, platform: false, textVersion: MANDATOR_NOTICE_TEXT_VERSION } }), ctx(flow.mandateCaseId));
    expect({ status: res.status }).toEqual({ status: 200 });
    expect((await json(res)).data).toMatchObject({ contactFilled: true, contact: MANDATOR_CONTACT });
  });

  step('9. 業者放簽名框、記錄交付日、送簽前檢查通過後送簽；三方模擬簽完，案件生效', async () => {
    asPractice();
    const { statusAnnexPageMap } = await import('@/lib/status-annex/server');
    const pages = await withTx({ kind: 'org', orgId: practice.orgId, partyId: practice.partyId }, async (tx) => {
      const { getContract: load } = await import('@/lib/contracts');
      const { getMandateItems: loadItems } = await import('@/lib/mandate-schedule/repository');
      const c = await load(tx, flow.mandateContractId);
      return statusAnnexPageMap(c!, await loadItems(tx, flow.mandateContractId));
    });
    expect(pages?.statusAnnexPage).not.toBeNull();
    const box = (slot: string, signer: SignatureField['signer'], page: number, n: number): SignatureField => ({ id: `${slot}-${page}-${n}`, signer, slot, page, x: 0.1 + n * 0.2, y: 0.8, w: 0.18, h: 0.08 });
    const signatureFields: SignatureField[] = [
      box('management.managed.party_a', 'party_a', pages!.signaturePage, 0),
      box('management.managed.practitioner', 'practitioner', pages!.signaturePage, 1),
      box('management.managed.party_b', 'party_b', pages!.signaturePage, 2),
      box('management.managed.practitioner', 'practitioner', pages!.statusAnnexPage!, 1),
    ];
    expect((await putContract(req('PUT', { signature_fields: signatureFields }), ctx(flow.mandateContractId))).status).toBe(200);
    await deliverDraft(flow.mandateContractId, DELIVERED_LONG_AGO);
    const { res, check } = await checkThenSend(flow.mandateContractId);
    expect({ status: res.status, sendable: check.sendable, reasons: check.reasons }).toEqual({ status: 200, sendable: true, reasons: [] });
    expect((await caseOf(flow.mandateCaseId)).case.state).toBe('signing');
    for (const event of ['signed', 'signed', 'completed']) expect((await mockAdvance(flow.mandateContractId, event)).status).toBe(200);
    expect((await caseOf(flow.mandateCaseId)).case.state).toBe('active');
    expect((await json(await getRequest(req('GET'), ctx(flow.requestId)))).data.status).toBe('completed');
  }, 120_000);

  // ---- 代管的租賃案件：建立、草稿、送簽、生效 ----
  step('10. 業者建立代管的租賃案件（POST /api/contracts，case_kind=lease）：經營方式是代管，出租人帶入屋主', async () => {
    asPractice();
    const res = await postCreateContract(jsonRequest('/api/contracts', 'POST', { case_kind: 'lease', property_id: flow.practicePropertyId }));
    expect({ status: res.status }).toEqual({ status: 201 });
    const data = (await json(res)).data as { id: string; case_id: string };
    flow.leaseContractId = data.id;
    flow.leaseCaseId = data.case_id;
    const leaseCase = (await caseOf(flow.leaseCaseId)).case;
    expect(leaseCase).toMatchObject({ kind: 'lease', businessType: 'managed', state: 'draft' });
    const contract = (await json(await getContract(req('GET'), ctx(flow.leaseContractId)))).data;
    expect(contract.fields).toMatchObject({ landlordName: '王大明', landlordEmail: 'wang-e2e@example.com' });
  });

  step('11. 規則：業者改不了出租人（PUT 帶別的出租人，伺服器保留屋主）；承租人照常存', async () => {
    asPractice();
    const res = await putContract(req('PUT', { fields: { landlordName: '冒名者', landlordEmail: 'fake@example.com', tenantName: '王承租', tenantEmail: TENANT_EMAIL } }), ctx(flow.leaseContractId));
    expect(res.status).toBe(200);
    const stored = (await json(await getContract(req('GET'), ctx(flow.leaseContractId)))).data.fields;
    expect(stored).toMatchObject({ landlordName: '王大明', landlordEmail: 'wang-e2e@example.com', tenantName: '王承租', tenantEmail: TENANT_EMAIL });
  });

  step('12. 規則：代管租約的簽署席位只有承租人與出租人，沒有指派專任管理人員的席位', async () => {
    asPractice();
    const preview = (await json(await getPractitioners(req('GET'), ctx(flow.leaseContractId)))).data;
    expect(preview.options.seats).toEqual([]);
  });

  step('13. 業者填租賃欄位與簽名框（承租人、出租人各一個）、記錄交付日，送簽前檢查通過後送簽', async () => {
    asPractice();
    const fields = {
      startDate: '2027-01-01',
      endDate: '2027-06-30',
      rent: 18000,
      deposit: 36000,
      payDay: 5,
    };
    const signatureFields: SignatureField[] = [
      { id: 'lease-b', signer: 'party_b', page: 0, x: 0.1, y: 0.8, w: 0.2, h: 0.1 },
      { id: 'lease-a', signer: 'party_a', page: 0, x: 0.6, y: 0.8, w: 0.2, h: 0.1 },
    ];
    const saved = await putContract(req('PUT', { fields, signature_fields: signatureFields, signing_method: 'online' }), ctx(flow.leaseContractId));
    expect({ status: saved.status, body: saved.status === 200 ? null : await saved.text() }).toEqual({ status: 200, body: null });
    await deliverDraft(flow.leaseContractId, DELIVERED_LONG_AGO);
    const { res, check } = await checkThenSend(flow.leaseContractId);
    expect({ status: res.status, sendable: check.sendable, reasons: check.reasons }).toEqual({ status: 200, sendable: true, reasons: [] });
    expect((await caseOf(flow.leaseCaseId)).case.state).toBe('signing');
  }, 120_000);

  step('14. 屋主讀得到這件租賃案件與簽署進度（簽署中）；無關的組織讀不到，與案件不存在逐位元相同', async () => {
    asOwner();
    const seen = await getCase(req('GET'), ctx(flow.leaseCaseId));
    expect({ status: seen.status }).toEqual({ status: 200 });
    const data = (await json(seen)).data;
    expect(data.case).toMatchObject({ id: flow.leaseCaseId, state: 'signing' });
    expect(data.contracts).toEqual([expect.objectContaining({ id: flow.leaseContractId, status: 'awaiting_tenant' })]);
    // 查證（#1431）：屋主看簽署進度只有案件端點的合約整體狀態；逐個簽署人的進度在 GET /api/contracts/[id] 的
    // signing_progress，但合約屬於業者的組織，屋主讀不到（404）。畫面要逐人進度，後端得另開給屋主的讀取。
    expect(Object.keys(data.contracts[0]).sort()).toEqual(['createdAt', 'derivedFrom', 'id', 'isCurrent', 'status']);
    expect((await getContract(req('GET'), ctx(flow.leaseContractId))).status).toBe(404);

    asOwner(stranger);
    const strangerView = await getCase(req('GET'), ctx(flow.leaseCaseId));
    const missing = await getCase(req('GET'), ctx(newUlid()));
    expect({ status: strangerView.status, body: await strangerView.text() }).toEqual({ status: missing.status, body: await missing.text() });
    expect(strangerView.status).toBe(404);
  });

  step('15. 模擬簽署完成：租賃案件生效，屋主讀到生效中', async () => {
    asPractice();
    for (const event of ['signed', 'completed']) expect((await mockAdvance(flow.leaseContractId, event)).status).toBe(200);
    expect((await caseOf(flow.leaseCaseId)).case.state).toBe('active');
    asOwner();
    const data = (await json(await getCase(req('GET'), ctx(flow.leaseCaseId)))).data;
    expect(data.case.state).toBe('active');
    expect(data.contracts[0].status).toBe('completed');
  });

  // ---- 入住點交：業者建立並送出，承租人確認 ----
  step('16. 業者建立入住點交、填寫並送出（待承租人確認）', async () => {
    asPractice();
    const created = await postCreateInspection(req('POST', { kind: 'move_in' }), ctx(flow.leaseCaseId));
    expect({ status: created.status }).toEqual({ status: 201 });
    flow.inspectionId = (await json(created)).data.record.id;
    const patch = await patchInspection(
      req('PATCH', { inspectedOn: TODAY, meters: { electricity: 1234.5, gas: 56, water: null }, rows: [{ rowNo: 0, condition: '正常' }], note: '整體良好' }),
      inspectionCtx(flow.leaseCaseId, flow.inspectionId),
    );
    expect({ status: patch.status }).toEqual({ status: 200 });
    const submitted = await postSubmitInspection(req('POST'), inspectionCtx(flow.leaseCaseId, flow.inspectionId));
    expect({ status: submitted.status }).toEqual({ status: 200 });
    expect((await json(submitted)).data.record.state).toBe('pending_lessee_confirmation');
  });

  step('17. 承租人用自己的身分（Email 驗證碼登入）確認入住點交', async () => {
    flow.tenantToken = (await loginNow(pk, TENANT_EMAIL)).token;
    await asTenant();
    const confirmed = await postTenantConfirm(req('POST'), inspectionCtx(flow.leaseCaseId, flow.inspectionId));
    expect({ status: confirmed.status }).toEqual({ status: 200 });
    const body = (await json(confirmed)).data;
    expect(body).toMatchObject({ alreadyConfirmed: false, completed: true });
    expect(body.view.record.state).toBe('confirmed');
  });

  // ---- 點交證明：產出、選專任管理人員、送簽、簽完 ----
  step('18. 業者產出點交證明（POST .../certificates）', async () => {
    asPractice();
    const res = await postGenerateCertificate(req('POST'), inspectionCtx(flow.leaseCaseId, flow.inspectionId));
    expect({ status: res.status }).toEqual({ status: 201 });
    flow.certificateId = (await json(res)).data.id;
  });

  step('19. 規則：沒有選專任管理人員就不能送簽（檢查列出 practitioner_not_assigned，送簽回 400）', async () => {
    asPractice();
    const checked = (await json(await postCheckCertificate(req('POST'), certCtx(flow.leaseCaseId, flow.inspectionId, flow.certificateId)))).data;
    expect(checked.ok).toBe(false);
    expect(checked.reasons.map((r: { code: string }) => r.code)).toEqual(['practitioner_not_assigned']);
    const blocked = await postSendCertificate(req('POST', {}), certCtx(flow.leaseCaseId, flow.inspectionId, flow.certificateId));
    expect(blocked.status).toBe(400);
    expect((await json(blocked)).reasons.map((r: { code: string }) => r.code)).toEqual(['practitioner_not_assigned']);
    expect(await signing.getProgress(certificateSubject(flow.certificateId))).toBeNull();
  });

  step('20. 業者讀候選清單、選專任管理人員，檢查通過，送簽（簽署順序：承租人、出租人、專任管理人員）', async () => {
    asPractice();
    const options = (await json(await getCertificateOptions(req('GET'), certCtx(flow.leaseCaseId, flow.inspectionId, flow.certificateId)))).data;
    expect(options).toMatchObject({ available: true });
    const seat = options.seats[0];
    const entity = seat.entities.find((e: { practitioners: unknown[] }) => e.practitioners.length > 0);
    const practitioner = { entityId: entity.id, practitionerId: entity.practitioners[0].id, partySignerId: entity.partySigners?.[0]?.id ?? null };
    const checked = (await json(await postCheckCertificate(req('POST', { practitioner }), certCtx(flow.leaseCaseId, flow.inspectionId, flow.certificateId)))).data;
    expect(checked).toMatchObject({ ok: true, sendable: true, reasons: [] });
    expect(checked.signers.map((s: { role: string }) => s.role)).toEqual(['party_b', 'party_a', 'practitioner']);
    const sent = await postSendCertificate(req('POST', { practitioner }), certCtx(flow.leaseCaseId, flow.inspectionId, flow.certificateId));
    expect({ status: sent.status }).toEqual({ status: 200 });
    const progress = (await signing.getProgress(certificateSubject(flow.certificateId)))!;
    expect(progress.signers.map((s) => s.role)).toEqual(['party_b', 'party_a', 'practitioner']);
  });

  step('21. 模擬簽署：點交證明簽完（state=completed）', async () => {
    asPractice();
    const sim = await postSimulateCertificate(req('POST', { event: 'completed' }), certCtx(flow.leaseCaseId, flow.inspectionId, flow.certificateId));
    expect({ status: sim.status }).toEqual({ status: 200 });
    const list = (await json(await getCertificates(req('GET'), inspectionCtx(flow.leaseCaseId, flow.inspectionId)))).data as Array<{ id: string; state: string }>;
    expect(list.find((c) => c.id === flow.certificateId)?.state).toBe('completed');
    const inspections = (await json(await getInspections(req('GET'), ctx(flow.leaseCaseId)))).data as Array<{ record: { id: string; state: string } }>;
    expect(inspections.find((v) => v.record.id === flow.inspectionId)?.record.state).toBe('confirmed');
  });
});
