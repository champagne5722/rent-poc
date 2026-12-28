import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { insertCaseMember } from '@/lib/case-store';
import { handOver } from '@/lib/case-store/case-custodies-suite';
import { withTx } from '@/lib/pg/database';
import { actAs, setupRouteDb, TEST_PARTY_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import { POST as postCancel } from './[id]/move-out/cancel/route';
import { POST as postStart } from './[id]/move-out/route';

// 案件換手之後，誰能登記與取消雙方同意提前終止（#1786，ADR-0122 決議 5）。
// 案件的資料留在原來的組織（甲），今天經手的是乙。乙的人員沒有另外登記成案件成員。
// 接縫是 route 的回應，與寫在甲那邊的案件事件、寫在乙那邊的稽核。連線是 PGlite 的 app_rw，RLS 與 authorize() 都生效。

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
const jsonReq = (payload?: unknown) =>
  new NextRequest('http://localhost/api/x', { method: 'POST', headers: { 'content-type': 'application/json' }, body: payload === undefined ? undefined : JSON.stringify(payload) });
const snap = async (res: Response) => ({ status: res.status, body: await res.text() });
const NOT_FOUND = { status: 404, body: JSON.stringify({ error: '案件不存在' }) };
const MUTUAL = { endReason: 'mutual_termination', agreedOn: '2026-11-20', terminationDate: '2026-12-10' };

async function seedCase(): Promise<string> {
  const caseId = newUlid();
  await withTx({ kind: 'org', orgId: kit.orgA }, async (tx) => {
    await tx.query(
      `INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title, term_start, term_end)
       VALUES ($1, $2, 'lease', 'active', 'self_managed', '某某路 3 樓', '2026-11-01', '2027-01-31')`,
      [caseId, kit.orgA],
    );
    await tx.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'route-test@example.com', '路由測試帳號') ON CONFLICT DO NOTHING`, [TEST_PARTY_ID]);
    await insertCaseMember(tx, caseId, { partyId: TEST_PARTY_ID, relation: 'lessor' }, new Date('2026-01-01T00:00:00.000Z'));
  });
  return caseId;
}
const toB = (caseId: string) =>
  kit.asOwner(async (db) => {
    await db.exec('BEGIN');
    await handOver((sql, params) => db.query(sql, params), { orgId: kit.orgA, caseId, to: kit.orgB });
    await db.exec('COMMIT');
  });
/** 以 app_owner 讀甲那邊的案件：換手之後甲自己的連線讀不到現在的資料。 */
const inCaseOrg = <T,>(sql: string, params: unknown[]) =>
  kit.asOwner(async (db) => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
    const { rows } = await db.query<T>(sql, params);
    await db.query(`SELECT set_config('app.org_id', '', false)`);
    return rows;
  });
const caseState = async (caseId: string) => (await inCaseOrg<{ state: string }>(`SELECT state FROM org.cases WHERE id = $1`, [caseId]))[0].state;
const startedPayloads = async (caseId: string) =>
  (await inCaseOrg<{ payload: Record<string, unknown> }>(`SELECT payload FROM org.case_events WHERE case_id = $1 AND type = 'move_out_started' ORDER BY occurred_at, id`, [caseId])).map((r) => r.payload);
const auditActionsOf = (orgId: string) =>
  withTx({ kind: 'org', orgId }, async (tx) => (await tx.query<{ action: string }>(`SELECT action FROM audit.events WHERE action LIKE 'move_out.%' ORDER BY seq`)).rows.map((r) => r.action));

describe('換手之後的發起與取消退租（#1786）', () => {
  it('新的經手方能登記雙方同意提前終止，也能取消後重新登記；事件寫在案件上，稽核寫在經手方', async () => {
    const caseId = await seedCase();
    await toB(caseId);

    actAs(kit.orgB);
    expect((await postStart(jsonReq(MUTUAL), ids(caseId))).status).toBe(200);
    expect(await caseState(caseId)).toBe('move_out');
    expect(await startedPayloads(caseId)).toEqual([expect.objectContaining({ terminationKind: 'mutual_agreement', terminationDate: '2026-12-10', agreedOn: '2026-11-20' })]);

    expect((await postCancel(jsonReq(), ids(caseId))).status).toBe(200);
    expect(await caseState(caseId)).toBe('active');
    expect((await postStart(jsonReq({ ...MUTUAL, terminationDate: '2026-11-30' }), ids(caseId))).status).toBe(200);
    expect((await startedPayloads(caseId)).map((p) => p.terminationDate)).toEqual(['2026-12-10', '2026-11-30']);

    // 稽核寫在動作的人所屬的組織（ADR-0122 決議 6），前一手的鏈沒有接手之後的動作
    expect(await auditActionsOf(kit.orgB)).toEqual(['move_out.start', 'move_out.cancel', 'move_out.start']);
    expect(await auditActionsOf(kit.orgA)).toEqual([]);
  });

  it('前一手不能登記也不能取消，回應與案件不存在逐位元相同', async () => {
    const caseId = await seedCase();
    await toB(caseId);
    actAs(kit.orgA);
    expect(await snap(await postStart(jsonReq(MUTUAL), ids(caseId)))).toEqual(NOT_FOUND);
    expect(await caseState(caseId)).toBe('active');

    actAs(kit.orgB);
    expect((await postStart(jsonReq(MUTUAL), ids(caseId))).status).toBe(200);
    actAs(kit.orgA);
    expect(await snap(await postCancel(jsonReq(), ids(caseId)))).toEqual(NOT_FOUND);
    expect(await caseState(caseId)).toBe('move_out');
  });

  it('沒有經手過的組織、不存在的案件：回應與換手前相同', async () => {
    const caseId = await seedCase();
    actAs(kit.orgB);
    expect(await snap(await postStart(jsonReq(MUTUAL), ids(caseId)))).toEqual(NOT_FOUND);
    expect(await snap(await postStart(jsonReq(MUTUAL), ids(newUlid())))).toEqual(NOT_FOUND);
    expect(await snap(await postCancel(jsonReq(), ids(caseId)))).toEqual(NOT_FOUND);
    expect(await caseState(caseId)).toBe('active');
  });
});
