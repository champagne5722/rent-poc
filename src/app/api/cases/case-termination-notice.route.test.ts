import fs from 'node:fs';
import { NextRequest } from 'next/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getTerminationDate } from '@/lib/case-ledger/terminate';
import { findOrCreateParty, insertCaseMember } from '@/lib/case-store';
import { loadCaseDetailNext } from '@/lib/case-detail/server';
import { activateMandate, grantPropertyToPractice, seedPracticeOrg } from '@/lib/case-store/entry-test-kit';
import { ATTACH_CONTRACT_SQL, LINK_CASE_SQL } from '@/lib/case-store/link-sql';
import { DATA_DIR } from '@/lib/db';
import { runScanTimers } from '@/lib/jobs/scan-timers';
import { createTimerRegistry, type TimerFire } from '@/lib/jobs/timers/registry';
import { terminationNoticeAdvanceTimer } from '@/lib/jobs/timers/termination-notice-advance';
import { setMailer } from '@/lib/mailer';
import { createMockMailer } from '@/lib/mailer/mock-mailer';
import { withTx } from '@/lib/pg/database';
import { actAs, actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import type { OrgTx } from '@/lib/pg/with-tx';
import type { OrgRole } from '@/lib/request-context';
import { POST as tenantConfirm } from '../tenant/cases/[id]/inspections/[inspectionId]/confirm/route';
import { POST as createContract } from '../contracts/route';
import { POST as postAbandon } from './[id]/abandon/route';
import { POST as postCreateInspection } from './[id]/inspections/route';
import { PATCH as patchInspection } from './[id]/inspections/[inspectionId]/route';
import { POST as postSubmitInspection } from './[id]/inspections/[inspectionId]/submit/route';
import { POST as postMoveOut } from './[id]/move-out/route';
import { POST as postCancelMoveOut } from './[id]/move-out/cancel/route';
import { GET as getCase } from './[id]/route';
import { POST as postSettlement } from './[id]/settlement/route';
import { GET as getNotices, POST as postNotice } from './[id]/termination-notices/route';
import { POST as postCorrection } from './[id]/termination-notices/[noticeId]/corrections/route';
import { GET as getEvidence } from './[id]/termination-notices/[noticeId]/evidence/route';

// 依約或依法單方終止（#1603，規格 #1585「終止通知」）。接縫是 route 的回應、案件狀態、案件事件與租賃單位履歷。
// 連線是 PGlite 的 app_rw，RLS、觸發器與 authorize() 都生效。日期的純函式在 src/lib/termination-notices/rules.test.ts。

vi.mock('@/lib/db', async (importOriginal) => {
  const os = await import('node:os');
  const fsMod = await import('node:fs');
  const pathMod = await import('node:path');
  return { ...(await importOriginal<typeof import('@/lib/db')>()), DATA_DIR: fsMod.mkdtempSync(pathMod.join(os.tmpdir(), 'case-termination-notice-')) };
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
beforeEach(async () => {
  await kit.reset();
  actAs(kit.orgA);
  setMailer(createMockMailer());
});
afterEach(() => setMailer(undefined));

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const json = (res: Response) => res.json() as Promise<Json>;
const snap = async (res: Response) => ({ status: res.status, body: await res.text() });
const NOT_FOUND = { status: 404, body: JSON.stringify({ error: '案件不存在' }) };
const PAST = new Date('2025-01-01T00:00:00.000Z');
const PDF = new TextEncoder().encode('%PDF-1.4\n%%EOF');
const ids = (id: string) => ({ params: Promise.resolve({ id }) });
const nid = (id: string, noticeId: string) => ({ params: Promise.resolve({ id, noticeId }) });
const rec = (id: string, inspectionId: string) => ({ params: Promise.resolve({ id, inspectionId }) });
const req = (method: string, payload?: unknown, query = '') =>
  new NextRequest(`http://localhost/api/x${query}`, { method, headers: { 'content-type': 'application/json' }, body: payload === undefined ? undefined : JSON.stringify(payload) });
const form = (fields: Json, file: Uint8Array | null = PDF) => {
  const body = new FormData();
  for (const [k, v] of Object.entries(fields)) if (v !== undefined) body.set(k, String(v));
  if (file) body.set('evidence', new File([file as BlobPart], '回執.pdf', { type: 'application/pdf' }));
  return new NextRequest('http://localhost/api/x', { method: 'POST', body });
};
const inA = <T,>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, fn);
const rowsOf = <T,>(sql: string, params: unknown[] = []) => inA(async (tx) => (await tx.query<T & Json>(sql, params)).rows);
const ownerSql = (sql: string, params: unknown[] = []) =>
  kit.asOwner(async (db) => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
    try {
      return (await db.query(sql, params)).rows as Json[];
    } finally {
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    }
  });
const asOrg = (role: OrgRole = 'admin') => actAsContext({ kind: 'org', orgId: kit.orgA, hasPracticeEntity: true, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role, requestId: 't' });
const asTenant = (partyId: string) => actAsContext({ kind: 'party', userId: TEST_USER_ID, partyId, requestId: 't' });
const asOwnerParty = (partyId: string) => actAsContext({ kind: 'org', orgId: kit.orgB, hasPracticeEntity: false, userId: newUlid(), partyId, role: 'admin', requestId: 't' });

const ANNEX = [{ movableId: '01MVB0000000000000BHVEJFKE', provider: 'host', name: '冷氣', quantity: 1, repair: 'landlord', note: '' }];
type Kind = 'lease' | 'master_lease' | 'sublease';
const VERSION: Record<Kind, number> = { lease: 7, master_lease: 6, sublease: 5 };
interface Seed {
  kind?: Kind;
  state?: string;
  term?: [string, string];
  anyTime?: 'allowed' | 'not_allowed';
  email?: boolean;
  /** 入住點交已雙方確認。 */
  movedIn?: boolean;
  master?: string;
}

/** 在 orgA 建一件案件與已簽完的契約，出租人是目前的帳號。租期預設 2025-07-01 到 2027-06-30，已完成入住點交。 */
async function seed(opts: Seed = {}): Promise<{ caseId: string; lessee: string }> {
  const kind = opts.kind ?? 'lease';
  const [start, end] = opts.term ?? ['2025-07-01', '2027-06-30'];
  const caseId = newUlid();
  const contractId = newUlid();
  let lessee = '';
  await inA(async (tx) => {
    await tx.query(
      `INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title, term_start, term_end) VALUES ($1, $2, $3, $4, $5, '某某路 3 樓', $6, $7)`,
      [caseId, kit.orgA, kind, opts.state ?? 'active', kind === 'lease' ? 'self_managed' : null, start, end],
    );
    const leaseTerms = { earlyTermination: opts.anyTime ?? 'allowed', electronicNotice: opts.email ? 'agreed' : 'not_agreed', ...(opts.email ? { electronicNoticeWays: ['email'] } : {}) };
    await tx.query(`INSERT INTO org.contracts (id, org_id, case_id, contract_type, status, fields) VALUES ($1, $2, $3, $4, 'completed', $5::jsonb)`, [
      contractId, kit.orgA, caseId, kind, JSON.stringify({ templateVersion: VERSION[kind], leaseTerms, equipmentAnnex: ANNEX, startDate: start, endDate: end }),
    ]);
    await tx.query(ATTACH_CONTRACT_SQL, [caseId, contractId]);
    if (opts.master) await tx.query(LINK_CASE_SQL, [caseId, 'sublet_under', opts.master]);
    await tx.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'route-test@example.com', '路由測試帳號') ON CONFLICT DO NOTHING`, [TEST_PARTY_ID]);
    await insertCaseMember(tx, caseId, { partyId: TEST_PARTY_ID, relation: 'lessor' }, PAST);
    lessee = await findOrCreateParty(tx, 'lessee@example.com', '承租人');
    await insertCaseMember(tx, caseId, { partyId: lessee, relation: 'lessee' }, PAST);
  });
  if (opts.movedIn !== false && (opts.state ?? 'active') === 'active') await moveIn(caseId, lessee);
  return { caseId, lessee };
}

async function moveIn(caseId: string, lessee: string) {
  const created = await postCreateInspection(req('POST', { kind: 'move_in' }), ids(caseId));
  expect(created.status, await created.clone().text()).toBe(201);
  const id = (await json(created)).data.record.id as string;
  expect((await patchInspection(req('PATCH', { inspectedOn: '2025-07-01', meters: { electricity: 1, gas: 1, water: null }, rows: [{ rowNo: 0, condition: '正常' }] }), rec(caseId, id))).status).toBe(200);
  expect((await postSubmitInspection(req('POST'), rec(caseId, id))).status).toBe(200);
  asTenant(lessee);
  const confirmed = await tenantConfirm(req('POST'), rec(caseId, id));
  expect(confirmed.status, await confirmed.clone().text()).toBe(200);
  asOrg();
}

/** 2026-01-10 送達。每種依據的填法。 */
const SERVED = { noticedOn: '2026-01-08', servedOn: '2026-01-10', method: 'mail', reason: '另有規劃' };
const ANY_TIME = { ...SERVED, basis: 'agreed_any_time', givenBy: 'lessor', terminationDate: '2026-02-28' };
const LESSOR_STATUTORY = { ...SERVED, basis: 'lessor_statutory', cause: 'unauthorized_sublet', terminationDate: '2026-02-09' };
const ARREARS = { ...LESSOR_STATUTORY, cause: 'rent_arrears', demandNoticedOn: '2025-12-20', demandDeadlineOn: '2026-01-05' };
const record = (caseId: string, fields: Json, file: Uint8Array | null = PDF) => postNotice(form(fields, file), ids(caseId));
async function recorded(caseId: string, fields: Json): Promise<Json> {
  const res = await record(caseId, fields);
  expect(res.status, await res.clone().text()).toBe(201);
  return (await json(res)).data;
}
const refused = async (res: Response, status: number, code: string) => {
  const body = await json(res);
  expect({ status: res.status, code: body.code }, JSON.stringify(body)).toEqual({ status, code });
  return body;
};
const stateOf = async (caseId: string) => (await rowsOf<{ state: string }>('SELECT state FROM org.cases WHERE id = $1', [caseId]))[0].state;
const started = async (caseId: string) => (await rowsOf<{ payload: Json }>(`SELECT payload FROM org.case_events WHERE case_id = $1 AND type = 'move_out_started'`, [caseId])).map((r) => r.payload);
const noticeCount = async (caseId: string) => (await rowsOf('SELECT id FROM org.termination_notices WHERE case_id = $1', [caseId])).length;
const storedFiles = () => {
  const root = DATA_DIR;
  return fs.existsSync(root) ? (fs.readdirSync(root, { recursive: true }) as string[]).filter((f) => f.includes('termination-notice') && f.endsWith('.pdf')) : [];
};

describe('依據表：每一種依據的最早終止日（2026-01-10 送達）', () => {
  // 早一天擋下並寫出最早的一天，當天可以
  it.each([
    ['約定得任意終止，出租人', 'lease', { ...ANY_TIME }, '2026-02-28', '2026-01-31'],
    ['約定得任意終止，承租人', 'lease', { ...ANY_TIME, givenBy: 'lessee' }, '2026-02-10', '2026-02-09'],
    ['出租人的法定事由', 'lease', { ...LESSOR_STATUTORY }, '2026-02-09', '2026-02-08'],
    ['出租人收回重建', 'lease', { ...SERVED, basis: 'lessor_rebuild' }, '2026-04-10', '2026-04-09'],
    ['承租人的法定事由', 'lease', { ...SERVED, basis: 'lessee_statutory', cause: 'long_term_care' }, '2026-02-09', '2026-02-08'],
    ['承租人死亡，繼承人終止', 'lease', { ...SERVED, basis: 'lessee_death' }, '2026-02-09', '2026-02-08'],
    ['包租，屋主任意終止', 'master_lease', { ...ANY_TIME }, '2026-02-28', '2026-01-31'],
    ['轉租，次承租人的法定事由', 'sublease', { ...SERVED, basis: 'lessee_statutory', cause: 'uninhabitable' }, '2026-02-09', '2026-02-08'],
  ] as const)('%s', async (_label, kind, fields, earliest, tooEarly) => {
    const { caseId } = await seed({ kind });
    const body = await refused(await record(caseId, { ...fields, terminationDate: tooEarly }), 422, 'before_earliest');
    expect(body).toMatchObject({ earliestDate: earliest });
    expect(body.error).toContain(earliest);
    expect(await noticeCount(caseId)).toBe(0);
    const data = await recorded(caseId, { ...fields, terminationDate: earliest });
    expect(data).toMatchObject({ notice: { terminationDate: earliest, basis: fields.basis }, case: { state: 'move_out', hold: null } });
  });

  it('資料庫也守同一條：繞過程式直接寫入較早的終止日會被擋下', async () => {
    const { caseId } = await seed();
    const insert = (terminationDate: string) =>
      inA((tx) =>
        tx.query(
          `INSERT INTO org.termination_notices (id, org_id, case_id, given_by, basis, noticed_on, served_on, method, termination_date, reason, evidence_key, evidence_sha256, evidence_name, evidence_content_type, recorded_by_party_id)
           VALUES ($1, $2, $3, 'lessor', 'agreed_any_time', '2026-01-08', '2026-01-10', 'mail', $4, '原因', $5, repeat('a', 64), 'a.pdf', 'application/pdf', $6)`,
          [newUlid(), kit.orgA, caseId, terminationDate, `org/${kit.orgA}/termination-notice/x.pdf`, TEST_PARTY_ID],
        ),
      );
    await expect(insert('2026-01-31')).rejects.toThrow(/termination_notices_dates/);
    await expect(insert('2026-03-15')).rejects.toThrow(/termination_notices_dates/);
    await insert('2026-02-28');
  });
});

describe('擋下的說明', () => {
  it('終止日太早：寫明最早的一天、不另外賠償，要更早結束走雙方同意，補償最多一個月租金', async () => {
    const { caseId } = await seed();
    const { error } = await refused(await record(caseId, { ...ANY_TIME, terminationDate: '2026-01-31' }), 422, 'before_earliest');
    expect(error).toContain('最早的終止日是 2026-02-28');
    expect(error).toContain('不用另外賠償');
    expect(error).toContain('雙方同意終止');
    expect(error).toContain('補償最多一個月租金');
  });

  it('契約勾「不得任意終止」：第一種依據不出現也不能記，法定事由仍能用', async () => {
    const { caseId } = await seed({ anyTime: 'not_allowed' });
    const { data } = await json(await getNotices(req('GET', undefined, '?servedOn=2026-01-10'), ids(caseId)));
    expect(data.options.bases.map((b: Json) => b.basis)).toEqual(['lessor_statutory', 'lessor_rebuild', 'lessee_statutory', 'lessee_death']);
    expect(data.options.bases[0].givers).toEqual([{ givenBy: 'lessor', earliestDate: '2026-02-09' }]);
    await refused(await record(caseId, ANY_TIME), 422, 'any_time_not_agreed');
    await recorded(caseId, LESSOR_STATUTORY);
  });

  it('欠租：必須有催告日與期限', async () => {
    const { caseId } = await seed();
    await refused(await record(caseId, { ...ARREARS, demandNoticedOn: '' }), 422, 'demand_required');
    await refused(await record(caseId, { ...ARREARS, demandDeadlineOn: undefined }), 422, 'demand_required');
    expect((await recorded(caseId, ARREARS)).notice).toMatchObject({ cause: 'rent_arrears', demandNoticedOn: '2025-12-20', demandDeadlineOn: '2026-01-05' });
  });

  it('欠租月數只算給人看：沒有欠租也能登記，欠租月數扣掉押金前後都回', async () => {
    const { caseId } = await seed();
    await inA(async (tx) => {
      for (const month of ['10', '11', '12']) {
        await tx.query(`INSERT INTO org.receivable_periods (id, org_id, case_id, period_key, period_start, period_end, due_date, amount) VALUES ($1, $2, $3, $4, $5, $6, $5, 20000)`, [
          newUlid(), kit.orgA, caseId, `2025-${month}`, `2025-${month}-01`, `2025-${month}-28`,
        ]);
      }
    });
    const { data } = await json(await getNotices(req('GET'), ids(caseId)));
    expect(data.options.arrears).toMatchObject({ overdueAmount: 60000, monthlyRent: 20000, depositBalance: 0, months: 3, monthsAfterDeposit: 3, reachesTwoMonthsAfterDeposit: true });
    const other = await seed();
    expect((await json(await getNotices(req('GET'), ids(other.caseId)))).data.options.arrears).toMatchObject({ overdueAmount: 0, months: null, reachesTwoMonthsAfterDeposit: false });
    await recorded(other.caseId, ARREARS);
  });

  it('契約沒約定電子通知：不能記 Email，能記郵寄或對方簽收的當面交付；有約定時能記 Email', async () => {
    const none = await seed();
    await refused(await record(none.caseId, { ...ANY_TIME, method: 'email' }), 422, 'email_not_agreed');
    await recorded(none.caseId, { ...ANY_TIME, method: 'hand_delivery_signed' });
    const byMail = await seed();
    await recorded(byMail.caseId, { ...ANY_TIME, method: 'mail' });
    const agreed = await seed({ email: true });
    expect((await recorded(agreed.caseId, { ...ANY_TIME, method: 'email' })).notice.method).toBe('email');
  });

  it.each([
    ['沒有證明檔', ANY_TIME, null, 'evidence_required'],
    ['證明檔不是 PDF、JPEG 或 PNG', ANY_TIME, new TextEncoder().encode('hello'), undefined],
    ['依據不認得', { ...ANY_TIME, basis: 'x' }, PDF, undefined],
    ['任意終止沒有說是誰通知', { ...ANY_TIME, givenBy: '' }, PDF, undefined],
    ['日期不存在', { ...ANY_TIME, servedOn: '2026-02-30' }, PDF, undefined],
    ['沒有原因', { ...ANY_TIME, reason: ' ' }, PDF, undefined],
  ] as const)('格式錯誤（%s）：400，什麼都不寫', async (_label, fields, file, code) => {
    const { caseId } = await seed();
    const res = await record(caseId, fields, file);
    expect(res.status).toBe(400);
    expect((await json(res)).code).toBe(code);
    expect(await noticeCount(caseId)).toBe(0);
  });
});

describe('送達之後的案件', () => {
  it('已入住：同一個交易進退租中，事件記終止日與依據；第二次登記被擋，也不能單方取消退租', async () => {
    const { caseId } = await seed();
    const { notice } = await recorded(caseId, ANY_TIME);
    expect(await stateOf(caseId)).toBe('move_out');
    expect(await started(caseId)).toEqual([expect.objectContaining({ endReason: 'early_termination', terminationDate: '2026-02-28', endReasonText: '另有規劃', terminationNoticeId: notice.id, terminationBasis: 'agreed_any_time' })]);
    expect(await inA((tx) => getTerminationDate(tx, caseId))).toBe('2026-02-28');
    await refused(await record(caseId, ANY_TIME), 409, 'wrong_state');
    await refused(await postCancelMoveOut(req('POST'), ids(caseId)), 409, 'termination_notice_served');
    expect(await stateOf(caseId)).toBe('move_out');
    const audit = await rowsOf<{ payload: Json }>(`SELECT payload FROM audit.events WHERE action = 'termination_notice.record'`);
    expect(audit.map((a) => a.payload)).toEqual([{ caseId, noticeId: notice.id, basis: 'agreed_any_time', givenBy: 'lessor', method: 'mail' }]);
  });

  it('還沒入住：維持生效中並顯示終止日，入住點交雙方確認後才進退租中', async () => {
    const { caseId, lessee } = await seed({ movedIn: false });
    expect((await recorded(caseId, ANY_TIME)).case).toEqual({ state: null, hold: 'not_moved_in', subleaseNotice: null });
    expect(await stateOf(caseId)).toBe('active');
    const view = await loadCaseDetailNext(caseId, new Date('2026-01-12T04:00:00Z'));
    if (view.kind !== 'ok') throw new Error(view.kind);
    expect(view.detail.terminationNotice).toMatchObject({ terminationDate: '2026-02-28', hold: 'not_moved_in' });
    expect(view.detail.nextStep.headline).toContain('2026-02-28');
    await refused(await record(caseId, ANY_TIME), 409, 'notice_exists');
    await moveIn(caseId, lessee);
    expect(await stateOf(caseId)).toBe('move_out');
    expect(await started(caseId)).toEqual([expect.objectContaining({ terminationDate: '2026-02-28', terminationBasis: 'agreed_any_time' })]);
  });

  it('終止日早於起租日：通知記得進去，案件不進退租中', async () => {
    const { caseId } = await seed({ movedIn: false, term: ['2027-03-01', '2028-02-29'] });
    expect((await recorded(caseId, ANY_TIME)).case).toMatchObject({ state: null, hold: 'before_term_start' });
    expect(await stateOf(caseId)).toBe('active');
  });

  it('發起退租時有通知：結束原因用通知的，不用傳入的到期', async () => {
    const { caseId } = await seed({ movedIn: false });
    await recorded(caseId, ANY_TIME);
    expect((await postMoveOut(req('POST', { endReason: 'expiry' }), ids(caseId))).status).toBe(200);
    expect(await started(caseId)).toEqual([expect.objectContaining({ endReason: 'early_termination', terminationDate: '2026-02-28' })]);
  });

  it.each(['draft', 'signing'])('有%s的續約：通知記得進去，案件不進退租中，下一步要求先處理續約；放棄後才進', async (renewalState) => {
    const { caseId } = await seed();
    const renewalId = newUlid();
    await ownerSql(`INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title) VALUES ($1, $2, 'lease', $3, 'self_managed', '續約案件')`, [renewalId, kit.orgA, renewalState]);
    await inA((tx) => tx.query(`INSERT INTO org.case_renewals (id, org_id, case_id, source_case_id) VALUES ($1, $2, $3, $4)`, [newUlid(), kit.orgA, renewalId, caseId]));
    expect((await recorded(caseId, ANY_TIME)).case).toMatchObject({ state: null, hold: 'renewal_in_progress' });
    expect(await stateOf(caseId)).toBe('active');
    const view = await loadCaseDetailNext(caseId, new Date('2026-01-12T04:00:00Z'));
    if (view.kind !== 'ok') throw new Error(view.kind);
    expect(view.detail.nextStep.headline).toMatch(/2026-02-28.*先處理進行中的續約/);
    const abandoned = await postAbandon(req('POST', { reason: '不續約' }), ids(renewalId));
    expect(abandoned.status, await abandoned.clone().text()).toBe(200);
    expect(await stateOf(caseId)).toBe('move_out');
  });

  it('續約案件還沒起租：起租日到了由每天的計時器進退租中，沒到不動', async () => {
    const source = await seed({ state: 'closed' });
    const { caseId } = await seed({ movedIn: false, term: ['2025-07-01', '2027-06-30'] });
    await inA((tx) => tx.query(`INSERT INTO org.case_renewals (id, org_id, case_id, source_case_id) VALUES ($1, $2, $3, $4)`, [newUlid(), kit.orgA, caseId, source.caseId]));
    await ownerSql(`UPDATE org.cases SET term_start = '2027-03-01', term_end = '2029-02-28' WHERE id = $1`, [caseId]);
    expect((await recorded(caseId, { ...ANY_TIME, terminationDate: '2027-04-30' })).case).toMatchObject({ hold: 'not_moved_in' });
    const scan = (today: string) => withTx({ kind: 'org', orgId: kit.orgA, system: true }, (tx) => terminationNoticeAdvanceTimer.scan(tx, today));
    expect(await scan('2027-02-28')).toEqual([]);
    const fires = await scan('2027-03-01');
    expect(fires).toEqual([{ subjectId: caseId, event: 'move_out_due', date: '2027-03-01' }]);
    await withTx({ kind: 'org', orgId: kit.orgA, system: true }, (tx) => terminationNoticeAdvanceTimer.fire(tx, fires[0]));
    expect(await stateOf(caseId)).toBe('move_out');
    expect(await scan('2027-03-02')).toEqual([]);
  });

  it('排程掃描之後才被續約擋住：那次不進退租中，續約結束後下一次排程補推進，不會永久卡住', async () => {
    const { caseId } = await seed({ movedIn: false });
    await recorded(caseId, ANY_TIME);
    // 直接改成已入住、不經確認的流程，讓案件只能靠排程推進
    const source = await seed({ state: 'closed' });
    await inA((tx) => tx.query(`INSERT INTO org.case_renewals (id, org_id, case_id, source_case_id) VALUES ($1, $2, $3, $4)`, [newUlid(), kit.orgA, caseId, source.caseId]));
    const renewalId = newUlid();
    const registry = (blockBeforeFire: boolean) => {
      const timers = createTimerRegistry();
      timers.register({
        ...terminationNoticeAdvanceTimer,
        fire: async (tx: OrgTx, fire: TimerFire) => {
          if (blockBeforeFire) {
            await tx.query(`INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title) VALUES ($1, $2, 'lease', 'draft', 'self_managed', '續約案件')`, [renewalId, kit.orgA]);
            await tx.query(`INSERT INTO org.case_renewals (id, org_id, case_id, source_case_id) VALUES ($1, $2, $3, $4)`, [newUlid(), kit.orgA, renewalId, caseId]);
          }
          return terminationNoticeAdvanceTimer.fire(tx, fire);
        },
      });
      return timers;
    };
    expect(await runScanTimers(registry(true), { today: '2026-02-01', limit: 10 })).toMatchObject({ fired: 1, failed: 0 });
    expect(await stateOf(caseId)).toBe('active');
    // 續約不在了，但沒有經過會順便推進的放棄流程
    await ownerSql(`UPDATE org.cases SET state = 'aborted' WHERE id = $1`, [renewalId]);
    expect(await runScanTimers(registry(false), { today: '2026-02-02', limit: 10 })).toMatchObject({ fired: 1, failed: 0 });
    expect(await stateOf(caseId)).toBe('move_out');
    expect(await runScanTimers(registry(false), { today: '2026-02-03', limit: 10 })).toMatchObject({ fired: 0, skipped: 0, failed: 0 });
  });

  it('舊案件沒有租期起日：用應收期別最早的一天判斷，登記與更正都不會是系統錯誤', async () => {
    const legacy = async () => {
      const { caseId } = await seed();
      await ownerSql(`UPDATE org.cases SET term_start = NULL, term_end = NULL WHERE id = $1`, [caseId]);
      await inA((tx) =>
        tx.query(`INSERT INTO org.receivable_periods (id, org_id, case_id, period_key, period_start, period_end, due_date, amount) VALUES ($1, $2, $3, '2026-03', '2026-03-01', '2027-02-28', '2026-03-01', 20000)`, [newUlid(), kit.orgA, caseId]),
      );
      return caseId;
    };
    const early = await legacy();
    expect((await recorded(early, LESSOR_STATUTORY)).case).toMatchObject({ state: null, hold: 'before_term_start' });
    expect(await stateOf(early)).toBe('active');
    // 已在退租中時，更正成早於起日：擋下並說明
    const later = await legacy();
    const { notice } = await recorded(later, { ...LESSOR_STATUTORY, terminationDate: '2026-04-15' });
    expect(await stateOf(later)).toBe('move_out');
    await refused(await postCorrection(req('POST', { ...LESSOR_STATUTORY, correctionReason: '抄錯' }), nid(later, notice.id)), 422, 'before_term_start');
  });

  it('包租由屋主終止：同時回通知轉租承租人的期限，從送達日算', async () => {
    const master = await seed({ kind: 'master_lease' });
    const sub = await seed({ kind: 'sublease', master: master.caseId });
    const data = await recorded(master.caseId, ANY_TIME);
    expect(data.case.subleaseNotice).toMatchObject({ deadline: '2026-01-15', subleaseCaseIds: [sub.caseId] });
    expect((await started(master.caseId))[0]).toMatchObject({ terminatedByLessor: true, knownOn: '2026-01-10' });
  });

  it('包租在退租中更正成屋主終止，或更正送達日：重新算通知轉租承租人的期限並再通知一次', async () => {
    const master = await seed({ kind: 'master_lease' });
    await seed({ kind: 'sublease', master: master.caseId });
    const reminders = async () => (await rowsOf<{ body: string }>(`SELECT body FROM org.notifications WHERE kind = 'master_lease.sublease_notice_due' ORDER BY created_at, id`)).map((r) => r.body);
    const first = await recorded(master.caseId, { ...ANY_TIME, givenBy: 'lessee' });
    expect(first.case.subleaseNotice).toBeNull();
    expect(await reminders()).toHaveLength(0);
    const correct = async (id: string, fields: Json) => {
      const res = await postCorrection(req('POST', { ...ANY_TIME, correctionReason: '抄錯', ...fields }), nid(master.caseId, id));
      expect(res.status, await res.clone().text()).toBe(201);
      return (await json(res)).data;
    };
    const second = await correct(first.notice.id, {});
    expect(second.case.subleaseNotice).toMatchObject({ deadline: '2026-01-15', total: 1 });
    const third = await correct(second.notice.id, { servedOn: '2026-01-12' });
    expect(third.case.subleaseNotice).toMatchObject({ deadline: '2026-01-17' });
    // 期限沒有變時不重複通知
    expect((await correct(third.notice.id, { servedOn: '2026-01-12', reason: '改寫原因' })).case.subleaseNotice).toBeNull();
    expect(await reminders()).toHaveLength(2);
  });

  it('結案後：結束的來源是提前終止，並分得出依據', async () => {
    const { caseId } = await seed();
    await recorded(caseId, LESSOR_STATUTORY);
    await ownerSql(`UPDATE org.cases SET state = 'settling' WHERE id = $1`, [caseId]);
    const settled = await postSettlement(req('POST', { method: 'external', settledOn: '2026-03-01', note: '已結清' }), ids(caseId));
    expect(settled.status, await settled.clone().text()).toBe(201);
    expect((await json(await getCase(req('GET'), ids(caseId)))).data.case).toMatchObject({ state: 'closed', endSource: 'early_termination', endBasis: 'lessor_statutory' });
  });
});

describe('更正', () => {
  const FIX = { ...ANY_TIME, terminationDate: '2026-03-31', correctionReason: '終止日抄錯' };

  it('原本那一筆不改，另加一筆；終止日跟著有效的那一筆，證明檔沿用', async () => {
    const { caseId } = await seed();
    const first = (await recorded(caseId, ANY_TIME)).notice;
    const res = await postCorrection(req('POST', FIX), nid(caseId, first.id));
    expect(res.status, await res.clone().text()).toBe(201);
    const second = (await json(res)).data.notice;
    expect(second).toMatchObject({ correctsNoticeId: first.id, correctionReason: '終止日抄錯', terminationDate: '2026-03-31', evidenceName: '回執.pdf' });
    const { data } = await json(await getNotices(req('GET'), ids(caseId)));
    expect(data.notice.id).toBe(second.id);
    expect(data.history).toEqual([expect.objectContaining({ id: first.id, terminationDate: '2026-02-28' })]);
    expect(await inA((tx) => getTerminationDate(tx, caseId))).toBe('2026-03-31');
    // 已經更正過的那一筆不能再更正
    await refused(await postCorrection(req('POST', FIX), nid(caseId, first.id)), 409, 'notice_not_effective');
    // 更正也照同一組規則
    await refused(await postCorrection(req('POST', { ...FIX, terminationDate: '2026-01-31' }), nid(caseId, second.id)), 422, 'before_earliest');
    expect((await postCorrection(req('POST', { ...FIX, correctionReason: '' }), nid(caseId, second.id))).status).toBe(400);
  });

  it('寫入後不能改也不能刪：資料表的擁有者也被擋下', async () => {
    const { caseId } = await seed();
    const { notice } = await recorded(caseId, ANY_TIME);
    await expect(inA((tx) => tx.query(`UPDATE org.termination_notices SET reason = 'x' WHERE id = $1`, [notice.id]))).rejects.toThrow(/permission denied/);
    await expect(ownerSql(`UPDATE org.termination_notices SET reason = 'x' WHERE id = $1`, [notice.id])).rejects.toThrow(/只增不改/);
    await expect(ownerSql(`DELETE FROM org.termination_notices WHERE id = $1`, [notice.id])).rejects.toThrow(/只增不改/);
  });
});

describe('誰讀得到、誰能記', () => {
  it('別的組織：登記、讀取、更正與證明檔都和案件不存在相同，也不留下檔案', async () => {
    const { caseId } = await seed();
    const { notice } = await recorded(caseId, ANY_TIME);
    const files = storedFiles().length;
    expect(files).toBeGreaterThan(0);
    // 別的組織的人，在這件案件沒有任何關係
    asOwnerParty(newUlid());
    expect(await snap(await getNotices(req('GET'), ids(caseId)))).toEqual(NOT_FOUND);
    expect(await snap(await record(caseId, ANY_TIME))).toEqual(NOT_FOUND);
    expect(await snap(await getEvidence(req('GET'), nid(caseId, notice.id)))).toEqual(NOT_FOUND);
    expect(await snap(await postCorrection(req('POST', { ...ANY_TIME, correctionReason: 'x' }), nid(caseId, notice.id)))).toEqual(NOT_FOUND);
    expect(await withTx({ kind: 'org', orgId: kit.orgB }, async (tx) => (await tx.query('SELECT id FROM org.termination_notices')).rows)).toEqual([]);
    expect(storedFiles()).toHaveLength(files);
  });

  it('主辦組織下載得到證明檔；唯讀角色能讀不能記；承租人只看到種類、日期與原因，讀不到證明檔，也不能自己登記', async () => {
    const { caseId, lessee } = await seed({ movedIn: false });
    asOrg('viewer');
    expect(await snap(await record(caseId, ANY_TIME))).toEqual(NOT_FOUND);
    asOrg();
    const { notice } = await recorded(caseId, ANY_TIME);
    const file = await getEvidence(req('GET'), nid(caseId, notice.id));
    expect(file.status).toBe(200);
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(PDF);
    asOrg('viewer');
    expect((await json(await getNotices(req('GET'), ids(caseId)))).data).toMatchObject({ canRecord: false, options: null, notice: { id: notice.id } });
    asTenant(lessee);
    const { data } = await json(await getNotices(req('GET'), ids(caseId)));
    expect(data).toEqual({
      canRecord: false,
      options: null,
      notice: { id: notice.id, givenBy: 'lessor', basis: 'agreed_any_time', cause: null, noticedOn: '2026-01-08', servedOn: '2026-01-10', method: 'mail', terminationDate: '2026-02-28', reason: '另有規劃' },
    });
    expect(await snap(await getEvidence(req('GET'), nid(caseId, notice.id)))).toEqual(NOT_FOUND);
    expect(await snap(await record(caseId, ANY_TIME))).toEqual(NOT_FOUND);
  });

  describe('代管案件', () => {
    const WANG = newUlid();
    let mandateCaseId = '';
    async function managed(scopes: string[]): Promise<string> {
      await kit.asOwner((db) => db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'wang@example.com', '王先生')`, [WANG]));
      await seedPracticeOrg(kit, { orgId: kit.orgA });
      const granted = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'management', submittedByPartyId: WANG });
      mandateCaseId = (await activateMandate(kit, { practiceOrgId: kit.orgA, granted, mandatorPartyId: WANG, scopes })).caseId;
      asOrg();
      const created = await createContract(req('POST', { case_kind: 'lease', property_id: granted.propertyId }));
      expect(created.status, await created.clone().text()).toBe(201);
      const { id: contractId, case_id: caseId } = (await json(created)).data;
      await ownerSql(`UPDATE org.cases SET state = 'active', term_start = '2025-07-01', term_end = '2027-06-30' WHERE id = $1`, [caseId]);
      await ownerSql(`UPDATE org.contracts SET status = 'completed', fields = fields || $2::jsonb WHERE id = $1`, [contractId, JSON.stringify({ templateVersion: 7, leaseTerms: { earlyTermination: 'allowed' } })]);
      return caseId;
    }

    it('委託範圍不含點交：業者不能登記，由屋主登記；屋主下載得到自己附的證明檔', async () => {
      const caseId = await managed(['repair']);
      expect(await snap(await record(caseId, ANY_TIME))).toEqual(NOT_FOUND);
      asOwnerParty(WANG);
      expect((await json(await getNotices(req('GET'), ids(caseId)))).data).toMatchObject({ canRecord: true, options: { emailAllowed: false } });
      const { notice } = await recorded(caseId, ANY_TIME);
      expect((await getEvidence(req('GET'), nid(caseId, notice.id))).status).toBe(200);
      asOrg();
      expect((await json(await getNotices(req('GET'), ids(caseId)))).data).toMatchObject({ canRecord: false, notice: { id: notice.id } });
    });

    it('屋主登記後，讀得到催告日、檔名與案件還沒進退租中的原因，更正時才填得回去', async () => {
      const caseId = await managed(['repair']);
      asOwnerParty(WANG);
      const { notice } = await recorded(caseId, ARREARS);
      const { data } = await json(await getNotices(req('GET'), ids(caseId)));
      expect(data).toMatchObject({ canRecord: true, hold: 'not_moved_in', notice: { id: notice.id, demandNoticedOn: '2025-12-20', demandDeadlineOn: '2026-01-05', evidenceName: '回執.pdf' } });
    });

    it('委託範圍不含點交、已經入住：屋主登記後同一個交易進退租中', async () => {
      const caseId = await managed(['repair']);
      await ownerSql(`INSERT INTO org.inspection_records (id, org_id, case_id, kind, state, submitted_at, submitted_by_party_id, confirmed_at, created_by_party_id, inspected_on) VALUES ($1, $2, $3, 'move_in', 'confirmed', now(), $4, now(), $4, '2025-07-01')`, [newUlid(), kit.orgA, caseId, TEST_PARTY_ID]);
      asOwnerParty(WANG);
      expect((await recorded(caseId, ANY_TIME)).case).toMatchObject({ state: 'move_out', hold: null });
      expect(await stateOf(caseId)).toBe('move_out');
    });

    it('委託範圍含點交但委託已結束：業者不能登記也不能更正，屋主可以；業者附的證明檔屋主仍下載不到，也看不到檔名', async () => {
      const caseId = await managed(['handover']);
      const { notice } = await recorded(caseId, ANY_TIME);
      await ownerSql(`UPDATE org.cases SET state = 'terminated' WHERE id = $1`, [mandateCaseId]);
      const fix = { ...ANY_TIME, terminationDate: '2026-03-31', correctionReason: '抄錯' };
      expect(await snap(await postCorrection(req('POST', fix), nid(caseId, notice.id)))).toEqual(NOT_FOUND);
      asOwnerParty(WANG);
      const { data } = await json(await getNotices(req('GET'), ids(caseId)));
      expect(data).toMatchObject({ canRecord: true, notice: { id: notice.id, evidenceName: null } });
      expect(await snap(await getEvidence(req('GET'), nid(caseId, notice.id)))).toEqual(NOT_FOUND);
      // 沿用業者的證明檔會讓屋主下載到它，所以必須附自己的
      await refused(await postCorrection(req('POST', fix), nid(caseId, notice.id)), 422, 'evidence_required');
      const corrected = await postCorrection(form(fix), nid(caseId, notice.id));
      expect(corrected.status, await corrected.clone().text()).toBe(201);
    });

    it('委託範圍含點交：業者登記，屋主看得到種類、日期與原因，自己不能登記', async () => {
      const caseId = await managed(['handover']);
      asOwnerParty(WANG);
      await refused(await record(caseId, ANY_TIME), 409, 'handler_records');
      asOrg();
      const { notice } = await recorded(caseId, ANY_TIME);
      asOwnerParty(WANG);
      const { data } = await json(await getNotices(req('GET'), ids(caseId)));
      expect(data).toMatchObject({ canRecord: false, notice: { id: notice.id, reason: '另有規劃' } });
      expect(data.notice).not.toHaveProperty('evidenceName');
      expect(await snap(await getEvidence(req('GET'), nid(caseId, notice.id)))).toEqual(NOT_FOUND);
    });
  });
});
