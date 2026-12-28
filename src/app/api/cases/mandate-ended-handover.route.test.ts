import { NextRequest } from 'next/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { markProxyOwner } from '@/lib/case-store/entry-test-kit';
import { confirmMoveOut, custodies, day, inOrg, midnight, OWNER, OWNER_USER, ownerSql, rawRows, runDailyTimers, seedManagedLease, seedNextMandate, seedPeople, setMandateTerm } from '@/lib/case-store/handover-test-kit';
import { setMailer } from '@/lib/mailer';
import { createMockMailer } from '@/lib/mailer/mock-mailer';
import { actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import type { OrgRole } from '@/lib/request-context';
import { GET as listCases } from './route';
import { GET as getCase } from './[id]/route';
import { POST as postRepair } from './[id]/repairs/route';
import { POST as postRelease } from './[id]/release/route';
import { POST as postSettlement } from './[id]/settlement/route';
import { POST as postTerminate } from './[id]/terminate/route';

// 委託管理結束的隔天，由屋主接著處理原本的租約（#1594，ADR-0122）。接縫是 route handler 的回應與正式的每日排程。
// 連線是 PGlite 的 app_rw，RLS、觸發器與 authorize() 都生效。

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
  setMailer(createMockMailer());
});
afterEach(() => setMailer(undefined));

const asPractice = (role: OrgRole = 'admin') =>
  actAsContext({ kind: 'org', orgId: kit.orgA, hasPracticeEntity: true, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role, requestId: 't' });
const asOwner = (role: OrgRole = 'admin') => actAsContext({ kind: 'org', orgId: kit.orgB, hasPracticeEntity: false, userId: OWNER_USER, partyId: OWNER, role, requestId: 't' });
const ids = (id: string) => ({ params: Promise.resolve({ id }) });
const jsonReq = (payload: unknown) =>
  new NextRequest('http://localhost/api/x', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
const NOT_FOUND = JSON.stringify({ error: '案件不存在' });
const repair = (caseId: string) => postRepair(jsonReq({ description: '冷氣不冷' }), ids(caseId));
const statusOf = async (res: Promise<Response>) => (await res).status;
const handlers = async (caseId: string) => (await custodies(kit, caseId)).map((c) => [c.handler_org_id === kit.orgB ? '屋主' : '業者', c.basis]);
const noticesOf = (orgId: string) => inOrg<{ kind: string; body: string }>(orgId, `SELECT kind, body FROM org.notifications WHERE kind LIKE 'mandate.%' ORDER BY id`);

describe('委託到期', () => {
  it('委託期間的最後一天：業者能寫、屋主不能；隔天排程跑完：業者不能寫、屋主能', async () => {
    const { mandate, leaseCaseId } = await seedManagedLease(kit, { validUntil: day(0) });
    await runDailyTimers();
    asOwner();
    expect(await statusOf(repair(leaseCaseId))).toBe(404);
    asPractice();
    expect(await statusOf(repair(leaseCaseId))).toBe(201);

    await setMandateTerm(kit, mandate.caseId, { start: day(-300), end: day(-1) });
    await runDailyTimers();
    asPractice();
    const refused = await repair(leaseCaseId);
    expect({ status: refused.status, body: await refused.text() }).toEqual({ status: 404, body: NOT_FOUND });
    asOwner();
    expect(await statusOf(repair(leaseCaseId))).toBe(201);
    expect(await handlers(leaseCaseId)).toEqual([['業者', 'case_created'], ['屋主', 'mandate_ended']]);
  });

  it('隔天排程還沒跑：業者已經不能寫（看期滿日，不看排程）', async () => {
    const { leaseCaseId } = await seedManagedLease(kit, { validUntil: day(-1) });
    asPractice();
    expect(await statusOf(repair(leaseCaseId))).toBe(404);
  });

  it('排程漏跑三天後執行一次：經手的起日仍是委託結束的隔天 00:00。重複執行不多寫', async () => {
    const { mandate, leaseCaseId } = await seedManagedLease(kit, { validUntil: day(-3) });
    await runDailyTimers();
    const once = await custodies(kit, leaseCaseId);
    expect(once).toHaveLength(2);
    expect(once[1]).toMatchObject({ handler_org_id: kit.orgB, basis: 'mandate_ended', basis_id: mandate.caseId, started_at: midnight(day(-2)), ended_at: null });
    expect(once[0].ended_at).toEqual(midnight(day(-2)));
    await runDailyTimers();
    await runDailyTimers(day(1));
    expect(await custodies(kit, leaseCaseId)).toEqual(once);
    expect(await noticesOf(kit.orgB)).toHaveLength(1);
    expect(await noticesOf(kit.orgA)).toHaveLength(1);
  });
});

describe('提前終止', () => {
  it('當下生效，同一個交易就換手：不必等排程，屋主當下能寫、業者不能', async () => {
    const { mandate, leaseCaseId } = await seedManagedLease(kit, { validUntil: day(300) });
    asPractice();
    const before = Date.now();
    expect(await statusOf(postTerminate(jsonReq({ reason: '雙方合意終止' }), ids(mandate.caseId)))).toBe(200);
    const [, now] = await custodies(kit, leaseCaseId);
    expect(now).toMatchObject({ handler_org_id: kit.orgB, basis: 'mandate_ended', basis_id: mandate.caseId });
    expect(now.started_at.getTime()).toBeGreaterThanOrEqual(before - 1000);
    expect(await statusOf(repair(leaseCaseId))).toBe(404);
    asOwner();
    expect(await statusOf(repair(leaseCaseId))).toBe(201);
  });

  it('同一家業者的新委託隔天才開始：當天沒有有效的委託，照樣換手，業者當天不能寫；新委託開始後換回', async () => {
    const granted = await seedPeople(kit);
    const { mandate, leaseCaseId } = await seedManagedLease(kit, { validUntil: day(30), granted });
    const next = await seedNextMandate(kit, granted, { start: day(1), end: day(300) });
    asPractice();
    expect(await statusOf(postTerminate(jsonReq({ reason: '雙方合意終止' }), ids(mandate.caseId)))).toBe(200);
    expect(await statusOf(repair(leaseCaseId))).toBe(404);
    expect(await handlers(leaseCaseId)).toEqual([['業者', 'case_created'], ['屋主', 'mandate_ended']]);
    asOwner();
    expect(await statusOf(repair(leaseCaseId))).toBe(201);

    await setMandateTerm(kit, next.caseId, { start: day(0), end: day(300) });
    await runDailyTimers(day(1));
    expect(await handlers(leaseCaseId)).toEqual([['業者', 'case_created'], ['屋主', 'mandate_ended'], ['業者', 'mandate_started']]);
    asPractice();
    expect(await statusOf(repair(leaseCaseId))).toBe(201);
  });

  it('已經確認退租點交、點交證明還沒送簽：屋主當下就在結算中，結得了案', async () => {
    const { mandate, leaseCaseId } = await seedManagedLease(kit, { validUntil: day(300) });
    await confirmMoveOut(kit, leaseCaseId);
    asPractice();
    expect(await statusOf(postTerminate(jsonReq({ reason: '雙方合意終止' }), ids(mandate.caseId)))).toBe(200);
    asOwner();
    const settled = await postSettlement(jsonReq({ settledOn: day(0), note: '結清', unsettledReason: '押金另行返還' }), ids(leaseCaseId));
    expect({ status: settled.status, body: await settled.json() }).toMatchObject({ status: 201, body: { data: { state: 'closed' } } });
  });
});

describe('新舊委託同時存在：看今天有效的那一件', () => {
  const link = (caseId: string, mandateCaseId: string | null) =>
    mandateCaseId === null
      ? ownerSql(kit, `DELETE FROM org.case_links WHERE case_id = $1 AND kind = 'managed_under'`, [caseId])
      : ownerSql(kit, `UPDATE org.case_links SET prerequisite_case_id = $2 WHERE case_id = $1 AND kind = 'managed_under'`, [caseId, mandateCaseId]);

  it.each(['沒有連到任何委託', '已經連到還沒開始的委託'])('舊委託還有效、下一期已經簽好，租約%s：業者照常處理', async (which) => {
    const granted = await seedPeople(kit);
    const { leaseCaseId } = await seedManagedLease(kit, { validUntil: day(10), granted });
    const next = await seedNextMandate(kit, granted, { start: day(11), end: day(300) });
    await link(leaseCaseId, which === '沒有連到任何委託' ? null : next.caseId);
    asPractice();
    expect(await statusOf(repair(leaseCaseId))).toBe(201);
  });

  it.each(['沒有連到任何委託', '已經連到還沒開始的委託'])('舊委託昨天到期、下一期明天才開始、排程還沒跑，租約%s：業者不能寫', async (which) => {
    const granted = await seedPeople(kit);
    const { leaseCaseId } = await seedManagedLease(kit, { validUntil: day(-1), granted });
    const next = await seedNextMandate(kit, granted, { start: day(1), end: day(300) });
    await link(leaseCaseId, which === '沒有連到任何委託' ? null : next.caseId);
    asPractice();
    expect(await statusOf(repair(leaseCaseId))).toBe(404);
  });
});

describe('同一家業者再委託', () => {
  it('隔天接續：不換手，業者繼續處理，案件改連新的委託', async () => {
    const granted = await seedPeople(kit);
    const { mandate, leaseCaseId } = await seedManagedLease(kit, { validUntil: day(0), granted });
    const next = await seedNextMandate(kit, granted, { start: day(0), end: day(300) });
    await setMandateTerm(kit, mandate.caseId, { start: day(-300), end: day(-1) });
    await runDailyTimers();
    expect(await handlers(leaseCaseId)).toEqual([['業者', 'case_created']]);
    asPractice();
    expect(await statusOf(repair(leaseCaseId))).toBe(201);
    expect(await inOrg(kit.orgA, `SELECT org.case_prerequisite_id(org_id, id, 'managed_under') AS m FROM org.cases WHERE id = $1`, [leaseCaseId])).toEqual([{ m: next.caseId }]);
  });

  it('隔 5 天才接續：中間由屋主經手，新的委託開始後換回業者', async () => {
    const granted = await seedPeople(kit);
    const { leaseCaseId } = await seedManagedLease(kit, { validUntil: day(-2), granted });
    const next = await seedNextMandate(kit, granted, { start: day(4), end: day(300) });
    await runDailyTimers();
    expect(await handlers(leaseCaseId)).toEqual([['業者', 'case_created'], ['屋主', 'mandate_ended']]);
    asOwner();
    expect(await statusOf(repair(leaseCaseId))).toBe(201);
    asPractice();
    expect(await statusOf(repair(leaseCaseId))).toBe(404);

    await setMandateTerm(kit, next.caseId, { start: day(0), end: day(300) });
    await runDailyTimers(day(1));
    expect(await handlers(leaseCaseId)).toEqual([['業者', 'case_created'], ['屋主', 'mandate_ended'], ['業者', 'mandate_started']]);
    expect(await statusOf(repair(leaseCaseId))).toBe(201);
    asOwner();
    expect(await statusOf(repair(leaseCaseId))).toBe(404);
  });
});

describe('結束此案件', () => {
  it('一般屋主：沒有這個動作，屋主與業者都是 404', async () => {
    const { leaseCaseId } = await seedManagedLease(kit, { validUntil: day(-1) });
    await runDailyTimers();
    asPractice();
    expect(await statusOf(postRelease(jsonReq({}), ids(leaseCaseId)))).toBe(404);
    asOwner();
    expect(await statusOf(postRelease(jsonReq({}), ids(leaseCaseId)))).toBe(404);
  });

  it('代辦帳號的屋主：不換手，業者的管理員能結束案件，經理人不能', async () => {
    const { leaseCaseId, granted } = await seedManagedLease(kit, { validUntil: day(-1) });
    await markProxyOwner(kit, granted.requestId);
    await runDailyTimers();
    expect(await handlers(leaseCaseId)).toEqual([['業者', 'case_created']]);
    asPractice('staff');
    expect(await statusOf(postRelease(jsonReq({}), ids(leaseCaseId)))).toBe(404);
    asPractice();
    expect(await statusOf(repair(leaseCaseId))).toBe(404);
    expect(await statusOf(postRelease(jsonReq({}), ids(leaseCaseId)))).toBe(200);
  });
});

describe('結束此案件的出口只留給代辦帳號：不能交給屋主的案件列為待處理（盲審必改 5）', () => {
  const setSwitch = (enabled: boolean) =>
    kit.asOwner((db) => db.query(`INSERT INTO control.switches (name, enabled) VALUES ('handover:mandate_ended', $1) ON CONFLICT (name) DO UPDATE SET enabled = EXCLUDED.enabled, updated_at = now()`, [enabled]));
  const pendingOf = (orgId: string) => rawRows<{ kind: string; body: string }>(kit, orgId, `SELECT kind, body FROM org.notifications WHERE kind LIKE 'mandate.pending_%' ORDER BY id`);
  /** 業者對這件案件能做的結束動作，和案件不存在的回應相同。 */
  const noExit = async (caseId: string) => {
    asPractice();
    const [mine, missing] = [await postRelease(jsonReq({}), ids(caseId)), await postRelease(jsonReq({}), ids(newUlid()))];
    expect({ s: mine.status, b: await mine.text() }).toEqual({ s: missing.status, b: await missing.text() });
    expect(mine.status).toBe(404);
    expect(await statusOf(repair(caseId))).toBe(404);
  };
  const stateOf = async (caseId: string) => (await rawRows<{ state: string }>(kit, kit.orgA, 'SELECT state FROM org.cases WHERE id = $1', [caseId]))[0].state;

  it('換手被維運關掉、屋主是一般帳號：業者的管理員沒有結束案件的動作。業者與屋主各收到一則待處理的通知，不重複；打開之後交給屋主', async () => {
    const { leaseCaseId } = await seedManagedLease(kit, { validUntil: day(-1) });
    await setSwitch(false);
    await noExit(leaseCaseId);
    await runDailyTimers();
    await noExit(leaseCaseId);
    expect(await stateOf(leaseCaseId)).toBe('active');
    expect(await handlers(leaseCaseId)).toEqual([['業者', 'case_created']]);
    const [toPractice, toOwner] = [await pendingOf(kit.orgA), await pendingOf(kit.orgB)];
    expect([toPractice.map((n) => n.kind), toOwner.map((n) => n.kind)]).toEqual([['mandate.pending_handover_disabled'], ['mandate.pending_handover_disabled']]);
    expect(toPractice[0].body).toContain('不能由你結束');
    expect(JSON.stringify([toPractice, toOwner])).not.toMatch(/@|承租人乙|地址/);

    await setSwitch(true);
    asOwner();
    expect(await statusOf(repair(leaseCaseId))).toBe(201);
    expect(await handlers(leaseCaseId)).toEqual([['業者', 'case_created'], ['屋主', 'mandate_ended']]);
  });

  it('找不到屋主的組織（委託沒有來源申請）：業者的管理員沒有結束案件的動作，案件不換手也不結束。業者收到一則待處理的通知', async () => {
    const { mandate, leaseCaseId } = await seedManagedLease(kit, { validUntil: day(300) });
    // 舊資料：委託管理案件與租賃案件都沒有連到申請，單位上也沒有申請的委託範圍，查不到屋主是哪一個組織
    await kit.asOwner(async (db) => {
      await db.query('DELETE FROM registry.request_cases WHERE case_id IN ($1, $2)', [mandate.caseId, leaseCaseId]);
      await db.query('DELETE FROM registry.request_mandate_scopes WHERE case_id = $1', [mandate.caseId]);
    });
    // 來源申請建立後不得修改，所以暫時關掉守門：這種資料只有更早的舊版留得下來
    await kit.asOwner(async (db) => {
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
      await db.exec('ALTER TABLE org.cases DISABLE TRIGGER cases_source_guard; ALTER TABLE org.cases DISABLE TRIGGER cases_source_sync');
      try {
        await db.query('UPDATE org.cases SET source_request_id = NULL WHERE id IN ($1, $2)', [mandate.caseId, leaseCaseId]);
      } finally {
        await db.exec('ALTER TABLE org.cases ENABLE TRIGGER cases_source_guard; ALTER TABLE org.cases ENABLE TRIGGER cases_source_sync');
        await db.query(`SELECT set_config('app.org_id', '', false)`);
      }
    });
    await setMandateTerm(kit, mandate.caseId, { start: day(-300), end: day(-1) });
    await noExit(leaseCaseId);
    await runDailyTimers();
    await noExit(leaseCaseId);
    expect(await stateOf(leaseCaseId)).toBe('active');
    expect(await handlers(leaseCaseId)).toEqual([['業者', 'case_created']]);
    const toPractice = await pendingOf(kit.orgA);
    expect(toPractice.map((n) => n.kind)).toEqual(['mandate.pending_no_owner_org']);
    expect(toPractice[0].body).toContain('請聯絡平台處理');
    expect(await pendingOf(kit.orgB)).toEqual([]);
  });

  it('案件的出租人已經不是委託人：不交給原委託人，業者也不能結束，列為待處理', async () => {
    const { leaseCaseId } = await seedManagedLease(kit, { validUntil: day(300) });
    // 出租人換成另一位（不是委託人，也不是委託人組織的成員）
    const other = newUlid();
    await kit.asOwner((db) => db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'new-owner@example.com', '新屋主')`, [other]));
    await ownerSql(kit, `UPDATE org.case_members SET party_id = $2 WHERE case_id = $1 AND relation = 'lessor' AND upper_inf(valid_period)`, [leaseCaseId, other]);
    const [{ id: mandateId }] = await rawRows<{ id: string }>(kit, kit.orgA, `SELECT prerequisite_case_id AS id FROM org.case_links WHERE case_id = $1 AND kind = 'managed_under'`, [leaseCaseId]);
    await setMandateTerm(kit, mandateId, { start: day(-300), end: day(-1) });
    await noExit(leaseCaseId);
    expect(await handlers(leaseCaseId)).toEqual([['業者', 'case_created']]);
    expect((await pendingOf(kit.orgA)).map((n) => n.kind)).toEqual(['mandate.pending_lessor_changed']);
  });
});

describe('通知與看得到的範圍', () => {
  it('屋主與業者各收到一則：寫日期與件數，不寫承租人', async () => {
    await seedManagedLease(kit, { validUntil: day(-1) });
    await runDailyTimers();
    const [owner, practice] = [await noticesOf(kit.orgB), await noticesOf(kit.orgA)];
    expect([owner.length, practice.length]).toEqual([1, 1]);
    expect(owner[0].body).toContain(day(0));
    expect(owner[0].body).toContain('1 件');
    expect(practice[0].body).toContain(day(-1));
    expect(JSON.stringify([owner, practice])).not.toContain('承租人乙');
  });

  it('換手後業者讀這件案件，和案件不存在相同；屋主讀得到', async () => {
    const { leaseCaseId } = await seedManagedLease(kit, { validUntil: day(-1) });
    await runDailyTimers();
    asPractice();
    const [mine, missing] = [await getCase(jsonReq({}), ids(leaseCaseId)), await getCase(jsonReq({}), ids(newUlid()))];
    expect({ s: mine.status, b: await mine.text() }).toEqual({ s: missing.status, b: await missing.text() });
    asOwner();
    expect(await statusOf(getCase(jsonReq({}), ids(leaseCaseId)))).toBe(200);
  });

  it('案件清單用物件篩選：屋主用自己的物件編號找得到接手的案件；業者用自己的找不到', async () => {
    const { granted, mandate, leaseCaseId } = await seedManagedLease(kit, { validUntil: day(300) });
    const listed = async (propertyId: string) => {
      const res = await listCases(new NextRequest(`http://localhost/api/cases?property_id=${propertyId}`));
      // 委託結束後，業者因申請而有的物件列也看不到：回應是物件不存在，沒有 data
      return (((await res.json()).data ?? []) as { id: string }[]).map((c) => c.id);
    };
    asPractice();
    expect(await listed(granted.propertyId)).toContain(leaseCaseId);
    expect(await statusOf(postTerminate(jsonReq({ reason: '雙方合意終止' }), ids(mandate.caseId)))).toBe(200);
    expect(await listed(granted.propertyId)).not.toContain(leaseCaseId);
    asOwner();
    expect(await listed(granted.ownerPropertyId)).toEqual([leaseCaseId]);
  });

  it('不能用續約的來源案件試探別的組織的案件：沒經手的和不存在的，錯誤完全相同', async () => {
    const { leaseCaseId } = await seedManagedLease(kit, { validUntil: day(30) });
    const probe = (source: string) =>
      inOrg(kit.orgB, `INSERT INTO org.case_renewals (org_id, case_id, source_case_id, source_org_id) VALUES ($1, $2, $3, $4)`, [kit.orgB, newUlid(), source, kit.orgA]).then(
        () => 'ok',
        (e: { code?: string; message: string }) => `${e.code} ${e.message}`,
      );
    const denied = await probe(leaseCaseId);
    expect(denied).toContain('42501');
    expect(await probe(newUlid())).toBe(denied);
  });
});
