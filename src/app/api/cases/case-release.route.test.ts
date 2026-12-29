import { NextRequest } from 'next/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadCaseDetail } from '@/lib/case-detail-load';
import { activateMandate, grantPropertyToPractice, seedPracticeOrg, type ActiveMandate, type GrantedProperty } from '@/lib/case-store/entry-test-kit';
import { recordSettlement } from '@/lib/case-settlement';
import { findOrCreateParty, insertCaseMember, listCaseMembers, releaseCase, withCaseMemberTx } from '@/lib/case-store';
import { onContractOutcomeForCase } from '@/lib/case-store/contract-subscription';
import { sha256Hex } from '@/lib/file-store';
import { setMailer } from '@/lib/mailer';
import { createMockMailer } from '@/lib/mailer/mock-mailer';
import { withTx } from '@/lib/pg/database';
import { actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import type { OrgRole } from '@/lib/request-context';
import { POST as createContract } from '../contracts/route';
import { GET as getCase } from './[id]/route';
import { POST as postMember } from './[id]/members/route';
import { POST as postCancelPeriods } from './[id]/ledger/cancel-periods/route';
import { POST as postMoveOut } from './[id]/move-out/route';
import { POST as postRelease } from './[id]/release/route';
import { GET as getSettlementRoute, POST as postSettlement } from './[id]/settlement/route';
import { POST as postTerminate } from './[id]/terminate/route';

// 結束此案件與屋主結案（MIL-246 資料段，安全相關）。接縫是 route handler 的 response。
// 連線是 PGlite 的 app_rw，RLS、觸發器與 authorize() 都生效。委託是真正生效的（申請已完成、案件生效中、清單有這個單位）。
// 兩條路徑：受託的業者（主辦組織）的管理員，與屋主（另一個組織，走 withCaseMemberTx）。
// 拒絕的回應必須與案件不存在逐位元相同（P0-02 AC1）。

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

// 記憶體內的 FileStore：屋主結案附證明檔時，要看到檔案寫在案件所在的組織
const files = new Map<string, Uint8Array>();
vi.mock('@/lib/file-store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/file-store')>()),
  getFileStore: () => ({
    write: async (key: string, bytes: Uint8Array) => {
      files.set(key, bytes);
      return { sha256: '', byteSize: bytes.byteLength };
    },
    read: async (key: string) => files.get(key) ?? null,
    exists: async (key: string) => files.has(key),
    delete: async (key: string) => {
      files.delete(key);
    },
  }),
}));

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());
beforeEach(async () => {
  await kit.reset();
  files.clear();
  setMailer(createMockMailer());
});
afterEach(() => setMailer(undefined));

const WANG = newUlid();
const LIN = newUlid();
const STRANGER = newUlid();

const ids = (id: string) => ({ params: Promise.resolve({ id }) });
const jsonReq = (method: string, payload?: unknown) =>
  new NextRequest('http://localhost/api/x', { method, headers: { 'content-type': 'application/json' }, body: payload === undefined ? undefined : JSON.stringify(payload) });
const getReq = () => new NextRequest('http://localhost/api/x', { method: 'GET' });
const formReq = (fields: Record<string, string>, file: { name: string; bytes: Uint8Array }) => {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  form.set('evidence', new File([new Uint8Array(file.bytes)], file.name));
  return new NextRequest('http://localhost/api/x', { method: 'POST', body: form });
};
const snap = async (res: Response) => ({ status: res.status, body: await res.text() });
const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const NOT_FOUND = { status: 404, body: JSON.stringify({ error: '案件不存在' }) };
const PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, 1, 2, 3]);
const SETTLE_BODY = { settledOn: '2026-01-15', note: '業者已不處理，屋主自行結算' };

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

/** 與 mandate-terminate.route.test.ts 相同：委託生效（屋主是 WANG）、業者在受託的單位上建代管的租賃案件，推到 active，有一位承租人。 */
async function seedManaged(scopes: Array<'repair' | 'handover' | 'rent_collection' | 'deposit_management'> = ['repair', 'handover', 'rent_collection', 'deposit_management']): Promise<Managed> {
  await seedParties();
  await seedPracticeOrg(kit, { orgId: kit.orgA });
  const granted = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'management', submittedByPartyId: WANG });
  const mandate = await activateMandate(kit, { practiceOrgId: kit.orgA, granted, mandatorPartyId: WANG, scopes });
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
    await insertCaseMember(tx, leaseCaseId, { partyId, relation: 'lessee' }, new Date('2026-01-01T00:00:00Z'));
    return partyId;
  });
  return { granted, mandate, leaseCaseId, tenantPartyId };
}

/** 業者的管理員終止委託。之後租賃案件的委託無效。 */
async function endMandate(mandateCaseId: string): Promise<void> {
  asPractice('admin');
  const res = await postTerminate(jsonReq('POST', { reason: '雙方合意終止' }), ids(mandateCaseId));
  expect(res.status).toBe(200);
}

const release = (caseId: string) => postRelease(jsonReq('POST'), ids(caseId));
const caseEvents = (caseId: string) =>
  rowsOf<{ type: string; payload: Record<string, unknown>; actor_party_id: string | null; from_state: string; to_state: string }>(
    kit.orgA,
    `SELECT type, payload, actor_party_id, from_state, to_state FROM org.case_events WHERE case_id = $1 ORDER BY occurred_at, id`,
    [caseId],
  );
const auditRows = (action: string) => rowsOf<{ payload: Record<string, unknown> }>(kit.orgA, `SELECT payload FROM audit.events WHERE action = $1 ORDER BY seq`, [action]);
const counts = async (caseId: string) => ({
  events: (await caseEvents(caseId)).length,
  audit: (await rowsOf(kit.orgA, `SELECT seq FROM audit.events`)).length,
  members: (await rowsOf(kit.orgA, `SELECT id FROM org.case_members WHERE case_id = $1`, [caseId])).length,
});
const notificationCount = async () => (await rowsOf(kit.orgA, `SELECT id FROM org.notifications`)).length + (await rowsOf(kit.orgB, `SELECT id FROM org.notifications`)).length;

describe('結束此案件：主辦組織的管理員', () => {
  it('委託終止後，管理員結束：200，案件轉已結案，事件、稽核在同一個交易，沒有搬資料、沒有通知承租人', async () => {
    const { mandate, leaseCaseId, tenantPartyId } = await seedManaged();
    await endMandate(mandate.caseId);
    const before = { ...(await counts(leaseCaseId)), notifications: await notificationCount() };

    asPractice('admin');
    const res = await release(leaseCaseId);
    expect({ status: res.status, body: await json(res) }).toEqual({ status: 200, body: { data: { state: 'closed' } } });
    expect(await stateOf(leaseCaseId)).toBe('closed');

    const events = await caseEvents(leaseCaseId);
    const handed = events.filter((e) => e.type === 'handed_over');
    expect(handed).toHaveLength(1);
    expect(handed[0]).toMatchObject({ actor_party_id: TEST_PARTY_ID, from_state: 'active', to_state: 'closed' });
    // 移交包 ID 欄位填這次操作的 ULID，未結原因也是它
    expect(handed[0].payload.handoverId).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(handed[0].payload.unsettledReason).toBe(handed[0].payload.handoverId);
    // 事件與稽核同一個交易：每一筆都在，而且只多這幾筆
    expect((await auditRows('case.release')).map((a) => a.payload)).toEqual([{ by: 'host_org' }]);
    expect((await auditRows('case.unsettled_close')).map((a) => a.payload)).toEqual([{ case_event: 'handed_over' }]);
    const after = await counts(leaseCaseId);
    expect(after.events).toBe(before.events + 1);
    expect(after.audit).toBe(before.audit + 2);
    // 不搬資料、不改成員、不通知承租人
    expect(after.members).toBe(before.members);
    expect(await notificationCount()).toBe(before.notifications);
    expect(JSON.stringify(await auditRows('case.release'))).not.toContain(tenantPartyId);
  });

  it('退租中（move_out）也能結束', async () => {
    const { mandate, leaseCaseId } = await seedManaged();
    await setState(leaseCaseId, 'move_out');
    await endMandate(mandate.caseId);
    asPractice('admin');
    expect((await release(leaseCaseId)).status).toBe(200);
    const handed = (await caseEvents(leaseCaseId)).find((e) => e.type === 'handed_over');
    expect(handed).toMatchObject({ from_state: 'move_out', to_state: 'closed' });
  });

  it('委託到期（expired）與終止相同：能結束', async () => {
    const { mandate, leaseCaseId } = await seedManaged();
    await setState(mandate.caseId, 'expired');
    asPractice('admin');
    expect((await release(leaseCaseId)).status).toBe(200);
    expect(await stateOf(leaseCaseId)).toBe('closed');
  });

  it('委託仍然有效：409 mandate_still_valid，什麼都沒有寫', async () => {
    const { leaseCaseId } = await seedManaged();
    const before = await counts(leaseCaseId);
    asPractice('admin');
    const res = await release(leaseCaseId);
    expect({ status: res.status, code: (await json(res)).code }).toEqual({ status: 409, code: 'mandate_still_valid' });
    expect(await stateOf(leaseCaseId)).toBe('active');
    expect(await counts(leaseCaseId)).toEqual(before);
    expect(await auditRows('case.release')).toEqual([]);
  });

  it.each(['draft', 'signing', 'settling', 'closed', 'aborted'])('案件在 %s：已通過授權的管理員得 409 wrong_state，什麼都沒有寫', async (state) => {
    const { mandate, leaseCaseId } = await seedManaged();
    await endMandate(mandate.caseId);
    await setState(leaseCaseId, state);
    const before = await counts(leaseCaseId);
    asPractice('admin');
    const res = await release(leaseCaseId);
    expect({ status: res.status, code: (await json(res)).code }).toEqual({ status: 409, code: 'wrong_state' });
    expect(await stateOf(leaseCaseId)).toBe(state);
    expect(await counts(leaseCaseId)).toEqual(before);
  });

  it('重複結束：第二次 409 wrong_state，不再寫事件與稽核', async () => {
    const { mandate, leaseCaseId } = await seedManaged();
    await endMandate(mandate.caseId);
    asPractice('admin');
    expect((await release(leaseCaseId)).status).toBe(200);
    const again = await release(leaseCaseId);
    expect({ status: again.status, code: (await json(again)).code }).toEqual({ status: 409, code: 'wrong_state' });
    expect((await caseEvents(leaseCaseId)).filter((e) => e.type === 'handed_over')).toHaveLength(1);
    expect(await auditRows('case.release')).toHaveLength(1);
  });

  it('本文會被忽略：帶任何本文都一樣（結束不收備註）', async () => {
    const { mandate, leaseCaseId } = await seedManaged();
    await endMandate(mandate.caseId);
    asPractice('admin');
    const res = await postRelease(jsonReq('POST', { note: '想寫的備註', destination: 'self_managed' }), ids(leaseCaseId));
    expect(res.status).toBe(200);
    expect(JSON.stringify(await caseEvents(leaseCaseId))).not.toContain('想寫的備註');
    expect(JSON.stringify(await auditRows('case.release'))).not.toContain('想寫的備註');
  });
});

describe('結束此案件照記下的終止日（#1786）', () => {
  const taipeiDate = (offsetDays = 0) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei' }).format(new Date(Date.now() + offsetDays * 86_400_000));
  /** 業者（委託還有效）登記雙方同意提前終止，之後委託終止。 */
  async function seedMutual(terminationDate: string): Promise<Managed> {
    const managed = await seedManaged();
    asPractice('admin');
    const started = await postMoveOut(jsonReq('POST', { endReason: 'mutual_termination', agreedOn: taipeiDate(), terminationDate }), ids(managed.leaseCaseId));
    expect(started.status).toBe(200);
    await endMandate(managed.mandate.caseId);
    return managed;
  }

  it('雙方同意的終止日還沒到：管理員與屋主都是 409 end_date_not_reached，寫出終止日，案件不變', async () => {
    const terminationDate = taipeiDate(30);
    const { leaseCaseId } = await seedMutual(terminationDate);
    const before = await counts(leaseCaseId);
    for (const act of [() => asPractice('admin'), () => asOwnerOrg(WANG)]) {
      act();
      const res = await release(leaseCaseId);
      const body = await json(res);
      expect({ status: res.status, code: body.code, terminationDate: body.terminationDate }).toEqual({ status: 409, code: 'end_date_not_reached', terminationDate });
      expect(body.error).toContain(terminationDate);
    }
    expect(await stateOf(leaseCaseId)).toBe('move_out');
    expect(await counts(leaseCaseId)).toEqual(before);
  });

  it('終止日是今天或已經過了：能結束', async () => {
    const { leaseCaseId } = await seedMutual(taipeiDate());
    asPractice('admin');
    expect((await release(leaseCaseId)).status).toBe(200);
    expect(await stateOf(leaseCaseId)).toBe('closed');
  });

  it('沒有權限的人看不出有沒有記終止日：回應仍與案件不存在相同', async () => {
    const { leaseCaseId } = await seedMutual(taipeiDate(30));
    asOwnerOrg(LIN);
    expect(await snap(await release(leaseCaseId))).toEqual(NOT_FOUND);
  });
});

describe('結束此案件：屋主', () => {
  it('屋主組織的成員結束：200，稽核標示 lessor，行為者是屋主', async () => {
    const { mandate, leaseCaseId } = await seedManaged();
    await endMandate(mandate.caseId);
    asOwnerOrg(WANG);
    const res = await release(leaseCaseId);
    expect({ status: res.status, body: await json(res) }).toEqual({ status: 200, body: { data: { state: 'closed' } } });
    expect(await stateOf(leaseCaseId)).toBe('closed');
    expect((await auditRows('case.release')).map((a) => a.payload)).toEqual([{ by: 'lessor' }]);
    expect((await caseEvents(leaseCaseId)).find((e) => e.type === 'handed_over')).toMatchObject({ actor_party_id: WANG, from_state: 'active', to_state: 'closed' });
  });

  it('沒有組織脈絡的屋主（party 脈絡）也能結束', async () => {
    const { mandate, leaseCaseId } = await seedManaged();
    await endMandate(mandate.caseId);
    asParty(WANG);
    expect((await release(leaseCaseId)).status).toBe(200);
    expect(await stateOf(leaseCaseId)).toBe('closed');
  });

  it('委託仍然有效：屋主 409 mandate_still_valid，什麼都沒有寫（屋主交易在案件所在的組織內判定）', async () => {
    const { leaseCaseId } = await seedManaged();
    const before = await counts(leaseCaseId);
    for (const as of [() => asOwnerOrg(WANG), () => asParty(WANG)]) {
      as();
      const res = await release(leaseCaseId);
      expect({ status: res.status, code: (await json(res)).code }).toEqual({ status: 409, code: 'mandate_still_valid' });
    }
    expect(await stateOf(leaseCaseId)).toBe('active');
    expect(await counts(leaseCaseId)).toEqual(before);
  });

  it('不在生效中或退租中：屋主 409 wrong_state', async () => {
    const { mandate, leaseCaseId } = await seedManaged();
    await endMandate(mandate.caseId);
    for (const state of ['settling', 'closed']) {
      await setState(leaseCaseId, state);
      asOwnerOrg(WANG);
      const res = await release(leaseCaseId);
      expect({ state, status: res.status, code: (await json(res)).code }).toEqual({ state, status: 409, code: 'wrong_state' });
    }
  });

  it('結束後屋主仍讀得到案件（唯讀），業者仍讀得到；舊業者不能再寫', async () => {
    const { mandate, leaseCaseId } = await seedManaged();
    await endMandate(mandate.caseId);
    asOwnerOrg(WANG);
    expect((await release(leaseCaseId)).status).toBe(200);
    expect((await getCase(getReq(), ids(leaseCaseId))).status).toBe(200);
    asPractice('admin');
    expect((await getCase(getReq(), ids(leaseCaseId))).status).toBe(200);
    expect(await snap(await postMember(jsonReq('POST', { email: 'co@example.com', name: '共同承租人' }), ids(leaseCaseId)))).toEqual(NOT_FOUND);
    expect(await snap(await postMoveOut(jsonReq('POST'), ids(leaseCaseId)))).toEqual(NOT_FOUND);
  });
});

describe('滲透：不能結束的人，回應與案件不存在逐位元相同，案件不變', () => {
  async function expectDenied(caseId: string, as: () => void): Promise<void> {
    as();
    expect(await snap(await release(caseId))).toEqual(NOT_FOUND);
    expect(await snap(await postRelease(jsonReq('POST', { note: 'x' }), ids(caseId)))).toEqual(NOT_FOUND);
  }

  it('承租人、別的屋主、與案件無關的人、業者的 staff 與 viewer、屋主的 viewer、不存在的案件', async () => {
    const { mandate, leaseCaseId, tenantPartyId } = await seedManaged();
    await endMandate(mandate.caseId);
    const before = await counts(leaseCaseId);
    // 承租人
    await expectDenied(leaseCaseId, () => asParty(tenantPartyId));
    await expectDenied(leaseCaseId, () => asOwnerOrg(tenantPartyId));
    // 別的屋主、無關的人
    await expectDenied(leaseCaseId, () => asOwnerOrg(LIN));
    await expectDenied(leaseCaseId, () => asParty(LIN));
    await expectDenied(leaseCaseId, () => asParty(STRANGER));
    // 業者的 staff 與 viewer（只有 admin 能結束）
    await expectDenied(leaseCaseId, () => asPractice('staff'));
    await expectDenied(leaseCaseId, () => asPractice('viewer'));
    // 屋主組織的 viewer
    await expectDenied(leaseCaseId, () => asOwnerOrg(WANG, 'viewer'));
    // 營運者脈絡
    await expectDenied(leaseCaseId, () => actAsContext({ kind: 'operator', userId: newUlid(), partyId: newUlid(), requestId: 't' }));
    // 委託管理案件的 ID（不是租賃案件）：業者管理員與屋主都是 404
    await expectDenied(mandate.caseId, () => asPractice('admin'));
    await expectDenied(mandate.caseId, () => asOwnerOrg(WANG));
    // 不存在與格式錯誤的 ID
    await expectDenied(newUlid(), () => asPractice('admin'));
    await expectDenied('not-a-ulid', () => asOwnerOrg(WANG));

    expect(await stateOf(leaseCaseId)).toBe('active');
    expect(await stateOf(mandate.caseId)).toBe('terminated');
    expect(await counts(leaseCaseId)).toEqual(before);
    expect(await auditRows('case.release')).toEqual([]);
  });

  it('委託仍然有效時，沒有權限的人看到的也是 404，不是 409（不洩漏委託狀態）', async () => {
    const { leaseCaseId, tenantPartyId } = await seedManaged();
    await expectDenied(leaseCaseId, () => asParty(tenantPartyId));
    await expectDenied(leaseCaseId, () => asOwnerOrg(LIN));
    await expectDenied(leaseCaseId, () => asPractice('staff'));
  });

  it('別的屋主的案件：林小姐不能結束王先生的案件', async () => {
    const wang = await seedManaged();
    await endMandate(wang.mandate.caseId);
    const grantedLin = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'management', submittedByPartyId: LIN });
    await activateMandate(kit, { practiceOrgId: kit.orgA, granted: grantedLin, mandatorPartyId: LIN, scopes: ['repair'] });
    asOwnerOrg(LIN);
    expect(await snap(await release(wang.leaseCaseId))).toEqual(NOT_FOUND);
    expect(await stateOf(wang.leaseCaseId)).toBe('active');
  });

  it('自管案件與別的變體：業者管理員結束被拒，回應與案件不存在相同', async () => {
    await seedParties();
    const selfCase = newUlid();
    await rowsOf(kit.orgA, `SELECT 1`);
    await kit.asOwner(async (db) => {
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
      await db.query(`INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title) VALUES ($1, $2, 'lease', 'active', 'self_managed', '自管案件')`, [selfCase, kit.orgA]);
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    });
    asPractice('admin');
    expect(await snap(await release(selfCase))).toEqual(NOT_FOUND);
    expect(await stateOf(selfCase)).toBe('active');
  });
});

describe('屋主在委託無效後結算結案（case.close 加 lessor 關係）', () => {
  it('委託已無效：屋主結案 201，紀錄寫進案件所在的組織，記錄人是屋主，案件已結案', async () => {
    const { mandate, leaseCaseId } = await seedManaged();
    await setState(leaseCaseId, 'settling');
    await endMandate(mandate.caseId);
    asOwnerOrg(WANG);
    const res = await postSettlement(jsonReq('POST', SETTLE_BODY), ids(leaseCaseId));
    expect({ status: res.status, state: (await json(res)).data?.state }).toEqual({ status: 201, state: 'closed' });
    expect(await stateOf(leaseCaseId)).toBe('closed');
    const rows = await rowsOf<{ org_id: string; recorded_by_party_id: string; note: string }>(kit.orgA, `SELECT org_id, recorded_by_party_id, note FROM org.case_settlements WHERE case_id = $1`, [leaseCaseId]);
    expect(rows).toEqual([{ org_id: kit.orgA, recorded_by_party_id: WANG, note: SETTLE_BODY.note }]);
    expect((await auditRows('case.settlement_record')).map((a) => a.payload)).toEqual([{ case_id: leaseCaseId, method: 'external' }]);
    expect((await caseEvents(leaseCaseId)).filter((e) => e.type === 'closed')).toHaveLength(1);
    // 備註不進稽核與案件事件
    expect(JSON.stringify(await auditRows('case.settlement_record'))).not.toContain(SETTLE_BODY.note);
    expect(JSON.stringify(await caseEvents(leaseCaseId))).not.toContain(SETTLE_BODY.note);
  });

  it('沒有組織脈絡的屋主（party 脈絡）也能結案，附證明檔寫在案件所在的組織', async () => {
    const { mandate, leaseCaseId } = await seedManaged();
    await setState(leaseCaseId, 'settling');
    await endMandate(mandate.caseId);
    asParty(WANG);
    const res = await postSettlement(formReq(SETTLE_BODY, { name: '屋主結算證明.pdf', bytes: PDF }), ids(leaseCaseId));
    expect(res.status).toBe(201);
    const row = (await rowsOf<{ evidence_key: string; evidence_sha256: string }>(kit.orgA, `SELECT evidence_key, evidence_sha256 FROM org.case_settlements WHERE case_id = $1`, [leaseCaseId]))[0];
    expect(row.evidence_key).toMatch(new RegExp(`^org/${kit.orgA}/settlement/[0-9A-Z]{26}\\.pdf$`));
    expect(row.evidence_sha256).toBe(sha256Hex(PDF));
    expect(files.has(row.evidence_key)).toBe(true);
  });

  it('委託仍然有效：屋主 409 mandate_still_valid，不寫紀錄、不結案、不留檔案', async () => {
    const { leaseCaseId } = await seedManaged();
    await setState(leaseCaseId, 'settling');
    const before = await counts(leaseCaseId);
    for (const [as, req] of [
      [() => asOwnerOrg(WANG), () => jsonReq('POST', SETTLE_BODY)],
      [() => asParty(WANG), () => formReq(SETTLE_BODY, { name: 'a.pdf', bytes: PDF })],
    ] as const) {
      as();
      const res = await postSettlement(req(), ids(leaseCaseId));
      expect({ status: res.status, code: (await json(res)).code }).toEqual({ status: 409, code: 'mandate_still_valid' });
    }
    expect(await stateOf(leaseCaseId)).toBe('settling');
    expect(await rowsOf(kit.orgA, `SELECT id FROM org.case_settlements`)).toEqual([]);
    expect(await counts(leaseCaseId)).toEqual(before);
    expect(files.size).toBe(0);
  });

  it('不在結算中：屋主 409 wrong_state', async () => {
    const { mandate, leaseCaseId } = await seedManaged();
    await endMandate(mandate.caseId);
    asOwnerOrg(WANG);
    const res = await postSettlement(jsonReq('POST', SETTLE_BODY), ids(leaseCaseId));
    expect({ status: res.status, code: (await json(res)).code }).toEqual({ status: 409, code: 'wrong_state' });
    expect(await stateOf(leaseCaseId)).toBe('active');
  });

  it('主辦組織的業者在委託無效後仍能結案（例外清單），不受影響', async () => {
    const { mandate, leaseCaseId } = await seedManaged();
    await setState(leaseCaseId, 'settling');
    await endMandate(mandate.caseId);
    asPractice('staff');
    expect((await postSettlement(jsonReq('POST', SETTLE_BODY), ids(leaseCaseId))).status).toBe(201);
  });

  it('承租人、別的屋主、屋主的 viewer、業者的 viewer 都被擋，回應與案件不存在相同', async () => {
    const { mandate, leaseCaseId, tenantPartyId } = await seedManaged();
    await setState(leaseCaseId, 'settling');
    await endMandate(mandate.caseId);
    for (const as of [() => asParty(tenantPartyId), () => asOwnerOrg(LIN), () => asParty(STRANGER), () => asOwnerOrg(WANG, 'viewer'), () => asPractice('viewer')]) {
      as();
      expect(await snap(await postSettlement(jsonReq('POST', SETTLE_BODY), ids(leaseCaseId)))).toEqual(NOT_FOUND);
    }
    expect(await stateOf(leaseCaseId)).toBe('settling');
    expect(await rowsOf(kit.orgA, `SELECT id FROM org.case_settlements`)).toEqual([]);
  });

  it('屋主讀不到結算紀錄（case.read_settlement 只有主辦組織）', async () => {
    const { mandate, leaseCaseId } = await seedManaged();
    await setState(leaseCaseId, 'settling');
    await endMandate(mandate.caseId);
    asOwnerOrg(WANG);
    expect((await postSettlement(jsonReq('POST', SETTLE_BODY), ids(leaseCaseId))).status).toBe(201);
    // 結案後屋主讀 GET 也是 404（路徑只在結算中開放），結算紀錄與證明檔不外洩
    expect(await snap(await getSettlementRoute(getReq(), ids(leaseCaseId)))).toEqual(NOT_FOUND);
  });

  it('資料庫的放行：只有 withCaseMemberTx 切到案件的組織之後才寫得進結算紀錄，單純的 party 脈絡寫不進去', async () => {
    const { leaseCaseId } = await seedManaged();
    await setState(leaseCaseId, 'settling');
    await expect(
      withTx({ kind: 'party', partyId: WANG }, (tx) =>
        tx.query(
          `INSERT INTO org.case_settlements (id, org_id, case_id, method, settled_on, note, recorded_by_party_id) VALUES ($1, $2, $3, 'external', '2026-01-15', 'x', $4)`,
          [newUlid(), kit.orgA, leaseCaseId, WANG],
        ),
      ),
    ).rejects.toThrow();
    // 組織脈絡是屋主自己的組織（不是案件所在的組織）也寫不進
    await expect(
      withTx({ kind: 'org', orgId: kit.orgB, partyId: WANG }, (tx) =>
        tx.query(
          `INSERT INTO org.case_settlements (id, org_id, case_id, method, settled_on, note, recorded_by_party_id) VALUES ($1, $2, $3, 'external', '2026-01-15', 'x', $4)`,
          [newUlid(), kit.orgA, leaseCaseId, WANG],
        ),
      ),
    ).rejects.toThrow();
    expect(await rowsOf(kit.orgA, `SELECT id FROM org.case_settlements`)).toEqual([]);
  });
});

describe('同一家業者續約：舊的代管租賃案件重新連結，代操作恢復', () => {
  /** 委託終止之後，屋主與同一家業者簽新的委託（同一個屋主、同一個單位），停在全員簽完的前一刻。 */
  async function startRenewal(managed: Managed, mandatorPartyId = WANG) {
    await endMandate(managed.mandate.caseId);
    const granted = await grantPropertyToPractice(kit, {
      practiceOrgId: kit.orgA,
      kind: 'management',
      submittedByPartyId: mandatorPartyId,
      ownerPropertyId: managed.granted.ownerPropertyId,
    });
    return activateMandate(kit, { practiceOrgId: kit.orgA, granted, mandatorPartyId, scopes: ['repair', 'handover', 'rent_collection', 'deposit_management'], stage: 'signing' });
  }
  const complete = (contractId: string) =>
    withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, (tx) => onContractOutcomeForCase(tx, contractId, { type: 'completed' }));
  const linkedOf = async (leaseCaseId: string) =>
    (await rowsOf<{ linked_mandate_case_id: string | null }>(kit.orgA, `SELECT org.case_prerequisite_id(org_id, id, 'managed_under') AS linked_mandate_case_id FROM org.cases WHERE id = $1`, [leaseCaseId]))[0].linked_mandate_case_id;

  it('新委託全員簽完：舊租賃案件連到新委託管理案件，代操作不必另外操作就恢復', async () => {
    const managed = await seedManaged();
    const renewal = await startRenewal(managed);
    // 新委託還沒生效：舊案件仍連舊的，業者的寫入仍被擋
    expect(await linkedOf(managed.leaseCaseId)).toBe(managed.mandate.caseId);
    asPractice('admin');
    expect(await snap(await postMember(jsonReq('POST', { email: 'co-1@example.com', name: '共同承租人' }), ids(managed.leaseCaseId)))).toEqual(NOT_FOUND);

    await complete(renewal.contractId);

    expect(await stateOf(renewal.caseId)).toBe('active');
    expect(await linkedOf(managed.leaseCaseId)).toBe(renewal.caseId);
    expect((await auditRows('case.mandate_link')).map((a) => a.payload)).toEqual([{ linked: 1 }]);
    // 恢復：同一個身分、同一個案件，凍結的寫入現在通過
    asPractice('admin');
    expect((await postMember(jsonReq('POST', { email: 'co-2@example.com', name: '共同承租人二' }), ids(managed.leaseCaseId))).status).toBe(201);
    // 屋主不能再結束：委託又有效了
    asOwnerOrg(WANG);
    const res = await release(managed.leaseCaseId);
    expect({ status: res.status, code: (await json(res)).code }).toEqual({ status: 409, code: 'mandate_still_valid' });
  });

  it('連結之後再終止新委託：收尾作用在這個案件上（受託人成員關閉、屋主收到通知）', async () => {
    const managed = await seedManaged();
    const renewal = await startRenewal(managed);
    await complete(renewal.contractId);
    asPractice('admin');
    expect((await postTerminate(jsonReq('POST', { reason: '再次終止' }), ids(renewal.caseId))).status).toBe(200);
    // 連結指向新案件，所以案件仍在凍結中，屋主能結束
    asOwnerOrg(WANG);
    expect((await release(managed.leaseCaseId)).status).toBe(200);
  });

  it('已結案的租賃案件不連', async () => {
    const managed = await seedManaged();
    const renewal = await startRenewal(managed);
    await setState(managed.leaseCaseId, 'closed');
    await complete(renewal.contractId);
    expect(await linkedOf(managed.leaseCaseId)).toBe(managed.mandate.caseId);
    expect(await auditRows('case.mandate_link')).toEqual([]);
  });

  it('出租人不是新委託的委託人（屋主換人）：不連', async () => {
    const managed = await seedManaged();
    const renewal = await startRenewal(managed, LIN);
    await complete(renewal.contractId);
    expect(await stateOf(renewal.caseId)).toBe('active');
    expect(await linkedOf(managed.leaseCaseId)).toBe(managed.mandate.caseId);
    expect(await auditRows('case.mandate_link')).toEqual([]);
  });

  it('租賃單位不在新委託的清單上：不連（別的屋主的委託不會連到王先生的案件）', async () => {
    const managed = await seedManaged();
    await endMandate(managed.mandate.caseId);
    const grantedLin = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'management', submittedByPartyId: LIN });
    const lin = await activateMandate(kit, { practiceOrgId: kit.orgA, granted: grantedLin, mandatorPartyId: LIN, scopes: ['repair'], stage: 'signing' });
    await complete(lin.contractId);
    expect(await linkedOf(managed.leaseCaseId)).toBe(managed.mandate.caseId);
    expect(await auditRows('case.mandate_link')).toEqual([]);
  });

  it('原本連的委託還在生效中：不動', async () => {
    const managed = await seedManaged();
    // 同一個單位有第二份委託完成（模擬 T7 之前植入的資料），舊委託仍然生效
    const granted = await grantPropertyToPractice(kit, {
      practiceOrgId: kit.orgA,
      kind: 'management',
      submittedByPartyId: WANG,
      ownerPropertyId: managed.granted.ownerPropertyId,
    });
    const second = await activateMandate(kit, { practiceOrgId: kit.orgA, granted, mandatorPartyId: WANG, scopes: ['repair'], stage: 'signing' });
    await complete(second.contractId);
    expect(await linkedOf(managed.leaseCaseId)).toBe(managed.mandate.caseId);
    expect(await auditRows('case.mandate_link')).toEqual([]);
  });

  it('首次生效的委託（沒有舊案件）不連任何案件，也不寫稽核', async () => {
    await seedParties();
    await seedPracticeOrg(kit, { orgId: kit.orgA });
    const granted = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'management', submittedByPartyId: WANG });
    const first = await activateMandate(kit, { practiceOrgId: kit.orgA, granted, mandatorPartyId: WANG, scopes: ['repair'], stage: 'signing' });
    await complete(first.contractId);
    expect(await stateOf(first.caseId)).toBe('active');
    expect(await auditRows('case.mandate_link')).toEqual([]);
  });

  it('連結不搬資料、不改成員', async () => {
    const managed = await seedManaged();
    const renewal = await startRenewal(managed);
    const before = (await withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, (tx) => listCaseMembers(tx, managed.leaseCaseId))).map((m) => [m.relation, m.partyId, m.validUntil]);
    await complete(renewal.contractId);
    const after = (await withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, (tx) => listCaseMembers(tx, managed.leaseCaseId))).map((m) => [m.relation, m.partyId, m.validUntil]);
    expect(after).toEqual(before);
  });
});

describe('資料函式自己擋：不信任呼叫端（route 的檢查之外再一層）', () => {
  it('屋主路徑直接呼叫 recordSettlement：委託仍然有效時回 mandate_still_valid，什麼都不寫', async () => {
    const { leaseCaseId } = await seedManaged();
    await setState(leaseCaseId, 'settling');
    asOwnerOrg(WANG);
    const rc = { kind: 'org' as const, orgId: kit.orgB, hasPracticeEntity: false, userId: newUlid(), partyId: WANG, role: 'admin' as const, requestId: 't' };
    const result = await withCaseMemberTx(rc, { caseId: leaseCaseId, action: 'case.close' }, (tx) =>
      recordSettlement(tx, { caseId: tx.caseId, method: 'external', settledOn: '2026-01-15', note: '直接呼叫', evidence: null, actorPartyId: WANG, path: 'case_member' }),
    );
    expect(result).toEqual({ ok: false, failure: { reason: 'mandate_still_valid' } });
    expect(await stateOf(leaseCaseId)).toBe('settling');
    expect(await rowsOf(kit.orgA, `SELECT id FROM org.case_settlements`)).toEqual([]);
  });

  it('releaseCase 直接呼叫：委託仍然有效時回 mandate_still_valid；不是代管租賃案件回 not_found', async () => {
    const { mandate, leaseCaseId } = await seedManaged();
    const run = (caseId: string) =>
      withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, (tx) => releaseCase(tx, caseId, { actorPartyId: TEST_PARTY_ID, by: 'host_org' }));
    expect(await run(leaseCaseId)).toEqual({ ok: false, reason: 'mandate_still_valid' });
    expect(await run(mandate.caseId)).toEqual({ ok: false, reason: 'not_found' });
    expect(await run(newUlid())).toEqual({ ok: false, reason: 'not_found' });
    expect(await stateOf(leaseCaseId)).toBe('active');
  });

  it('屋主的交易寫不到別的案件：releaseCase 只認自己的組織與案件', async () => {
    const wang = await seedManaged();
    await endMandate(wang.mandate.caseId);
    // 別的組織的案件：屋主組織脈絡下的 releaseCase 找不到（org_id 限定）
    const result = await withTx({ kind: 'org', orgId: kit.orgB, partyId: WANG }, (tx) => releaseCase(tx, wang.leaseCaseId, { actorPartyId: WANG, by: 'lessor' }));
    expect(result).toEqual({ ok: false, reason: 'not_found' });
    expect(await stateOf(wang.leaseCaseId)).toBe('active');
  });
});

// 畫面段（MIL-245、MIL-246）：案件詳情的旗標與屋主的結算讀取。
// 「委託已無效」只能在案件所在的組織脈絡內判定。沒有組織脈絡時函式回零列，會把有效的委託當成無效，
// 所以屋主的載入走 withCaseMemberTx。這一節驗證委託有效時，業者與屋主都讀到 false。
describe('案件詳情的載入：終止與結束的旗標', () => {
  type Ok = Extract<Awaited<ReturnType<typeof loadCaseDetail>>, { kind: 'ok' }>;
  const detail = async (caseId: string): Promise<Ok> => {
    const result = await loadCaseDetail(caseId);
    expect(result.kind).toBe('ok');
    return result as Ok;
  };
  const flags = async (caseId: string) => {
    const d = await detail(caseId);
    return { canTerminate: d.canTerminate, canRelease: d.canRelease, mandateEnded: d.mandateEnded };
  };

  it('委託有效：業者與屋主都讀到 mandateEnded false（屋主沒有組織脈絡時不會誤判成無效）', async () => {
    const { leaseCaseId } = await seedManaged();
    asPractice('admin');
    expect(await flags(leaseCaseId)).toEqual({ canTerminate: false, canRelease: true, mandateEnded: false });
    asOwnerOrg(WANG);
    expect(await flags(leaseCaseId)).toEqual({ canTerminate: false, canRelease: true, mandateEnded: false });
    asPractice('staff');
    expect((await detail(leaseCaseId)).mandateEnded).toBe(false);
  });

  it('委託終止後：業者與屋主都讀到 mandateEnded true；canRelease 只給業者的管理員與屋主', async () => {
    const { mandate, leaseCaseId } = await seedManaged();
    await endMandate(mandate.caseId);
    asPractice('admin');
    expect(await flags(leaseCaseId)).toEqual({ canTerminate: false, canRelease: true, mandateEnded: true });
    asPractice('staff');
    expect(await flags(leaseCaseId)).toEqual({ canTerminate: false, canRelease: false, mandateEnded: true });
    asPractice('viewer');
    expect(await flags(leaseCaseId)).toEqual({ canTerminate: false, canRelease: false, mandateEnded: true });
    asOwnerOrg(WANG);
    expect(await flags(leaseCaseId)).toEqual({ canTerminate: false, canRelease: true, mandateEnded: true });
    asOwnerOrg(WANG, 'viewer');
    expect((await detail(leaseCaseId)).mandateEnded).toBe(true);
  });

  it('委託到期（expired）與終止相同：mandateEnded true', async () => {
    const { mandate, leaseCaseId } = await seedManaged();
    await setState(mandate.caseId, 'expired');
    asPractice('admin');
    expect((await detail(leaseCaseId)).mandateEnded).toBe(true);
    asOwnerOrg(WANG);
    expect((await detail(leaseCaseId)).mandateEnded).toBe(true);
  });

  it.each(['active', 'move_out', 'settling', 'closed'])('案件在 %s：委託有效時 false，終止後 true', async (state) => {
    const { mandate, leaseCaseId } = await seedManaged();
    await setState(leaseCaseId, state);
    for (const as of [() => asPractice('admin'), () => asOwnerOrg(WANG)]) {
      as();
      expect((await detail(leaseCaseId)).mandateEnded).toBe(false);
    }
    await endMandate(mandate.caseId);
    for (const as of [() => asPractice('admin'), () => asOwnerOrg(WANG)]) {
      as();
      expect((await detail(leaseCaseId)).mandateEnded).toBe(true);
    }
  });

  it.each(['draft', 'signing', 'aborted'])('案件在 %s：沒有意義，一律 false', async (state) => {
    const { mandate, leaseCaseId } = await seedManaged();
    await endMandate(mandate.caseId);
    await setState(leaseCaseId, state);
    for (const as of [() => asPractice('admin'), () => asOwnerOrg(WANG)]) {
      as();
      expect((await detail(leaseCaseId)).mandateEnded).toBe(false);
    }
  });

  it('委託管理案件：canTerminate 給受託的管理員與委託人，終止後兩邊都收回；mandateEnded 永遠 false', async () => {
    const { mandate } = await seedManaged();
    asPractice('admin');
    expect(await flags(mandate.caseId)).toEqual({ canTerminate: true, canRelease: false, mandateEnded: false });
    asPractice('staff');
    expect((await detail(mandate.caseId)).canTerminate).toBe(false);
    asPractice('viewer');
    expect((await detail(mandate.caseId)).canTerminate).toBe(false);
    asOwnerOrg(WANG);
    expect(await flags(mandate.caseId)).toEqual({ canTerminate: true, canRelease: false, mandateEnded: false });
    await endMandate(mandate.caseId);
    for (const as of [() => asPractice('admin'), () => asOwnerOrg(WANG)]) {
      as();
      expect(await flags(mandate.caseId)).toEqual({ canTerminate: false, canRelease: false, mandateEnded: false });
    }
  });

  it('別的屋主與沒有關係的人讀不到案件，也拿不到旗標', async () => {
    const { mandate, leaseCaseId } = await seedManaged();
    await endMandate(mandate.caseId);
    asOwnerOrg(LIN);
    expect(await loadCaseDetail(leaseCaseId)).toEqual({ kind: 'not_found' });
    expect(await loadCaseDetail(mandate.caseId)).toEqual({ kind: 'not_found' });
    asParty(STRANGER);
    expect(await loadCaseDetail(leaseCaseId)).toEqual({ kind: 'forbidden' });
  });

  it('自管案件：mandateEnded false', async () => {
    await seedParties();
    const selfCase = newUlid();
    await kit.asOwner(async (db) => {
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
      await db.query(`INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title) VALUES ($1, $2, 'lease', 'active', 'self_managed', '自管案件')`, [selfCase, kit.orgA]);
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    });
    asPractice('admin');
    expect((await detail(selfCase)).mandateEnded).toBe(false);
  });
});

describe('屋主讀系統外結算（GET /api/cases/[id]/settlement 的案件成員路徑）', () => {
  const read = async (caseId: string) => {
    const res = await getSettlementRoute(getReq(), ids(caseId));
    return { status: res.status, body: await res.json() };
  };

  // canCancelPeriods（#1784）：委託已無效時，業者的寫入凍結，應收期別由屋主取消，所以是 true。畫面另看 terminationDate，沒有終止日時不顯示取消
  it('結算中而且委託已無效：屋主 canClose true，data 是 null；沒有組織脈絡的屋主也一樣', async () => {
    const { mandate, leaseCaseId } = await seedManaged();
    await setState(leaseCaseId, 'settling');
    await endMandate(mandate.caseId);
    for (const as of [() => asOwnerOrg(WANG), () => asParty(WANG)]) {
      as();
      expect(await read(leaseCaseId)).toEqual({ status: 200, body: { data: null, meta: { canClose: true, unsettledReasonRequired: false, canCancelPeriods: true, cancelForOwner: false, terminationDate: null } } });
    }
  });

  it('結算中但委託仍然有效：屋主 canClose false（委託在案件所在的組織內判定，不會誤判成無效）', async () => {
    const { leaseCaseId } = await seedManaged();
    await setState(leaseCaseId, 'settling');
    for (const as of [() => asOwnerOrg(WANG), () => asParty(WANG)]) {
      as();
      expect(await read(leaseCaseId)).toEqual({ status: 200, body: { data: null, meta: { canClose: false, unsettledReasonRequired: false, canCancelPeriods: false, cancelForOwner: false, terminationDate: null } } });
    }
  });

  it('主辦組織的路徑不變：管理員與業務人員 canClose true，viewer 讀得到但 canClose false', async () => {
    const { mandate, leaseCaseId } = await seedManaged();
    await setState(leaseCaseId, 'settling');
    await endMandate(mandate.caseId);
    for (const [role, canClose] of [['admin', true], ['staff', true], ['viewer', false]] as const) {
      asPractice(role);
      expect(await read(leaseCaseId)).toEqual({ status: 200, body: { data: null, meta: { canClose, unsettledReasonRequired: false, canCancelPeriods: false, cancelForOwner: false, terminationDate: null } } });
    }
  });

  it('結算中，委託仍然有效：主辦組織 admin 與 staff 的 canCancelPeriods 是 true，viewer 是 false；屋主一律 false（#1182）', async () => {
    const { leaseCaseId } = await seedManaged();
    await setState(leaseCaseId, 'settling');
    for (const [role, canCancelPeriods] of [['admin', true], ['staff', true], ['viewer', false]] as const) {
      asPractice(role);
      expect((await read(leaseCaseId)).body.meta).toMatchObject({ canCancelPeriods });
    }
    asOwnerOrg(WANG);
    expect((await read(leaseCaseId)).body.meta).toMatchObject({ canCancelPeriods: false });
  });

  it('委託範圍不含收租：主辦組織 admin 的 canCancelPeriods 是 false，POST cancel-periods 也拒絕（#1182）', async () => {
    const { leaseCaseId } = await seedManaged(['repair', 'handover']);
    await setState(leaseCaseId, 'settling');
    asPractice('admin');
    expect((await read(leaseCaseId)).body.meta).toMatchObject({ canCancelPeriods: false });
    expect(await snap(await postCancelPeriods(jsonReq('POST', { terminationDate: '2026-12-10' }), ids(leaseCaseId)))).toEqual(NOT_FOUND);
  });

  it('屋主讀到案件的終止日（提前終止才有值，#1182）', async () => {
    const { mandate, leaseCaseId } = await seedManaged();
    await setState(leaseCaseId, 'settling');
    await endMandate(mandate.caseId);
    await kit.asOwner(async (db) => {
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
      await db.query(
        `INSERT INTO org.case_events (id, org_id, case_id, type, from_state, to_state, payload, occurred_at)
         VALUES ($1, $2, $3, 'move_out_started', 'active', 'move_out', $4::jsonb, now())`,
        [newUlid(), kit.orgA, leaseCaseId, JSON.stringify({ endReason: 'early_termination', terminationDate: '2026-12-10' })],
      );
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    });
    // 委託已無效：由屋主取消應收期別（#1784）
    asOwnerOrg(WANG);
    expect((await read(leaseCaseId)).body.meta).toMatchObject({ canCancelPeriods: true, terminationDate: '2026-12-10' });
    asParty(WANG);
    expect((await read(leaseCaseId)).body.meta).toMatchObject({ canCancelPeriods: true, terminationDate: '2026-12-10' });
  });

  it.each(['active', 'move_out', 'closed'])('案件在 %s：屋主讀到的是 404，與案件不存在相同', async (state) => {
    const { mandate, leaseCaseId } = await seedManaged();
    await endMandate(mandate.caseId);
    await setState(leaseCaseId, state);
    asOwnerOrg(WANG);
    expect(await snap(await getSettlementRoute(getReq(), ids(leaseCaseId)))).toEqual(NOT_FOUND);
  });

  it('承租人、別的屋主、無關的人、屋主的 viewer、營運者、不存在的案件都是 404', async () => {
    const { mandate, leaseCaseId, tenantPartyId } = await seedManaged();
    await setState(leaseCaseId, 'settling');
    await endMandate(mandate.caseId);
    for (const as of [
      () => asParty(tenantPartyId),
      () => asOwnerOrg(tenantPartyId),
      () => asOwnerOrg(LIN),
      () => asParty(STRANGER),
      () => asOwnerOrg(WANG, 'viewer'),
      () => actAsContext({ kind: 'operator', userId: newUlid(), partyId: newUlid(), requestId: 't' }),
    ]) {
      as();
      expect(await snap(await getSettlementRoute(getReq(), ids(leaseCaseId)))).toEqual(NOT_FOUND);
    }
    asOwnerOrg(WANG);
    expect(await snap(await getSettlementRoute(getReq(), ids(newUlid())))).toEqual(NOT_FOUND);
  });

  it('委託管理案件的委託人讀結算是 404（結算只有代管租賃案件的屋主）', async () => {
    const { mandate } = await seedManaged();
    asOwnerOrg(WANG);
    expect(await snap(await getSettlementRoute(getReq(), ids(mandate.caseId)))).toEqual(NOT_FOUND);
  });

  it('屋主結案後：結算紀錄與證明檔仍然讀不到', async () => {
    const { mandate, leaseCaseId } = await seedManaged();
    await setState(leaseCaseId, 'settling');
    await endMandate(mandate.caseId);
    asOwnerOrg(WANG);
    expect((await postSettlement(jsonReq('POST', SETTLE_BODY), ids(leaseCaseId))).status).toBe(201);
    expect(await snap(await getSettlementRoute(getReq(), ids(leaseCaseId)))).toEqual(NOT_FOUND);
  });
});
