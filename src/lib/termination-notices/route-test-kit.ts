import fs from 'node:fs';
import { NextRequest } from 'next/server';
import { afterAll, afterEach, beforeAll, beforeEach, expect } from 'vitest';
import { POST as createContract } from '@/app/api/contracts/route';
import { POST as tenantConfirm } from '@/app/api/tenant/cases/[id]/inspections/[inspectionId]/confirm/route';
import { POST as postCreateInspection } from '@/app/api/cases/[id]/inspections/route';
import { PATCH as patchInspection } from '@/app/api/cases/[id]/inspections/[inspectionId]/route';
import { POST as postSubmitInspection } from '@/app/api/cases/[id]/inspections/[inspectionId]/submit/route';
import { POST as postNotice } from '@/app/api/cases/[id]/termination-notices/route';
import { findOrCreateParty, insertCaseMember } from '@/lib/case-store';
import { activateMandate, grantPropertyToPractice, seedPracticeOrg } from '@/lib/case-store/entry-test-kit';
import { ATTACH_CONTRACT_SQL, LINK_CASE_SQL } from '@/lib/case-store/link-sql';
import { DATA_DIR } from '@/lib/db';
import { setMailer } from '@/lib/mailer';
import { createMockMailer } from '@/lib/mailer/mock-mailer';
import { withTx } from '@/lib/pg/database';
import { actAs, actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import type { OrgTx } from '@/lib/pg/with-tx';
import type { OrgRole } from '@/lib/request-context';

// 終止通知的 route 測試共用的準備（#1603）。連線是 PGlite 的 app_rw，RLS、觸發器與 authorize() 都生效。
// 用法：測試檔自己寫 vi.mock('@/lib/db') 與 vi.mock('@/lib/current-request-context')（vi.mock 要寫在測試檔才會被提到最前面），
// 再在最外層呼叫一次 setupNoticeRouteDb()。案件、契約與成員用 SQL 建，入住點交、登記通知與之後的每一步都走真的 route。

export type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
export type Kind = 'lease' | 'master_lease' | 'sublease';

let kit: RouteDb;
/** 測試用的資料庫。只在 setupNoticeRouteDb() 的 beforeAll 之後有值。 */
export const routeDb = (): RouteDb => kit;

export function setupNoticeRouteDb(): void {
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
}

export const json = (res: Response) => res.json() as Promise<Json>;
export const snap = async (res: Response) => ({ status: res.status, body: await res.text() });
export const NOT_FOUND = { status: 404, body: JSON.stringify({ error: '案件不存在' }) };
export const PAST = new Date('2025-01-01T00:00:00.000Z');
export const PDF = new TextEncoder().encode('%PDF-1.4\n%%EOF');
export const ids = (id: string) => ({ params: Promise.resolve({ id }) });
export const nid = (id: string, noticeId: string) => ({ params: Promise.resolve({ id, noticeId }) });
export const rec = (id: string, inspectionId: string) => ({ params: Promise.resolve({ id, inspectionId }) });
export const req = (method: string, payload?: unknown, query = '') =>
  new NextRequest(`http://localhost/api/x${query}`, { method, headers: { 'content-type': 'application/json' }, body: payload === undefined ? undefined : JSON.stringify(payload) });
export const form = (fields: Json, file: Uint8Array | null = PDF) => {
  const body = new FormData();
  for (const [k, v] of Object.entries(fields)) if (v !== undefined) body.set(k, String(v));
  if (file) body.set('evidence', new File([file as BlobPart], '回執.pdf', { type: 'application/pdf' }));
  return new NextRequest('http://localhost/api/x', { method: 'POST', body });
};
export const inA = <T,>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, fn);
export const rowsOf = <T,>(sql: string, params: unknown[] = []) => inA(async (tx) => (await tx.query<T & Json>(sql, params)).rows);
export const ownerSql = (sql: string, params: unknown[] = []) =>
  kit.asOwner(async (db) => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
    try {
      return (await db.query(sql, params)).rows as Json[];
    } finally {
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    }
  });
export const asOrg = (role: OrgRole = 'admin') => actAsContext({ kind: 'org', orgId: kit.orgA, hasPracticeEntity: true, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role, requestId: 't' });
export const asTenant = (partyId: string) => actAsContext({ kind: 'party', userId: TEST_USER_ID, partyId, requestId: 't' });
/** 別的組織（orgB）的成員，例如代管案件的屋主。 */
export const asOwnerParty = (partyId: string, role: OrgRole = 'admin') =>
  actAsContext({ kind: 'org', orgId: kit.orgB, hasPracticeEntity: false, userId: newUlid(), partyId, role, requestId: 't' });

const ANNEX = [{ movableId: '01MVB0000000000000BHVEJFKE', provider: 'host', name: '冷氣', quantity: 1, repair: 'landlord', note: '' }];
const VERSION: Record<Kind, number> = { lease: 7, master_lease: 6, sublease: 5 };
export interface Seed {
  kind?: Kind;
  state?: string;
  term?: [string, string];
  anyTime?: 'allowed' | 'not_allowed';
  email?: boolean;
  /** 入住點交已雙方確認。 */
  movedIn?: boolean;
  master?: string;
  /** 案件的月租金（org.cases.monthly_rent）。 */
  monthlyRent?: number;
}

/** 在 orgA 建一件案件與已簽完的契約，出租人是目前的帳號。租期預設 2025-07-01 到 2027-06-30，已完成入住點交。 */
export async function seed(opts: Seed = {}): Promise<{ caseId: string; lessee: string }> {
  const kind = opts.kind ?? 'lease';
  const [start, end] = opts.term ?? ['2025-07-01', '2027-06-30'];
  const caseId = newUlid();
  const contractId = newUlid();
  let lessee = '';
  await inA(async (tx) => {
    await tx.query(
      `INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title, term_start, term_end, monthly_rent) VALUES ($1, $2, $3, $4, $5, '某某路 3 樓', $6, $7, $8)`,
      [caseId, kit.orgA, kind, opts.state ?? 'active', kind === 'lease' ? 'self_managed' : null, start, end, opts.monthlyRent ?? null],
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

const INSPECTION_DRAFT = { inspectedOn: '2025-07-01', meters: { electricity: 1, gas: 1, water: null }, rows: [{ rowNo: 0, condition: '正常' }] };

/**
 * 出租方建一份點交、填完並送出，回點交的編號。全程走 route，身分是呼叫時的身分。
 * 入住點交在生效中建，退租點交在退租中建。
 */
export async function submitInspection(caseId: string, kind: 'move_in' | 'move_out'): Promise<string> {
  const created = await postCreateInspection(req('POST', { kind }), ids(caseId));
  expect(created.status, await created.clone().text()).toBe(201);
  const id = (await json(created)).data.record.id as string;
  const patched = await patchInspection(req('PATCH', INSPECTION_DRAFT), rec(caseId, id));
  expect(patched.status, await patched.clone().text()).toBe(200);
  const submitted = await postSubmitInspection(req('POST'), rec(caseId, id));
  expect(submitted.status, await submitted.clone().text()).toBe(200);
  return id;
}

/** 承租人確認一份點交。確認後身分留在承租人，呼叫端自己切回去。 */
export async function confirmAsTenant(caseId: string, inspectionId: string, lessee: string): Promise<Response> {
  asTenant(lessee);
  return tenantConfirm(req('POST'), rec(caseId, inspectionId));
}

/** 入住點交：出租方（主辦組織）建立、送出，承租人確認。結束後身分是主辦組織的管理員。 */
export async function moveIn(caseId: string, lessee: string): Promise<void> {
  const id = await submitInspection(caseId, 'move_in');
  const confirmed = await confirmAsTenant(caseId, id, lessee);
  expect(confirmed.status, await confirmed.clone().text()).toBe(200);
  asOrg();
}

/** 台灣日期，今天加 offset 天（YYYY-MM-DD）。資料庫的今天也是台灣日期。 */
export const day = (offset: number): string => new Date(Date.now() + 8 * 3600_000 + offset * 86_400_000).toISOString().slice(0, 10);
/** 租期從 200 天前到 400 天後：已起租，離到期還很久。 */
export const RUNNING_TERM = (): [string, string] => [day(-200), day(400)];
/** 昨天送達、終止日在未來（預設 60 天後）的通知：出租人的法定事由，送達後滿 30 日。 */
export const futureNotice = (terminationOffset = 60) => ({
  basis: 'lessor_statutory', cause: 'unauthorized_sublet', noticedOn: day(-2), servedOn: day(-1), method: 'mail', reason: '另有規劃', terminationDate: day(terminationOffset),
});

/** 2026-01-10 送達。每種依據的填法。 */
export const SERVED = { noticedOn: '2026-01-08', servedOn: '2026-01-10', method: 'mail', reason: '另有規劃' };
export const ANY_TIME = { ...SERVED, basis: 'agreed_any_time', givenBy: 'lessor', terminationDate: '2026-02-28' };
export const LESSOR_STATUTORY = { ...SERVED, basis: 'lessor_statutory', cause: 'unauthorized_sublet', terminationDate: '2026-02-09' };
export const ARREARS = { ...LESSOR_STATUTORY, cause: 'rent_arrears', demandNoticedOn: '2025-12-20', demandDeadlineOn: '2026-01-05' };
export const record = (caseId: string, fields: Json, file: Uint8Array | null = PDF) => postNotice(form(fields, file), ids(caseId));
export async function recorded(caseId: string, fields: Json): Promise<Json> {
  const res = await record(caseId, fields);
  expect(res.status, await res.clone().text()).toBe(201);
  return (await json(res)).data;
}
export const refused = async (res: Response, status: number, code: string) => {
  const body = await json(res);
  expect({ status: res.status, code: body.code }, JSON.stringify(body)).toEqual({ status, code });
  return body;
};
export const stateOf = async (caseId: string) => (await rowsOf<{ state: string }>('SELECT state FROM org.cases WHERE id = $1', [caseId]))[0].state;
export const started = async (caseId: string) => (await rowsOf<{ payload: Json }>(`SELECT payload FROM org.case_events WHERE case_id = $1 AND type = 'move_out_started'`, [caseId])).map((r) => r.payload);
export const noticeCount = async (caseId: string) => (await rowsOf('SELECT id FROM org.termination_notices WHERE case_id = $1', [caseId])).length;
export const storedFiles = () => {
  const root = DATA_DIR;
  return fs.existsSync(root) ? (fs.readdirSync(root, { recursive: true }) as string[]).filter((f) => f.includes('termination-notice') && f.endsWith('.pdf')) : [];
};

/** 代管案件的屋主。 */
export const WANG = newUlid();

export interface ManagedSeed {
  caseId: string;
  /** 連結的委託管理案件。 */
  mandateCaseId: string;
  lessee: string;
}

/**
 * 代管租賃案件：orgA 是代管業者，屋主是王先生（orgB 的成員），委託範圍由 scopes 決定（'handover' 是點交）。
 * 委託走真的申請、接受與生效；租賃案件由業者從物件建立，再直接設成生效中、契約已簽完（租期預設 2025-07-01 到 2027-06-30，約定得任意終止）。
 * 結束後身分是業者的管理員。
 */
export async function seedManaged(scopes: string[], term: [string, string] = ['2025-07-01', '2027-06-30']): Promise<ManagedSeed> {
  const [start, end] = term;
  await kit.asOwner((db) => db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'wang@example.com', '王先生') ON CONFLICT DO NOTHING`, [WANG]));
  await seedPracticeOrg(kit, { orgId: kit.orgA });
  const granted = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'management', submittedByPartyId: WANG });
  const mandateCaseId = (await activateMandate(kit, { practiceOrgId: kit.orgA, granted, mandatorPartyId: WANG, scopes })).caseId;
  asOrg();
  const created = await createContract(req('POST', { case_kind: 'lease', property_id: granted.propertyId }));
  expect(created.status, await created.clone().text()).toBe(201);
  const { id: contractId, case_id: caseId } = (await json(created)).data;
  await ownerSql(`UPDATE org.cases SET state = 'active', term_start = $2, term_end = $3 WHERE id = $1`, [caseId, start, end]);
  await ownerSql(`UPDATE org.contracts SET status = 'completed', fields = fields || $2::jsonb WHERE id = $1`, [
    contractId, JSON.stringify({ templateVersion: 7, leaseTerms: { earlyTermination: 'allowed' }, equipmentAnnex: ANNEX, startDate: start, endDate: end }),
  ]);
  const lessee = await inA(async (tx) => {
    const partyId = await findOrCreateParty(tx, 'lessee@example.com', '承租人');
    await insertCaseMember(tx, caseId, { partyId, relation: 'lessee' }, PAST);
    return partyId;
  });
  return { caseId, mandateCaseId, lessee };
}
