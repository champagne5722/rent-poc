import { NextRequest } from 'next/server';
import fs from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadCaseDetail } from '@/lib/case-detail-load';
import { loadCaseDetailNext } from '@/lib/case-detail/server';
import type { CaseDetailView } from '@/lib/case-detail/view';
import { findOrCreateParty, insertCaseMember } from '@/lib/case-store';
import { activateCase, activateMandate, grantPropertyToPractice, markProxyOwner, seedPracticeOrg, type ActiveMandate, type GrantedProperty } from '@/lib/case-store/entry-test-kit';
import { DATA_DIR } from '@/lib/db';
import { roster, row } from '@/lib/ownership/outcome-cases';
import { verifyProperty } from '@/lib/ownership/test-kit';
import { withTx } from '@/lib/pg/database';
import { actAs, actAsContext, nextAnchorKey, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import type { OrgRole } from '@/lib/request-context';
import { deliverDraft } from '../contracts/review-delivery-test-kit';
import { POST as postContract } from '../contracts/route';
import { POST as copyContract } from '../contracts/[id]/copy/route';
import { DELETE as deleteContract, PUT as putContract } from '../contracts/[id]/route';
import { POST as sendContract } from '../contracts/[id]/send/route';
import { POST as voidContract } from '../contracts/[id]/void/route';
import { POST as createProperty } from '../properties/route';
import { POST as postAbandon } from './[id]/abandon/route';
import { POST as postMember } from './[id]/members/route';
import { POST as postTerminate } from './[id]/terminate/route';

// 放棄草稿案件（MIL-253，安全相關）。接縫是 route handler 的 response。
// 連線是 PGlite 的 app_rw，RLS、觸發器與 authorize() 都生效。
// 涵蓋：五種案件各放棄一次、有舊合約的草稿、簽署中被拒、委託無效時兩個例外通過而其餘寫入被拒、滲透（別人的回應與案件不存在逐位元相同）、案件詳情的旗標。
// 合約的狀態與案件下的合約數量，放棄之後都不變。

// 簽署模組把文件寫在 DATA_DIR。換成暫存目錄，測試不碰 repo 的 data/
vi.mock('@/lib/db', async (importOriginal) => {
  const os = await import('node:os');
  const fsMod = await import('node:fs');
  const pathMod = await import('node:path');
  return {
    ...(await importOriginal<typeof import('@/lib/db')>()),
    DATA_DIR: fsMod.mkdtempSync(pathMod.join(os.tmpdir(), 'case-abandon-')),
  };
});

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(async () => {
  await kit.close();
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

const WANG = newUlid();
const STRANGER = newUlid();

beforeEach(async () => {
  await kit.reset();
  await kit.asOwner(async (db) => {
    await db.query(
      `INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'wang@example.com', '王先生'), ($2, 'stranger@example.com', '路人')`,
      [WANG, STRANGER],
    );
  });
});

const ids = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (method: string, payload?: unknown) =>
  new NextRequest('http://localhost/api/x', { method, headers: { 'content-type': 'application/json' }, body: payload === undefined ? undefined : JSON.stringify(payload) });
const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const snap = async (res: Response) => ({ status: res.status, body: await res.text() });
const NOT_FOUND = { status: 404, body: JSON.stringify({ error: '案件不存在' }) };

const asPractice = (role: OrgRole = 'admin', orgId: string = kit.orgA, partyId: string = TEST_PARTY_ID) =>
  actAsContext({ kind: 'org', orgId, hasPracticeEntity: true, userId: TEST_USER_ID, partyId, role, requestId: 't' });
const asOwnerOrg = (partyId: string, role: OrgRole = 'admin') => actAsContext({ kind: 'org', orgId: kit.orgB, hasPracticeEntity: false, userId: newUlid(), partyId, role, requestId: 't' });
const asParty = (partyId: string) => actAsContext({ kind: 'party', userId: newUlid(), partyId, requestId: 't' });

const rowsOf = <T>(orgId: string, sql: string, params: unknown[] = [], partyId = TEST_PARTY_ID) =>
  withTx({ kind: 'org', orgId, partyId }, async (tx) => (await tx.query<T>(sql, params)).rows);
const stateOf = async (caseId: string) => (await rowsOf<{ state: string }>(kit.orgA, 'SELECT state FROM org.cases WHERE id = $1', [caseId]))[0].state;
const setState = (caseId: string, state: string) =>
  kit.asOwner(async (db) => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
    await db.query(`UPDATE org.cases SET state = $2 WHERE id = $1`, [caseId, state]);
    await db.query(`SELECT set_config('app.org_id', '', false)`);
  });
const setContractStatus = (contractId: string, status: string) =>
  kit.asOwner(async (db) => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
    await db.query(`UPDATE org.contracts SET status = $2 WHERE id = $1`, [contractId, status]);
    await db.query(`SELECT set_config('app.org_id', '', false)`);
  });
const contractsOf = (caseId: string) =>
  rowsOf<{ id: string; status: string }>(kit.orgA, 'SELECT id, status FROM org.contracts WHERE case_id = $1 ORDER BY created_at, id', [caseId]);
const caseEvents = (caseId: string) =>
  rowsOf<{ type: string; actor_party_id: string | null; from_state: string; to_state: string; payload: Record<string, unknown> }>(
    kit.orgA,
    'SELECT type, actor_party_id, from_state, to_state, payload FROM org.case_events WHERE case_id = $1 ORDER BY occurred_at, id',
    [caseId],
  );
const auditRows = (action: string) => rowsOf<{ payload: Record<string, unknown> }>(kit.orgA, 'SELECT payload FROM audit.events WHERE action = $1 ORDER BY seq', [action]);
const counts = async (caseId: string) => ({
  events: (await caseEvents(caseId)).length,
  audit: (await rowsOf(kit.orgA, 'SELECT seq FROM audit.events')).length,
  contracts: (await contractsOf(caseId)).length,
});

const abandon = (caseId: string) => postAbandon(req('POST'), ids(caseId));

// ---------------------------------------------------------------------------------------------------------------------
// 建案：五種案件各一個草稿

const SIGNATURE_FIELDS = [
  { id: 'f1', signer: 'party_a', page: 0, x: 0.6, y: 0.8, w: 0.2, h: 0.1 },
  { id: 'f2', signer: 'party_b', page: 0, x: 0.1, y: 0.8, w: 0.2, h: 0.1 },
];
const READY_FIELDS = {
  landlordName: '林房東',
  landlordEmail: 'landlord@example.com',
  tenantName: '王租客',
  tenantEmail: 'Tenant@Example.com',
  startDate: '2026-09-01',
  endDate: '2027-08-31',
  rent: 21000,
};

interface Draft {
  caseId: string;
  contractId: string;
}

/** 租賃自管：房東組織（kit.orgA）自己的物件，擬約欄位已填完。 */
async function selfManagedDraft(): Promise<Draft> {
  actAs(kit.orgA);
  const propertyRes = await createProperty(
    new NextRequest('http://localhost/api/properties', {
      method: 'POST',
      body: JSON.stringify({ name: '大安區溫馨兩房', address: '台北市大安區某路 1 號', default_rent: 20000, anchor: { key: nextAnchorKey() } }),
    }),
  );
  const propertyId = (await json(propertyRes)).data.id;
  await verifyProperty(kit, propertyId);
  const res = await postContract(new NextRequest('http://localhost/api/contracts', { method: 'POST', body: JSON.stringify({ property_id: propertyId, case_kind: 'lease' }) }));
  expect(res.status).toBe(201);
  const contractId = (await json(res)).data.id as string;
  expect((await putContract(req('PUT', { fields: READY_FIELDS, signature_fields: SIGNATURE_FIELDS, signing_method: 'online' }), ids(contractId))).status).toBe(200);
  // 線上送簽要有交付日並滿三個曆日（MIL-242）。在最後一次改動之後記錄
  await deliverDraft(contractId);
  // 自管路徑的回應沒有案件 ID，從合約讀
  const [caseRow] = await rowsOf<{ case_id: string | null }>(kit.orgA, 'SELECT case_id FROM org.contracts WHERE id = $1', [contractId]);
  expect(caseRow.case_id).not.toBeNull();
  return { caseId: caseRow.case_id as string, contractId };
}

const createBody = (body: Record<string, unknown>) => new NextRequest('http://localhost/api/contracts', { method: 'POST', body: JSON.stringify(body) });

/** 委託管理：業者備好、申請已接受，建好委託管理案件與草稿。 */
async function managementDraft(): Promise<Draft> {
  await seedPracticeOrg(kit, { orgId: kit.orgA });
  const granted = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'management', submittedByPartyId: WANG, roster: roster('sole', [row('王○明', '0001', null, true)]) });
  asPractice();
  const res = await postContract(createBody({ case_kind: 'management', request_id: granted.requestId }));
  expect(res.status).toBe(201);
  const data = (await json(res)).data as { id: string; case_id: string };
  return { caseId: data.case_id, contractId: data.id };
}

/** 包租：已接受的包租申請，業者建包租案件。 */
async function masterLeaseDraft(): Promise<Draft & { granted: GrantedProperty }> {
  await seedPracticeOrg(kit, { orgId: kit.orgA });
  const granted = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'master_lease', submittedByPartyId: WANG });
  asPractice();
  const res = await postContract(createBody({ property_id: granted.propertyId, case_kind: 'master_lease', request_id: granted.requestId }));
  expect(res.status).toBe(201);
  const data = (await json(res)).data as { id: string; case_id: string };
  return { caseId: data.case_id, contractId: data.id, granted };
}

/** 轉租：包租案件已生效，業者建轉租草稿。 */
async function subleaseDraft(): Promise<Draft> {
  const master = await masterLeaseDraft();
  await activateCase(kit, kit.orgA, master.caseId);
  const res = await postContract(createBody({ property_id: master.granted.propertyId, case_kind: 'sublease' }));
  expect(res.status).toBe(201);
  const data = (await json(res)).data as { id: string; case_id: string };
  return { caseId: data.case_id, contractId: data.id };
}

interface Managed extends Draft {
  mandate: ActiveMandate;
  tenantPartyId: string;
}

/** 代管租賃：委託生效（屋主是 WANG），業者在受託的單位上建代管租賃案件的草稿，有一位承租人。 */
async function managedDraft(options: { proxyOwner?: boolean } = {}): Promise<Managed> {
  await seedPracticeOrg(kit, { orgId: kit.orgA });
  const granted = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'management', submittedByPartyId: WANG });
  const mandate = await activateMandate(kit, { practiceOrgId: kit.orgA, granted, mandatorPartyId: WANG, scopes: ['repair', 'handover', 'rent_collection', 'deposit_management'] });
  if (options.proxyOwner) await markProxyOwner(kit, granted.requestId);
  asPractice();
  const res = await postContract(createBody({ case_kind: 'lease', property_id: granted.propertyId }));
  expect(res.status).toBe(201);
  const data = (await json(res)).data as { id: string; case_id: string };
  const tenantPartyId = await withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, async (tx) => {
    const partyId = await findOrCreateParty(tx, 'tenant@example.com', '承租人');
    await insertCaseMember(tx, data.case_id, { partyId, relation: 'lessee' }, new Date('2026-01-01T00:00:00Z'));
    return partyId;
  });
  return { caseId: data.case_id, contractId: data.id, mandate, tenantPartyId };
}

/** 業者的管理員終止委託。之後代管租賃案件的委託無效。 */
async function endMandate(mandateCaseId: string): Promise<void> {
  asPractice('admin');
  const res = await postTerminate(req('POST', { reason: '雙方合意終止' }), ids(mandateCaseId));
  expect(res.status).toBe(200);
}

// ---------------------------------------------------------------------------------------------------------------------

describe('主辦組織的 admin 與 staff 放棄草稿案件', () => {
  const kinds: Array<[string, () => Promise<Draft>, () => void]> = [
    ['租賃自管', selfManagedDraft, () => actAs(kit.orgA)],
    ['租賃代管', managedDraft, () => asPractice('admin')],
    ['包租', masterLeaseDraft, () => asPractice('admin')],
    ['轉租', subleaseDraft, () => asPractice('admin')],
    ['委託管理', managementDraft, () => asPractice('admin')],
  ];

  it.each(kinds)('%s：200，案件轉已中止，事件與稽核在同一個交易，合約不刪除也不改狀態', async (_name, build, act) => {
    const { caseId } = await build();
    act();
    const before = await counts(caseId);
    const contractsBefore = await contractsOf(caseId);

    const res = await abandon(caseId);
    expect({ status: res.status, body: await json(res) }).toEqual({ status: 200, body: { data: { state: 'aborted' } } });
    expect(await stateOf(caseId)).toBe('aborted');

    const aborted = (await caseEvents(caseId)).filter((e) => e.type === 'aborted');
    expect(aborted).toHaveLength(1);
    expect(aborted[0]).toMatchObject({ from_state: 'draft', to_state: 'aborted', actor_party_id: TEST_PARTY_ID });
    expect((await auditRows('case.abandon')).map((a) => a.payload)).toEqual([{ from_state: 'draft', contract_ended_by_agreement: false }]);
    const after = await counts(caseId);
    expect(after).toEqual({ events: before.events + 1, audit: before.audit + 1, contracts: before.contracts });
    expect(await contractsOf(caseId)).toEqual(contractsBefore);
  });

  it('staff 也能放棄', async () => {
    const { caseId } = await managedDraft();
    asPractice('staff');
    expect((await abandon(caseId)).status).toBe(200);
    expect(await stateOf(caseId)).toBe('aborted');
  });

  it('放棄後案件唯讀：重複放棄回 409，草稿合約不能再編輯、送簽、刪除', async () => {
    const { caseId, contractId } = await selfManagedDraft();
    expect((await abandon(caseId)).status).toBe(200);
    const again = await abandon(caseId);
    expect({ status: again.status, code: (await json(again)).code }).toEqual({ status: 409, code: 'wrong_state' });
    expect((await caseEvents(caseId)).filter((e) => e.type === 'aborted')).toHaveLength(1);
    expect(await auditRows('case.abandon')).toHaveLength(1);

    expect(await snap(await putContract(req('PUT', { fields: READY_FIELDS }), ids(contractId)))).toMatchObject({ status: 404 });
    expect((await sendContract(req('POST'), ids(contractId))).status).toBe(404);
    expect((await deleteContract(req('DELETE'), ids(contractId))).status).toBe(404);
    expect(await contractsOf(caseId)).toEqual([{ id: contractId, status: 'draft' }]);
  });

  it('草稿不需要原因：帶了也不寫進事件與稽核', async () => {
    const { caseId } = await managedDraft();
    asPractice('admin');
    const res = await postAbandon(req('POST', { reason: '想寫的原因' }), ids(caseId));
    expect(res.status).toBe(200);
    expect(JSON.stringify(await caseEvents(caseId))).not.toContain('想寫的原因');
    expect(JSON.stringify(await auditRows('case.abandon'))).not.toContain('想寫的原因');
  });
});

describe('有舊合約的草稿與簽署中的案件', () => {
  it('撤回後複製為新草稿：案件有已撤回的舊合約與一份新草稿，仍能放棄，兩份合約都保留', async () => {
    const { caseId, contractId } = await selfManagedDraft();
    expect((await sendContract(req('POST'), ids(contractId))).status).toBe(200);
    expect(await stateOf(caseId)).toBe('signing');
    expect((await voidContract(req('POST', { reason: '測試撤回' }), ids(contractId))).status).toBe(200);
    expect(await stateOf(caseId)).toBe('draft');
    const copied = await copyContract(req('POST'), ids(contractId));
    expect(copied.status).toBe(201);
    const newId = (await json(copied)).data.id as string;
    const before = await contractsOf(caseId);
    expect(before.map((c) => c.status).sort()).toEqual(['draft', 'voided']);

    // 既有的刪除草稿路徑在這種案件放棄不了（案件下還有舊合約）：刪掉新草稿後案件仍是草稿
    expect((await deleteContract(req('DELETE'), ids(newId))).status).toBe(200);
    expect(await stateOf(caseId)).toBe('draft');

    expect((await abandon(caseId)).status).toBe(200);
    expect(await stateOf(caseId)).toBe('aborted');
    expect((await contractsOf(caseId)).map((c) => c.status)).toEqual(['voided']);
  });

  it('簽署被拒後留下的舊合約：案件仍能放棄', async () => {
    const { caseId, contractId } = await selfManagedDraft();
    expect((await sendContract(req('POST'), ids(contractId))).status).toBe(200);
    await setContractStatus(contractId, 'declined');
    await setState(caseId, 'draft');
    expect((await abandon(caseId)).status).toBe(200);
    expect(await contractsOf(caseId)).toEqual([{ id: contractId, status: 'declined' }]);
  });

  it('簽署中：已通過授權的主辦組織成員得 409 document_in_signing 與撤回送簽的說明，什麼都沒有寫；撤回後可放棄', async () => {
    const { caseId, contractId } = await selfManagedDraft();
    expect((await sendContract(req('POST'), ids(contractId))).status).toBe(200);
    const before = await counts(caseId);

    const res = await abandon(caseId);
    expect({ status: res.status, body: await json(res) }).toEqual({
      status: 409,
      body: { error: '還有文件在簽署中，請先撤回送簽，再放棄案件', code: 'document_in_signing' },
    });
    expect(await stateOf(caseId)).toBe('signing');
    expect(await counts(caseId)).toEqual(before);
    expect(await auditRows('case.abandon')).toEqual([]);

    expect((await voidContract(req('POST', { reason: '測試撤回' }), ids(contractId))).status).toBe(200);
    expect((await abandon(caseId)).status).toBe(200);
    expect(await stateOf(caseId)).toBe('aborted');
  });

  it.each(['active', 'move_out', 'settling', 'closed', 'aborted'])('案件在 %s：已通過授權的管理員得 409 wrong_state，什麼都沒有寫', async (state) => {
    const { caseId } = await managedDraft();
    await setState(caseId, state);
    const before = await counts(caseId);
    asPractice('admin');
    const res = await abandon(caseId);
    expect({ status: res.status, code: (await json(res)).code }).toEqual({ status: 409, code: 'wrong_state' });
    expect(await stateOf(caseId)).toBe(state);
    expect(await counts(caseId)).toEqual(before);
  });
});

describe('契約已簽完，另一份必要文件沒有完成（#855）', () => {
  it('要確認雙方已同意終止並寫原因；放棄後已完成的契約不改狀態，原因只在案件事件', async () => {
    const { caseId, contractId } = await masterLeaseDraft();
    asPractice('admin');
    await setContractStatus(contractId, 'completed');
    await setState(caseId, 'signing');
    const blocked = await abandon(caseId);
    expect({ status: blocked.status, code: (await json(blocked)).code }).toEqual({ status: 409, code: 'completed_contract_needs_agreement' });
    const noReason = await postAbandon(req('POST', { contract_ended_by_agreement: true }), ids(caseId));
    expect((await json(noReason)).code).toBe('completed_contract_needs_agreement');

    const res = await postAbandon(req('POST', { contract_ended_by_agreement: true, reason: '屋主不同意轉租' }), ids(caseId));
    expect(res.status).toBe(200);
    expect(await stateOf(caseId)).toBe('aborted');
    expect(await contractsOf(caseId)).toEqual([{ id: contractId, status: 'completed' }]);
    expect(JSON.stringify(await caseEvents(caseId))).toContain('屋主不同意轉租');
    expect((await auditRows('case.abandon')).map((a) => a.payload)).toEqual([{ from_state: 'signing', contract_ended_by_agreement: true }]);
  });
});

// 屋主能接手的案件，委託結束後由屋主經手（#1594，mandate-ended-handover.route.test.ts）
describe('委託無效而且沒有屋主能接手（代辦帳號）的代管租賃案件：業者仍能撤回與放棄', () => {
  it('草稿：委託終止後，主辦組織的其餘寫入被拒（回案件不存在），放棄仍然通過', async () => {
    const { caseId, contractId, mandate } = await managedDraft({ proxyOwner: true });
    await endMandate(mandate.caseId);
    asPractice('admin');

    // 凍結：擬約、成員管理被拒，回應與案件不存在相同
    expect(await snap(await putContract(req('PUT', { fields: { tenantName: '乙' } }), ids(contractId)))).toMatchObject({ status: 404 });
    expect((await sendContract(req('POST'), ids(contractId))).status).toBe(404);
    expect(await snap(await postMember(req('POST', { name: '共同承租人', email: 'co@example.com' }), ids(caseId)))).toEqual(NOT_FOUND);

    const res = await abandon(caseId);
    expect({ status: res.status, body: await json(res) }).toEqual({ status: 200, body: { data: { state: 'aborted' } } });
    expect(await stateOf(caseId)).toBe('aborted');
    expect((await auditRows('case.abandon')).map((a) => a.payload)).toEqual([{ from_state: 'draft', contract_ended_by_agreement: false }]);
  });

  it('簽署中：委託終止後，撤回送簽通過，複製為新草稿與重寄仍被拒，案件回草稿後可放棄', async () => {
    const { caseId, contractId, mandate } = await managedDraft({ proxyOwner: true });
    await setState(caseId, 'signing');
    await setContractStatus(contractId, 'awaiting_tenant');
    await endMandate(mandate.caseId);
    asPractice('admin');

    // 簽署中不能直接放棄
    const early = await abandon(caseId);
    expect({ status: early.status, code: (await json(early)).code }).toEqual({ status: 409, code: 'document_in_signing' });
    expect(await stateOf(caseId)).toBe('signing');

    // 撤回送簽是例外：合約已撤回，案件回草稿
    const voided = await voidContract(req('POST', { reason: '測試撤回' }), ids(contractId));
    expect(voided.status).toBe(200);
    expect(await contractsOf(caseId)).toEqual([{ id: contractId, status: 'voided' }]);
    expect(await stateOf(caseId)).toBe('draft');

    // 其餘寫入仍被拒：複製為新草稿
    expect((await copyContract(req('POST'), ids(contractId))).status).toBe(404);
    expect(await contractsOf(caseId)).toHaveLength(1);

    expect((await abandon(caseId)).status).toBe(200);
    expect(await stateOf(caseId)).toBe('aborted');
    expect(await contractsOf(caseId)).toEqual([{ id: contractId, status: 'voided' }]);
  });

  it('委託到期（expired）與終止相同：草稿能放棄', async () => {
    const { caseId, mandate } = await managedDraft({ proxyOwner: true });
    await kit.asOwner(async (db) => {
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
      await db.query(`UPDATE org.cases SET state = 'expired' WHERE id = $1`, [mandate.caseId]);
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    });
    asPractice('staff');
    expect((await abandon(caseId)).status).toBe(200);
  });

  it('委託無效時，viewer 仍然放棄不了，回應與案件不存在相同', async () => {
    const { caseId, mandate } = await managedDraft({ proxyOwner: true });
    await endMandate(mandate.caseId);
    asPractice('viewer');
    expect(await snap(await abandon(caseId))).toEqual(NOT_FOUND);
    expect(await stateOf(caseId)).toBe('draft');
  });
});

describe('滲透：沒有權限的人，回應與案件不存在逐位元相同', () => {
  const NONEXISTENT = newUlid();

  it('別的組織（admin）、屋主、承租人、viewer、經紀業者、只有個人身分的人：一律 404 案件不存在，什麼都沒有寫', async () => {
    const { caseId, tenantPartyId } = await managedDraft();
    const before = await counts(caseId);

    const callers: Array<[string, () => void]> = [
      ['別的業者組織的 admin', () => asPractice('admin', kit.orgB, STRANGER)],
      ['別的業者組織的 staff', () => asPractice('staff', kit.orgB, STRANGER)],
      ['屋主（案件成員 lessor，屋主組織的 admin）', () => asOwnerOrg(WANG, 'admin')],
      ['屋主（個人身分）', () => asParty(WANG)],
      ['承租人（個人身分）', () => asParty(tenantPartyId)],
      ['承租人（有組織身分）', () => asOwnerOrg(tenantPartyId, 'admin')],
      ['沒有關係的個人身分', () => asParty(STRANGER)],
      ['主辦組織的 viewer', () => asPractice('viewer')],
      ['營運者', () => actAsContext({ kind: 'operator', userId: newUlid(), partyId: newUlid(), requestId: 't' })],
    ];
    for (const [name, act] of callers) {
      act();
      expect(await snap(await abandon(caseId)), name).toEqual(NOT_FOUND);
      // 與同一個人打不存在的案件相同
      act();
      expect(await snap(await abandon(NONEXISTENT)), `${name}（不存在的案件）`).toEqual(NOT_FOUND);
    }
    expect(await stateOf(caseId)).toBe('draft');
    expect(await counts(caseId)).toEqual(before);
  });

  it('格式錯誤的 ID：同一個 404', async () => {
    asPractice('admin');
    expect(await snap(await postAbandon(req('POST'), ids('not-a-ulid')))).toEqual(NOT_FOUND);
  });

  it('租賃自管案件：別的組織與沒有關係的人同樣 404', async () => {
    const { caseId } = await selfManagedDraft();
    asPractice('admin', kit.orgB, STRANGER);
    expect(await snap(await abandon(caseId))).toEqual(NOT_FOUND);
    asParty(STRANGER);
    expect(await snap(await abandon(caseId))).toEqual(NOT_FOUND);
    expect(await stateOf(caseId)).toBe('draft');
  });

  it('案件不在草稿時，沒有權限的人仍然看到 404，不是 409（不洩漏案件存在與狀態）', async () => {
    const { caseId } = await managedDraft();
    await setState(caseId, 'active');
    asPractice('admin', kit.orgB, STRANGER);
    expect(await snap(await abandon(caseId))).toEqual(NOT_FOUND);
    asOwnerOrg(WANG, 'admin');
    expect(await snap(await abandon(caseId))).toEqual(NOT_FOUND);
  });
});

describe('案件詳情的旗標（畫面用，真正的檢查在 route）', () => {
  it('草稿：主辦組織的 admin 與 staff 是 canAbandon，viewer 與屋主不是', async () => {
    const { caseId } = await managedDraft();
    for (const role of ['admin', 'staff'] as const) {
      asPractice(role);
      const d = await loadCaseDetail(caseId);
      expect(d.kind === 'ok' && { c: d.canAbandon, w: d.abandonBlocker }, role).toEqual({ c: true, w: null });
    }
    asPractice('viewer');
    const viewer = await loadCaseDetail(caseId);
    expect(viewer.kind === 'ok' && { c: viewer.canAbandon, w: viewer.abandonBlocker }).toEqual({ c: false, w: null });
    asOwnerOrg(WANG, 'admin');
    const owner = await loadCaseDetail(caseId);
    expect(owner.kind === 'ok' && { c: owner.canAbandon, w: owner.abandonBlocker }).toEqual({ c: false, w: null });
  });

  it('簽署中：admin 要先撤回（abandonBlocker），viewer 與屋主沒有說明；生效中與已中止都沒有', async () => {
    const { caseId, contractId } = await managedDraft();
    await setContractStatus(contractId, 'awaiting_tenant');
    await setState(caseId, 'signing');
    asPractice('admin');
    const admin = await loadCaseDetail(caseId);
    expect(admin.kind === 'ok' && { c: admin.canAbandon, w: admin.abandonBlocker }).toEqual({ c: true, w: 'document_in_signing' });
    asPractice('viewer');
    const viewer = await loadCaseDetail(caseId);
    expect(viewer.kind === 'ok' && { c: viewer.canAbandon, w: viewer.abandonBlocker }).toEqual({ c: false, w: null });
    asOwnerOrg(WANG, 'admin');
    const owner = await loadCaseDetail(caseId);
    expect(owner.kind === 'ok' && { c: owner.canAbandon, w: owner.abandonBlocker }).toEqual({ c: false, w: null });

    // 合約還在簽署中時，資料庫不讓案件變成已放棄（0527），所以合約先走到對應的狀態
    for (const [state, contract] of [['active', 'completed'], ['aborted', 'voided']] as const) {
      await setContractStatus(contractId, contract);
      await setState(caseId, state);
      asPractice('admin');
      const d = await loadCaseDetail(caseId);
      expect(d.kind === 'ok' && { c: d.canAbandon, w: d.abandonBlocker }, state).toEqual({ c: false, w: null });
    }
  });
});

describe('新版案件詳情的放棄案件入口（#1049，載入與 route 用同一個授權）', () => {
  const detailOf = async (caseId: string): Promise<CaseDetailView> => {
    const loaded = await loadCaseDetailNext(caseId);
    if (loaded.kind !== 'ok') throw new Error(`案件詳情讀不到：${loaded.kind}`);
    return loaded.detail;
  };

  it('草稿：主辦組織的 admin 與 staff 看到入口；viewer 與屋主沒有', async () => {
    const { caseId } = await managedDraft();
    for (const role of ['admin', 'staff'] as const) {
      asPractice(role);
      expect((await detailOf(caseId)).abandon, role).toEqual({ mode: 'abandon', draft: true });
    }
    asPractice('viewer');
    expect((await detailOf(caseId)).abandon).toBeUndefined();
    asOwnerOrg(WANG, 'admin');
    expect((await detailOf(caseId)).abandon).toBeUndefined();
  });

  it('簽署中還有文件在簽：入口要求先撤回送簽，按下去 route 也是 409 document_in_signing；撤回後能直接放棄', async () => {
    const { caseId, contractId } = await managedDraft();
    await setContractStatus(contractId, 'awaiting_tenant');
    await setState(caseId, 'signing');
    asPractice('admin');
    expect((await detailOf(caseId)).abandon).toEqual({ mode: 'withdraw_first' });
    expect((await json(await abandon(caseId))).code).toBe('document_in_signing');
    await setContractStatus(contractId, 'voided');
    expect((await detailOf(caseId)).abandon).toEqual({ mode: 'abandon', draft: false });
    expect((await abandon(caseId)).status).toBe(200);
  });

  it('合約已簽完、另一份文件沒有完成：入口要求確認並填原因，route 同一條件放行', async () => {
    const { caseId, contractId } = await masterLeaseDraft();
    asPractice('admin');
    await setContractStatus(contractId, 'completed');
    await setState(caseId, 'signing');
    expect((await detailOf(caseId)).abandon).toEqual({ mode: 'abandon_completed' });
    expect((await postAbandon(req('POST', { contract_ended_by_agreement: true, reason: '屋主不同意轉租' }), ids(caseId))).status).toBe(200);
  });

  it('放棄後案件唯讀：入口與所有寫入操作都消失（主要動作、送簽、加入共同承租人、指派經紀人）；合約仍在', async () => {
    const { caseId, contractId } = await managedDraft();
    asPractice('admin');
    const before = await detailOf(caseId);
    expect(before.canAddCoLessee).toBe(true);
    expect((await abandon(caseId)).status).toBe(200);
    const after = await detailOf(caseId);
    expect(after.state).toBe('aborted');
    expect(after.stateLabel).toBe('已放棄');
    expect(after.nextStep.headline).toBe('案件已放棄');
    expect(after.abandon).toBeUndefined();
    expect(after.mainAction).toBeUndefined();
    expect(after.canAddCoLessee).toBe(false);
    expect(Object.values(after.documentActions ?? {}).every((a) => a.send === null)).toBe(true);
    expect(after.brokering?.canEdit ?? false).toBe(false);
    expect(await contractsOf(caseId)).toEqual([{ id: contractId, status: 'draft' }]);
  });
});
