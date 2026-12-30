import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getTerminationDate, openCaseLedger } from '@/lib/case-ledger';
import { insertCaseMember } from '@/lib/case-store';
import { withTx } from '@/lib/pg/database';
import { actAs, setupRouteDb, TEST_PARTY_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import type { OrgTx } from '@/lib/pg/with-tx';
import { GET as getLedger } from './[id]/ledger/route';
import { POST as postCancelPeriods } from './[id]/ledger/cancel-periods/route';
import { POST as postCancel } from './[id]/move-out/cancel/route';
import { POST as postStart } from './[id]/move-out/route';
import { GET as getSettlement } from './[id]/settlement/route';

// 雙方同意提前終止（#1786，從 #1603 拆出）。接縫是 route 的回應、案件事件與之後讀到的終止日。
// 連線是 PGlite 的 app_rw，RLS、觸發器與 authorize() 都生效。
// 三件事：發起退租記得下同意日與終止日；舊的「提前終止」不能冒充成雙方同意；終止日只有一個來源，取消應收期別與結算頁都照它。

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
const ids = (id: string) => ({ params: Promise.resolve({ id }) });
const PAST = new Date('2026-01-01T00:00:00.000Z');
const jsonReq = (payload?: unknown) =>
  new NextRequest('http://localhost/api/x', { method: 'POST', headers: { 'content-type': 'application/json' }, body: payload === undefined ? undefined : JSON.stringify(payload) });
const getReq = () => new NextRequest('http://localhost/api/x', { method: 'GET' });
const inA = <T,>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: kit.orgA }, fn);
const taipeiDate = (offsetDays = 0) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei' }).format(new Date(Date.now() + offsetDays * 86_400_000));

type Kind = 'lease' | 'master_lease' | 'sublease';
// 三期：2026-11、2026-12、2027-01
const TERMS = { deposit: 60000, startDate: '2026-11-01', endDate: '2027-01-31', payDay: 5, rent: 30000 };

/** 在 orgA 建一個生效中的案件，出租人是 actAs 的帳號，租期 2026-11-01 到 2027-01-31，三期應收。 */
async function seedCase(kind: Kind = 'lease'): Promise<string> {
  const caseId = newUlid();
  await inA(async (tx) => {
    await tx.query(
      `INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title, term_start, term_end)
       VALUES ($1, $2, $3, 'active', $4, '某某路 3 樓', $5, $6)`,
      [caseId, kit.orgA, kind, kind === 'lease' ? 'self_managed' : null, TERMS.startDate, TERMS.endDate],
    );
    await tx.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'route-test@example.com', '路由測試帳號') ON CONFLICT DO NOTHING`, [TEST_PARTY_ID]);
    await insertCaseMember(tx, caseId, { partyId: TEST_PARTY_ID, relation: 'lessor' }, PAST);
    await openCaseLedger(tx, caseId, TERMS);
  });
  return caseId;
}

const startedEvents = (caseId: string) =>
  inA(async (tx) =>
    (await tx.query<{ payload: Record<string, unknown> }>(`SELECT payload FROM org.case_events WHERE case_id = $1 AND type = 'move_out_started' ORDER BY occurred_at, id`, [caseId])).rows.map((r) => r.payload),
  );
const caseState = (caseId: string) => inA(async (tx) => (await tx.query<{ state: string }>(`SELECT state FROM org.cases WHERE id = $1`, [caseId])).rows[0].state);
/** 退租點交與結算不是這一份要驗的，直接把案件放進結算中。事件照舊由正式入口寫。 */
const toSettling = (caseId: string) =>
  kit.asOwner(async (db) => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
    await db.query(`UPDATE org.cases SET state = 'settling' WHERE id = $1`, [caseId]);
    await db.query(`SELECT set_config('app.org_id', '', false)`);
  });
/** #1786 之前的畫面寫下的事件：只有終止日與原因，分不出是一方通知還是雙方同意。 */
const legacyStarted = (caseId: string, terminationDate: string) =>
  kit.asOwner(async (db) => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
    await db.query(`UPDATE org.cases SET state = 'move_out' WHERE id = $1`, [caseId]);
    await db.query(
      `INSERT INTO org.case_events (id, org_id, case_id, type, from_state, to_state, payload, occurred_at)
       VALUES ($1, $2, $3, 'move_out_started', 'active', 'move_out', $4::jsonb, now())`,
      [newUlid(), kit.orgA, caseId, JSON.stringify({ endReason: 'early_termination', terminationDate, endReasonText: '承租人工作調動', terminatedByLessor: null, knownOn: null, subleaseNoticeDeadline: null })],
    );
    await db.query(`SELECT set_config('app.org_id', '', false)`);
  });
const periodStates = async (caseId: string) =>
  (await json(await getLedger(getReq(), ids(caseId)))).data.periods.map((p: { periodKey: string; state: string }) => [p.periodKey, p.state]);
const settlementMeta = async (caseId: string) => (await json(await getSettlement(getReq(), ids(caseId)))).meta;
const recordedDate = (caseId: string) => inA((tx) => getTerminationDate(tx, caseId));

const MUTUAL = { endReason: 'mutual_termination', agreedOn: '2026-11-20', terminationDate: '2026-12-10' };
const LEGACY = { endReason: 'early_termination', terminationDate: '2026-12-10', reason: '承租人工作調動' };

describe('發起退租：雙方同意提前終止（#1786）', () => {
  it.each(['lease', 'sublease'] as const)('%s：記下同意日與終止日，事件分得出是雙方同意', async (kind) => {
    const caseId = await seedCase(kind);
    const res = await postStart(jsonReq(MUTUAL), ids(caseId));
    expect({ status: res.status, body: await json(res) }).toEqual({ status: 200, body: { data: { state: 'move_out', subleaseNotice: null } } });
    expect(await startedEvents(caseId)).toEqual([
      { endReason: 'early_termination', terminationKind: 'mutual_agreement', terminationDate: '2026-12-10', agreedOn: '2026-11-20', endReasonText: null },
    ]);
    expect(await recordedDate(caseId)).toBe('2026-12-10');
  });

  it('補充說明選填，去掉前後空白後寫進事件', async () => {
    const caseId = await seedCase();
    expect((await postStart(jsonReq({ ...MUTUAL, note: '  承租人調職，雙方談好  ' }), ids(caseId))).status).toBe(200);
    expect((await startedEvents(caseId))[0]).toMatchObject({ terminationKind: 'mutual_agreement', endReasonText: '承租人調職，雙方談好' });
  });

  it('同意日晚於今天：400 agreed_on_in_future，案件仍在生效中', async () => {
    const caseId = await seedCase();
    const res = await postStart(jsonReq({ ...MUTUAL, agreedOn: taipeiDate(2) }), ids(caseId));
    expect({ status: res.status, code: (await json(res)).code }).toEqual({ status: 400, code: 'agreed_on_in_future' });
    expect(await caseState(caseId)).toBe('active');
    expect(await startedEvents(caseId)).toEqual([]);
  });

  it.each(['2026-10-31', '2027-02-01'])('終止日 %s 不在租期內：400 out_of_term', async (terminationDate) => {
    const caseId = await seedCase();
    const res = await postStart(jsonReq({ ...MUTUAL, terminationDate }), ids(caseId));
    expect({ status: res.status, code: (await json(res)).code }).toEqual({ status: 400, code: 'out_of_term' });
    expect(await caseState(caseId)).toBe('active');
  });

  it.each([
    ['沒有同意日', { endReason: 'mutual_termination', terminationDate: '2026-12-10' }],
    ['沒有終止日', { endReason: 'mutual_termination', agreedOn: '2026-11-20' }],
    ['同意日不存在', { ...MUTUAL, agreedOn: '2026-02-30' }],
    ['補充說明太長', { ...MUTUAL, note: '字'.repeat(201) }],
  ])('格式有誤（%s）：400 invalid_end_reason', async (_label, body) => {
    const caseId = await seedCase();
    const res = await postStart(jsonReq(body), ids(caseId));
    expect({ status: res.status, code: (await json(res)).code }).toEqual({ status: 400, code: 'invalid_end_reason' });
    expect(await caseState(caseId)).toBe('active');
  });
});

describe('舊的「提前終止」不能冒充成雙方同意（#1786）', () => {
  it.each(['lease', 'sublease'] as const)('%s 送舊值：422，回應寫出能選什麼，什麼都沒有寫', async (kind) => {
    const caseId = await seedCase(kind);
    const res = await postStart(jsonReq(LEGACY), ids(caseId));
    const body = await json(res);
    expect({ status: res.status, code: body.code }).toEqual({ status: 422, code: 'early_termination_retired' });
    // 能選什麼：雙方同意提前終止與到期；一方通知終止還不能登記
    expect(body.error).toContain('雙方同意提前終止');
    expect(body.error).toContain('到期');
    expect(body.error).toContain('一方通知');
    expect(await caseState(caseId)).toBe('active');
    expect(await startedEvents(caseId)).toEqual([]);
  });

  it('包租案件的選項與規則不動：舊值照舊能用，雙方同意還不能用', async () => {
    const legacy = await seedCase('master_lease');
    expect((await postStart(jsonReq({ ...LEGACY, terminatedByLessor: false }), ids(legacy))).status).toBe(200);
    expect((await startedEvents(legacy))[0]).toMatchObject({ endReason: 'early_termination', terminatedByLessor: false });
    expect((await startedEvents(legacy))[0]).not.toHaveProperty('terminationKind');

    const mutual = await seedCase('master_lease');
    const res = await postStart(jsonReq(MUTUAL), ids(mutual));
    expect({ status: res.status, code: (await json(res)).code }).toEqual({ status: 422, code: 'mutual_termination_not_available' });
    expect(await caseState(mutual)).toBe('active');
  });
});

describe('終止日只有一個來源（#1786）', () => {
  it('取消應收期別只收記下的終止日；不同的日期 409，寫出記下的日期，期別不動', async () => {
    const caseId = await seedCase();
    await postStart(jsonReq(MUTUAL), ids(caseId));
    await toSettling(caseId);

    const wrong = await postCancelPeriods(jsonReq({ terminationDate: '2026-11-30' }), ids(caseId));
    const body = await json(wrong);
    expect({ status: wrong.status, code: body.code, terminationDate: body.terminationDate }).toEqual({ status: 409, code: 'termination_date_mismatch', terminationDate: '2026-12-10' });
    expect(body.error).toContain('2026-12-10');
    expect((await periodStates(caseId)).every(([, state]: [string, string]) => state === 'active')).toBe(true);

    const right = await postCancelPeriods(jsonReq({ terminationDate: '2026-12-10' }), ids(caseId));
    expect({ status: right.status, body: await json(right) }).toEqual({ status: 200, body: { data: { cancelledPeriods: ['2027-01'], releasedToPrepaid: 0 } } });
  });

  it('結算頁顯示的終止日和取消應收期別收的是同一個', async () => {
    const caseId = await seedCase();
    await postStart(jsonReq(MUTUAL), ids(caseId));
    await toSettling(caseId);
    const meta = await settlementMeta(caseId);
    expect(meta).toMatchObject({ canCancelPeriods: true, terminationDate: '2026-12-10' });
    expect((await postCancelPeriods(jsonReq({ terminationDate: meta.terminationDate }), ids(caseId))).status).toBe(200);
  });

  it.each([
    ['到期', { endReason: 'expiry' }],
    ['沒有填結束原因', undefined],
  ])('沒有記終止日（%s）：取消應收期別 409 no_termination_date，期別不動', async (_label, body) => {
    const caseId = await seedCase();
    expect((await postStart(jsonReq(body), ids(caseId))).status).toBe(200);
    await toSettling(caseId);
    const res = await postCancelPeriods(jsonReq({ terminationDate: '2026-12-10' }), ids(caseId));
    expect({ status: res.status, code: (await json(res)).code }).toEqual({ status: 409, code: 'no_termination_date' });
    expect((await periodStates(caseId)).every(([, state]: [string, string]) => state === 'active')).toBe(true);
  });

  it('已經用舊值記下的案件：照記下的終止日走完取消期別，事件沒有被改寫', async () => {
    const caseId = await seedCase();
    await legacyStarted(caseId, '2026-12-10');
    const before = await startedEvents(caseId);
    await toSettling(caseId);
    expect((await settlementMeta(caseId)).terminationDate).toBe('2026-12-10');
    const res = await postCancelPeriods(jsonReq({ terminationDate: '2026-12-10' }), ids(caseId));
    expect({ status: res.status, body: await json(res) }).toEqual({ status: 200, body: { data: { cancelledPeriods: ['2027-01'], releasedToPrepaid: 0 } } });
    expect(await startedEvents(caseId)).toEqual(before);
    expect(before[0]).not.toHaveProperty('terminationKind');
  });

  it('終止日記錯：取消退租之後沒有終止日，重新發起後以新的一筆為準', async () => {
    const caseId = await seedCase();
    await postStart(jsonReq(MUTUAL), ids(caseId));
    expect(await recordedDate(caseId)).toBe('2026-12-10');

    expect((await postCancel(jsonReq(), ids(caseId))).status).toBe(200);
    expect(await caseState(caseId)).toBe('active');
    expect(await recordedDate(caseId)).toBeNull();

    expect((await postStart(jsonReq({ ...MUTUAL, terminationDate: '2026-11-30' }), ids(caseId))).status).toBe(200);
    expect(await recordedDate(caseId)).toBe('2026-11-30');
    await toSettling(caseId);
    const old = await postCancelPeriods(jsonReq({ terminationDate: '2026-12-10' }), ids(caseId));
    expect({ status: old.status, code: (await json(old)).code }).toEqual({ status: 409, code: 'termination_date_mismatch' });
    const res = await postCancelPeriods(jsonReq({ terminationDate: '2026-11-30' }), ids(caseId));
    expect((await json(res)).data.cancelledPeriods).toEqual(['2026-12', '2027-01']);
  });
});
