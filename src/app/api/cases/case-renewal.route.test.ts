import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadCaseDetailNext } from '@/lib/case-detail/server';
import { loadPrerequisites } from '@/lib/case-store/gate-facts';
import { activateCase } from '@/lib/case-store/entry-test-kit';
import { createPropertyAt, lapseOwnership } from '@/lib/ownership/test-kit';
import { withTx } from '@/lib/pg/test-tx';
import { actAs, actAsContext, actAsError, actAsParty, joinOrg, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import { Unauthenticated, type OrgRole } from '@/lib/request-context';
import { POST as postContract } from '../contracts/route';
import { POST as postAbandon } from './[id]/abandon/route';
import { POST as postMoveOut } from './[id]/move-out/route';
import { POST as postRenewal } from './[id]/renewal/route';

// 屋主對生效中的自租案件續約（#1473，規格 #1471）。接縫是 POST /api/cases/[id]/renewal 的 response。
// 連線是 PGlite 的 app_rw，RLS、觸發器與 authorize() 都生效。資料庫的限制與讀取政策在 src/lib/case-store/case-renewals-suite.ts。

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

const ids = (id: string) => ({ params: Promise.resolve({ id }) });
const req = () => new NextRequest('http://localhost/api/x', { method: 'POST' });
const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const snap = async (res: Response) => ({ status: res.status, body: await res.text() });
const NOT_FOUND = { status: 404, body: JSON.stringify({ error: '案件不存在' }) };
const renew = (caseId: string) => postRenewal(req(), ids(caseId));

const rowsOf = <T>(orgId: string, sql: string, params: unknown[] = []) =>
  withTx({ kind: 'org', orgId, partyId: TEST_PARTY_ID }, async (tx) => (await tx.query<T>(sql, params)).rows);
const ownerSql = (orgId: string, sql: string, params: unknown[] = []) =>
  kit.asOwner(async (db) => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [orgId]);
    try {
      return (await db.query(sql, params)).rows;
    } finally {
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    }
  });
const setState = (orgId: string, caseId: string, state: string) => ownerSql(orgId, `UPDATE org.cases SET state = $2 WHERE id = $1`, [caseId, state]);

/** 組織 orgId 自己的已核對物件上，建租賃自管案件，推到生效中（合約已簽完）。 */
async function activeLease(orgId = kit.orgA, term?: { startDate: string; endDate: string }): Promise<{ caseId: string; contractId: string; propertyId: string }> {
  actAs(orgId);
  const propertyId = await createPropertyAt(kit, 'verified', { orgId });
  const res = await postContract(new NextRequest('http://localhost/api/contracts', { method: 'POST', body: JSON.stringify({ property_id: propertyId, case_kind: 'lease' }) }));
  expect(res.status).toBe(201);
  const data = (await json(res)).data as { id: string; case_id: string };
  await activateCase(kit, orgId, data.case_id, term);
  return { caseId: data.case_id, contractId: data.id, propertyId };
}

const counts = async (orgId = kit.orgA) => ({
  cases: (await rowsOf<{ n: number }>(orgId, 'SELECT count(*)::int AS n FROM org.cases'))[0].n,
  contracts: (await rowsOf<{ n: number }>(orgId, 'SELECT count(*)::int AS n FROM org.contracts'))[0].n,
  renewals: (await rowsOf<{ n: number }>(orgId, 'SELECT count(*)::int AS n FROM org.case_renewals'))[0].n,
  events: (await rowsOf<{ n: number }>(orgId, 'SELECT count(*)::int AS n FROM org.case_events'))[0].n,
  members: (await rowsOf<{ n: number }>(orgId, 'SELECT count(*)::int AS n FROM org.case_members'))[0].n,
  audit: (await rowsOf<{ n: number }>(orgId, 'SELECT count(*)::int AS n FROM audit.events'))[0].n,
});
const sourceSnapshot = async (caseId: string) => ({
  kase: (await rowsOf(kit.orgA, 'SELECT id, state, state_version, term_start, term_end, title, property_id, business_type, case_kind FROM org.cases WHERE id = $1', [caseId]))[0],
  contracts: await rowsOf(kit.orgA, 'SELECT id, status, fields, contract_type, case_id FROM org.contracts WHERE case_id = $1 ORDER BY id', [caseId]),
});

const asRole = (role: OrgRole, partyId = TEST_PARTY_ID) =>
  actAsContext({ kind: 'org', orgId: kit.orgA, hasPracticeEntity: false, userId: TEST_USER_ID, partyId, role, requestId: 't' });

describe('續約成功', () => {
  it('回 201 與新案件、新草稿的編號；新案件是租賃自管案件、草稿，掛著一份租賃契約草稿；出租人成員與來源案件相同', async () => {
    const source = await activeLease();
    const res = await renew(source.caseId);
    expect(res.status).toBe(201);
    const data = (await json(res)).data as { case_id: string; contract_id: string; source_case_id: string };
    expect(data.source_case_id).toBe(source.caseId);
    expect(data.case_id).not.toBe(source.caseId);
    expect(data.contract_id).not.toBe(source.contractId);

    const [kase] = await rowsOf<{ case_kind: string; business_type: string; state: string; property_id: string }>(kit.orgA, 'SELECT case_kind, business_type, state, property_id FROM org.cases WHERE id = $1', [data.case_id]);
    expect(kase).toEqual({ case_kind: 'lease', business_type: 'self_managed', state: 'draft', property_id: source.propertyId });
    const contracts = await rowsOf<{ id: string; status: string; contract_type: string }>(kit.orgA, 'SELECT id, status, contract_type FROM org.contracts WHERE case_id = $1', [data.case_id]);
    expect(contracts).toEqual([{ id: data.contract_id, status: 'draft', contract_type: 'lease' }]);
    const lessors = (rows: { party_id: string }[]) => rows.map((r) => r.party_id).sort();
    const sourceLessors = await rowsOf<{ party_id: string }>(kit.orgA, `SELECT party_id FROM org.case_members WHERE case_id = $1 AND relation = 'lessor' AND upper_inf(valid_period)`, [source.caseId]);
    const newLessors = await rowsOf<{ party_id: string }>(kit.orgA, `SELECT party_id FROM org.case_members WHERE case_id = $1 AND relation = 'lessor' AND upper_inf(valid_period)`, [data.case_id]);
    expect(lessors(newLessors)).toEqual(lessors(sourceLessors));
    expect(newLessors).toHaveLength(1);
  });

  it('呼叫的人不是來源案件的出租人時，新案件的出租人仍然是來源案件的出租人', async () => {
    const source = await activeLease();
    const other = newUlid();
    await kit.asOwner((db) => db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'staff@example.com', '員工')`, [other]));
    asRole('staff', other);
    const res = await renew(source.caseId);
    expect(res.status).toBe(201);
    const caseId = (await json(res)).data.case_id as string;
    const lessors = await rowsOf<{ party_id: string }>(kit.orgA, `SELECT party_id FROM org.case_members WHERE case_id = $1 AND relation = 'lessor'`, [caseId]);
    expect(lessors).toEqual([{ party_id: TEST_PARTY_ID }]);
  });

  it('來源案件的出租人已經離開組織：回 409 說明原因，不用他的名義與 Email 建立續約案件，什麼都沒寫', async () => {
    const source = await activeLease();
    const other = newUlid();
    await kit.asOwner((db) => db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'staff@example.com', '員工')`, [other]));
    await joinOrg(kit, kit.orgA, TEST_PARTY_ID, 'admin');
    await joinOrg(kit, kit.orgA, other, 'staff');
    await kit.asOwner((db) => db.query(`DELETE FROM control.org_memberships m USING control.users u WHERE u.id = m.user_id AND m.org_id = $1 AND u.party_id = $2`, [kit.orgA, TEST_PARTY_ID]));
    asRole('staff', other);
    const before = await ownerSql(kit.orgA, 'SELECT (SELECT count(*) FROM org.cases)::int AS cases, (SELECT count(*) FROM org.contracts)::int AS contracts');
    const res = await renew(source.caseId);
    expect({ status: res.status, body: await json(res) }).toMatchObject({ status: 409, body: { code: 'renewal_lessor_left' } });
    expect(await ownerSql(kit.orgA, 'SELECT (SELECT count(*) FROM org.cases)::int AS cases, (SELECT count(*) FROM org.contracts)::int AS contracts')).toEqual(before);
  });

  it('來源案件租期已屆滿但仍是生效中：一樣成功', async () => {
    const source = await activeLease(kit.orgA, { startDate: '2020-01-01', endDate: '2020-12-31' });
    const [row] = await rowsOf<{ term_end: string; state: string }>(kit.orgA, `SELECT to_char(term_end, 'YYYY-MM-DD') AS term_end, state FROM org.cases WHERE id = $1`, [source.caseId]);
    expect(row).toEqual({ term_end: '2020-12-31', state: 'active' });
    expect((await renew(source.caseId)).status).toBe(201);
  });

  it('新案件記下續約自來源案件；來源案件的讀取看得到續約案件', async () => {
    const source = await activeLease();
    const caseId = (await json(await renew(source.caseId))).data.case_id as string;
    expect(await rowsOf(kit.orgA, 'SELECT case_id, source_case_id FROM org.case_renewals')).toEqual([{ case_id: caseId, source_case_id: source.caseId }]);
  });

  it('新舊案件各寫一筆案件事件，稽核鏈記一筆，內容不放姓名、地址、租金', async () => {
    const source = await activeLease();
    const before = await counts();
    const caseId = (await json(await renew(source.caseId))).data.case_id as string;
    const events = (id: string) => rowsOf<{ type: string; payload: Record<string, unknown>; actor_party_id: string }>(kit.orgA, `SELECT type, payload, actor_party_id FROM org.case_events WHERE case_id = $1 AND type IN ('renewal_started', 'renewed_from')`, [id]);
    expect(await events(source.caseId)).toEqual([{ type: 'renewal_started', payload: { renewalCaseId: caseId }, actor_party_id: TEST_PARTY_ID }]);
    expect(await events(caseId)).toEqual([{ type: 'renewed_from', payload: { sourceCaseId: source.caseId }, actor_party_id: TEST_PARTY_ID }]);
    const audit = await rowsOf<{ payload: Record<string, unknown> }>(kit.orgA, `SELECT payload FROM audit.events WHERE action = 'case.renew'`);
    expect(audit).toEqual([{ payload: { source_case_id: source.caseId, case_id: caseId } }]);
    expect(JSON.stringify(audit)).not.toMatch(/房|租金|地址|rent/);
    expect((await counts()).audit).toBeGreaterThan(before.audit);
  });

  it('來源契約與來源案件的狀態都沒有被改寫', async () => {
    const source = await activeLease();
    const before = await sourceSnapshot(source.caseId);
    expect((await renew(source.caseId)).status).toBe(201);
    expect(await sourceSnapshot(source.caseId)).toEqual(before);
  });
});

describe('不能續約：409，沒有任何寫入', () => {
  it.each(['draft', 'signing', 'move_out', 'settling', 'closed', 'aborted'])('來源案件是 %s：case_not_in_force', async (state) => {
    const source = await activeLease();
    await setState(kit.orgA, source.caseId, state);
    const before = await counts();
    const res = await renew(source.caseId);
    expect(res.status).toBe(409);
    expect((await json(res)).code).toBe('case_not_in_force');
    expect(await counts()).toEqual(before);
  });

  it('生效中但沒有已簽完的租賃契約：case_not_in_force', async () => {
    const source = await activeLease();
    await ownerSql(kit.orgA, `UPDATE org.contracts SET status = 'voided' WHERE id = $1`, [source.contractId]);
    const before = await counts();
    const res = await renew(source.caseId);
    expect({ status: res.status, code: (await json(res)).code }).toEqual({ status: 409, code: 'case_not_in_force' });
    expect(await counts()).toEqual(before);
  });

  it('來源案件已有進行中的續約案件：renewal_exists；續約案件被放棄後，再續約成功', async () => {
    const source = await activeLease();
    const first = (await json(await renew(source.caseId))).data.case_id as string;
    const before = await counts();
    const again = await renew(source.caseId);
    expect({ status: again.status, code: (await json(again)).code }).toEqual({ status: 409, code: 'renewal_exists' });
    expect(await counts()).toEqual(before);

    expect((await postAbandon(req(), ids(first))).status).toBe(200);
    const third = await renew(source.caseId);
    expect(third.status).toBe(201);
    expect((await json(third)).data.case_id).not.toBe(first);
    expect((await counts()).renewals).toBe(2);
  });

  it('續約案件已結案而來源案件仍是生效中：再續約成功', async () => {
    const source = await activeLease();
    const first = (await json(await renew(source.caseId))).data.case_id as string;
    await setState(kit.orgA, first, 'closed');
    const res = await renew(source.caseId);
    expect(res.status).toBe(201);
    expect((await json(res)).data.case_id).not.toBe(first);
  });

  it('續約案件已生效：來源案件仍是 renewal_exists', async () => {
    const source = await activeLease();
    const caseId = (await json(await renew(source.caseId))).data.case_id as string;
    await activateCase(kit, kit.orgA, caseId);
    const res = await renew(source.caseId);
    expect({ status: res.status, code: (await json(res)).code }).toEqual({ status: 409, code: 'renewal_exists' });
  });

  it('物件已封存：沿用建立案件既有的擋下', async () => {
    const source = await activeLease();
    await ownerSql(kit.orgA, `UPDATE org.properties SET archived_at = now() WHERE id = $1`, [source.propertyId]);
    const before = await counts();
    const res = await renew(source.caseId);
    expect(res.status).toBe(409);
    expect((await json(res)).error).toBe('物件已封存，不能建立合約');
    expect(await counts()).toEqual(before);
  });

  it('物件沒有通過文件核對：沿用建立案件既有的原因碼 property_not_verified', async () => {
    const source = await activeLease();
    await lapseOwnership(kit, source.propertyId);
    const before = await counts();
    const res = await renew(source.caseId);
    expect({ status: res.status, code: (await json(res)).code }).toEqual({ status: 409, code: 'property_not_verified' });
    expect(await counts()).toEqual(before);
  });
});

describe('案件不存在的回應：逐位元相同', () => {
  it('格式錯誤、不存在、別的組織的案件', async () => {
    const foreign = await activeLease(kit.orgB);
    actAs(kit.orgA);
    const before = await counts();
    for (const id of ['not-a-ulid', newUlid(), foreign.caseId]) {
      expect(await snap(await renew(id)), id).toEqual(NOT_FOUND);
    }
    expect(await counts()).toEqual(before);
    expect(await counts(kit.orgB)).toEqual({ ...(await counts(kit.orgB)), renewals: 0 });
  });

  it.each(['lease_managed', 'master_lease', 'sublease', 'management', 'letting_mandate'] as const)('不是租賃自管的案件（%s）', async (kind) => {
    const id = newUlid();
    await ownerSql(kit.orgA, `INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title) VALUES ($1, $2, $3, 'active', $4, '其他案件')`, [
      id,
      kit.orgA,
      kind === 'lease_managed' ? 'lease' : kind,
      kind === 'lease_managed' ? 'managed' : null,
    ]);
    const before = await counts();
    expect(await snap(await renew(id))).toEqual(NOT_FOUND);
    expect(await counts()).toEqual(before);
  });

  it('同組織的 viewer、沒有組織身分的人：與不存在相同；沒登入的人：401', async () => {
    const source = await activeLease();
    const before = await counts();
    asRole('viewer');
    expect(await snap(await renew(source.caseId))).toEqual(NOT_FOUND);
    actAsParty();
    expect(await snap(await renew(source.caseId))).toEqual(NOT_FOUND);
    actAsError(new Unauthenticated());
    expect((await renew(source.caseId)).status).toBe(401);
    expect(await counts()).toEqual(before);
  });
});

describe('同時到達的兩個請求', () => {
  it('同一件來源案件的兩個續約請求同時到達，只有一個成功（寫入前鎖住來源案件）', async () => {
    // 驗的是路由層的結果：兩個請求一起送，回一個 201、一個 409 renewal_exists，最後只有一件續約案件。PGlite 只有一條連線，兩個交易實際上依序執行，
    // 所以這裡驗不到「第二個交易等第一個的鎖」；鎖的等待由 case-renewals.pg.test.ts（真實 PostgreSQL）驗
    const source = await activeLease();
    const results = await Promise.all([renew(source.caseId), renew(source.caseId)]);
    const out = await Promise.all(results.map(async (r) => ({ status: r.status, code: (await json(r)).code as string | undefined })));
    expect(out.map((o) => o.status).sort()).toEqual([201, 409]);
    expect(out.find((o) => o.status === 409)?.code).toBe('renewal_exists');
    const c = await counts();
    expect({ cases: c.cases, renewals: c.renewals }).toEqual({ cases: 2, renewals: 1 });
  });
});

describe('接續不是前提', () => {
  it('來源案件之後結案，續約案件不會因此變成被擋住：前提事實與案件詳情都不變', async () => {
    const source = await activeLease();
    const caseId = (await json(await renew(source.caseId))).data.case_id as string;
    const today = (await rowsOf<{ d: string }>(kit.orgA, `SELECT to_char((now() AT TIME ZONE 'Asia/Taipei')::date, 'YYYY-MM-DD') AS d`))[0].d;
    const prerequisites = () => withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, async (tx) => [...(await loadPrerequisites(tx, [caseId], today)).entries()]);
    const detail = async () => {
      const loaded = await loadCaseDetailNext(caseId);
      if (loaded.kind !== 'ok') throw new Error(`案件詳情讀不到：${loaded.kind}`);
      return { prerequisites: loaded.detail.prerequisites, nextStep: loaded.detail.nextStep, step: loaded.detail.step };
    };
    const before = { facts: await prerequisites(), detail: await detail() };
    expect(before.facts).toEqual([]);
    expect(before.detail.prerequisites).toEqual([]);

    await setState(kit.orgA, source.caseId, 'closed');
    expect({ facts: await prerequisites(), detail: await detail() }).toEqual(before);
    // 續約案件沒有任何前提連結：org.case_links 不記續約
    expect(await rowsOf(kit.orgA, 'SELECT 1 FROM org.case_links WHERE case_id = $1 OR prerequisite_case_id = $1', [caseId])).toEqual([]);
    expect(await rowsOf(kit.orgA, 'SELECT 1 FROM org.case_links')).toEqual([]);
  });
});

describe('退租：有進行中的續約時擋下（renewal_in_progress）', () => {
  const moveOut = (caseId: string) => postMoveOut(new NextRequest('http://localhost/api/x', { method: 'POST', body: JSON.stringify({ endReason: 'expiry' }) }), ids(caseId));

  it('續約案件是草稿或簽署中：發起退租回 409 renewal_in_progress，來源案件仍在生效中', async () => {
    for (const state of ['draft', 'signing']) {
      const source = await activeLease();
      const caseId = (await json(await renew(source.caseId))).data.case_id as string;
      if (state !== 'draft') await setState(kit.orgA, caseId, state);
      const res = await moveOut(source.caseId);
      expect(res.status, state).toBe(409);
      expect(await json(res), state).toMatchObject({ code: 'renewal_in_progress', error: expect.stringContaining('放棄續約') });
      expect((await rowsOf<{ state: string }>(kit.orgA, 'SELECT state FROM org.cases WHERE id = $1', [source.caseId]))[0].state).toBe('active');
    }
  });

  it('續約案件已放棄或已生效：發起退租照常', async () => {
    for (const state of ['aborted', 'active']) {
      const source = await activeLease();
      const caseId = (await json(await renew(source.caseId))).data.case_id as string;
      await setState(kit.orgA, caseId, state);
      const res = await moveOut(source.caseId);
      expect(res.status, `${state}：${await res.clone().text()}`).toBe(200);
    }
  });

  it('沒有續約案件：發起退租照常', async () => {
    const source = await activeLease();
    expect((await moveOut(source.caseId)).status).toBe(200);
  });
});
