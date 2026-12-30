import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { insertCaseMember } from '@/lib/case-store';
import { LINK_CASE_SQL } from '@/lib/case-store/link-sql';
import { withTx } from '@/lib/pg/database';
import { actAs, setupRouteDb, TEST_PARTY_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import type { OrgTx } from '@/lib/pg/with-tx';
import { POST as postStart } from './[id]/move-out/route';

// 發起退租時記下結束原因（#1038，規格 #1028 User Story 6），與包租提前終止時提醒包租業者通知轉租承租人（R12，條例第 30 條第 1 項）。
// 接縫是 route 的回應、案件事件與站內通知。連線是 PGlite 的 app_rw，RLS、觸發器與 authorize() 都生效。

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

const inA = <T,>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: kit.orgA }, fn);
const taipeiToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei' }).format(new Date());

type Kind = 'lease' | 'master_lease' | 'sublease';

/** 在 orgA 建一個案件，出租人是 actAs 的帳號。租期 2026-01-01 到 2027-12-31。 */
async function seedCase(opts: { kind?: Kind; state?: string; master?: string } = {}): Promise<string> {
  const caseId = newUlid();
  const kind = opts.kind ?? 'lease';
  await inA(async (tx) => {
    await tx.query(
      `INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title, term_start, term_end)
       VALUES ($1, $2, $3, $4, $5, '某某路 3 樓', '2026-01-01', '2027-12-31')`,
      [caseId, kit.orgA, kind, opts.state ?? 'active', kind === 'lease' ? 'self_managed' : null],
    );
    if (opts.master) await tx.query(LINK_CASE_SQL, [caseId, 'sublet_under', opts.master]);
    await tx.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'route-test@example.com', '路由測試帳號') ON CONFLICT DO NOTHING`, [TEST_PARTY_ID]);
    await insertCaseMember(tx, caseId, { partyId: TEST_PARTY_ID, relation: 'lessor' }, PAST);
  });
  return caseId;
}

const startedEvent = (caseId: string) =>
  inA(async (tx) =>
    (await tx.query<{ payload: Record<string, unknown> }>(`SELECT payload FROM org.case_events WHERE case_id = $1 AND type = 'move_out_started'`, [caseId])).rows,
  );
const caseState = (caseId: string) => inA(async (tx) => (await tx.query<{ state: string }>(`SELECT state FROM org.cases WHERE id = $1`, [caseId])).rows[0].state);
const notices = () =>
  inA(async (tx) => (await tx.query<{ kind: string; title: string; body: string; link_path: string }>(`SELECT kind, title, body, link_path FROM org.notifications ORDER BY id`)).rows);

const EARLY = { endReason: 'early_termination', terminationDate: '2027-03-31', reason: '承租人工作調動' };
// 舊的「提前終止」只剩包租案件能用（#1786）；租賃與轉租案件改用雙方同意提前終止，見 case-mutual-termination.route.test.ts
const MASTER_EARLY = { ...EARLY, terminatedByLessor: false };

describe('POST /api/cases/[id]/move-out：結束原因（#1038）', () => {
  it('到期：事件記 endReason expiry', async () => {
    const caseId = await seedCase();
    const res = await postStart(jsonReq({ endReason: 'expiry' }), ids(caseId));
    expect(res.status).toBe(200);
    expect((await json(res)).data).toEqual({ state: 'move_out', subleaseNotice: null });
    expect((await startedEvent(caseId)).map((e) => e.payload)).toEqual([{ endReason: 'expiry' }]);
  });

  it('提前終止（包租）：事件記終止日與原因文字', async () => {
    const caseId = await seedCase({ kind: 'master_lease' });
    expect((await postStart(jsonReq(MASTER_EARLY), ids(caseId))).status).toBe(200);
    expect((await startedEvent(caseId))[0].payload).toMatchObject({ endReason: 'early_termination', terminationDate: '2027-03-31', endReasonText: '承租人工作調動' });
  });

  it('沒有帶結束原因：照常發起，事件的 endReason 是 null（畫面補上之前的相容）', async () => {
    const caseId = await seedCase();
    expect((await postStart(jsonReq(), ids(caseId))).status).toBe(200);
    expect((await startedEvent(caseId)).map((e) => e.payload)).toEqual([{ endReason: null }]);
  });

  it.each([
    ['種類不認得', { endReason: 'other' }],
    ['提前終止沒有原因', { endReason: 'early_termination', terminationDate: '2027-03-31' }],
    ['提前終止沒有終止日', { endReason: 'early_termination', reason: '原因' }],
  ])('格式錯誤（%s）：400，案件留在生效中', async (_label, body) => {
    const caseId = await seedCase();
    const res = await postStart(jsonReq(body), ids(caseId));
    expect(res.status).toBe(400);
    expect(await caseState(caseId)).toBe('active');
    expect(await startedEvent(caseId)).toEqual([]);
  });

  it.each([
    ['早於租期開始', '2025-12-31'],
    ['晚於租期結束', '2028-01-01'],
  ])('終止日%s：400 out_of_term，案件留在生效中', async (_label, terminationDate) => {
    const caseId = await seedCase({ kind: 'master_lease' });
    const res = await postStart(jsonReq({ ...MASTER_EARLY, terminationDate }), ids(caseId));
    expect(res.status).toBe(400);
    expect((await json(res)).code).toBe('out_of_term');
    expect(await caseState(caseId)).toBe('active');
  });

  it.each(['2026-01-01', '2027-12-31'])('終止日是租期的第一天或最後一天（%s）：可以', async (terminationDate) => {
    const caseId = await seedCase({ kind: 'master_lease' });
    expect((await postStart(jsonReq({ ...MASTER_EARLY, terminationDate }), ids(caseId))).status).toBe(200);
  });
});

describe('包租提前終止：轉租不自動消滅，提醒包租業者通知轉租承租人（R12）', () => {
  const LESSOR_TERMINATED = { ...EARLY, reason: '屋主要收回自住', terminatedByLessor: true, knownOn: '2026-03-01' };

  it('屋主提前終止：回應帶通知期限與未結束的轉租案件，寫站內通知，事件記知悉日與期限；轉租案件的狀態不變', async () => {
    const master = await seedCase({ kind: 'master_lease' });
    const open1 = await seedCase({ kind: 'sublease', master });
    const open2 = await seedCase({ kind: 'sublease', master, state: 'move_out' });
    await seedCase({ kind: 'sublease', master, state: 'closed' });

    const res = await postStart(jsonReq(LESSOR_TERMINATED), ids(master));
    expect(res.status).toBe(200);
    const data = (await json(res)).data;
    expect(data.state).toBe('move_out');
    expect(data.subleaseNotice.deadline).toBe('2026-03-06');
    expect([...data.subleaseNotice.subleaseCaseIds].sort()).toEqual([open1, open2].sort());
    expect(data.subleaseNotice.total).toBe(2);

    expect((await startedEvent(master))[0].payload).toMatchObject({ terminatedByLessor: true, knownOn: '2026-03-01', subleaseNoticeDeadline: '2026-03-06' });
    expect(await caseState(open1)).toBe('active');
    expect(await caseState(open2)).toBe('move_out');

    const [notice] = (await notices()).filter((n) => n.kind === 'master_lease.sublease_notice_due');
    expect(notice.link_path).toBe(`/cases/${master}`);
    expect(notice.body).toContain('2026-03-06');
    expect(notice.body).toContain('第 30 條第 1 項');
    // 通知不放原因文字：原因可能含個資
    expect(notice.body).not.toContain('自住');
  });

  it('屋主提前終止但沒有未結束的轉租案件：subleaseNotice 的 total 是 0，不寫通知', async () => {
    const master = await seedCase({ kind: 'master_lease' });
    const res = await postStart(jsonReq(LESSOR_TERMINATED), ids(master));
    expect((await json(res)).data.subleaseNotice).toEqual({ deadline: '2026-03-06', subleaseCaseIds: [], total: 0 });
    expect((await notices()).filter((n) => n.kind === 'master_lease.sublease_notice_due')).toEqual([]);
  });

  it('包租業者自己提前終止（不是屋主）：不提醒，subleaseNotice 是 null', async () => {
    const master = await seedCase({ kind: 'master_lease' });
    await seedCase({ kind: 'sublease', master });
    const res = await postStart(jsonReq({ ...EARLY, terminatedByLessor: false }), ids(master));
    expect((await json(res)).data.subleaseNotice).toBeNull();
    expect((await notices()).filter((n) => n.kind === 'master_lease.sublease_notice_due')).toEqual([]);
  });

  it.each([
    ['沒有說是不是屋主提前終止', { ...EARLY }, 'terminated_by_required'],
    ['屋主提前終止沒有知悉日', { ...EARLY, terminatedByLessor: true }, 'known_on_required'],
  ])('包租案件提前終止%s：400 %s', async (_label, body, code) => {
    const master = await seedCase({ kind: 'master_lease' });
    const res = await postStart(jsonReq(body), ids(master));
    expect(res.status).toBe(400);
    expect((await json(res)).code).toBe(code);
    expect(await caseState(master)).toBe('active');
  });

  it('知悉日晚於今天：400 known_on_in_future', async () => {
    const master = await seedCase({ kind: 'master_lease' });
    const tomorrow = new Date(Date.now() + 86_400_000 * 2);
    const knownOn = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei' }).format(tomorrow);
    expect(knownOn > taipeiToday()).toBe(true);
    const res = await postStart(jsonReq({ ...LESSOR_TERMINATED, knownOn }), ids(master));
    expect(res.status).toBe(400);
    expect((await json(res)).code).toBe('known_on_in_future');
  });

  it('包租到期：不提醒', async () => {
    const master = await seedCase({ kind: 'master_lease' });
    await seedCase({ kind: 'sublease', master });
    expect((await json(await postStart(jsonReq({ endReason: 'expiry' }), ids(master)))).data.subleaseNotice).toBeNull();
  });
});
