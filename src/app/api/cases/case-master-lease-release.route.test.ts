import { LINK_CASE_SQL } from '@/lib/case-store/link-sql';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadCaseDetail } from '@/lib/case-detail-load';
import { listUnitCaseHistory } from '@/lib/case-history';
import { grantPropertyToPractice, seedPracticeOrg, type GrantedProperty } from '@/lib/case-store/entry-test-kit';
import { masterLeaseReleasable, releaseCase } from '@/lib/case-store';
import { withTx } from '@/lib/pg/database';
import { actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import type { OrgTx } from '@/lib/pg/with-tx';
import type { OrgRole } from '@/lib/request-context';
import { POST as createContract } from '../contracts/route';
import { POST as postRelease } from './[id]/release/route';

// 屋主記錄包租案件結束（MIL-257 資料段，安全相關）。接縫是 POST /api/cases/[id]/release 的 response 與案件詳情的載入旗標。
// 連線是 PGlite 的 app_rw，RLS、觸發器與 authorize() 都生效。甲組織（kit.orgA）是包租業者，乙組織（kit.orgB）是屋主（王大明）。
// 條件：租期已過、這個物件沒有進行中的轉租、案件有來源申請。拒絕的回應必須與案件不存在逐位元相同（P0-02 AC1）。
// 日期一律相對今天算，不寫死年份（MIL-231 守門）。

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());

const OWNER = newUlid();
const OTHER_OWNER = newUlid();
const TENANT = newUlid();

beforeEach(async () => {
  await kit.reset();
  await seedPracticeOrg(kit, { orgId: kit.orgA });
  await kit.asOwner(async (db) => {
    await db.query(
      `INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'owner-wang@example.com', '王大明'), ($2, 'owner-lin@example.com', '林小姐'), ($3, 'tenant@example.com', '承租人') ON CONFLICT DO NOTHING`,
      [OWNER, OTHER_OWNER, TENANT],
    );
  });
});

const ids = (id: string) => ({ params: Promise.resolve({ id }) });
const jsonReq = (payload?: unknown) =>
  new NextRequest('http://localhost/api/x', { method: 'POST', headers: { 'content-type': 'application/json' }, body: payload === undefined ? undefined : JSON.stringify(payload) });
const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const snap = async (res: Response) => ({ status: res.status, body: await res.text() });
const NOT_FOUND = { status: 404, body: JSON.stringify({ error: '案件不存在' }) };

/** 台北今天加減幾天，YYYY-MM-DD。 */
const taipeiDay = (offsetDays = 0): string => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei' }).format(new Date(Date.now() + offsetDays * 86_400_000));

const asPractice = (role: OrgRole = 'admin') =>
  actAsContext({ kind: 'org', orgId: kit.orgA, hasPracticeEntity: true, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role, requestId: 't' });
const asOwnerOrg = (partyId: string = OWNER, role: OrgRole = 'admin') =>
  actAsContext({ kind: 'org', orgId: kit.orgB, hasPracticeEntity: false, userId: newUlid(), partyId, role, requestId: 't' });
const asParty = (partyId: string) => actAsContext({ kind: 'party', userId: newUlid(), partyId, requestId: 't' });

const inA = <T>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, fn);
const rowsOfA = <T>(sql: string, params: unknown[] = []) => inA(async (tx) => (await tx.query<T>(sql, params)).rows);
const stateOf = async (caseId: string) => (await rowsOfA<{ state: string }>('SELECT state FROM org.cases WHERE id = $1', [caseId]))[0].state;
const caseEvents = (caseId: string) =>
  rowsOfA<{ type: string; payload: Record<string, unknown>; actor_party_id: string | null; from_state: string; to_state: string }>(
    `SELECT type, payload, actor_party_id, from_state, to_state FROM org.case_events WHERE case_id = $1 ORDER BY occurred_at, id`,
    [caseId],
  );
const auditRows = (action: string) => rowsOfA<{ payload: Record<string, unknown> }>(`SELECT payload FROM audit.events WHERE action = $1 ORDER BY seq`, [action]);
const counts = async (caseId: string) => ({
  events: (await caseEvents(caseId)).length,
  audit: (await rowsOfA(`SELECT seq FROM audit.events`)).length,
  members: (await rowsOfA(`SELECT id FROM org.case_members WHERE case_id = $1`, [caseId])).length,
});
const requestCaseState = async (caseId: string) => (await kit.asOwner(async (db) => (await db.query<{ state: string }>('SELECT state FROM registry.request_cases WHERE case_id = $1', [caseId])).rows))[0]?.state;

const release = (caseId: string) => postRelease(jsonReq(), ids(caseId));

interface Master {
  caseId: string;
  granted: GrantedProperty;
}

/**
 * 業者因為已接受的包租申請建包租案件（屋主是 lessor，來源申請有值），再用 SQL 推到指定的狀態與租期。
 * 租期預設昨天結束（已過）。`leaseEnd: null` 是沒填租期。
 */
async function seedMaster(options: { state?: string; leaseEnd?: string | null } = {}): Promise<Master> {
  const granted = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'master_lease', submittedByPartyId: OWNER });
  asPractice();
  const res = await createContract(new NextRequest('http://localhost/api/contracts', { method: 'POST', body: JSON.stringify({ property_id: granted.propertyId, case_kind: 'master_lease', request_id: granted.requestId }) }));
  expect(res.status).toBe(201);
  const caseId = ((await json(res)).data as { case_id: string }).case_id;
  await patchCase(caseId, options.state ?? 'active', options.leaseEnd === undefined ? taipeiDay(-1) : options.leaseEnd);
  return { caseId, granted };
}

async function patchCase(caseId: string, state: string, leaseEnd: string | null): Promise<void> {
  await kit.asOwner(async (db) => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
    await db.query(`UPDATE org.cases SET state = $2, term_end = $3 WHERE id = $1`, [caseId, state, leaseEnd]);
    await db.query(`SELECT set_config('app.org_id', '', false)`);
  });
}

/** 沒有來源申請的舊包租案件：lessor 是業者自己的人員。 */
async function seedLegacyMaster(): Promise<string> {
  const caseId = newUlid();
  await kit.asOwner(async (db) => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
    await db.query(`INSERT INTO org.cases (id, org_id, state, case_kind, title, term_end) VALUES ($1, $2, 'active', 'master_lease', '舊包租案件', $3)`, [caseId, kit.orgA, taipeiDay(-1)]);
    await db.query(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation) VALUES ($1, $2, $3, $4, 'lessor')`, [newUlid(), kit.orgA, caseId, TEST_PARTY_ID]);
    await db.query(`SELECT set_config('app.org_id', '', false)`);
  });
  return caseId;
}

/** 轉租案件。`linkedMaster` 沒帶時是沒有連結的舊轉租案件，`unitId` 帶包租案件的租賃單位。 */
async function seedSublease(state: string, options: { linkedMaster?: string; unitId?: string | null } = {}): Promise<string> {
  const caseId = newUlid();
  await inA(async (tx) => {
    await tx.query(`INSERT INTO org.cases (id, org_id, state, case_kind, rental_unit_id, title) VALUES ($1, $2, $3, 'sublease', $4, '轉租案件')`, [
      caseId,
      kit.orgA,
      state,
      options.unitId ?? null,
    ]);
    if (options.linkedMaster) await tx.query(LINK_CASE_SQL, [caseId, 'sublet_under', options.linkedMaster]);
  });
  return caseId;
}

describe('屋主記錄包租案件結束：條件成立', () => {
  it('租期已過、沒有轉租：200，案件已結案，事件是 closed 加 via=owner_release，稽核一筆 case.release，沒有 unsettled_close', async () => {
    const { caseId } = await seedMaster();
    asOwnerOrg();
    const res = await release(caseId);
    expect({ status: res.status, body: await json(res) }).toEqual({ status: 200, body: { data: { state: 'closed' } } });
    expect(await stateOf(caseId)).toBe('closed');
    const closed = (await caseEvents(caseId)).filter((e) => e.type === 'closed');
    expect(closed).toHaveLength(1);
    expect(closed[0]).toMatchObject({ payload: { via: 'owner_release' }, actor_party_id: OWNER, from_state: 'active', to_state: 'closed' });
    expect((await caseEvents(caseId)).some((e) => e.type === 'handed_over')).toBe(false);
    expect((await auditRows('case.release')).map((a) => a.payload)).toEqual([{ by: 'lessor' }]);
    expect(await auditRows('case.unsettled_close')).toEqual([]);
    // 來源申請的鏡像列同步成已結案
    expect(await requestCaseState(caseId)).toBe('closed');
  });

  it('結束原因寫進租賃單位的履歷（#1039）：屋主記錄結束此案件，屋主在履歷看得到包租與原因', async () => {
    const { caseId, granted } = await seedMaster();
    asOwnerOrg();
    expect((await release(caseId)).status).toBe(200);
    const history = await withTx({ kind: 'org', orgId: kit.orgB, partyId: OWNER }, (tx) => listUnitCaseHistory(tx, granted.unitId));
    expect(history).toEqual([expect.objectContaining({ caseId: null, caseKind: 'master_lease', periodEnd: taipeiDay(-1), endReason: 'owner_release', endReasonText: null })]);
  });

  it('沒有組織脈絡的屋主（party 脈絡）也能結束', async () => {
    const { caseId } = await seedMaster();
    asParty(OWNER);
    expect((await release(caseId)).status).toBe(200);
    expect(await stateOf(caseId)).toBe('closed');
  });

  it.each(['active', 'move_out', 'settling'])('%s 能結束', async (state) => {
    const { caseId } = await seedMaster({ state });
    asOwnerOrg();
    expect((await release(caseId)).status).toBe(200);
    expect(await stateOf(caseId)).toBe('closed');
    expect((await caseEvents(caseId)).find((e) => e.type === 'closed')).toMatchObject({ from_state: state, to_state: 'closed' });
  });

  it('結束後屋主與業者仍讀得到案件（唯讀），重複送出是 409 wrong_state，不寫第二筆事件與稽核', async () => {
    const { caseId } = await seedMaster();
    asOwnerOrg();
    expect((await release(caseId)).status).toBe(200);
    const before = await counts(caseId);
    for (const as of [() => asOwnerOrg(), () => asParty(OWNER)]) {
      as();
      const again = await release(caseId);
      expect({ status: again.status, code: (await json(again)).code }).toEqual({ status: 409, code: 'wrong_state' });
    }
    expect(await counts(caseId)).toEqual(before);
    expect((await auditRows('case.release')).length).toBe(1);
    expect((await caseEvents(caseId)).filter((e) => e.type === 'closed')).toHaveLength(1);
  });
});

describe('租期：最後一天當天還沒過，隔天起才能結束；沒填租期擋下', () => {
  it('租期最後一天是今天：409 master_lease_term_not_ended，什麼都沒有寫', async () => {
    const { caseId } = await seedMaster({ leaseEnd: taipeiDay(0) });
    const before = await counts(caseId);
    asOwnerOrg();
    const res = await release(caseId);
    expect({ status: res.status, code: (await json(res)).code }).toEqual({ status: 409, code: 'master_lease_term_not_ended' });
    expect(await stateOf(caseId)).toBe('active');
    expect(await counts(caseId)).toEqual(before);
  });

  it('租期最後一天是明天、沒填租期：409 master_lease_term_not_ended', async () => {
    for (const leaseEnd of [taipeiDay(1), taipeiDay(365), null]) {
      const { caseId } = await seedMaster({ leaseEnd });
      asParty(OWNER);
      const res = await release(caseId);
      expect({ leaseEnd, status: res.status, code: (await json(res)).code }).toEqual({ leaseEnd, status: 409, code: 'master_lease_term_not_ended' });
      expect(await stateOf(caseId)).toBe('active');
    }
  });

  it('租期最後一天是昨天：200', async () => {
    const { caseId } = await seedMaster({ leaseEnd: taipeiDay(-1) });
    asOwnerOrg();
    expect((await release(caseId)).status).toBe(200);
  });

  it('台北時間的日界：最後一天 23:59:59 還沒過，隔天 00:00:00 已過（判斷用傳入的 now，不用資料庫的 now()）', async () => {
    const { caseId } = await seedMaster({ leaseEnd: '2030-06-30' });
    const check = (now: string) => inA((tx) => masterLeaseReleasable(tx, caseId, new Date(now)));
    expect(await check('2030-06-30T15:59:59Z')).toBe('term_not_ended');
    expect(await check('2030-06-30T16:00:00Z')).toBe('ok');
    expect(await check('2030-06-30T00:00:00Z')).toBe('term_not_ended');
    expect(await check('2030-07-05T00:00:00Z')).toBe('ok');
  });
});

describe('進行中的轉租：擋下，只回固定的原因碼', () => {
  it.each(['draft', 'signing', 'active', 'move_out', 'settling'])('底下有 %s 的轉租案件：409 sublease_in_progress，什麼都沒有寫', async (state) => {
    const { caseId } = await seedMaster();
    await seedSublease(state, { linkedMaster: caseId });
    const before = await counts(caseId);
    asOwnerOrg();
    const res = await release(caseId);
    expect(res.status).toBe(409);
    // 回應只有固定文字與碼，不帶轉租案件的 ID、次承租人與數量
    expect(Object.keys(await json(res)).sort()).toEqual(['code', 'error']);
    expect(await stateOf(caseId)).toBe('active');
    expect(await counts(caseId)).toEqual(before);
  });

  it('回應逐位元相同：一個轉租與三個轉租（不洩漏數量）', async () => {
    const { caseId } = await seedMaster();
    await seedSublease('active', { linkedMaster: caseId });
    asOwnerOrg();
    const one = await snap(await release(caseId));
    await seedSublease('draft', { linkedMaster: caseId });
    await seedSublease('signing', { linkedMaster: caseId });
    const three = await snap(await release(caseId));
    expect(one).toEqual(three);
    expect(JSON.parse(one.body)).toMatchObject({ code: 'sublease_in_progress' });
  });

  it('轉租案件已結案或已放棄：放行', async () => {
    const { caseId } = await seedMaster();
    await seedSublease('closed', { linkedMaster: caseId });
    await seedSublease('aborted', { linkedMaster: caseId });
    asOwnerOrg();
    expect((await release(caseId)).status).toBe(200);
  });

  it('沒有連結的舊轉租案件：同一個租賃單位而且進行中，擋下', async () => {
    const { caseId, granted } = await seedMaster();
    await seedSublease('active', { unitId: granted.unitId });
    asOwnerOrg();
    const res = await release(caseId);
    expect({ status: res.status, code: (await json(res)).code }).toEqual({ status: 409, code: 'sublease_in_progress' });
    expect(await stateOf(caseId)).toBe('active');
  });

  it('沒有連結的舊轉租案件已結案、或在別的租賃單位：放行', async () => {
    const { caseId, granted } = await seedMaster();
    await seedSublease('closed', { unitId: granted.unitId });
    await seedSublease('aborted', { unitId: granted.unitId });
    await seedSublease('active', { unitId: null });
    asOwnerOrg();
    expect((await release(caseId)).status).toBe(200);
  });

  it('租期沒過又有轉租：先回租期的原因碼', async () => {
    const { caseId } = await seedMaster({ leaseEnd: taipeiDay(10) });
    await seedSublease('active', { linkedMaster: caseId });
    asOwnerOrg();
    expect((await json(await release(caseId))).code).toBe('master_lease_term_not_ended');
  });
});

describe('案件狀態與來源申請', () => {
  it.each(['draft', 'signing'])('%s：409 wrong_state，什麼都沒有寫', async (state) => {
    const { caseId } = await seedMaster({ state });
    const before = await counts(caseId);
    asOwnerOrg();
    const res = await release(caseId);
    expect({ status: res.status, code: (await json(res)).code }).toEqual({ status: 409, code: 'wrong_state' });
    expect(await stateOf(caseId)).toBe(state);
    expect(await counts(caseId)).toEqual(before);
  });

  it.each(['closed', 'aborted'])('%s：409 wrong_state', async (state) => {
    const { caseId } = await seedMaster();
    await patchCase(caseId, state, taipeiDay(-1));
    asOwnerOrg();
    const res = await release(caseId);
    expect({ status: res.status, code: (await json(res)).code }).toEqual({ status: 409, code: 'wrong_state' });
  });

  it('沒有來源申請的舊包租案件（lessor 是業者的人員）：404，與案件不存在相同，案件不變', async () => {
    const caseId = await seedLegacyMaster();
    const before = await counts(caseId);
    asPractice('admin');
    expect(await snap(await release(caseId))).toEqual(NOT_FOUND);
    expect(await stateOf(caseId)).toBe('active');
    expect(await counts(caseId)).toEqual(before);
  });

  it('資料函式自己擋：主辦組織（by=host_org）直接呼叫包租案件回 not_found，什麼都不寫', async () => {
    const { caseId } = await seedMaster();
    const result = await inA((tx) => releaseCase(tx, caseId, { actorPartyId: TEST_PARTY_ID, by: 'host_org' }));
    expect(result).toEqual({ ok: false, reason: 'not_found' });
    expect(await stateOf(caseId)).toBe('active');
  });
});

describe('滲透：不能結束的人，回應與案件不存在逐位元相同，案件不變', () => {
  it('業者的 admin、staff、viewer、承租人、別的屋主、無關的人、屋主的 viewer、營運者、不存在的案件', async () => {
    const { caseId } = await seedMaster();
    const before = await counts(caseId);
    const denied = async (as: () => void, target = caseId) => {
      as();
      expect(await snap(await release(target))).toEqual(NOT_FOUND);
    };
    // 包租業者本身：主辦組織的角色不能結束包租案件（沒有 lessor 關係）
    await denied(() => asPractice('admin'));
    await denied(() => asPractice('staff'));
    await denied(() => asPractice('viewer'));
    // 別的屋主與無關的人
    await denied(() => asOwnerOrg(OTHER_OWNER));
    await denied(() => asParty(OTHER_OWNER));
    await denied(() => asParty(TENANT));
    await denied(() => asOwnerOrg(TENANT));
    // 屋主組織的 viewer
    await denied(() => asOwnerOrg(OWNER, 'viewer'));
    // 營運者脈絡
    await denied(() => actAsContext({ kind: 'operator', userId: newUlid(), partyId: newUlid(), requestId: 't' }));
    // 不存在與格式錯誤的 ID
    await denied(() => asOwnerOrg(), newUlid());
    await denied(() => asOwnerOrg(), 'not-a-ulid');

    expect(await stateOf(caseId)).toBe('active');
    expect(await counts(caseId)).toEqual(before);
    expect(await auditRows('case.release')).toEqual([]);
  });

  it('有轉租、沒到期的時候，沒有權限的人看到的也是 404，不是 409（不洩漏轉租與租期）', async () => {
    const { caseId } = await seedMaster({ leaseEnd: taipeiDay(30) });
    await seedSublease('active', { linkedMaster: caseId });
    for (const as of [() => asOwnerOrg(OTHER_OWNER), () => asParty(TENANT), () => asPractice('staff')]) {
      as();
      expect(await snap(await release(caseId))).toEqual(NOT_FOUND);
    }
  });

  it('租賃自管與轉租案件：屋主關係也不能結束，回應與案件不存在相同', async () => {
    const { caseId } = await seedMaster();
    const sub = await seedSublease('active', { linkedMaster: caseId });
    // 轉租案件的 owner 成員（取自包租案件的屋主）沒有寫入權限
    await kit.asOwner(async (db) => {
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
      await db.query(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation) VALUES ($1, $2, $3, $4, 'owner')`, [newUlid(), kit.orgA, sub, OWNER]);
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    });
    asOwnerOrg();
    expect(await snap(await release(sub))).toEqual(NOT_FOUND);
    expect(await stateOf(sub)).toBe('active');
  });
});

describe('案件詳情的載入旗標 masterLeaseRelease', () => {
  const flagOf = async (caseId: string, as: () => void) => {
    as();
    const loaded = await loadCaseDetail(caseId);
    if (loaded.kind !== 'ok') return loaded.kind;
    return loaded.masterLeaseRelease;
  };

  it('屋主：租期已過而且沒有轉租是 ok', async () => {
    const { caseId } = await seedMaster();
    expect(await flagOf(caseId, () => asOwnerOrg())).toBe('ok');
    expect(await flagOf(caseId, () => asParty(OWNER))).toBe('forbidden');
  });

  it('屋主：租期沒過或沒填是 term_not_ended，有進行中的轉租是 sublease_in_progress', async () => {
    const early = await seedMaster({ leaseEnd: taipeiDay(0) });
    expect(await flagOf(early.caseId, () => asOwnerOrg())).toBe('term_not_ended');
    const blank = await seedMaster({ leaseEnd: null });
    expect(await flagOf(blank.caseId, () => asOwnerOrg())).toBe('term_not_ended');
    const blocked = await seedMaster();
    await seedSublease('signing', { linkedMaster: blocked.caseId });
    expect(await flagOf(blocked.caseId, () => asOwnerOrg())).toBe('sublease_in_progress');
  });

  it('旗標與 route 的判斷一致：旗標是 ok 時 route 放行，不是 ok 時 route 擋下', async () => {
    const cases = [await seedMaster(), await seedMaster({ leaseEnd: taipeiDay(2) }), await seedMaster({ state: 'settling' })];
    await seedSublease('active', { linkedMaster: cases[2].caseId });
    for (const { caseId } of cases) {
      const flag = await flagOf(caseId, () => asOwnerOrg());
      asOwnerOrg();
      const res = await release(caseId);
      expect({ flag, ok: res.status === 200 }).toEqual({ flag, ok: flag === 'ok' });
    }
  });

  it('草稿、簽署中、已結案、沒有來源申請的舊案件、業者自己：旗標是 null', async () => {
    for (const state of ['draft', 'signing']) {
      const { caseId } = await seedMaster({ state });
      expect(await flagOf(caseId, () => asOwnerOrg()), state).toBeNull();
    }
    const done = await seedMaster();
    asOwnerOrg();
    expect((await release(done.caseId)).status).toBe(200);
    expect(await flagOf(done.caseId, () => asOwnerOrg())).toBeNull();
    const legacy = await seedLegacyMaster();
    expect(await flagOf(legacy, () => asPractice('admin'))).toBeNull();
    const open = await seedMaster();
    expect(await flagOf(open.caseId, () => asPractice('admin'))).toBeNull();
    expect(await flagOf(open.caseId, () => asOwnerOrg(OWNER, 'viewer'))).toBeNull();
  });
});
