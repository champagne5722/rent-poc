import { NextRequest } from 'next/server';
import fs from 'node:fs';
import { PDFDocument } from 'pdf-lib';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadCaseDetail } from '@/lib/case-detail-load';
import { loadCaseDetailNext } from '@/lib/case-detail/server';
import { prepareDisclosure, sendDisclosure as sendDisclosureWith } from '@/lib/case-documents/property-disclosure';
import { addCaseMember, findOrCreateParty, listCaseMembers, replaceTenantMemberEmail } from '@/lib/case-store';
import { activateCase, grantPropertyToPractice, seedAnotherPractitioner, seedPracticeOrg } from '@/lib/case-store/entry-test-kit';
import { DATA_DIR } from '@/lib/db';
import { getFileStore } from '@/lib/file-store';
import { LETTING } from '@/lib/letting-mandate/fixtures';
import { withTx } from '@/lib/pg/database';
import { actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import { PUT as putBroker } from '../cases/[id]/brokering/[leaseCaseId]/broker/route';
import { POST as postDisclosure } from '../cases/[id]/brokering/[leaseCaseId]/disclosure/route';
import { POST as advanceDocument } from '../cases/[id]/documents/[documentId]/advance/route';
import { POST as voidDocument } from '../cases/[id]/documents/[documentId]/void/route';
import { POST as sendDisclosure } from '../cases/[id]/documents/property-disclosure/send/route';
import { POST as copyContract } from './[id]/copy/route';
import { DELETE as deleteContract, GET as getContractRoute, PUT as putContract } from './[id]/route';
import { GET as getPractitioners, PUT as putPractitioners } from './[id]/practitioners/route';
import { POST as sendContract } from './[id]/send/route';
import { POST as voidContract } from './[id]/void/route';
import { POST as advance } from '../mock/advance/route';
import { deliverDraft } from './review-delivery-test-kit';
import { POST as postContract } from './route';
import { checkThenSend } from './send-check-test-kit';

// 委託租賃與仲介成交的租約（#855，ADR-0106 決議 7、8，ADR-0112 決議 6）。接縫是 route handler 的 response。
// 兩個組織：kit.orgA 是經紀業者，kit.orgB 是屋主。

vi.mock('@/lib/db', async (importOriginal) => {
  const os = await import('node:os');
  const fsMod = await import('node:fs');
  const pathMod = await import('node:path');
  return { ...(await importOriginal<typeof import('@/lib/db')>()), DATA_DIR: fsMod.mkdtempSync(pathMod.join(os.tmpdir(), 'brokered-lease-')) };
});
vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

let kit: RouteDb;
beforeAll(async () => {
  vi.stubEnv('PRACTICE_REGISTRY', 'live');
  kit = await setupRouteDb();
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await kit.close();
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

const OWNER = newUlid();
const BROKER = { partyId: newUlid(), email: 'broker@example.com', name: '周經紀' };

const params = <T extends Record<string, string>>(value: T) => ({ params: Promise.resolve(value) });
const req = (method: string, payload?: unknown) =>
  new NextRequest('http://localhost/api/x', { method, headers: { 'content-type': 'application/json' }, body: payload === undefined ? undefined : JSON.stringify(payload) });
const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const asBrokerageAs = (role: 'admin' | 'staff' | 'viewer') => actAsContext({ kind: 'org', orgId: kit.orgA, hasPracticeEntity: true, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role, requestId: 't' });
const asBrokerage = () => asBrokerageAs('admin');
const asOwner = () => actAsContext({ kind: 'org', orgId: kit.orgB, hasPracticeEntity: false, userId: newUlid(), partyId: OWNER, role: 'admin', requestId: 't' });
const employmentId = () =>
  kit.asOwner(async (db) => (await db.query<{ id: string }>(`SELECT id FROM registry.practitioner_employments WHERE certificate_kind = 'real_estate_broker'`)).rows[0].id);

async function samplePdf(): Promise<File> {
  const doc = await PDFDocument.create();
  doc.addPage();
  return new File([(await doc.save()) as Uint8Array<ArrayBuffer>], '說明書.pdf', { type: 'application/pdf' });
}
const uploadRequest = (file: File) => {
  const form = new FormData();
  form.append('file', file);
  return new NextRequest('http://localhost/api/x', { method: 'POST', body: form });
};

let granted: Awaited<ReturnType<typeof grantPropertyToPractice>>;
beforeEach(async () => {
  await kit.reset();
  await kit.asOwner((db) => db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'owner@example.com', '林屋主')`, [OWNER]));
  await seedPracticeOrg(kit, { orgId: kit.orgA, licenses: { management: null, master_lease: null, brokerage: 'verified' }, withManager: false, broker: BROKER });
  granted = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'letting_mandate', submittedByPartyId: OWNER, ownerName: '林屋主' });
});

async function createMandate(): Promise<{ caseId: string; contractId: string }> {
  asBrokerage();
  const res = await postContract(req('POST', { case_kind: 'letting_mandate', request_id: granted.requestId }));
  const body = await json(res);
  expect({ status: res.status, error: body.error }).toEqual({ status: 201, error: undefined });
  return { caseId: body.data.case_id, contractId: body.data.id };
}

async function createLease(): Promise<{ caseId: string; contractId: string }> {
  asOwner();
  const res = await postContract(req('POST', { property_id: granted.ownerPropertyId, case_kind: 'lease', routing: { brokerMediated: false } }));
  const body = await json(res);
  expect({ status: res.status, error: body.error }).toEqual({ status: 201, error: undefined });
  const id = body.data.id as string;
  const saved = await putContract(
    req('PUT', { fields: { landlordName: '林屋主', landlordEmail: 'owner@example.com', tenantName: '王租客', tenantEmail: 'tenant@example.com', rent: 20000 }, signing_method: 'online' }),
    params({ id }),
  );
  expect(saved.status).toBe(200);
  return { caseId: body.data.case_id, contractId: id };
}

describe('委託租賃案件', () => {
  it('從已接受的申請建立：委託人由申請帶入，業者與經紀人的登記資料由平台帶入，PUT 改不動', async () => {
    const { contractId } = await createMandate();
    const read = await getContractRoute(req('GET'), params({ id: contractId }));
    const readBody = await json(read);
    expect({ status: read.status, error: readBody.error }).toEqual({ status: 200, error: undefined });
    const before = readBody.data.fields;
    expect(before).toMatchObject({ mandatorName: '林屋主', mandatorEmail: 'owner@example.com', mandataryName: '測試管理公司', broker: { name: '周經紀' } });
    expect(before.mandatary.taxId).toMatch(/^\d{8}$/);
    expect(before.broker.certificateNo).not.toBe('');

    const put = await putContract(
      req('PUT', { fields: { mandatorName: '別人', mandataryName: '別家', mandatary: { taxId: '1', phone: '02-1234' }, broker: { name: '別人', certificateNo: 'X' } } }),
      params({ id: contractId }),
    );
    expect(put.status).toBe(200);
    const after = (await json(await getContractRoute(req('GET'), params({ id: contractId })))).data.fields;
    expect(after).toMatchObject({ mandatorName: '林屋主', mandataryName: '測試管理公司', broker: { name: '周經紀', certificateNo: before.broker.certificateNo } });
    expect(after.mandatary).toMatchObject({ taxId: before.mandatary.taxId, phone: '02-1234' });
  });

  it('擬約、指派經紀人、送簽到完成：案件生效，申請完成；委託人、經紀人、經紀業者依序簽，封面的簽名框由平台補上', async () => {
    const { caseId, contractId } = await createMandate();
    const at = params({ id: contractId });
    const { options } = (await json(await getPractitioners(req('GET'), at))).data;
    const seat = options.seats[0];
    const entity = seat.entities[0];
    expect((await putPractitioners(req('PUT', { assignments: [{ slot: seat.ruleId, entityId: entity.id, practitionerId: entity.practitioners[0].id, partySignerId: entity.partySigners[0].id }] }), at)).status).toBe(200);
    const box = { page: 1, x: 0.1, y: 0.1, w: 0.2, h: 0.05 };
    const signature_fields = [
      { id: 'a', signer: 'party_a', ...box },
      { id: 'p', signer: 'practitioner', slot: seat.ruleId, ...box, y: 0.3 },
      { id: 'b', signer: 'party_b', ...box, y: 0.5 },
    ];
    expect((await putContract(req('PUT', { fields: LETTING, signature_fields, signing_method: 'online' }), at)).status).toBe(200);
    // 法定的審閱期：沒有交付日不能送簽
    expect((await sendContract(req('POST'), at)).status).toBe(400);
    await deliverDraft(contractId);
    const sent = await sendContract(req('POST'), at);
    expect({ status: sent.status, body: await json(sent) }).toMatchObject({ status: 200, body: { data: { id: contractId } } });

    const signers = await withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, async (tx) =>
      (await tx.query<{ role: string; email: string }>(`SELECT s.role, s.email FROM org.signers s JOIN org.sign_tasks t ON t.id = s.sign_task_id WHERE t.subject_id = $1 ORDER BY s.position`, [contractId])).rows,
    );
    expect(signers.slice(0, 2)).toEqual([{ role: 'party_a', email: 'owner@example.com' }, { role: 'practitioner', email: 'broker@example.com' }]);
    expect((await advance(req('POST', { contract_id: contractId, event: 'completed' }))).status).toBe(200);
    const done = await loadCaseDetail(caseId);
    expect(done.kind === 'ok' && done.case).toMatchObject({ state: 'active', termStart: '2027-01-01', termEnd: '2027-06-30' });
    const [request] = await kit.asOwner(async (db) => (await db.query<{ status: string }>('SELECT status FROM registry.mandate_requests WHERE id = $1', [granted.requestId])).rows);
    expect(request.status).toBe('completed');
  });

  it('送簽後與簽完後，席位改派另一位經紀人：已送簽的契約內容不變（#1665）', async () => {
    await seedAnotherPractitioner(kit, { orgId: kit.orgA, kind: 'real_estate_broker', name: '第二位經紀', email: 'second-broker@example.com', serial: '000002' });
    const { contractId: voided } = await createMandate();
    const seatOf = async (id: string) => (await json(await getPractitioners(req('GET'), params({ id })))).data.options.seats[0];
    const assign = async (id: string, name: string) => {
      const seat = await seatOf(id);
      const entity = seat.entities[0];
      const person = entity.practitioners.find((p: { name: string }) => p.name === name);
      return putPractitioners(req('PUT', { assignments: [{ slot: seat.ruleId, entityId: entity.id, practitionerId: person.id, partySignerId: entity.partySigners[0].id }] }), params({ id }));
    };
    const sendDraft = async (id: string) => {
      expect((await putContract(req('PUT', { signing_method: 'online' }), params({ id }))).status).toBe(200);
      await deliverDraft(id);
      const sent = await sendContract(req('POST'), params({ id }));
      expect(sent.status, await sent.clone().text()).toBe(200);
    };
    const copyVoided = async () => {
      const res = await copyContract(req('POST'), params({ id: voided }));
      expect(res.status, await res.clone().text()).toBe(201);
      return (await json(res)).data.id as string;
    };
    const contractNow = async (id: string) => (await json(await getContractRoute(req('GET'), params({ id })))).data;

    expect((await assign(voided, '周經紀')).status).toBe(200);
    const box = { page: 1, x: 0.1, y: 0.1, w: 0.2, h: 0.05 };
    const signature_fields = [
      { id: 'a', signer: 'party_a', ...box },
      { id: 'p', signer: 'practitioner', slot: (await seatOf(voided)).ruleId, ...box, y: 0.3 },
      { id: 'b', signer: 'party_b', ...box, y: 0.5 },
    ];
    const contact = { phone: '0988-000-888', mailingAddress: '前一位的地址' };
    expect((await putContract(req('PUT', { fields: { ...LETTING, broker: contact }, signature_fields }), params({ id: voided }))).status).toBe(200);
    await sendDraft(voided);
    expect((await voidContract(req('POST', { reason: '要改內容' }), params({ id: voided }))).status).toBe(200);
    const signing = await copyVoided();
    await sendDraft(signing);
    const atSend = await contractNow(signing);
    expect(atSend).toMatchObject({ status: 'awaiting_landlord', fields: { broker: { name: '周經紀', ...contact } } });
    expect((await assign(signing, '第二位經紀')).status).toBe(409);

    // 席位屬於案件：簽署中再複製撤回的那一份，在新草稿改派，席位就換了人
    const other = await copyVoided();
    expect((await assign(other, '第二位經紀')).status).toBe(200);
    expect((await contractNow(other)).fields.broker).toMatchObject({ name: '第二位經紀', phone: '' });
    expect((await contractNow(signing)).fields).toEqual(atSend.fields);

    expect((await advance(req('POST', { contract_id: signing, event: 'completed' }))).status).toBe(200);
    expect((await contractNow(signing)).status).toBe('completed');
    expect((await assign(other, '周經紀')).status).toBe(200);
    expect((await assign(other, '第二位經紀')).status).toBe(200);
    expect((await contractNow(signing)).fields).toEqual(atSend.fields);
  }, 60_000);
});

describe('仲介成交的租約', () => {
  it('沒有生效的委託租賃案件：不是居間，請求說有也不算', async () => {
    asOwner();
    const res = await postContract(req('POST', { property_id: granted.ownerPropertyId, case_kind: 'lease', routing: { brokerMediated: true } }));
    expect(res.status).toBe(201);
    const id = (await json(res)).data.id as string;
    expect((await json(await getContractRoute(req('GET'), params({ id })))).data.fields.routing.brokerMediated).toBe(false);
  });

  it('完整流程：平台帶入居間，經紀業者指派經紀人並上傳說明書，三方簽完說明書之後租約才能送簽', async () => {
    const mandate = await createMandate();
    await activateCase(kit, kit.orgA, mandate.caseId, { startDate: '2026-01-01', endDate: '2029-12-31' });
    const lease = await createLease();
    expect((await json(await getContractRoute(req('GET'), params({ id: lease.contractId })))).data.fields.routing.brokerMediated).toBe(true);

    // 說明書還沒完成：租約不能送簽
    // 送簽前檢查 API 與送簽一致（#1116）
    const { res: early } = await checkThenSend(lease.contractId);
    expect({ status: early.status, code: (await json(early)).code }).toEqual({ status: 409, code: 'disclosure_required' });
    const notReady = await sendDisclosure(req('POST'), params({ id: lease.caseId }));
    expect((await json(notReady)).error).toContain('還沒上傳');

    // 經紀業者只看到租約的狀態，看不到承租人
    asBrokerage();
    const detail = await loadCaseDetailNext(mandate.caseId);
    if (detail.kind !== 'ok') throw new Error('讀不到委託租賃案件');
    expect(detail.detail.brokering).toMatchObject({
      canEdit: true,
      tasks: [{ leaseCaseId: lease.caseId, draft: true, brokerEmploymentId: null, brokerName: null, disclosureStatus: null, disclosureFileName: null }],
    });
    expect(JSON.stringify(detail)).not.toContain('王租客');

    const target = params({ id: mandate.caseId, leaseCaseId: lease.caseId });
    expect((await putBroker(req('PUT', { employment_id: await employmentId() }), target)).status).toBe(200);
    expect((await postDisclosure(uploadRequest(new File(['not a pdf'], 'x.pdf')), target)).status).toBe(400);
    expect((await postDisclosure(uploadRequest(await samplePdf()), target)).status).toBe(201);

    // 屋主正在送簽這份租約時，經紀業者從自己的組織也改不了經紀人的席位（#1589）
    const inOwnerOrg = (sql: string, values: unknown[]) => withTx({ kind: 'org', orgId: kit.orgB, partyId: OWNER }, (tx) => tx.query(sql, values));
    const sendingId = newUlid();
    await inOwnerOrg(
      `INSERT INTO org.outbox (id, org_id, action, subject_type, subject_id, status, attempts, updated_at) VALUES ($1, current_setting('app.org_id', true), 'create_sign_task', 'contract', $2, 'sending', 1, now())`,
      [sendingId, lease.contractId],
    );
    asBrokerage();
    const whileSending = await putBroker(req('PUT', { employment_id: await employmentId() }), target);
    expect({ status: whileSending.status, code: (await json(whileSending)).code }).toEqual({ status: 409, code: 'contract_sending' });
    await inOwnerOrg(`UPDATE org.outbox SET status = 'failed' WHERE id = $1`, [sendingId]);

    // 屋主改不動經紀人的席位，也看不到經紀業者的人員名單
    asOwner();
    const cleared = await putPractitioners(req('PUT', { assignments: [] }), params({ id: lease.contractId }));
    expect(cleared.status).toBe(200);
    const sent = await sendDisclosure(req('POST'), params({ id: lease.caseId }));
    expect({ status: sent.status, body: await json(sent) }).toMatchObject({ status: 200, body: { data: { id: expect.any(String) } } });

    const ownerDetail = await loadCaseDetail(lease.caseId);
    if (ownerDetail.kind !== 'ok') throw new Error('讀不到租賃案件');
    const document = ownerDetail.documents![0];
    expect(document).toMatchObject({ type: 'property_disclosure', status: 'signing' });
    const signers = await withTx({ kind: 'org', orgId: kit.orgB, partyId: OWNER }, async (tx) =>
      (await tx.query<{ role: string; email: string }>(`SELECT s.role, s.email FROM org.signers s JOIN org.sign_tasks t ON t.id = s.sign_task_id WHERE t.subject_id = $1 ORDER BY s.position`, [document.id])).rows,
    );
    expect(signers).toEqual([
      { role: 'practitioner', email: 'broker@example.com' },
      { role: 'party_a', email: 'owner@example.com' },
      { role: 'party_b', email: 'tenant@example.com' },
    ]);

    // 簽署中：不能換承租人，也不能刪掉租約草稿
    const swap = () => putContract(req('PUT', { fields: { tenantName: '別人', tenantEmail: 'other@example.com' } }), params({ id: lease.contractId }));
    const locked = await swap();
    expect({ status: locked.status, code: (await json(locked)).code }).toEqual({ status: 409, code: 'disclosure_locked' });
    const removed = await deleteContract(req('DELETE'), params({ id: lease.contractId }));
    expect({ status: removed.status, code: (await json(removed)).code }).toEqual({ status: 409, code: 'document_in_signing' });

    // 簽署中不能換檔
    asBrokerage();
    expect((await postDisclosure(uploadRequest(await samplePdf()), target)).status).toBe(409);
    asOwner();
    for (let i = 0; i < 3; i += 1) {
      const step = await advanceDocument(req('POST', { event: 'signed' }), params({ id: lease.caseId, documentId: document.id! }));
      expect(step.status).toBe(200);
    }
    const done = await loadCaseDetail(lease.caseId);
    if (done.kind !== 'ok') throw new Error('讀不到租賃案件');
    expect(done.documents![0].status).toBe('completed');
    // 說明書完成不代表案件生效：契約書還沒簽
    expect(done.case.state).toBe('signing');
    // 簽完也不能換人：換來的人沒有簽過不動產說明書
    expect((await json(await swap())).code).toBe('disclosure_locked');
    // 說明書的條件已過，租約接著檢查自己的缺漏
    const { res: next } = await checkThenSend(lease.contractId);
    expect((await json(next)).code).not.toBe('disclosure_required');
  });

  /** 說明書已上傳、經紀人已指派、租約當事人已填，等主辦組織送簽。 */
  async function readyToSend(): Promise<{ caseId: string; contractId: string }> {
    const mandate = await createMandate();
    await activateCase(kit, kit.orgA, mandate.caseId, { startDate: '2026-01-01', endDate: '2029-12-31' });
    const lease = await createLease();
    const target = params({ id: mandate.caseId, leaseCaseId: lease.caseId });
    asBrokerage();
    expect((await putBroker(req('PUT', { employment_id: await employmentId() }), target)).status).toBe(200);
    expect((await postDisclosure(uploadRequest(await samplePdf()), target)).status).toBe(201);
    asOwner();
    return lease;
  }

  it('案件還是草稿、不動產說明書還沒送簽：撤回回 409，說明書仍是草稿（#1664 放寬撤回的案件狀態）', async () => {
    const { caseId } = await readyToSend();
    const read = async () => {
      const detail = await loadCaseDetail(caseId);
      if (detail.kind !== 'ok') throw new Error('讀不到租賃案件');
      return { state: detail.case.state, document: detail.documents![0] };
    };
    const { document } = await read();
    const refused = await voidDocument(req('POST'), params({ id: caseId, documentId: document.id! }));
    expect({ status: refused.status, error: (await json(refused)).error }).toEqual({ status: 409, error: expect.stringContaining('僅簽署中的') });
    expect(await read()).toMatchObject({ state: 'draft', document: { status: 'draft' } });
  });

  it('呼叫端能傳入簽署模組、時間與檔案儲存（種子用）：說明書交給傳入的模組，時間原樣帶過去（#1206）', async () => {
    const { caseId } = await readyToSend();
    const at = new Date('2026-01-18T01:00:00Z');
    const prepared = await withTx({ kind: 'org', orgId: kit.orgB, partyId: OWNER }, (tx) => prepareDisclosure(tx, caseId, new Date()));
    if (!prepared.ok) throw new Error(prepared.message);
    const send = vi.fn(async () => ({}) as never);
    const read = vi.fn((key: Parameters<ReturnType<typeof getFileStore>['read']>[0]) => getFileStore('general').read(key));
    await sendDisclosureWith(prepared, { signing: { send }, at, files: { read } });
    expect(read).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(1);
    const [subject, , signers, options] = send.mock.calls[0] as unknown as [unknown, unknown, { role: string }[], { at?: Date }];
    expect(subject).toEqual({ type: 'property_disclosure', id: prepared.document.id });
    expect(signers.map((s) => s.role)).toEqual(['practitioner', 'party_a', 'party_b']);
    expect(options.at).toBe(at);
    // 網站的簽署模組沒有被用到：說明書還是草稿，沒有簽署任務
    const [row] = await withTx({ kind: 'org', orgId: kit.orgB, partyId: OWNER }, async (tx) =>
      (await tx.query<{ status: string; tasks: number }>(`SELECT d.status, (SELECT count(*)::int FROM org.sign_tasks t WHERE t.subject_id = d.id) AS tasks FROM org.documents d WHERE d.id = $1`, [prepared.document.id])).rows,
    );
    expect(row).toEqual({ status: 'draft', tasks: 0 });
  });

  it('出租人沒有可用的核對姓名（含遮罩字元）時，說明書不送簽，訊息和租約送簽前檢查相同（#1286）', async () => {
    granted = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'letting_mandate', submittedByPartyId: OWNER, ownerName: '林○主' });
    const { caseId } = await readyToSend();
    const prepared = await withTx({ kind: 'org', orgId: kit.orgB, partyId: OWNER }, (tx) => prepareDisclosure(tx, caseId, new Date()));
    expect(prepared).toMatchObject({ ok: false, message: expect.stringContaining('核對過的屋主姓名「林○主」含遮罩字元') });
    const sent = await sendDisclosure(req('POST'), params({ id: caseId }));
    expect(sent.status).not.toBe(200);
  });

  it('網站送簽不讀請求內容：本文帶時間與簽署模組也沒有作用，送簽時間是資料庫的現在（#1206）', async () => {
    const { caseId } = await readyToSend();
    const before = Date.now();
    const sent = await sendDisclosure(req('POST', { at: '2026-01-18T01:00:00Z', now: '2026-01-18T01:00:00Z', signing: { send: 'x' }, files: 'x' }), params({ id: caseId }));
    expect(sent.status).toBe(200);
    const [task] = await withTx({ kind: 'org', orgId: kit.orgB, partyId: OWNER }, async (tx) =>
      (await tx.query<{ created_at: Date; provider: string; status: string }>(`SELECT t.created_at, t.provider, d.status FROM org.sign_tasks t JOIN org.documents d ON d.id = t.subject_id WHERE d.case_id = $1`, [caseId])).rows,
    );
    expect(task).toMatchObject({ provider: 'mock', status: 'signing' });
    expect(Math.abs(task.created_at.getTime() - before)).toBeLessThan(60_000);
  });

  it('說明書簽署中，承租人更正過 Email：讀出來的草稿原樣存回不算換人，換成別人仍擋下（#1268）', async () => {
    const { caseId, contractId } = await readyToSend();
    expect((await sendDisclosure(req('POST'), params({ id: caseId }))).status).toBe(200);
    await withTx({ kind: 'org', orgId: kit.orgB, partyId: OWNER }, async (tx) => {
      await addCaseMember(tx, caseId, { partyId: await findOrCreateParty(tx, 'tenant@example.com', '王租客'), relation: 'lessee' });
      const member = (await listCaseMembers(tx, caseId)).find((m) => m.relation === 'lessee')!;
      expect(await replaceTenantMemberEmail(tx, caseId, member.id, { email: 'fixed@example.com' })).toMatchObject({ ok: true });
    });
    const read = async () => (await json(await getContractRoute(req('GET'), params({ id: contractId })))).data.fields;
    const fields = await read();
    expect(fields.tenantEmail).toBe('fixed@example.com');
    expect((await putContract(req('PUT', { fields }), params({ id: contractId }))).status).toBe(200);
    expect(await read()).toMatchObject({ tenantName: '王租客', tenantEmail: 'fixed@example.com' });
    const swapped = await putContract(req('PUT', { fields: { ...fields, tenantName: '別人', tenantEmail: 'other@example.com' } }), params({ id: contractId }));
    expect({ status: swapped.status, code: (await json(swapped)).code }).toEqual({ status: 409, code: 'disclosure_locked' });
  });

  it('撤回說明書後，經紀業者要重新上傳；別家業者與屋主不能指派', async () => {
    const mandate = await createMandate();
    await activateCase(kit, kit.orgA, mandate.caseId, { startDate: '2026-01-01', endDate: '2029-12-31' });
    const lease = await createLease();
    const target = params({ id: mandate.caseId, leaseCaseId: lease.caseId });
    asOwner();
    expect((await putBroker(req('PUT', { employment_id: await employmentId() }), target)).status).toBe(404);
    expect((await postDisclosure(uploadRequest(await samplePdf()), target)).status).toBe(404);
    // 屋主是委託人，只看到案件概況（scope 是 member），新版案件頁沒有指派與上傳這一區
    const ownerView = await loadCaseDetailNext(mandate.caseId);
    if (ownerView.kind !== 'ok') throw new Error('委託人讀不到委託租賃案件');
    expect({ scope: ownerView.detail.scope, brokering: ownerView.detail.brokering }).toEqual({ scope: 'member', brokering: undefined });
    // 經紀業者的唯讀成員：看得到租約的狀態，沒有按鈕；兩個 API 都擋下
    asBrokerageAs('viewer');
    const readOnly = await loadCaseDetailNext(mandate.caseId);
    if (readOnly.kind !== 'ok') throw new Error('讀不到委託租賃案件');
    expect(readOnly.detail.brokering?.canEdit).toBe(false);
    expect((await putBroker(req('PUT', { employment_id: await employmentId() }), target)).status).toBe(404);
    expect((await postDisclosure(uploadRequest(await samplePdf()), target)).status).toBe(404);
    asBrokerage();
    expect((await putBroker(req('PUT', { employment_id: newUlid() }), target)).status).toBe(409);
    expect((await putBroker(req('PUT', { employment_id: await employmentId() }), target)).status).toBe(200);
    expect((await postDisclosure(uploadRequest(await samplePdf()), target)).status).toBe(201);
    asOwner();
    expect((await sendDisclosure(req('POST'), params({ id: lease.caseId }))).status).toBe(200);
    const sent = await loadCaseDetail(lease.caseId);
    if (sent.kind !== 'ok') throw new Error('讀不到租賃案件');
    expect((await voidDocument(req('POST'), params({ id: lease.caseId, documentId: sent.documents![0].id! }))).status).toBe(200);
    const voided = await loadCaseDetail(lease.caseId);
    if (voided.kind !== 'ok') throw new Error('讀不到租賃案件');
    expect({ state: voided.case.state, document: voided.documents![0].status }).toEqual({ state: 'draft', document: 'voided' });
    asBrokerage();
    expect((await postDisclosure(uploadRequest(await samplePdf()), target)).status).toBe(201);
  });
});
