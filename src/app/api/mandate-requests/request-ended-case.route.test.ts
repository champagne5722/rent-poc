import fs from 'node:fs';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { DATA_DIR } from '@/lib/db';
import { setMailer } from '@/lib/mailer';
import { createMockMailer } from '@/lib/mailer/mock-mailer';
import { filledManagementAnnexWithContent } from '@/lib/management-notice-fixtures';
import { MANDATOR_NOTICE_TEXT_VERSION } from '@/lib/mandator-notice-choice';
import { FILLED_MASTER_ANNEXES } from '@/lib/master-lease-annex/filled.fixture';
import { actAsAccount, cookieOf, json, jsonRequest, ownerAccount, sampleDraft, setupPracticeKit, verifiedPractice, type Account, type OwnerAccount, type PracticeKit } from '@/lib/mandate-requests/test-kit';
import { roster, row } from '@/lib/ownership/outcome-cases';
import { verifyProperty } from '@/lib/ownership/test-kit';
import { withTx } from '@/lib/pg/database';
import { nextAnchorKey } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import { taipeiDateOf } from '@/lib/review-period';
import type { SignatureField } from '@/lib/types';
import { loadRequestDetail } from '@/lib/mandate-requests/page-load';
import { loadMyTodo } from '@/lib/my-todo/load';
import { POST as abandonCase } from '../cases/[id]/abandon/route';
import { POST as terminateCase } from '../cases/[id]/terminate/route';
import { POST as voidContract } from '../contracts/[id]/void/route';
import { POST as advanceDocument } from '../cases/[id]/documents/[documentId]/advance/route';
import { GET as getCaseItems } from '../cases/[id]/mandate-items/route';
import { PUT as putMandatorContact } from '../cases/[id]/mandator-contact/route';
import { GET as getCase } from '../cases/[id]/route';
import { GET as getMandateItems, PUT as putMandateItems } from '../contracts/[id]/mandate-items/route';
import { GET as getPractitioners, PUT as putPractitioners } from '../contracts/[id]/practitioners/route';
import { GET as getContractRoute, PUT as putContract } from '../contracts/[id]/route';
import { POST as sendContract } from '../contracts/[id]/send/route';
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

vi.mock('@/lib/current-request-context', async () => ({ requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext }));
vi.mock('@/lib/db', async (importOriginal) => {
  const os = await import('node:os');
  const fsMod = await import('node:fs');
  const pathMod = await import('node:path');
  return { ...(await importOriginal<typeof import('@/lib/db')>()), DATA_DIR: fsMod.mkdtempSync(pathMod.join(os.tmpdir(), 'request-ended-case-')) };
});
const held = vi.hoisted(() => ({ pk: undefined as undefined | { store: import('@/lib/file-store').FileStore } }));
vi.mock('@/lib/file-store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/file-store')>()),
  getFileStore: () => new Proxy({}, { get: (_t, key) => (held.pk!.store as unknown as Record<string | symbol, unknown>)[key] }) as import('@/lib/file-store').FileStore,
}));

let pk: PracticeKit;
let practice: Account;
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

let managerSerial = 400000;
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
  vi.stubEnv('PRACTICE_REGISTRY', 'live');
  setMailer(createMockMailer());
  pk = await setupPracticeKit();
  held.pk = pk;
  await pk.reset();
  practice = await verifiedPractice(pk, 'practice-ended@example.com');
  practice2 = await verifiedPractice(pk, 'practice-second@example.com');
  owner = await ownerAccount(pk, 'owner-ended@example.com', '王大明');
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

async function submitRequest(kind: 'management' | 'master_lease', unitId: string, to: Account): Promise<{ requestId: string; submitStatus: number; submitBody: unknown }> {
  asPractice(to);
  const created = await postCreateRequest(jsonRequest('/api/mandate-requests', 'POST', { kind }));
  expect(created.status, await created.clone().text()).toBe(201);
  const { id: requestId, link_path } = (await json(created)).data as { id: string; link_path: string };
  asOwner();
  const claim = await postClaim(jsonRequest('/x', 'POST', {}, cookieOf(owner.token)), { params: Promise.resolve({ code: link_path.replace('/request/', '') }) });
  expect(claim.status, await claim.clone().text()).toBe(200);
  const submitted = await postSubmit(req('POST', { unit_ids: [unitId] }), ctx(requestId));
  return { requestId, submitStatus: submitted.status, submitBody: await submitted.clone().json().catch(() => null) };
}

async function acceptRequest(requestId: string, by: Account, managerId: string): Promise<string> {
  asPractice(by);
  const accepted = await postAccept(req('POST', { manager_employment_id: managerId }), ctx(requestId));
  expect(accepted.status, await accepted.clone().text()).toBe(200);
  const mine = (await json(await getProperties(new NextRequest('http://localhost/api/properties')))).data as Array<{ id: string; source: { request_id: string } | null }>;
  return mine.find((p) => p.source?.request_id === requestId)?.id ?? '';
}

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
  const filled = await putMandatorContact(req('PUT', { ...MANDATOR_CONTACT, electronicNotice: { email: true, platform: false, textVersion: MANDATOR_NOTICE_TEXT_VERSION } }), ctx(caseId));
  expect(filled.status, await filled.clone().text()).toBe(200);
  asPractice(by);
  const { statusAnnexPageMap } = await import('@/lib/status-annex/server');
  const pages = await withTx({ kind: 'org', orgId: by.orgId, partyId: by.partyId }, async (tx) => {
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
  await deliverDraft(contractId);
  return { contractId, caseId };
}

const box = { page: 0, x: 0.1, y: 0.1, w: 0.2, h: 0.05 };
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
  const terms = ((await json(await getContractRoute(req('GET'), ctx(contractId)))).data.fields.terms ?? {}) as Record<string, Record<string, unknown> | undefined>;
  const rep = await putContract(req('PUT', { fields: { terms: { ...terms, partyB: { ...terms.partyB, representative: '陳代表' } } } }), ctx(contractId));
  expect(rep.status, await rep.clone().text()).toBe(200);
  return { contractId, caseId };
}

const requestRow = (requestId: string) =>
  pk.kit.asOwner(async (db) => (await db.query<{ status: string; contract_sent_at: Date | null; closed_by: string | null }>('SELECT status, contract_sent_at, closed_by FROM registry.mandate_requests WHERE id = $1', [requestId])).rows[0]);
const mirror = (caseId: string) => pk.kit.asOwner(async (db) => (await db.query<{ state: string }>('SELECT state FROM registry.request_cases WHERE case_id = $1', [caseId])).rows[0]);

const obs: Record<string, unknown> = {};
async function see(label: string, fn: () => Promise<unknown>): Promise<void> {
  try {
    const v = await fn();
    if (v instanceof Response) obs[label] = { status: v.status, body: JSON.stringify(await v.clone().json().catch(() => null)).slice(0, 500) };
    else obs[label] = v;
  } catch (e) {
    obs[label] = `THROW ${(e as Error).message}`.slice(0, 500);
  }
}
const send = (id: string, method?: 'online' | 'paper') => sendContract(new NextRequest('http://localhost/api/contracts/x/send', { method: 'POST', ...(method ? { body: JSON.stringify({ method }) } : {}) }), ctx(id));
const mockAdvance = (contractId: string, event: string) => advanceContract(req('POST', { contract_id: contractId, event }));
const practiceProps = async () => ((await json(await getProperties(new NextRequest('http://localhost/api/properties')))).data as Array<{ id: string }>).map((p) => p.id);

describe('探索（#1720）', () => {
  it('M-draft', async () => {
    const unit = await ownerUnit('m-draft');
    const r = await submitRequest('management', unit.unitId, practice);
    expect(r.submitStatus).toBe(200);
    const practicePropertyId = await acceptRequest(r.requestId, practice, manager);
    const d = await managementDraft(practice, r.requestId);
    asPractice();
    await see('Md.before.checkSend', () => checkSend(d.contractId));
    asOwner();
    await see('Md.end.owner', () => postEnd(req('POST'), ctx(r.requestId)));
    await see('Md.owner.request', async () => (await json(await getRequest(req('GET'), ctx(r.requestId)))).data.status);
    await see('Md.owner.case', () => getCase(req('GET'), ctx(d.caseId)));
    await see('Md.owner.mandatorContact', () => putMandatorContact(req('PUT', { ...MANDATOR_CONTACT, phone: '0911-111-111', electronicNotice: { email: true, platform: false, textVersion: MANDATOR_NOTICE_TEXT_VERSION } }), ctx(d.caseId)));
    asPractice();
    await see('Md.practice.request', async () => { const x = (await json(await getRequest(req('GET'), ctx(r.requestId)))).data; return { status: x.status, closed_by: x.closed_by, units: x.units }; });
    await see('Md.practice.props.hasSource', async () => (await practiceProps()).includes(practicePropertyId));
    await see('Md.practice.case', async () => { const res = await getCase(req('GET'), ctx(d.caseId)); return { status: res.status, state: (await json(res)).data?.case?.state }; });
    await see('Md.practice.contract', async () => { const res = await getContractRoute(req('GET'), ctx(d.contractId)); return { status: res.status, cstatus: (await json(res)).data?.status }; });
    await see('Md.practice.putContract', () => putContract(req('PUT', { fields: { feeValue: 9 } }), ctx(d.contractId)));
    await see('Md.practice.mandateItems.get', () => getMandateItems(req('GET'), ctx(d.contractId)));
    await see('Md.practice.checkSend', () => checkSend(d.contractId));
    await see('Md.practice.send.online', () => send(d.contractId));
    await see('Md.practice.send.paper', () => send(d.contractId, 'paper'));
    await see('Md.requestRow', () => requestRow(r.requestId));
    await see('Md.mirror', () => mirror(d.caseId));
    await see('Md.practice.newDraft', () => postContract(jsonRequest('/api/contracts', 'POST', { case_kind: 'management', request_id: r.requestId })));
    await see('Md.practice.abandon', () => abandonCase(req('POST', {}), ctx(d.caseId)));
    await see('Md.practice.case.after', async () => { const res = await getCase(req('GET'), ctx(d.caseId)); return { status: res.status, state: (await json(res)).data?.case?.state }; });
    if (process.env.OBS_FILE) fs.writeFileSync(process.env.OBS_FILE, JSON.stringify(obs, null, 1));
  }, 240_000);

  it('M-signing', async () => {
    const unit = await ownerUnit('m-signing');
    const r = await submitRequest('management', unit.unitId, practice);
    const practicePropertyId = await acceptRequest(r.requestId, practice, manager);
    const d = await managementDraft(practice, r.requestId);
    asPractice();
    await see('Ms.send', () => send(d.contractId));
    await see('Ms.row.afterSend', () => requestRow(r.requestId));
    await see('Ms.end.practice', () => postEnd(req('POST'), ctx(r.requestId)));
    await see('Ms.row.afterEnd', () => requestRow(r.requestId));
    await see('Ms.props.hasSource.afterEnd', async () => (await practiceProps()).includes(practicePropertyId));
    await see('Ms.case.afterEnd', async () => { const res = await getCase(req('GET'), ctx(d.caseId)); return { status: res.status, state: (await json(res)).data?.case?.state }; });
    for (const [i, event] of ['signed', 'signed', 'completed'].entries()) await see(`Ms.advance.${i}.${event}`, () => mockAdvance(d.contractId, event));
    await see('Ms.case.afterSign', async () => { const res = await getCase(req('GET'), ctx(d.caseId)); return { status: res.status, state: (await json(res)).data?.case?.state }; });
    await see('Ms.contract.afterSign', async () => { const res = await getContractRoute(req('GET'), ctx(d.contractId)); return { status: res.status, cstatus: (await json(res)).data?.status }; });
    await see('Ms.row.afterSign', () => requestRow(r.requestId));
    await see('Ms.mirror', () => mirror(d.caseId));
    await see('Ms.scopes', () => pk.kit.asOwner(async (db) => (await db.query('SELECT count(*)::int AS n FROM registry.request_mandate_scopes WHERE request_id = $1', [r.requestId])).rows[0]));
    await see('Ms.props.hasSource.afterSign', async () => (await practiceProps()).includes(practicePropertyId));
    await see('Ms.practice.request', async () => { const x = (await json(await getRequest(req('GET'), ctx(r.requestId)))).data; return { status: x.status, closed_by: x.closed_by, units: x.units }; });
    await see('Ms.practice.managedLease', () => postContract(jsonRequest('/api/contracts', 'POST', { case_kind: 'lease', property_id: practicePropertyId })));
    asOwner();
    await see('Ms.owner.case', async () => { const res = await getCase(req('GET'), ctx(d.caseId)); return { status: res.status, state: (await json(res)).data?.case?.state }; });
    await see('Ms.owner.caseItems', () => getCaseItems(req('GET'), ctx(d.caseId)));
    await see('Ms.owner.request', async () => { const x = (await json(await getRequest(req('GET'), ctx(r.requestId)))).data; return { status: x.status, closed_by: x.closed_by }; });
    // 同一個單位再送給第二家業者
    const r2 = await submitRequest('management', unit.unitId, practice2);
    obs['Ms.second.submit'] = { status: r2.submitStatus, body: r2.submitBody };
    if (r2.submitStatus === 200) {
      await see('Ms.second.flow', async () => {
        await acceptRequest(r2.requestId, practice2, manager2);
        const d2 = await managementDraft(practice2, r2.requestId);
        asPractice(practice2);
        const check = await checkSend(d2.contractId);
        const sent = await send(d2.contractId);
        const body = JSON.stringify(await sent.clone().json().catch(() => null)).slice(0, 600);
        let after: unknown = null;
        if (sent.status === 200) {
          const adv = [];
          for (const event of ['signed', 'signed', 'completed']) adv.push((await mockAdvance(d2.contractId, event)).status);
          const res = await getCase(req('GET'), ctx(d2.caseId));
          after = { adv, state: (await json(res)).data?.case?.state, row: await requestRow(r2.requestId) };
        }
        return { check, sendStatus: sent.status, body, after };
      });
    }
    if (process.env.OBS_FILE) fs.writeFileSync(process.env.OBS_FILE, JSON.stringify(obs, null, 1));
  }, 360_000);

  it('L-signing', async () => {
    const unit = await ownerUnit('l-signing');
    const r = await submitRequest('master_lease', unit.unitId, practice);
    const practicePropertyId = await acceptRequest(r.requestId, practice, manager);
    const d = await masterLeaseDraft(practice, r.requestId, practicePropertyId);
    asPractice();
    await see('Ls.send', () => send(d.contractId));
    await see('Ls.row.afterSend', () => requestRow(r.requestId));
    asOwner();
    await see('Ls.end.owner', () => postEnd(req('POST'), ctx(r.requestId)));
    asPractice();
    await see('Ls.case.afterEnd', async () => { const res = await getCase(req('GET'), ctx(d.caseId)); const data = (await json(res)).data; return { status: res.status, state: data?.case?.state, docs: data?.documents }; });
    await see('Ls.advance.completed', () => mockAdvance(d.contractId, 'completed'));
    await see('Ls.case.afterContract', async () => { const res = await getCase(req('GET'), ctx(d.caseId)); const data = (await json(res)).data; return { status: res.status, state: data?.case?.state, docs: data?.documents }; });
    await see('Ls.consent', async () => {
      const out = [];
      for (let i = 0; i < 6; i += 1) {
        const data = (await json(await getCase(req('GET'), ctx(d.caseId)))).data;
        const doc = (data.documents as Array<{ type: string; id: string | null; status: string | null }>).find((x) => x.type === 'sublease_consent');
        if (!doc?.id || doc.status === 'completed') break;
        out.push((await advanceDocument(req('POST', { event: 'signed' }), { params: Promise.resolve({ id: d.caseId, documentId: doc.id }) })).status);
      }
      return out;
    });
    await see('Ls.case.afterConsent', async () => { const res = await getCase(req('GET'), ctx(d.caseId)); const data = (await json(res)).data; return { status: res.status, state: data?.case?.state }; });
    await see('Ls.row.afterSign', () => requestRow(r.requestId));
    await see('Ls.props.hasSource', async () => (await practiceProps()).includes(practicePropertyId));
    await see('Ls.authority', () => withTx({ kind: 'org', orgId: practice.orgId }, async (tx) => (await tx.query(`SELECT status, lapse_reason FROM org.leasing_authorities WHERE kind = 'sublease_consent' AND source_case_id = $1`, [d.caseId])).rows));
    await see('Ls.sublease', () => postContract(req('POST', { property_id: practicePropertyId, case_kind: 'sublease' })));
    asOwner();
    await see('Ls.owner.case', async () => { const res = await getCase(req('GET'), ctx(d.caseId)); return { status: res.status, state: (await json(res)).data?.case?.state }; });
    const r2 = await submitRequest('master_lease', unit.unitId, practice2);
    obs['Ls.second.submit'] = { status: r2.submitStatus, body: r2.submitBody };
    if (process.env.OBS_FILE) fs.writeFileSync(process.env.OBS_FILE, JSON.stringify(obs, null, 1));
  }, 360_000);
  it('X-more', async () => {
    for (const k of Object.keys(obs)) delete obs[k];
    // L-draft
    {
      const unit = await ownerUnit('l-draft');
      const r = await submitRequest('master_lease', unit.unitId, practice);
      const pid = await acceptRequest(r.requestId, practice, manager);
      const d = await masterLeaseDraft(practice, r.requestId, pid);
      asPractice();
      await see('Ld.before.checkSend', () => checkSend(d.contractId));
      await see('Ld.todo.before', async () => { const t = await loadMyTodo(); return t.kind === 'ok' ? t.rows.filter((x) => x.caseId === d.caseId).map((x) => x.action) : t.kind; });
      await see('Ld.detail.before', async () => { const x = await loadRequestDetail(r.requestId); return x.kind === 'practice' ? { cases: x.cases, units: x.request.units.length, principal: x.principal.access } : x.kind; });
      asOwner();
      await see('Ld.end', async () => (await postEnd(req('POST'), ctx(r.requestId))).status);
      await see('Ld.owner.detail', async () => { const x = await loadRequestDetail(r.requestId); return x.kind === 'owner' ? { status: x.request.status, caseId: x.caseId } : x.kind; });
      asPractice();
      await see('Ld.checkSend', () => checkSend(d.contractId));
      await see('Ld.send', () => send(d.contractId));
      await see('Ld.send.paper', () => send(d.contractId, 'paper'));
      await see('Ld.put', async () => (await putContract(req('PUT', { fields: { rent: 31000 } }), ctx(d.contractId))).status);
      await see('Ld.todo.after', async () => { const t = await loadMyTodo(); return t.kind === 'ok' ? t.rows.filter((x) => x.caseId === d.caseId).map((x) => x.action) : t.kind; });
      await see('Ld.detail.after', async () => { const x = await loadRequestDetail(r.requestId); return x.kind === 'practice' ? { status: x.request.status, cases: x.cases, units: x.request.units.length, principal: x.principal.access } : x.kind; });
      await see('Ld.case', async () => { const res = await getCase(req('GET'), ctx(d.caseId)); return { status: res.status, state: (await json(res)).data?.case?.state }; });
    }
    // expired
    {
      const unit = await ownerUnit('m-expired');
      const r = await submitRequest('management', unit.unitId, practice);
      await acceptRequest(r.requestId, practice, manager);
      const d = await managementDraft(practice, r.requestId);
      await pk.kit.asOwner((db) => db.query(`UPDATE registry.mandate_requests SET accepted_at = accepted_at - interval '31 days' WHERE id = $1`, [r.requestId]));
      asPractice();
      await see('Ex.request', async () => { const x = (await json(await getRequest(req('GET'), ctx(r.requestId)))).data; return { status: x.status, units: x.units }; });
      await see('Ex.row', () => requestRow(r.requestId));
      await see('Ex.checkSend', () => checkSend(d.contractId));
      await see('Ex.send', () => send(d.contractId));
      await see('Ex.case', async () => { const res = await getCase(req('GET'), ctx(d.caseId)); return { status: res.status, state: (await json(res)).data?.case?.state }; });
      await see('Ex.end', () => postEnd(req('POST'), ctx(r.requestId)));
      const r2 = await submitRequest('management', unit.unitId, practice2);
      obs['Ex.second.submit'] = r2.submitStatus;
      asPractice();
      await see('Ex.abandon', () => abandonCase(req('POST', {}), ctx(d.caseId)));
    }
    // void + abandon after end (signing)
    {
      const unit = await ownerUnit('m-void');
      const r = await submitRequest('management', unit.unitId, practice);
      await acceptRequest(r.requestId, practice, manager);
      const d = await managementDraft(practice, r.requestId);
      asPractice();
      await see('Vo.send', async () => (await send(d.contractId)).status);
      asOwner();
      await see('Vo.end', async () => (await postEnd(req('POST'), ctx(r.requestId))).status);
      asPractice();
      await see('Vo.abandon.signing', () => abandonCase(req('POST', {}), ctx(d.caseId)));
      await see('Vo.void', () => voidContract(req('POST', { reason: '屋主已結束申請' }), ctx(d.contractId)));
      await see('Vo.case.afterVoid', async () => { const res = await getCase(req('GET'), ctx(d.caseId)); return { status: res.status, state: (await json(res)).data?.case?.state }; });
      await see('Vo.abandon', () => abandonCase(req('POST', {}), ctx(d.caseId)));
      await see('Vo.row', () => requestRow(r.requestId));
    }
    // abandon does not touch request
    {
      const unit = await ownerUnit('m-abandon');
      const r = await submitRequest('management', unit.unitId, practice);
      await acceptRequest(r.requestId, practice, manager);
      const d = await managementDraft(practice, r.requestId);
      asPractice();
      await see('Ab.abandon', () => abandonCase(req('POST', {}), ctx(d.caseId)));
      await see('Ab.row', () => requestRow(r.requestId));
      await see('Ab.request', async () => (await json(await getRequest(req('GET'), ctx(r.requestId)))).data.status);
      const r2 = await submitRequest('management', unit.unitId, practice2);
      obs['Ab.second.submit'] = { status: r2.submitStatus, body: r2.submitBody };
      asPractice();
      await see('Ab.newDraft', async () => (await postContract(jsonRequest('/api/contracts', 'POST', { case_kind: 'management', request_id: r.requestId }))).status);
    }
    // L zombie + management to practice2; M zombie terminate
    {
      const unit = await ownerUnit('l-conflict');
      const r = await submitRequest('master_lease', unit.unitId, practice);
      const pid = await acceptRequest(r.requestId, practice, manager);
      const d = await masterLeaseDraft(practice, r.requestId, pid);
      asPractice();
      await see('Cf.send', async () => (await send(d.contractId)).status);
      asOwner();
      await see('Cf.end', async () => (await postEnd(req('POST'), ctx(r.requestId))).status);
      asPractice();
      await see('Cf.sign', async () => {
        const a = (await mockAdvance(d.contractId, 'completed')).status;
        const data = (await json(await getCase(req('GET'), ctx(d.caseId)))).data;
        const doc = (data.documents as Array<{ type: string; id: string | null }>).find((x) => x.type === 'sublease_consent');
        const b = (await advanceDocument(req('POST', { event: 'signed' }), { params: Promise.resolve({ id: d.caseId, documentId: doc!.id! }) })).status;
        return { a, b, state: (await json(await getCase(req('GET'), ctx(d.caseId)))).data.case.state };
      });
      const r2 = await submitRequest('management', unit.unitId, practice2);
      obs['Cf.second.submit'] = r2.submitStatus;
      await see('Cf.second', async () => {
        await acceptRequest(r2.requestId, practice2, manager2);
        const d2 = await managementDraft(practice2, r2.requestId);
        asPractice(practice2);
        const check = await checkSend(d2.contractId);
        const sent = await send(d2.contractId);
        const adv = [];
        if (sent.status === 200) for (const event of ['signed', 'signed', 'completed']) adv.push((await mockAdvance(d2.contractId, event)).status);
        const state = (await json(await getCase(req('GET'), ctx(d2.caseId)))).data?.case?.state;
        return { check, sent: sent.status, body: JSON.stringify(await sent.clone().json().catch(() => null)).slice(0, 300), adv, state, row: await requestRow(r2.requestId) };
      });
      asPractice();
      await see('Cf.first.state', async () => (await json(await getCase(req('GET'), ctx(d.caseId)))).data.case.state);
      await see('Cf.terms', () => pk.kit.asOwner(async (db) => (await db.query(`SELECT case_kind, state FROM registry.case_terms WHERE rental_unit_id = $1 ORDER BY case_kind`, [unit.unitId])).rows));
    }
    {
      const unit = await ownerUnit('m-term');
      const r = await submitRequest('management', unit.unitId, practice);
      await acceptRequest(r.requestId, practice, manager);
      const d = await managementDraft(practice, r.requestId);
      asPractice();
      await send(d.contractId);
      await postEnd(req('POST'), ctx(r.requestId));
      for (const event of ['signed', 'signed', 'completed']) await mockAdvance(d.contractId, event);
      const r2 = await submitRequest('management', unit.unitId, practice2);
      await acceptRequest(r2.requestId, practice2, manager2);
      const d2 = await managementDraft(practice2, r2.requestId);
      asPractice(practice2);
      await see('Tm.check.before', () => checkSend(d2.contractId));
      asOwner();
      await see('Tm.terminate.owner', () => terminateCase(req('POST', { reason: '申請已結束' }), ctx(d.caseId)));
      asPractice(practice2);
      await see('Tm.check.after', () => checkSend(d2.contractId));
      await see('Tm.send.after', async () => (await send(d2.contractId)).status);
    }
    if (process.env.OBS_FILE) fs.writeFileSync(process.env.OBS_FILE + '.2', JSON.stringify(obs, null, 1));
  }, 600_000);
});
