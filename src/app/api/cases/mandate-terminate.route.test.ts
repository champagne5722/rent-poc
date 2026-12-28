import { NextRequest } from 'next/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { activateMandate, grantPropertyToPractice, seedPracticeOrg, type ActiveMandate, type GrantedProperty } from '@/lib/case-store/entry-test-kit';
import { listUnitCaseHistory } from '@/lib/case-history';
import { dispatch, findOrCreateParty, insertCaseMember, listCaseMembers, writeAsHostOrMember } from '@/lib/case-store';
import { setMailer } from '@/lib/mailer';
import { createMockMailer } from '@/lib/mailer/mock-mailer';
import { TERMINATE_MESSAGES, TERMINATE_REASON_MAX_LENGTH } from '@/lib/mandate-terminate-rules';
import { withTx } from '@/lib/pg/database';
import { actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import type { OrgRole } from '@/lib/request-context';
import { POST as postTenantReport } from '../tenant/cases/[id]/repairs/route';
import { POST as createContract } from '../contracts/route';
import { GET as getCase } from './[id]/route';
import { POST as postInspection } from './[id]/inspections/route';
import { POST as postMember } from './[id]/members/route';
import { PATCH as patchMember } from './[id]/members/[memberId]/route';
import { POST as postMoveOut } from './[id]/move-out/route';
import { POST as postRepair } from './[id]/repairs/route';
import { POST as postRepairForward } from './[id]/repair-forwards/route';
import { POST as postSettlement } from './[id]/settlement/route';
import { POST as postTerminate } from './[id]/terminate/route';

// 終止委託管理（MIL-245 資料段，安全相關）。接縫是 route handler 的 response。
// 連線是 PGlite 的 app_rw，RLS、觸發器與 authorize() 都生效。委託是真正生效的（申請已完成、案件生效中、清單有這個單位）。
// 兩條路徑：受託的業者（主辦組織）的管理員，與委託人（屋主，另一個組織，走 withCaseMemberTx）。
// 拒絕的回應必須與案件不存在逐位元相同（P0-02 AC1）。

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());
beforeEach(async () => {
  await kit.reset();
  setMailer(createMockMailer());
});
afterEach(() => setMailer(undefined));

const WANG = newUlid();
const LIN = newUlid();
const STRANGER = newUlid();

const ids = (id: string) => ({ params: Promise.resolve({ id }) });
const memberIds = (id: string, memberId: string) => ({ params: Promise.resolve({ id, memberId }) });
const jsonReq = (method: string, payload?: unknown) =>
  new NextRequest('http://localhost/api/x', { method, headers: { 'content-type': 'application/json' }, body: payload === undefined ? undefined : JSON.stringify(payload) });
const getReq = () => new NextRequest('http://localhost/api/x', { method: 'GET' });
const snap = async (res: Response) => ({ status: res.status, body: await res.text() });
const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const NOT_FOUND = { status: 404, body: JSON.stringify({ error: '案件不存在' }) };

const asPractice = (role: OrgRole = 'admin') =>
  actAsContext({ kind: 'org', orgId: kit.orgA, hasPracticeEntity: true, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role, requestId: 't' });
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

async function seedParties() {
  await kit.asOwner(async (db) => {
    await db.query(
      `INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'wang@example.com', '王先生'), ($2, 'lin@example.com', '林小姐'), ($3, 'stranger@example.com', '路人')`,
      [WANG, LIN, STRANGER],
    );
  });
}

interface Managed {
  granted: GrantedProperty;
  mandate: ActiveMandate;
  leaseCaseId: string;
  tenantPartyId: string;
}

/**
 * 業者備好、一份委託生效（屋主是 WANG）、業者在受託的單位上建代管的租賃案件（走 POST /api/contracts），
 * 案件推到 active、合約推到 completed（有設備附件）。租賃案件有一位承租人。
 */
async function seedManaged(options: { validUntil?: string } = {}): Promise<Managed> {
  await seedParties();
  await seedPracticeOrg(kit, { orgId: kit.orgA });
  const granted = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'management', submittedByPartyId: WANG });
  const mandate = await activateMandate(kit, { practiceOrgId: kit.orgA, granted, mandatorPartyId: WANG, scopes: ['repair', 'handover', 'rent_collection', 'deposit_management'], validUntil: options.validUntil });
  asPractice();
  const res = await createContract(jsonReq('POST', { case_kind: 'lease', property_id: granted.propertyId }));
  const body = await json(res);
  expect({ status: res.status, body }).toMatchObject({ status: 201 });
  const { id: contractId, case_id: leaseCaseId } = body.data as { id: string; case_id: string };
  await kit.asOwner(async (db) => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
    await db.query(`UPDATE org.cases SET state = 'active' WHERE id = $1`, [leaseCaseId]);
    await db.query(
      `UPDATE org.contracts SET status = 'completed', fields = fields || '{"equipmentAnnex":[{"movableId":"01MVB0000000000000BHVEJFKE","provider":"host","name":"冷氣","quantity":1,"repair":"landlord","note":""}]}'::jsonb WHERE id = $1`,
      [contractId],
    );
    await db.query(`SELECT set_config('app.org_id', '', false)`);
  });
  const tenantPartyId = await withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, async (tx) => {
    const partyId = await findOrCreateParty(tx, 'tenant@example.com', '承租人');
    await insertCaseMember(tx, leaseCaseId, { partyId, relation: 'lessee' }, new Date());
    return partyId;
  });
  return { granted, mandate, leaseCaseId, tenantPartyId };
}

const terminate = (caseId: string, body: unknown = { reason: '雙方合意終止' }) => postTerminate(jsonReq('POST', body), ids(caseId));
const ownerNotices = (partyId = WANG) =>
  rowsOf<{ kind: string; recipient_party_id: string | null; link_path: string }>(
    kit.orgB,
    `SELECT kind, recipient_party_id, link_path FROM org.notifications WHERE kind = 'mandate.ended'`,
    [],
    partyId,
  );
const auditPayloads = (action: string) => rowsOf<{ payload: Record<string, unknown> }>(kit.orgA, `SELECT payload FROM audit.events WHERE action = $1 ORDER BY seq`, [action]);
const terminatedEvents = (caseId: string) =>
  rowsOf<{ payload: { reason: string }; actor_party_id: string | null; from_state: string; to_state: string }>(
    kit.orgA,
    `SELECT payload, actor_party_id, from_state, to_state FROM org.case_events WHERE case_id = $1 AND type = 'terminated'`,
    [caseId],
  );

describe('終止：受託業者的管理員', () => {
  it('管理員終止：200，案件轉 terminated，事件記原因與行為者，稽核不放原因，屋主收到一則通知', async () => {
    const { mandate } = await seedManaged();
    asPractice('admin');
    const res = await terminate(mandate.caseId, { reason: '  雙方合意終止  ' });
    expect({ status: res.status, body: await json(res) }).toEqual({ status: 200, body: { data: { state: 'terminated' } } });
    expect(await stateOf(mandate.caseId)).toBe('terminated');
    expect(await terminatedEvents(mandate.caseId)).toEqual([
      { payload: { reason: '雙方合意終止' }, actor_party_id: TEST_PARTY_ID, from_state: 'active', to_state: 'terminated' },
    ]);
    expect((await auditPayloads('case.mandate_terminate')).map((a) => a.payload)).toEqual([{ by: 'host_org' }]);
    expect(JSON.stringify(await auditPayloads('case.mandate_terminate'))).not.toContain('雙方合意');
    expect(await ownerNotices()).toEqual([{ kind: 'mandate.ended', recipient_party_id: WANG, link_path: `/owner/cases/${mandate.caseId}` }]);
  });

  it('結束原因寫進租賃單位的履歷（#1039）：提前終止與終止原因，屋主與業者都看得到', async () => {
    const { mandate, granted } = await seedManaged();
    asPractice('admin');
    expect((await terminate(mandate.caseId, { reason: '業者歇業' })).status).toBe(200);
    const history = (orgId: string, partyId: string) => withTx({ kind: 'org', orgId, partyId }, (tx) => listUnitCaseHistory(tx, granted.unitId));
    const expected = expect.objectContaining({ caseKind: 'management', endReason: 'early_termination', endReasonText: '業者歇業' });
    expect(await history(kit.orgA, TEST_PARTY_ID)).toEqual([expected]);
    expect(await history(kit.orgB, WANG)).toEqual([expected]);
  });

  it('終止之後：受託人成員關閉、屋主不受影響、代操作被拒', async () => {
    const { mandate, leaseCaseId } = await seedManaged();
    asPractice();
    expect((await postInspection(jsonReq('POST', { kind: 'move_in' }), ids(leaseCaseId))).status).toBe(201);
    expect((await terminate(mandate.caseId)).status).toBe(200);
    const members = await withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, (tx) => listCaseMembers(tx, leaseCaseId));
    const closed = (relation: string) => members.filter((m) => m.relation === relation).map((m) => m.validUntil !== null);
    expect(closed('mandatary')).toEqual([true]);
    expect(closed('lessor')).toEqual([false]);
    expect(await snap(await postInspection(jsonReq('POST', { kind: 'move_out' }), ids(leaseCaseId)))).toEqual(NOT_FOUND);
    expect((await auditPayloads('case.mandate_end')).map((a) => a.payload)).toEqual([{ closedMembers: 1, notified: 'notified' }]);
  });

  it('重複終止：第二次 409 wrong_state，不再通知、不再寫事件', async () => {
    const { mandate } = await seedManaged();
    asPractice();
    expect((await terminate(mandate.caseId)).status).toBe(200);
    const again = await terminate(mandate.caseId);
    expect({ status: again.status, body: await json(again) }).toMatchObject({ status: 409, body: { code: 'wrong_state' } });
    expect(await terminatedEvents(mandate.caseId)).toHaveLength(1);
    expect(await ownerNotices()).toHaveLength(1);
    expect(await rowsOf(kit.orgA, `SELECT id FROM org.case_events WHERE case_id = $1 AND type = 'input_rejected'`, [mandate.caseId])).toEqual([]);
  });

  it.each(['draft', 'signing', 'expired', 'aborted'])('案件在 %s：已通過授權的管理員得 409 wrong_state，狀態不變', async (state) => {
    const { mandate } = await seedManaged();
    await setState(mandate.caseId, state);
    asPractice();
    const res = await terminate(mandate.caseId);
    expect({ status: res.status, code: (await json(res)).code }).toEqual({ status: 409, code: 'wrong_state' });
    expect(await stateOf(mandate.caseId)).toBe(state);
    expect(await ownerNotices()).toEqual([]);
  });

  it('不是委託管理案件：租賃案件回 404，與案件不存在逐位元相同', async () => {
    const { leaseCaseId } = await seedManaged();
    asPractice();
    const missing = await snap(await terminate(newUlid()));
    expect(missing).toEqual(NOT_FOUND);
    expect(await snap(await terminate(leaseCaseId))).toEqual(missing);
    expect(await stateOf(leaseCaseId)).toBe('active');
  });
});

describe('終止：委託人（屋主）', () => {
  it('屋主組織的成員終止：200，案件轉 terminated，行為者是委託人，稽核標示 mandator，業者的成員關閉', async () => {
    const { mandate, leaseCaseId } = await seedManaged();
    asOwnerOrg(WANG);
    const res = await terminate(mandate.caseId, { reason: '業者不配合' });
    expect({ status: res.status, body: await json(res) }).toEqual({ status: 200, body: { data: { state: 'terminated' } } });
    expect(await stateOf(mandate.caseId)).toBe('terminated');
    expect(await terminatedEvents(mandate.caseId)).toEqual([
      { payload: { reason: '業者不配合' }, actor_party_id: WANG, from_state: 'active', to_state: 'terminated' },
    ]);
    expect((await auditPayloads('case.mandate_terminate')).map((a) => a.payload)).toEqual([{ by: 'mandator' }]);
    const members = await withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, (tx) => listCaseMembers(tx, leaseCaseId));
    expect(members.filter((m) => m.relation === 'mandatary').map((m) => m.validUntil !== null)).toEqual([true]);
    expect(await ownerNotices()).toHaveLength(1);
    // 代操作被拒
    asPractice();
    expect(await snap(await postInspection(jsonReq('POST', { kind: 'move_in' }), ids(leaseCaseId)))).toEqual(NOT_FOUND);
  });

  it('沒有組織脈絡的委託人（party 脈絡）也能終止', async () => {
    const { mandate } = await seedManaged();
    asParty(WANG);
    expect((await terminate(mandate.caseId)).status).toBe(200);
    expect(await stateOf(mandate.caseId)).toBe('terminated');
  });

  it('委託人在不在生效中的案件：已通過授權得 409 wrong_state，不是 404', async () => {
    const { mandate } = await seedManaged();
    asOwnerOrg(WANG);
    expect((await terminate(mandate.caseId)).status).toBe(200);
    const again = await terminate(mandate.caseId);
    expect({ status: again.status, code: (await json(again)).code }).toEqual({ status: 409, code: 'wrong_state' });
  });

  it('委託人在簽署中的案件：已通過授權得 409 wrong_state', async () => {
    const { mandate } = await seedManaged();
    await setState(mandate.caseId, 'signing');
    asOwnerOrg(WANG);
    const signing = await terminate(mandate.caseId);
    expect({ status: signing.status, code: (await json(signing)).code }).toEqual({ status: 409, code: 'wrong_state' });
  });

  it('委託人從租賃案件（lessor 關係）不能終止：不是委託管理案件，回 404', async () => {
    const { mandate, leaseCaseId } = await seedManaged();
    asOwnerOrg(WANG);
    const missing = await snap(await terminate(newUlid()));
    expect(missing).toEqual(NOT_FOUND);
    expect(await snap(await terminate(leaseCaseId))).toEqual(missing);
    expect(await stateOf(mandate.caseId)).toBe('active');
  });

  it('委託人的組織角色是 viewer：被擋下，回應與案件不存在相同', async () => {
    const { mandate } = await seedManaged();
    asOwnerOrg(WANG, 'viewer');
    expect(await snap(await terminate(mandate.caseId))).toEqual(NOT_FOUND);
    expect(await stateOf(mandate.caseId)).toBe('active');
  });
});

describe('終止的原因：1 到 200 個字', () => {
  const bad: Array<[string, unknown]> = [
    ['沒有本文', {}],
    ['原因是空字串', { reason: '' }],
    ['原因只有空白', { reason: '   \n ' }],
    ['原因不是字串', { reason: 123 }],
    ['原因是陣列', { reason: ['a'] }],
    ['超過 200 個字', { reason: '字'.repeat(TERMINATE_REASON_MAX_LENGTH + 1) }],
    ['超過 200 個字（前後有空白，去空白後仍然超過）', { reason: ` ${'字'.repeat(TERMINATE_REASON_MAX_LENGTH + 1)} ` }],
  ];

  it.each(bad)('管理員：%s 回 400，案件不變、沒有通知', async (_name, body) => {
    const { mandate } = await seedManaged();
    asPractice();
    const res = await terminate(mandate.caseId, body);
    expect(res.status).toBe(400);
    expect([TERMINATE_MESSAGES.required, TERMINATE_MESSAGES.tooLong]).toContain((await json(res)).error);
    expect(await stateOf(mandate.caseId)).toBe('active');
    expect(await terminatedEvents(mandate.caseId)).toEqual([]);
    expect(await ownerNotices()).toEqual([]);
  });

  it.each(bad)('委託人：%s 回 400，案件不變', async (_name, body) => {
    const { mandate } = await seedManaged();
    asOwnerOrg(WANG);
    expect((await terminate(mandate.caseId, body)).status).toBe(400);
    expect(await stateOf(mandate.caseId)).toBe('active');
  });

  it('正好 200 個字可以；字數以字元計，不以位元組或 UTF-16 長度計', async () => {
    const exact = await seedManaged();
    asPractice();
    expect((await terminate(exact.mandate.caseId, { reason: '字'.repeat(TERMINATE_REASON_MAX_LENGTH) })).status).toBe(200);
    expect((await terminatedEvents(exact.mandate.caseId))[0].payload.reason).toHaveLength(TERMINATE_REASON_MAX_LENGTH);
  });

  it('200 個罕見字（每個佔兩個 UTF-16 單位）可以，201 個不行', async () => {
    const { mandate } = await seedManaged();
    asPractice();
    expect((await terminate(mandate.caseId, { reason: '𠀀'.repeat(TERMINATE_REASON_MAX_LENGTH + 1) })).status).toBe(400);
    expect((await terminate(mandate.caseId, { reason: '𠀀'.repeat(TERMINATE_REASON_MAX_LENGTH) })).status).toBe(200);
  });

  it('本文格式有誤：JSON 壞掉、本文是陣列，已通過授權的人得 400', async () => {
    const { mandate } = await seedManaged();
    asPractice();
    expect((await postTerminate(new NextRequest('http://localhost/api/x', { method: 'POST', body: '{壞掉' }), ids(mandate.caseId))).status).toBe(400);
    expect((await terminate(mandate.caseId, ['reason'])).status).toBe(400);
  });
});

describe('滲透：不能終止的人，回應與案件不存在逐位元相同，案件不變', () => {
  /** 對同一個案件，用各種不該有權限的身分送合法與不合法的本文。回應必須都等於「案件不存在」。 */
  async function expectDenied(caseId: string, as: () => void): Promise<void> {
    as();
    for (const body of [{ reason: '想終止' }, {}, { reason: '字'.repeat(500) }]) {
      expect(await snap(await terminate(caseId, body))).toEqual(NOT_FOUND);
    }
  }

  it('別的屋主、承租人、與案件無關的人、業者的 staff 與 viewer、不存在的案件', async () => {
    const { mandate, leaseCaseId, tenantPartyId } = await seedManaged();
    // 承租人在業者的租賃案件有成員關係，但不是委託管理案件的成員
    await expectDenied(mandate.caseId, () => asParty(tenantPartyId));
    await expectDenied(mandate.caseId, () => asOwnerOrg(tenantPartyId));
    // 別的屋主
    await expectDenied(mandate.caseId, () => asOwnerOrg(LIN));
    await expectDenied(mandate.caseId, () => asParty(LIN));
    await expectDenied(mandate.caseId, () => asParty(STRANGER));
    // 業者的 staff 與 viewer（只有 admin 能終止）
    await expectDenied(mandate.caseId, () => asPractice('staff'));
    await expectDenied(mandate.caseId, () => asPractice('viewer'));
    // 屋主組織的人用業者的案件 ID 當租賃案件
    await expectDenied(leaseCaseId, () => asPractice('admin'));
    await expectDenied(leaseCaseId, () => asOwnerOrg(WANG));
    await expectDenied(leaseCaseId, () => asParty(tenantPartyId));
    // 不存在與格式錯誤的 ID
    await expectDenied(newUlid(), () => asPractice('admin'));
    await expectDenied('not-a-ulid', () => asPractice('admin'));
    await expectDenied('not-a-ulid', () => asOwnerOrg(WANG));

    expect(await stateOf(mandate.caseId)).toBe('active');
    expect(await stateOf(leaseCaseId)).toBe('active');
    expect(await terminatedEvents(mandate.caseId)).toEqual([]);
    expect(await ownerNotices()).toEqual([]);
    expect(await auditPayloads('case.mandate_terminate')).toEqual([]);
  });

  it('別的屋主的委託：林小姐不能終止王先生的委託，王先生也不能終止林小姐的委託', async () => {
    const wang = await seedManaged();
    // 第二份委託：另一個屋主（LIN）、另一個單位，同一家業者
    const grantedLin = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'management', submittedByPartyId: LIN });
    const lin = await activateMandate(kit, { practiceOrgId: kit.orgA, granted: grantedLin, mandatorPartyId: LIN, scopes: ['repair'] });
    asOwnerOrg(LIN);
    expect(await snap(await terminate(wang.mandate.caseId))).toEqual(NOT_FOUND);
    asOwnerOrg(WANG);
    expect(await snap(await terminate(lin.caseId))).toEqual(NOT_FOUND);
    expect(await stateOf(wang.mandate.caseId)).toBe('active');
    expect(await stateOf(lin.caseId)).toBe('active');
    // 王先生自己的可以終止，林小姐的仍然生效
    expect((await terminate(wang.mandate.caseId)).status).toBe(200);
    expect(await stateOf(lin.caseId)).toBe('active');
  });

  it('身分不明（沒登入的營運者脈絡）不是案件成員：回 404', async () => {
    const { mandate } = await seedManaged();
    actAsContext({ kind: 'operator', userId: newUlid(), partyId: newUlid(), requestId: 't' });
    expect(await snap(await terminate(mandate.caseId))).toEqual(NOT_FOUND);
    expect(await stateOf(mandate.caseId)).toBe('active');
  });
});

describe('終止之後：委託無效，主辦組織的寫入全部被拒（凍結規則）', () => {
  it('終止前業者能改成員與記轉知，終止後全部被拒，回應與案件不存在相同；讀取、屋主與承租人不受影響', async () => {
    const { mandate, leaseCaseId, tenantPartyId } = await seedManaged();
    asPractice();
    // 終止前：對照組，證明下面的拒絕是凍結造成的
    expect((await postMember(jsonReq('POST', { email: 'co-before@example.com', name: '共同承租人甲' }), ids(leaseCaseId))).status).toBe(201);
    expect((await postRepairForward(jsonReq('POST', { description: '轉知屋主' }), ids(leaseCaseId))).status).toBe(201);
    const members = await withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, (tx) => listCaseMembers(tx, leaseCaseId));
    const lessee = members.find((m) => m.relation === 'lessee' && m.validUntil === null)!;

    expect((await terminate(mandate.caseId)).status).toBe(200);

    // 主辦組織：寫入全部被拒
    asPractice('admin');
    const missing = await snap(await postMoveOut(jsonReq('POST'), ids(newUlid())));
    expect(missing).toEqual(NOT_FOUND);
    expect(await snap(await postMember(jsonReq('POST', { email: 'co-after@example.com', name: '共同承租人乙' }), ids(leaseCaseId)))).toEqual(NOT_FOUND);
    expect(await snap(await patchMember(jsonReq('PATCH', { email: 'new-tenant@example.com' }), memberIds(leaseCaseId, lessee.id)))).toEqual(NOT_FOUND);
    expect(await snap(await postRepairForward(jsonReq('POST', { description: '轉知屋主二' }), ids(leaseCaseId)))).toEqual(NOT_FOUND);
    expect(await snap(await postRepair(jsonReq('POST', { description: '水龍頭漏水' }), ids(leaseCaseId)))).toEqual(NOT_FOUND);
    expect(await snap(await postInspection(jsonReq('POST', { kind: 'move_in' }), ids(leaseCaseId)))).toEqual(NOT_FOUND);
    expect(await snap(await postMoveOut(jsonReq('POST'), ids(leaseCaseId)))).toEqual(NOT_FOUND);
    // 承租人的 email 沒有被舊業者改掉：舊成員列仍然有效，沒有新成員
    const after = await withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, (tx) => listCaseMembers(tx, leaseCaseId));
    expect(after.filter((m) => m.relation === 'lessee').map((m) => [m.partyId, m.validUntil === null])).toEqual([[tenantPartyId, true]]);
    expect(after.filter((m) => m.relation === 'co_lessee')).toHaveLength(1);

    // 讀取不受影響
    expect((await getCase(getReq(), ids(leaseCaseId))).status).toBe(200);
    // 屋主讀得到
    asOwnerOrg(WANG);
    expect((await getCase(getReq(), ids(leaseCaseId))).status).toBe(200);
    // 承租人的寫入照常收：報修
    asParty(tenantPartyId);
    const report = await postTenantReport(jsonReq('POST', { description: '浴室漏水', location: '浴室' }), ids(leaseCaseId));
    expect({ status: report.status }).toEqual({ status: 201 });
  });

  it('例外：委託終止後，結算中的租賃案件仍能由主辦組織結案（case.close）', async () => {
    const { mandate, leaseCaseId } = await seedManaged();
    await setState(leaseCaseId, 'settling');
    asPractice();
    expect((await terminate(mandate.caseId)).status).toBe(200);
    // 同一個案件，同一個身分：其他寫入被拒，結案通過
    expect(await snap(await postMember(jsonReq('POST', { email: 'co-x@example.com', name: '共同承租人' }), ids(leaseCaseId)))).toEqual(NOT_FOUND);
    const closed = await postSettlement(jsonReq('POST', { settledOn: '2026-01-15', note: '已在系統外結清' }), ids(leaseCaseId));
    expect({ status: closed.status, state: (await json(closed)).data?.state }).toEqual({ status: 201, state: 'closed' });
    expect(await stateOf(leaseCaseId)).toBe('closed');
  });

  it('委託到期（expired）與終止相同：業者的寫入被拒，承租人的報修照常收', async () => {
    const { mandate, leaseCaseId, tenantPartyId } = await seedManaged({ validUntil: '2099-01-01' });
    asPractice();
    expect((await postMember(jsonReq('POST', { email: 'co-1@example.com', name: '共同承租人' }), ids(leaseCaseId))).status).toBe(201);
    // 到期事件的時間在未來：只有種子的身分能寫資料庫時間 5 分鐘以外的時間
    const expired = await kit.asSeed(() => withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, (tx) => dispatch(tx, mandate.caseId, { type: 'mandate_expired' }, { now: new Date('2099-01-02T12:00:00+08:00') })));
    expect(expired).toMatchObject({ ok: true, state: 'expired' });
    expect(await snap(await postMember(jsonReq('POST', { email: 'co-2@example.com', name: '共同承租人二' }), ids(leaseCaseId)))).toEqual(NOT_FOUND);
    asParty(tenantPartyId);
    expect((await postTenantReport(jsonReq('POST', { description: '浴室漏水', location: '浴室' }), ids(leaseCaseId))).status).toBe(201);
  });

  it('凍結不在案件上存旗標：判定只看 registry.on_behalf_mandate，續約生效後自動恢復', async () => {
    const { mandate, leaseCaseId } = await seedManaged();
    asPractice();
    expect((await terminate(mandate.caseId)).status).toBe(200);
    expect(await snap(await postMember(jsonReq('POST', { email: 'co-1@example.com', name: '共同承租人' }), ids(leaseCaseId)))).toEqual(NOT_FOUND);
    // 沒有任何案件欄位記「凍結」，所以委託生效就恢復，沒有第二個真相來源
    const flags = await rowsOf<Record<string, unknown>>(kit.orgA, 'SELECT * FROM org.cases WHERE id = $1', [leaseCaseId]);
    expect(Object.keys(flags[0]).filter((key) => /frozen|freeze|mandate_valid|invalid/.test(key))).toEqual([]);
  });
});

// 盲審必改 4（PR #1740）：共用的寫入骨架把 handler 的回應包成 { kind: 'done', value } 才回傳，
// 交易的骨架原本看不到裡面的 409，照樣提交。實際會遇到的情況：業者提前終止時讀到生效中，
// 到期排程搶先把案件改成已到期，dispatch 拒絕這個輸入、寫下 input_rejected，route 回 409。
describe('共用的寫入骨架：handler 回 4xx 時整個交易回滾（#1720）', () => {
  const practiceRc = () => ({ kind: 'org', orgId: kit.orgA, hasPracticeEntity: true, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role: 'admin', requestId: 't' }) as const;
  const rejectedEvents = (caseId: string) => rowsOf<{ type: string }>(kit.orgA, `SELECT type FROM org.case_events WHERE case_id = $1 AND type = 'input_rejected'`, [caseId]);

  it('主辦組織的路徑：案件拒絕這個輸入、route 回 409，拒絕的事件與其他寫入都不留下', async () => {
    const { mandate } = await seedManaged();
    asPractice();
    const outcome = await writeAsHostOrMember<Response>(practiceRc(), {
      action: 'mandate.terminate',
      caseId: mandate.caseId,
      host: async (tx) => {
        // 生效中的委託管理案件不接受「合約已送出」：dispatch 寫下 input_rejected 並回拒絕
        const result = await dispatch(tx, mandate.caseId, { type: 'contract_sent', contractId: newUlid() });
        expect(result.ok).toBe(false);
        return (await import('@/lib/http')).jsonError(409, '案件現在不能這樣做', 'wrong_state');
      },
      member: async () => {
        throw new Error('主辦組織的人員不走成員路徑');
      },
      stateBlocked: async () => {
        throw new Error('案件狀態允許這個動作');
      },
    });
    expect(outcome.kind === 'done' && outcome.value.status).toBe(409);
    expect(await rejectedEvents(mandate.caseId)).toEqual([]);
    expect(await stateOf(mandate.caseId)).toBe('active');
  });

  it('對照：同一個輸入在成功的交易裡被拒絕時，input_rejected 照舊留下（ADR-0016 決議 11：簽署事件的投影）', async () => {
    const { mandate } = await seedManaged();
    await withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, (tx) => dispatch(tx, mandate.caseId, { type: 'contract_sent', contractId: newUlid() }));
    expect(await rejectedEvents(mandate.caseId)).toEqual([{ type: 'input_rejected' }]);
  });
});

