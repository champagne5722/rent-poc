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
const day = (offset: number) => new Date(Date.now() + 8 * 3600_000 + offset * 86_400_000).toISOString().slice(0, 10);

/** 在 orgA 建一個案件，出租人是 actAs 的帳號。租期預設從 300 天前到 400 天後（已起租，離到期還很久）。 */
async function seedCase(opts: { kind?: Kind; state?: string; master?: string; term?: [string, string] } = {}): Promise<string> {
  const caseId = newUlid();
  const kind = opts.kind ?? 'lease';
  const [start, end] = opts.term ?? [day(-300), day(400)];
  await inA(async (tx) => {
    await tx.query(
      `INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title, term_start, term_end)
       VALUES ($1, $2, $3, $4, $5, '某某路 3 樓', $6, $7)`,
      [caseId, kit.orgA, kind, opts.state ?? 'active', kind === 'lease' ? 'self_managed' : null, start, end],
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

/** 雙方同意提前終止：30 天後終止，昨天談妥。 */
const MUTUAL = () => ({ endReason: 'mutual_termination', terminationDate: day(30), reason: '承租人工作調動', agreedOn: day(-1) });
/** #1603 之前畫面送的提前終止：分不出是一方通知還是雙方同意。 */
const OLD_EARLY = { endReason: 'early_termination', terminationDate: day(30), reason: '承租人工作調動' };

describe('POST /api/cases/[id]/move-out：結束原因（#1038；#1603 之後只留租期到期與雙方同意提前終止）', () => {
  it('到期：到期前 30 天起能發起，事件記 endReason expiry', async () => {
    const caseId = await seedCase({ term: [day(-300), day(30)] });
    const res = await postStart(jsonReq({ endReason: 'expiry' }), ids(caseId));
    expect(res.status).toBe(200);
    expect((await json(res)).data).toEqual({ state: 'move_out', subleaseNotice: null });
    expect((await startedEvent(caseId)).map((e) => e.payload)).toEqual([{ endReason: 'expiry' }]);
  });

  it('到期：離租期迄日還超過 30 天時擋下，回應帶租期迄日', async () => {
    const caseId = await seedCase({ term: [day(-300), day(31)] });
    const res = await postStart(jsonReq({ endReason: 'expiry' }), ids(caseId));
    expect(res.status).toBe(409);
    expect(await json(res)).toMatchObject({ code: 'term_not_ending', termEnd: day(31) });
    expect(await caseState(caseId)).toBe('active');
  });

  it('雙方同意提前終止：事件記終止日、原因文字、雙方同意的日期，並標明是雙方同意', async () => {
    const caseId = await seedCase();
    expect((await postStart(jsonReq(MUTUAL()), ids(caseId))).status).toBe(200);
    expect((await startedEvent(caseId))[0].payload).toEqual({
      endReason: 'early_termination', terminationKind: 'mutual_agreement', terminationDate: day(30), endReasonText: '承租人工作調動', agreedOn: day(-1),
      terminatedByLessor: null, knownOn: null, subleaseNoticeDeadline: null,
    });
  });

  it('沒有帶結束原因：擋下，案件留在生效中', async () => {
    const caseId = await seedCase();
    const res = await postStart(jsonReq(), ids(caseId));
    expect(res.status).toBe(400);
    expect((await json(res)).code).toBe('end_reason_required');
    expect(await caseState(caseId)).toBe('active');
    expect(await startedEvent(caseId)).toEqual([]);
  });

  it.each([
    ['只有種類', { endReason: 'early_termination' }],
    ['畫面送的完整欄位', OLD_EARLY],
    ['包租，屋主提前終止', { ...OLD_EARLY, terminatedByLessor: true, knownOn: day(-1) }],
  ])('舊的提前終止（%s）：擋下，回應寫明一方通知終止與雙方同意各自怎麼做', async (_label, body) => {
    const caseId = await seedCase({ kind: 'master_lease' });
    await seedCase({ kind: 'sublease', master: caseId });
    const res = await postStart(jsonReq(body), ids(caseId));
    expect(res.status).toBe(422);
    const payload = await json(res);
    expect(payload.code).toBe('termination_notice_required');
    for (const text of ['登記終止通知', '依據', '送達日', '證明', '雙方同意提前終止']) expect(payload.error, text).toContain(text);
    expect(await caseState(caseId)).toBe('active');
    expect(await startedEvent(caseId)).toEqual([]);
    // 沒有進退租中，也就沒有通知轉租承租人的提醒
    expect((await notices()).filter((n) => n.kind === 'master_lease.sublease_notice_due')).toEqual([]);
  });

  it.each([
    ['種類不認得', { endReason: 'other' }],
    ['雙方同意沒有原因', { ...MUTUAL(), reason: undefined }],
    ['雙方同意沒有終止日', { ...MUTUAL(), terminationDate: undefined }],
    ['雙方同意沒有同意的日期', { ...MUTUAL(), agreedOn: undefined }],
  ])('格式錯誤（%s）：400，案件留在生效中', async (_label, body) => {
    const caseId = await seedCase();
    const res = await postStart(jsonReq(body), ids(caseId));
    expect(res.status).toBe(400);
    expect((await json(res)).code).toBe('invalid_end_reason');
    expect(await caseState(caseId)).toBe('active');
    expect(await startedEvent(caseId)).toEqual([]);
  });

  it.each([
    ['早於租期開始', day(-301)],
    ['晚於租期結束', day(401)],
  ])('雙方同意的終止日%s：400 out_of_term，案件留在生效中', async (_label, terminationDate) => {
    const caseId = await seedCase();
    const res = await postStart(jsonReq({ ...MUTUAL(), terminationDate }), ids(caseId));
    expect(res.status).toBe(400);
    expect((await json(res)).code).toBe('out_of_term');
    expect(await caseState(caseId)).toBe('active');
  });

  it.each([day(-300), day(400)])('雙方同意的終止日是租期的第一天或最後一天（%s）：可以', async (terminationDate) => {
    const caseId = await seedCase();
    expect((await postStart(jsonReq({ ...MUTUAL(), terminationDate }), ids(caseId))).status).toBe(200);
  });

  it('雙方同意的日期晚於今天：400 agreed_on_in_future', async () => {
    const caseId = await seedCase();
    const res = await postStart(jsonReq({ ...MUTUAL(), agreedOn: day(2) }), ids(caseId));
    expect(res.status).toBe(400);
    expect((await json(res)).code).toBe('agreed_on_in_future');
  });
});

// 屋主提前終止包租時通知轉租承租人的期限（R12，條例第 30 條第 1 項）：屋主終止是一方通知終止，要登記終止通知，
// 提醒在登記當下發出，測試在 case-termination-notice.route.test.ts 與 case-termination-notice-gates.route.test.ts。
describe('包租從發起退租結束（到期或雙方同意）：轉租不自動消滅，也不提醒', () => {
  it('雙方同意提前終止：不是屋主提前終止，不提醒，subleaseNotice 是 null；轉租案件的狀態不變', async () => {
    const master = await seedCase({ kind: 'master_lease' });
    const open = await seedCase({ kind: 'sublease', master });
    const res = await postStart(jsonReq(MUTUAL()), ids(master));
    expect((await json(res)).data).toEqual({ state: 'move_out', subleaseNotice: null });
    expect((await notices()).filter((n) => n.kind === 'master_lease.sublease_notice_due')).toEqual([]);
    expect(await caseState(open)).toBe('active');
  });

  it('包租到期：不提醒', async () => {
    const master = await seedCase({ kind: 'master_lease', term: [day(-300), day(10)] });
    await seedCase({ kind: 'sublease', master });
    expect((await json(await postStart(jsonReq({ endReason: 'expiry' }), ids(master)))).data.subleaseNotice).toBeNull();
  });
});
