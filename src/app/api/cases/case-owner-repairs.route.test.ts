import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { findOrCreateParty, insertCaseMember } from '@/lib/case-store';
import { attachValidMandate } from '@/lib/case-store/entry-test-kit';
import { withTx } from '@/lib/pg/database';
import { actAs, actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import type { OrgTx } from '@/lib/pg/with-tx';
import { GET as getList } from './[id]/repairs/route';
import { POST as hostTransition } from './[id]/repairs/[repairId]/transition/route';
import { POST as ownerTransition } from '../owner/cases/[id]/repairs/[repairId]/transition/route';
import { POST as tenantReport } from '../tenant/cases/[id]/repairs/route';

// 代管案件由屋主處理時，屋主處理同一筆修繕紀錄（#1080，R3）。接縫是 route handler 的回應。
// 誰處理：委託有效、範圍含修繕、業者符合代操作條件時是業者，其餘（範圍不含修繕、委託無效、業者不符條件）是屋主（民法第 429 條第 1 項）。
// 連線是 PGlite 的 app_rw，RLS、觸發器與 authorize() 都生效。屋主在 orgB，案件與業者在 orgA。
// 三件事：
// 1. 承租人報修時通知送到屋主（屋主處理的三種情況），業者處理與自管時照舊通知業者。
// 2. 屋主能把修繕紀錄往前推進，完成時必填費用與付款方，寫稽核（執行者是屋主本人）。業者處理時屋主不能寫。
// 3. 跨組織滲透：別的組織、別的案件的出租人、承租人、自管案件都寫不進，回應與案件不存在逐位元相同。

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
  actAs(kit.orgA);
});

const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const PAST = new Date('2026-01-01T00:00:00.000Z');
const NOT_FOUND = { status: 404, body: JSON.stringify({ error: '案件不存在' }) };
const snap = async (res: Response) => ({ status: res.status, body: await res.text() });
const ids = (id: string) => ({ params: Promise.resolve({ id }) });
const rec = (id: string, repairId: string) => ({ params: Promise.resolve({ id, repairId }) });
const jsonReq = (method: string, payload?: unknown) =>
  new NextRequest('http://localhost/api/x', { method, headers: { 'content-type': 'application/json' }, body: payload === undefined ? undefined : JSON.stringify(payload) });
const getReq = () => new NextRequest('http://localhost/api/x', { method: 'GET' });

const inOrg = <T,>(orgId: string, fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId }, fn);
const asOrg = (orgId: string, partyId: string) =>
  actAsContext({ kind: 'org', orgId, hasPracticeEntity: false, userId: TEST_USER_ID, partyId, role: 'admin', requestId: 't' });
const asTenant = (partyId: string) => actAsContext({ kind: 'party', userId: TEST_USER_ID, partyId, requestId: 't' });

type Mandate = 'no_repair' | 'full' | 'none';

/** 讓屋主 party 成為 orgB 的成員（有帳號與組織成員資格）。通知寫進出租人所屬的組織，要靠這個找到收件人。 */
async function joinOrgB(partyId: string): Promise<void> {
  const userId = newUlid();
  await kit.asOwner(async (db) => {
    await db.query('INSERT INTO control.users (id, party_id) VALUES ($1, $2)', [userId, partyId]);
    await db.query(`INSERT INTO control.org_memberships (id, org_id, user_id, role) VALUES ($1, $2, $3, 'admin')`, [newUlid(), kit.orgB, userId]);
  });
}

/** 讓代管業者不符代操作條件：專任管理人員的任職失效，沒有可簽章的人（ADR-0023 決議 7 第 4 點）。 */
const lapseManager = () =>
  kit.asOwner((db) => db.query(`UPDATE registry.practitioner_employments SET state = 'lapsed', ended_on = '2026-02-01' WHERE certificate_kind = 'rental_housing_manager'`));

interface Seeded {
  caseId: string;
  ownerParty: string;
  lesseeParty: string;
  unitId: string | null;
}

/**
 * orgA（代管業者）的代管租賃案件。屋主 ownerParty 是出租人（lessor）成員，承租人是 lessee 成員。
 * mandate：no_repair 是有效的委託、範圍不含修繕；full 是範圍含修繕；none 是沒有委託。
 * businessType 傳 self_managed 時是自管案件（用來證明屋主的路徑只開給代管案件）。
 */
async function seedManaged(opts: { mandate?: Mandate; businessType?: 'managed' | 'self_managed'; ownerHasOrg?: boolean } = {}): Promise<Seeded> {
  const caseId = newUlid();
  const ownerParty = newUlid();
  const businessType = opts.businessType ?? 'managed';
  let lesseeParty = '';
  await inOrg(kit.orgA, async (tx) => {
    await tx.query(`INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title) VALUES ($1, $2, 'lease', 'active', $3, '某某路 3 樓')`, [caseId, kit.orgA, businessType]);
    await tx.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, '屋主') ON CONFLICT DO NOTHING`, [ownerParty, `owner-${ownerParty.toLowerCase()}@example.com`]);
    await tx.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'host-staff@example.com', '業者人員') ON CONFLICT DO NOTHING`, [TEST_PARTY_ID]);
    await insertCaseMember(tx, caseId, { partyId: ownerParty, relation: 'lessor' }, PAST);
    lesseeParty = await findOrCreateParty(tx, 'lessee@example.com', '承租人');
    await insertCaseMember(tx, caseId, { partyId: lesseeParty, relation: 'lessee' }, PAST);
  });
  if (opts.ownerHasOrg !== false) await joinOrgB(ownerParty);
  let unitId: string | null = null;
  if (businessType === 'managed' && opts.mandate !== 'none') {
    const scopes = opts.mandate === 'full' ? ['repair', 'handover', 'rent_collection', 'deposit_management'] : ['handover', 'rent_collection', 'deposit_management'];
    unitId = (await attachValidMandate(kit, { practiceOrgId: kit.orgA, leaseCaseId: caseId, scopes })).granted.unitId;
  }
  return { caseId, ownerParty, lesseeParty, unitId };
}

/** 直接寫一筆已報修的紀錄（承租人報修的結果），不經通知。 */
async function insertReported(s: Seeded): Promise<string> {
  const id = newUlid();
  await inOrg(kit.orgA, (tx) =>
    tx.query(
      `INSERT INTO org.repair_records (id, org_id, case_id, rental_unit_id, reporter_party_id, reporter_relation, description, created_by_party_id)
       VALUES ($1, $2, $3, $5, $4, 'lessee', '水龍頭漏水', $4)`,
      [id, kit.orgA, s.caseId, s.lesseeParty, s.unitId],
    ),
  );
  return id;
}

const stateOf = (repairId: string) => inOrg(kit.orgA, async (tx) => (await tx.query<{ state: string }>(`SELECT state FROM org.repair_records WHERE id = $1`, [repairId])).rows[0].state);
/** 報修的站內通知（kind 是 repair.reported）。組織裡別種通知（例如物件成立）不算。 */
const notificationsOf = (orgId: string) =>
  inOrg(orgId, async (tx) => (await tx.query<{ kind: string; title: string; body: string; link_path: string | null; recipient_party_id: string | null }>(`SELECT kind, title, body, link_path, recipient_party_id FROM org.notifications WHERE kind = 'repair.reported' ORDER BY id`)).rows);
const auditOf = () =>
  inOrg(kit.orgA, async (tx) => (await tx.query<{ action: string; payload: Record<string, unknown> }>(`SELECT action, payload FROM audit.events WHERE action LIKE 'repair.%' ORDER BY seq`)).rows);

const ownerPost = (caseId: string, repairId: string, body: unknown) => ownerTransition(jsonReq('POST', body), rec(caseId, repairId));

describe('承租人報修的通知：範圍不含修繕送屋主，其餘照舊送業者', () => {
  async function report(s: Seeded): Promise<string> {
    asTenant(s.lesseeParty);
    const res = await tenantReport(jsonReq('POST', { description: '水龍頭漏水' }), ids(s.caseId));
    expect(res.status).toBe(201);
    actAs(kit.orgA);
    return (await json(res)).data.record.id as string;
  }
  const createAudit = async () => (await auditOf()).filter((a) => a.action === 'repair.create').map((a) => a.payload.notifiedTo);

  it('範圍不含修繕：出租人在自己的組織收到固定內容的站內通知，業者不收；通知不含報修內容與個資；稽核記送給屋主', async () => {
    const s = await seedManaged({ mandate: 'no_repair' });
    const recordId = await report(s);
    const owner = await notificationsOf(kit.orgB);
    expect(owner).toEqual([
      expect.objectContaining({ kind: 'repair.reported', title: '有一筆新的報修', body: '承租人報修，請查看。', link_path: `/owner/cases/${s.caseId}?repair=${recordId}`, recipient_party_id: s.ownerParty }),
    ]);
    expect(JSON.stringify(owner)).not.toContain('水龍頭漏水');
    expect(JSON.stringify(owner)).not.toContain('lessee@example.com');
    expect(await notificationsOf(kit.orgA)).toEqual([]);
    expect(await createAudit()).toEqual(['owner']);
  });

  it('範圍含修繕而且業者符合代操作條件：業者處理，照舊通知業者，屋主不收', async () => {
    const s = await seedManaged({ mandate: 'full' });
    await report(s);
    expect(await notificationsOf(kit.orgB)).toEqual([]);
    expect(await notificationsOf(kit.orgA)).toHaveLength(1);
    expect(await createAudit()).toEqual(['host']);
  });

  it('範圍含修繕但業者沒有可簽章的專任管理人員：業者不能代操作，由屋主處理，通知送屋主', async () => {
    const s = await seedManaged({ mandate: 'full' });
    await lapseManager();
    await report(s);
    expect(await notificationsOf(kit.orgB)).toHaveLength(1);
    expect(await notificationsOf(kit.orgA)).toEqual([]);
    expect(await createAudit()).toEqual(['owner']);
  });

  it('委託無效（沒有有效的委託）：由屋主（出租人）處理，通知送屋主', async () => {
    const s = await seedManaged({ mandate: 'none' });
    await report(s);
    expect(await notificationsOf(kit.orgB)).toHaveLength(1);
    expect(await notificationsOf(kit.orgA)).toEqual([]);
  });

  it('出租人沒有任何組織成員資格（找不到收件人）：退回通知業者，報修不會沒人收到', async () => {
    const s = await seedManaged({ mandate: 'no_repair', ownerHasOrg: false });
    await report(s);
    expect(await notificationsOf(kit.orgB)).toEqual([]);
    expect(await notificationsOf(kit.orgA)).toHaveLength(1);
    expect(await createAudit()).toEqual(['host']);
  });

  it('自管案件：照舊通知主辦組織', async () => {
    const s = await seedManaged({ businessType: 'self_managed' });
    await report(s);
    expect(await notificationsOf(kit.orgB)).toEqual([]);
    expect(await notificationsOf(kit.orgA)).toHaveLength(1);
    expect(await createAudit()).toEqual(['host']);
  });
});

describe('屋主處理修繕紀錄（範圍不含修繕）', () => {
  it('屋主讀得到紀錄，meta.canOwnerHandle 為真，讀不到內部備註；業者的 meta 不變', async () => {
    const s = await seedManaged({ mandate: 'no_repair' });
    await insertReported(s);
    asOrg(kit.orgB, s.ownerParty);
    const body = await json(await getList(getReq(), ids(s.caseId)));
    expect(body.meta).toEqual({ canManage: false, canForward: false, canOwnerHandle: true });
    expect(body.data).toHaveLength(1);
    expect(body.data[0].internalNotes).toBeNull();
    asOrg(kit.orgA, TEST_PARTY_ID);
    expect((await json(await getList(getReq(), ids(s.caseId)))).meta).toEqual({ canManage: false, canForward: true, canOwnerHandle: false });
  });

  it('屋主依序開始處理、完成：同一筆紀錄往前，完成時寫費用與付款方，稽核標示屋主', async () => {
    const s = await seedManaged({ mandate: 'no_repair' });
    const repairId = await insertReported(s);
    asOrg(kit.orgB, s.ownerParty);
    const started = await ownerPost(s.caseId, repairId, { type: 'start' });
    expect(started.status).toBe(200);
    const startedBody = await json(started);
    expect(startedBody.data.record).toMatchObject({ id: repairId, state: 'in_progress', handlerPartyId: s.ownerParty });
    expect(startedBody.data.internalNotes).toBeNull();

    const done = await ownerPost(s.caseId, repairId, { type: 'complete', cost: 3200, payer: 'owner', repairedBy: '甲水電' });
    expect(done.status).toBe(200);
    expect((await json(done)).data.record).toMatchObject({ id: repairId, state: 'completed', cost: 3200, payer: 'owner', repairedBy: '甲水電' });
    expect(await stateOf(repairId)).toBe('completed');
    expect((await auditOf()).map((a) => [a.action, a.payload])).toEqual([
      ['repair.start', expect.objectContaining({ caseId: s.caseId, byOwner: true })],
      ['repair.complete', expect.objectContaining({ caseId: s.caseId, cost: 3200, payer: 'owner', byOwner: true })],
    ]);
    // 稽核的執行者是屋主本人（party），不是業者
    const actors = await kit.asAudit(async (db) => (await db.query<{ actor_type: string; actor_id: string }>(`SELECT actor_type, actor_id FROM audit.events WHERE action IN ('repair.start', 'repair.complete')`)).rows);
    expect(actors).toEqual([
      { actor_type: 'party', actor_id: s.ownerParty },
      { actor_type: 'party', actor_id: s.ownerParty },
    ]);
    // 屋主不是代操作：稽核沒有 onBehalf
    expect((await auditOf()).some((a) => 'onBehalf' in a.payload)).toBe(false);
  });

  it('費用 0 合法；缺費用、缺付款方、付款方不認得都回 422，紀錄不動', async () => {
    const s = await seedManaged({ mandate: 'no_repair' });
    const repairId = await insertReported(s);
    asOrg(kit.orgB, s.ownerParty);
    expect((await ownerPost(s.caseId, repairId, { type: 'complete', payer: 'owner' })).status).toBe(422);
    expect((await ownerPost(s.caseId, repairId, { type: 'complete', cost: 0 })).status).toBe(422);
    expect((await ownerPost(s.caseId, repairId, { type: 'complete', cost: 100, payer: 'nobody' })).status).toBe(422);
    expect((await ownerPost(s.caseId, repairId, { type: 'complete', cost: -1, payer: 'owner' })).status).toBe(422);
    expect(await stateOf(repairId)).toBe('reported');
    expect((await ownerPost(s.caseId, repairId, { type: 'complete', cost: 0, payer: 'owner' })).status).toBe(200);
  });

  // #1521 第 6 項：屋主的路徑和業者的路徑共用 transitionRepair 的「完成日不得早於報修日」檢查
  it('完成日早於報修日回 422（completed_before_reported），紀錄不動', async () => {
    const s = await seedManaged({ mandate: 'no_repair' });
    const repairId = await insertReported(s);
    asOrg(kit.orgB, s.ownerParty);
    const res = await ownerPost(s.caseId, repairId, { type: 'complete', cost: 100, payer: 'owner', completedOn: '2000-01-01' });
    expect(res.status).toBe(422);
    expect((await json(res)).code).toBe('completed_before_reported');
    expect(await stateOf(repairId)).toBe('reported');
  });

  it('屋主取消未完成的紀錄；已完成、已取消後不能再改，狀態不能倒退', async () => {
    const s = await seedManaged({ mandate: 'no_repair' });
    const cancelled = await insertReported(s);
    const done = await insertReported(s);
    asOrg(kit.orgB, s.ownerParty);
    expect((await ownerPost(s.caseId, cancelled, { type: 'cancel', reason: '承租人自行處理' })).status).toBe(200);
    expect(await stateOf(cancelled)).toBe('cancelled');
    expect((await ownerPost(s.caseId, cancelled, { type: 'start' })).status).toBe(409);
    expect((await ownerPost(s.caseId, done, { type: 'complete', cost: 0, payer: 'owner' })).status).toBe(200);
    expect((await ownerPost(s.caseId, done, { type: 'cancel' })).status).toBe(409);
    expect((await ownerPost(s.caseId, done, { type: 'start' })).status).toBe(409);
    expect(await stateOf(cancelled)).toBe('cancelled');
    expect(await stateOf(done)).toBe('completed');
  });

  it('不認得的請求本文回 400，紀錄不動', async () => {
    const s = await seedManaged({ mandate: 'no_repair' });
    const repairId = await insertReported(s);
    asOrg(kit.orgB, s.ownerParty);
    expect((await ownerPost(s.caseId, repairId, { type: 'reopen' })).status).toBe(400);
    expect((await ownerPost(s.caseId, repairId, {})).status).toBe(400);
    expect(await stateOf(repairId)).toBe('reported');
  });

  it('紀錄不存在、ID 格式不對：與案件不存在同一個回應', async () => {
    const s = await seedManaged({ mandate: 'no_repair' });
    asOrg(kit.orgB, s.ownerParty);
    expect((await ownerPost(s.caseId, newUlid(), { type: 'start' })).status).toBe(404);
    expect(await snap(await ownerPost('not-a-ulid', newUlid(), { type: 'start' }))).toEqual(NOT_FOUND);
  });
});

describe('屋主不能寫入的情況（逐位元與案件不存在相同）', () => {
  it('範圍含修繕而且業者符合代操作條件：屋主不能寫，業者處理', async () => {
    const s = await seedManaged({ mandate: 'full' });
    const repairId = await insertReported(s);
    asOrg(kit.orgB, s.ownerParty);
    for (const body of [{ type: 'start' }, { type: 'cancel' }, { type: 'complete', cost: 0, payer: 'owner' }]) {
      expect(await snap(await ownerPost(s.caseId, repairId, body))).toEqual(NOT_FOUND);
    }
    expect(await stateOf(repairId)).toBe('reported');
    expect((await json(await getList(getReq(), ids(s.caseId)))).meta.canOwnerHandle).toBe(false);
    // 業者在範圍含修繕時照舊能處理
    asOrg(kit.orgA, TEST_PARTY_ID);
    expect((await hostTransition(jsonReq('POST', { type: 'start' }), rec(s.caseId, repairId))).status).toBe(200);
  });

  it('範圍不含修繕：業者照舊只能讀，不能處理', async () => {
    const s = await seedManaged({ mandate: 'no_repair' });
    const repairId = await insertReported(s);
    asOrg(kit.orgA, TEST_PARTY_ID);
    expect((await getList(getReq(), ids(s.caseId))).status).toBe(200);
    expect(await snap(await hostTransition(jsonReq('POST', { type: 'start' }), rec(s.caseId, repairId)))).toEqual(NOT_FOUND);
    expect(await stateOf(repairId)).toBe('reported');
  });

  it('委託無效（沒有有效的委託）：業者不能代操作，屋主能處理', async () => {
    const s = await seedManaged({ mandate: 'none' });
    const repairId = await insertReported(s);
    asOrg(kit.orgB, s.ownerParty);
    expect((await json(await getList(getReq(), ids(s.caseId)))).meta.canOwnerHandle).toBe(true);
    expect((await ownerPost(s.caseId, repairId, { type: 'start' })).status).toBe(200);
    expect(await stateOf(repairId)).toBe('in_progress');
  });

  it('範圍含修繕但業者沒有可簽章的專任管理人員：屋主能處理；業者不能', async () => {
    const s = await seedManaged({ mandate: 'full' });
    await lapseManager();
    const repairId = await insertReported(s);
    asOrg(kit.orgA, TEST_PARTY_ID);
    expect(await snap(await hostTransition(jsonReq('POST', { type: 'start' }), rec(s.caseId, repairId)))).toEqual(NOT_FOUND);
    asOrg(kit.orgB, s.ownerParty);
    expect((await ownerPost(s.caseId, repairId, { type: 'start' })).status).toBe(200);
  });

  it('自管案件：出租人在別的組織也不能走屋主的路徑（路徑只開給代管案件）', async () => {
    const s = await seedManaged({ businessType: 'self_managed' });
    const repairId = await insertReported(s);
    asOrg(kit.orgB, s.ownerParty);
    expect(await snap(await ownerPost(s.caseId, repairId, { type: 'start' }))).toEqual(NOT_FOUND);
    expect(await stateOf(repairId)).toBe('reported');
  });

  it('跨組織滲透：別的組織的人、不是案件成員的人、別案件的出租人、承租人都寫不進', async () => {
    const s = await seedManaged({ mandate: 'no_repair' });
    const other = await seedManaged({ mandate: 'no_repair' });
    const repairId = await insertReported(s);
    const outsider = newUlid();
    await inOrg(kit.orgA, (tx) => tx.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'outsider@example.com', '外人')`, [outsider]));
    const attempts: Array<[string, () => void]> = [
      ['別組織的非成員', () => asOrg(kit.orgB, outsider)],
      ['別案件的出租人', () => asOrg(kit.orgB, other.ownerParty)],
      ['承租人（party 脈絡）', () => asTenant(s.lesseeParty)],
      ['業者的人員', () => asOrg(kit.orgA, TEST_PARTY_ID)],
    ];
    for (const [label, act] of attempts) {
      act();
      expect({ label, ...(await snap(await ownerPost(s.caseId, repairId, { type: 'start' }))) }).toEqual({ label, ...NOT_FOUND });
    }
    expect(await stateOf(repairId)).toBe('reported');
    expect(await auditOf()).toEqual([]);
  });

  it('案件結案後屋主不能寫', async () => {
    const s = await seedManaged({ mandate: 'no_repair' });
    const repairId = await insertReported(s);
    await inOrg(kit.orgA, (tx) => tx.query(`UPDATE org.cases SET state = 'closed' WHERE id = $1`, [s.caseId]));
    asOrg(kit.orgB, s.ownerParty);
    expect(await snap(await ownerPost(s.caseId, repairId, { type: 'start' }))).toEqual(NOT_FOUND);
  });

  it('「已轉知屋主」的紀錄不能改狀態（409）', async () => {
    const s = await seedManaged({ mandate: 'no_repair' });
    const id = newUlid();
    await inOrg(kit.orgA, (tx) =>
      tx.query(
        `INSERT INTO org.repair_records (id, org_id, case_id, rental_unit_id, record_kind, reporter_party_id, reporter_relation, description, lessor_notified_on, created_by_party_id)
         VALUES ($1, $2, $3, $5, 'forwarded_to_owner', $4, 'host', '已轉知', '2026-11-20', $4)`,
        [id, kit.orgA, s.caseId, TEST_PARTY_ID, s.unitId],
      ),
    );
    asOrg(kit.orgB, s.ownerParty);
    expect((await ownerPost(s.caseId, id, { type: 'start' })).status).toBe(409);
  });
});
