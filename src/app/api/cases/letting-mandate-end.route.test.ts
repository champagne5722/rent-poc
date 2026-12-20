import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { listUnitCaseHistory } from '@/lib/case-history';
import { activateCase, grantPropertyToPractice, seedPracticeOrg, type GrantedProperty } from '@/lib/case-store/entry-test-kit';
import { runScanTimers } from '@/lib/jobs/scan-timers';
import { mandateExpiryTimer } from '@/lib/jobs/timers/mandate-expiry';
import { createTimerRegistry } from '@/lib/jobs/timers/registry';
import { withTx } from '@/lib/pg/database';
import { actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import type { OrgRole } from '@/lib/request-context';
import { POST as postContract } from '../contracts/route';
import { POST as createForProperty, GET as getForProperty } from '../properties/[id]/listing/route';
import { POST as publish } from '../listings/[id]/publish/route';
import { POST as postTerminate } from './[id]/terminate/route';

// 委託租賃案件的結束（#1039，R13，ADR-0106 決議 9，ADR-0016 決議 9）。接縫是 route handler 與計時器。
// 兩個組織：kit.orgA 是經紀業者（受託人），kit.orgB 是屋主（委託人）。
// 結束指終止或到期。兩條路徑都必須在同一個交易：案件轉移、經紀業者憑這件案件的刊登下架、租賃單位的履歷多一筆、屋主收到通知。
//
// 到期的定案（#1039，法律題）：法律沒有明文規定委託租賃期滿的效果。民法的委任（第 528 條起）沒有類似租賃第 451 條的
// 默示更新；不動產經紀業管理條例第 21 條第 1 項規定簽訂委託契約書後才得刊登廣告。所以期滿隔天由計時器自動轉已到期並下架，
// 不等業者操作，與委託管理相同。終止照民法第 549 條第 1 項（任何一方得隨時終止委任），沿用委託管理既有的終止 API 與規則。

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

let kit: RouteDb;
beforeAll(async () => {
  vi.stubEnv('PRACTICE_REGISTRY', 'live');
  kit = await setupRouteDb();
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await kit.close();
});

const OWNER = newUlid();
const STRANGER = newUlid();
const TODAY = '2026-12-21';

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (method: string, payload?: unknown) =>
  new NextRequest('http://localhost/api/x', { method, headers: { 'content-type': 'application/json' }, body: payload === undefined ? undefined : JSON.stringify(payload) });
const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const NOT_FOUND = { status: 404, body: JSON.stringify({ error: '案件不存在' }) };

const asBrokerage = (role: OrgRole = 'admin') =>
  actAsContext({ kind: 'org', orgId: kit.orgA, hasPracticeEntity: true, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role, requestId: 't' });
const asOwnerOrg = (partyId = OWNER, role: OrgRole = 'admin') =>
  actAsContext({ kind: 'org', orgId: kit.orgB, hasPracticeEntity: false, userId: newUlid(), partyId, role, requestId: 't' });
const asParty = (partyId: string) => actAsContext({ kind: 'party', userId: newUlid(), partyId, requestId: 't' });

const rowsOf = <T,>(orgId: string, sql: string, params: unknown[] = [], partyId = TEST_PARTY_ID) =>
  withTx({ kind: 'org', orgId, partyId }, async (tx) => (await tx.query<T>(sql, params)).rows);
const stateOf = async (caseId: string) => (await rowsOf<{ state: string }>(kit.orgA, 'SELECT state FROM org.cases WHERE id = $1', [caseId]))[0].state;

let granted: GrantedProperty;
beforeEach(async () => {
  await kit.reset();
  await kit.asOwner((db) =>
    db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'owner@example.com', '林屋主'), ($2, 'stranger@example.com', '路人')`, [OWNER, STRANGER]),
  );
  await seedPracticeOrg(kit, {
    orgId: kit.orgA,
    licenses: { management: null, master_lease: null, brokerage: 'verified' },
    broker: { partyId: newUlid(), email: 'broker@example.com', name: '周經紀' },
  });
  granted = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'letting_mandate', submittedByPartyId: OWNER, address: '台北市大安區某路 1 號' });
});

/** 委託租賃案件從申請建立、生效（委託期間給定），經紀業者指定經紀人後發布刊登。回案件與刊登的 ID。 */
async function activeMandateWithListing(term: { startDate: string; endDate: string }): Promise<{ caseId: string; listingId: string }> {
  asBrokerage();
  const created = await postContract(req('POST', { case_kind: 'letting_mandate', request_id: granted.requestId }));
  const createdBody = await json(created);
  expect({ status: created.status, error: createdBody.error }).toEqual({ status: 201, error: undefined });
  const caseId = createdBody.data.case_id as string;
  await activateCase(kit, kit.orgA, caseId, term);

  const draft = await createForProperty(
    req('POST', { title: '大安區套房', description: '採光好', rent: 18000, deposit: 36000, available_from: '2027-01-01', marked_lat: 25.0337, marked_lng: 121.5434 }),
    ctx(granted.propertyId),
  );
  const draftBody = await json(draft);
  expect({ status: draft.status, error: draftBody.error }).toEqual({ status: 201, error: undefined });
  const listingId = draftBody.data.id as string;
  const [{ id: employmentId }] = await kit.asOwner(
    async (db) => (await db.query<{ id: string }>(`SELECT id FROM registry.practitioner_employments WHERE certificate_kind = 'real_estate_broker'`)).rows,
  );
  const published = await publish(req('POST', { broker_employment_id: employmentId }), ctx(listingId));
  expect({ status: published.status, error: (await json(published)).error }).toEqual({ status: 200, error: undefined });
  return { caseId, listingId };
}

/**
 * 生效中、委託期間的最後一天是 2026-12-20（已過）、經紀業者憑這件案件的刊登還在刊登中：計時器還沒跑的那一天。
 * 刊登的 API 在委託期間過後不准發布，所以刊登直接寫進資料庫（寫法同 src/lib/pg/case-terms.test.ts 的自動下架測試）。
 */
async function lapsedMandateWithListing(): Promise<{ caseId: string; listingId: string }> {
  asBrokerage();
  const created = await postContract(req('POST', { case_kind: 'letting_mandate', request_id: granted.requestId }));
  const createdBody = await json(created);
  expect({ status: created.status, error: createdBody.error }).toEqual({ status: 201, error: undefined });
  const caseId = createdBody.data.case_id as string;
  await activateCase(kit, kit.orgA, caseId, { startDate: '2026-01-01', endDate: '2026-12-20' });
  const listingId = newUlid();
  await withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, (tx) =>
    tx.query(
      `INSERT INTO org.listings (id, org_id, property_id, rental_unit_id, title, rent, deposit, city, district, public_address, property_type, lister_label, status, published_at, source_case_id)
       VALUES ($1, $2, $3, $4, '刊登', 18000, 36000, '臺北市', '大安區', '某路', '套房', '刊登者', 'published', now(), $5)`,
      [listingId, kit.orgA, granted.propertyId, granted.unitId, caseId],
    ),
  );
  return { caseId, listingId };
}

const listingOf = async () => {
  asBrokerage();
  const { data } = await json(await getForProperty(new NextRequest('http://localhost/x'), ctx(granted.propertyId)));
  return { status: data.status as string, unlisted_reason: (data.unlisted_reason ?? null) as string | null };
};
const historyOfBrokerage = () => withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, (tx) => listUnitCaseHistory(tx, granted.unitId));
const historyOfOwner = () => withTx({ kind: 'org', orgId: kit.orgB, partyId: OWNER }, (tx) => listUnitCaseHistory(tx, granted.unitId));
const ownerNotices = () =>
  rowsOf<{ kind: string; title: string; link_path: string }>(kit.orgB, `SELECT kind, title, link_path FROM org.notifications WHERE kind = 'mandate.ended'`, [], OWNER);
const caseEvents = (caseId: string, type: string) =>
  rowsOf<{ payload: Record<string, unknown>; from_state: string; to_state: string }>(
    kit.orgA,
    `SELECT payload, from_state, to_state FROM org.case_events WHERE case_id = $1 AND type = $2`,
    [caseId, type],
  );
const terminate = (caseId: string, reason = '屋主改自己出租') => postTerminate(req('POST', { reason }), ctx(caseId));

describe('委託租賃的終止：沿用委託管理的終止 API 與規則', () => {
  it('經紀業者的管理員終止：200，案件轉已終止，事件記原因；刊登在同一個交易下架；履歷記提前終止與原因；屋主收到通知', async () => {
    const { caseId } = await activeMandateWithListing({ startDate: '2026-01-01', endDate: '2029-12-31' });
    expect(await listingOf()).toEqual({ status: 'published', unlisted_reason: null });

    asBrokerage('admin');
    const res = await terminate(caseId);
    expect({ status: res.status, body: await json(res) }).toEqual({ status: 200, body: { data: { state: 'terminated' } } });
    expect(await stateOf(caseId)).toBe('terminated');
    expect(await caseEvents(caseId, 'terminated')).toEqual([{ payload: { reason: '屋主改自己出租' }, from_state: 'active', to_state: 'terminated' }]);
    expect(await listingOf()).toEqual({ status: 'unlisted', unlisted_reason: 'case_ended' });
    expect(await historyOfBrokerage()).toEqual([
      expect.objectContaining({ caseId, own: true, caseKind: 'letting_mandate', endReason: 'early_termination', endReasonText: '屋主改自己出租' }),
    ]);
    expect(await historyOfOwner()).toEqual([
      expect.objectContaining({ caseId: null, caseKind: 'letting_mandate', endReason: 'early_termination', endReasonText: '屋主改自己出租' }),
    ]);
    expect(await ownerNotices()).toEqual([{ kind: 'mandate.ended', title: '委託租賃已結束', link_path: `/owner/cases/${caseId}` }]);
  });

  it('委託人（屋主）終止：200；沒有組織脈絡的屋主也能終止', async () => {
    const { caseId } = await activeMandateWithListing({ startDate: '2026-01-01', endDate: '2029-12-31' });
    asParty(OWNER);
    const res = await terminate(caseId, '要換一家經紀業者');
    expect(res.status).toBe(200);
    expect(await stateOf(caseId)).toBe('terminated');
    expect(await listingOf()).toEqual({ status: 'unlisted', unlisted_reason: 'case_ended' });
  });

  it('重複終止：第二次 409 wrong_state；原因空白：400；案件與刊登不變', async () => {
    const { caseId } = await activeMandateWithListing({ startDate: '2026-01-01', endDate: '2029-12-31' });
    asOwnerOrg();
    expect((await terminate(caseId, '   ')).status).toBe(400);
    expect(await stateOf(caseId)).toBe('active');
    expect(await listingOf()).toEqual({ status: 'published', unlisted_reason: null });
    asOwnerOrg();
    expect((await terminate(caseId)).status).toBe(200);
    asOwnerOrg();
    const again = await terminate(caseId);
    // 訊息寫「委託案件」：委託管理與委託租賃共用同一個 route
    expect({ status: again.status, body: await json(again) }).toEqual({ status: 409, body: { error: '委託案件不在生效中，不能終止', code: 'wrong_state' } });
    expect(await caseEvents(caseId, 'terminated')).toHaveLength(1);
  });

  it('不能終止的人：業者的 staff 與 viewer、別的屋主、無關的人，回應與案件不存在逐位元相同', async () => {
    const { caseId } = await activeMandateWithListing({ startDate: '2026-01-01', endDate: '2029-12-31' });
    const snap = async (res: Response) => ({ status: res.status, body: await res.text() });
    for (const act of [() => asBrokerage('staff'), () => asBrokerage('viewer'), () => asOwnerOrg(STRANGER), () => asParty(STRANGER), () => asOwnerOrg(OWNER, 'viewer')]) {
      act();
      expect(await snap(await terminate(caseId))).toEqual(NOT_FOUND);
    }
    expect(await stateOf(caseId)).toBe('active');
    expect(await listingOf()).toEqual({ status: 'published', unlisted_reason: null });
  });
});

describe('委託租賃的到期：委託期間最後一天的隔天由計時器自動轉已到期', () => {
  const registry = () => {
    const r = createTimerRegistry();
    r.register(mandateExpiryTimer);
    return r;
  };

  it('最後一天當天不掃出；隔天起掃出（委託管理與委託租賃共用 mandate_expiry）', async () => {
    const { caseId } = await lapsedMandateWithListing();
    const scan = (today: string) => withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, (tx) => mandateExpiryTimer.scan(tx, today));
    expect(await scan('2026-12-20')).toEqual([]);
    expect(await scan(TODAY)).toEqual([{ subjectId: caseId, event: 'mandate_expired', date: TODAY }]);
  });

  it('計時器跑一次：案件轉已到期，刊登在同一個交易下架，履歷記到期，屋主收到通知；再跑一次不重複', async () => {
    const { caseId } = await lapsedMandateWithListing();
    const first = await runScanTimers(registry(), { today: TODAY, limit: 100 });
    expect({ fired: first.fired, failed: first.failed }).toEqual({ fired: 1, failed: 0 });
    expect(await stateOf(caseId)).toBe('expired');
    expect(await caseEvents(caseId, 'expired')).toEqual([{ payload: { validUntil: '2026-12-20' }, from_state: 'active', to_state: 'expired' }]);
    expect(await listingOf()).toEqual({ status: 'unlisted', unlisted_reason: 'case_ended' });
    expect(await historyOfOwner()).toEqual([
      expect.objectContaining({ caseKind: 'letting_mandate', periodStart: '2026-01-01', periodEnd: '2026-12-20', endReason: 'expiry', endReasonText: null }),
    ]);
    expect(await ownerNotices()).toEqual([{ kind: 'mandate.ended', title: '委託租賃已結束', link_path: `/owner/cases/${caseId}` }]);

    const second = await runScanTimers(registry(), { today: TODAY, limit: 100 });
    expect({ fired: second.fired, failed: second.failed }).toEqual({ fired: 0, failed: 0 });
    expect(await ownerNotices()).toHaveLength(1);
    expect(await historyOfOwner()).toHaveLength(1);
  });

  it('委託期間還沒過：計時器不動，案件生效中，刊登照常', async () => {
    const { caseId } = await activeMandateWithListing({ startDate: '2026-01-01', endDate: '2029-12-31' });
    const run = await runScanTimers(registry(), { today: TODAY, limit: 100 });
    expect(run.fired).toBe(0);
    expect(await stateOf(caseId)).toBe('active');
    expect(await listingOf()).toEqual({ status: 'published', unlisted_reason: null });
  });

  it('到期之後不能再終止：409 wrong_state', async () => {
    const { caseId } = await lapsedMandateWithListing();
    await runScanTimers(registry(), { today: TODAY, limit: 100 });
    asBrokerage('admin');
    const res = await terminate(caseId);
    expect({ status: res.status, code: (await json(res)).code }).toEqual({ status: 409, code: 'wrong_state' });
  });
});
