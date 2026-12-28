import { NextRequest } from 'next/server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { POST as postRenewal } from '@/app/api/cases/[id]/renewal/route';
import { POST as postTerminate } from '@/app/api/cases/[id]/terminate/route';
import { runScanTimers } from '../jobs/scan-timers';
import { timerRegistry } from '../jobs/timers';
import { callAs, overlapping, pausableDriver, setupPgRouteDb, type ConcurrentRouteDb, type PausableDriver } from '../pg/concurrent-route-test-kit';
import { useTxDriver as installTxDriver, withTx } from '../pg/database';
import { TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '../pg/route-test-kit';
import type { OrgTx } from '../pg/with-tx';
import type { RequestContext } from '../request-context';
import { grantPropertyToPractice } from './entry-test-kit';
import { onContractOutcomeForCase } from './contract-subscription';
import { CaseCreationBlocked } from './commands';
import { custodies, day, OWNER, OWNER_USER, rawRows, seedManagedLease, seedNextMandate, seedPeople } from './handover-test-kit';
import { createCaseFromProperty } from './property-entry';

// 委託接續、換回業者與建立案件，和換手同時發生（#1594，做法留言第四節的並行情境）。兩條連線的真實 PostgreSQL，只在有 TEST_DATABASE_URL 時執行。
// 委託期間直接寫成過去或今天，等於時間往前走。

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/concurrent-route-test-kit')).callerRequestContext,
}));

const adminUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!adminUrl)('委託接續與換回，和換手同時發生（真實 PostgreSQL）', () => {
  let db: ConcurrentRouteDb;
  let kit: RouteDb;
  let pausable: PausableDriver;
  let people: Awaited<ReturnType<typeof seedPeople>>;
  beforeAll(async () => {
    db = await setupPgRouteDb(adminUrl!, 5);
    pausable = pausableDriver(db.driver);
    installTxDriver(pausable.driver);
    kit = db.kit as RouteDb; // 只用到組織編號與 asOwner
    people = await seedPeople(kit);
  });
  afterAll(() => db?.close());

  const owner = (): RequestContext => ({ kind: 'org', orgId: kit.orgB, hasPracticeEntity: false, userId: OWNER_USER, partyId: OWNER, role: 'admin', requestId: 't' });
  const practice = <T,>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, fn);
  const handlers = async (caseId: string) => (await custodies(kit, caseId)).map((c) => (c.handler_org_id === kit.orgB ? '屋主' : '業者'));
  const linkedTo = async (caseId: string) =>
    (await practice((tx) => tx.query<{ id: string }>(`SELECT org.case_prerequisite_id(org_id, id, 'managed_under') AS id FROM org.cases WHERE id = $1`, [caseId]))).rows[0].id;
  /** 屋主那一筆經手紀錄結束時的界線編號：在它之前寫的版本，就是屋主經手期間寫的。 */
  const lastVersionOf = async (caseId: string) =>
    (await rawRows<{ v: string }>(kit, kit.orgA, `SELECT last_version_id::text AS v FROM org.case_custodies WHERE case_id = $1 AND handler_org_id = $2 AND ended_at IS NOT NULL ORDER BY started_at DESC LIMIT 1`, [caseId, kit.orgB]))[0].v;
  /** 每日排程同一天只執行一次，每次呼叫用不同的一天當冪等鍵。 */
  let runs = 0;
  const daily = async () => expect((await runScanTimers(timerRegistry, { today: day(runs++), limit: 500 })).failures).toEqual([]);
  /** 每個測試用新的房子。 */
  let used = false;
  async function property() {
    if (!used) {
      used = true;
      return people;
    }
    return grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'management', submittedByPartyId: OWNER });
  }

  it('舊委託昨天期滿、新委託今天才簽完，簽完和每日排程同時：不互等。簽完之前由屋主經手，簽完之後換回業者並連到新的委託', async () => {
    const granted = await property();
    const { leaseCaseId } = await seedManagedLease(kit, { validUntil: day(-1), granted, createdNow: true });
    const next = await seedNextMandate(kit, granted, { start: day(0), end: day(300) }, 'signing');
    // 舊委託昨天期滿，新委託還沒簽完：今天沒有有效的委託，第一個碰到的交易就把案件交給屋主，起日是今天 00:00
    expect(await handlers(leaseCaseId)).toEqual(['業者', '屋主']);
    const paused = pausable.pauseAfter(/lock_mandate_leases/);
    const activating = practice((tx) => onContractOutcomeForCase(tx, next.contractId, { type: 'completed' }));
    await paused.reached;
    const expiring = daily();
    await expect.poll(() => db.lockWaiters!(), { timeout: 10_000 }).toBeGreaterThan(0);
    paused.resume();
    await Promise.all([activating, expiring]);
    await daily();
    expect(await handlers(leaseCaseId)).toEqual(['業者', '屋主', '業者']);
    expect(await linkedTo(leaseCaseId)).toBe(next.caseId);
  });

  it('屋主在空檔建立續約，還沒提交時新的委託簽完：換回等續約提交。續約成立，換回的時間晚於屋主寫下的每一筆紀錄，屋主之後查得到', async () => {
    const granted = await property();
    const { leaseCaseId } = await seedManagedLease(kit, { validUntil: day(-3), granted, createdNow: true });
    const next = await seedNextMandate(kit, granted, { start: day(-1), end: day(300) }, 'signing');
    expect(await handlers(leaseCaseId)).toEqual(['業者', '屋主']);
    const [renewed] = await overlapping(
      db,
      pausable.pauseAfter(/INSERT INTO org\.case_renewals/),
      () => callAs(owner(), async () => {
        const res = await postRenewal(new NextRequest('http://localhost/api/x', { method: 'POST' }), { params: Promise.resolve({ id: leaseCaseId }) });
        return { status: res.status, body: await res.json() };
      }),
      () => practice((tx) => onContractOutcomeForCase(tx, next.contractId, { type: 'completed' })),
    );
    expect(renewed.status, JSON.stringify(renewed.body)).toBe(201);
    const rows = await custodies(kit, leaseCaseId);
    expect(rows.map((c) => (c.handler_org_id === kit.orgB ? '屋主' : '業者'))).toEqual(['業者', '屋主', '業者']);
    // 屋主在續約的交易裡寫進來源案件的紀錄，全部早於換回的時間：它們留在屋主經手的期間裡
    const [{ last }] = await rawRows<{ last: Date }>(kit, kit.orgA, `SELECT max(recorded_at) AS last FROM org.case_record_versions WHERE scope_id = $1 AND id <= $2`, [leaseCaseId, await lastVersionOf(leaseCaseId)]);
    expect(rows[1].ended_at!.getTime()).toBeGreaterThan(last.getTime());
    // 續約是屋主自己的案件，換回之後仍在屋主那裡
    const { rows: mine } = await withTx({ kind: 'org', orgId: kit.orgB }, (tx) => tx.query('SELECT 1 FROM org.cases WHERE id = $1', [renewed.body.data.case_id]));
    expect(mine).toHaveLength(1);
  });

  describe('終止委託和建立租賃案件同時（完整的終止入口：POST /api/cases/[id]/terminate）', () => {
    const admin = (): RequestContext => ({ kind: 'org', orgId: kit.orgA, hasPracticeEntity: true, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role: 'admin', requestId: 't' });
    const terminate = (mandateCaseId: string) =>
      callAs(admin(), async () => {
        const res = await postTerminate(
          new NextRequest('http://localhost/api/x', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ reason: '雙方合意終止' }) }),
          { params: Promise.resolve({ id: mandateCaseId }) },
        );
        return res.status;
      });
    const create = (granted: Awaited<ReturnType<typeof property>>) =>
      practice((tx) =>
        createCaseFromProperty(tx, {
          orgId: kit.orgA,
          hostRole: 'practice',
          lessorPartyId: TEST_PARTY_ID,
          property: { id: granted.propertyId, name: '地址', address: '地址', rental_unit_id: granted.unitId },
          caseKind: 'lease',
        }, new Date()),
      );
    /** 這個單位上、委託已經無效、卻還在業者手上而且沒結束的代管租賃案件。不經過 withTx 讀：之後任何交易都會把它補交，這裡要看的是兩個交易提交的當下。 */
    const leftWithPractice = (unitId: string) =>
      rawRows<{ id: string }>(
        kit,
        kit.orgA,
        `SELECT k.id FROM org.cases k JOIN org.case_custodies u ON u.org_id = k.org_id AND u.case_id = k.id AND u.ended_at IS NULL AND u.handler_org_id = k.org_id
          WHERE k.org_id = $1 AND k.case_kind = 'lease' AND k.business_type = 'managed' AND k.state NOT IN ('closed', 'aborted') AND k.rental_unit_id = $2`,
        [kit.orgA, unitId],
      );

    it('建立先開始、還沒提交時終止：終止等建立提交，同一個交易把剛建立的那一件也交給屋主，沒有留在業者手上的案件', async () => {
      const granted = await property();
      const { mandate, leaseCaseId } = await seedManagedLease(kit, { granted, createdNow: true });
      const paused = pausable.pauseAfter(/INSERT INTO org\.cases/);
      const creating = create(granted);
      await paused.reached;
      const terminating = terminate(mandate.caseId);
      // 終止不是等在鎖上，就是已經做完（沒有排隊的舊做法）。兩種都往下走，由最後的斷言判定
      const done = terminating.then(() => true);
      await expect.poll(async () => (await db.lockWaiters!()) > 0 || (await Promise.race([done, Promise.resolve(false)])), { timeout: 10_000 }).toBe(true);
      paused.resume();
      const [created, status] = await Promise.all([creating, terminating]);
      expect(status).toBe(200);
      expect(await leftWithPractice(granted.unitId)).toEqual([]);
      expect([await handlers(leaseCaseId), await handlers(created)]).toEqual([['業者', '屋主'], ['業者', '屋主']]);
    });

    it('終止先開始、還沒提交時建立：建立等終止提交，之後看到委託已經終止而不建立，沒有留在業者手上的案件', async () => {
      const granted = await property();
      const { mandate, leaseCaseId } = await seedManagedLease(kit, { granted, createdNow: true });
      const paused = pausable.pauseAfter(/UPDATE org\.cases SET state = \$2, state_version/);
      const terminating = terminate(mandate.caseId);
      await paused.reached;
      const creating = create(granted).then(
        (id) => ({ created: id as string | null, blocked: null as string | null }),
        (error: unknown) => {
          if (!(error instanceof CaseCreationBlocked)) throw error;
          return { created: null, blocked: error.reasons.map((r) => r.code).join(',') };
        },
      );
      const done = creating.then(() => true);
      await expect.poll(async () => (await db.lockWaiters!()) > 0 || (await Promise.race([done, Promise.resolve(false)])), { timeout: 10_000 }).toBe(true);
      paused.resume();
      const [status, outcome] = await Promise.all([terminating, creating]);
      expect(status).toBe(200);
      expect(await leftWithPractice(granted.unitId)).toEqual([]);
      expect(outcome.created).toBeNull();
      // 委託結束後，業者因為申請而有的物件列也跟著失效，所以最先擋下的是物件的檢查；和委託結束之後才來建立案件得到的回應相同
      expect(outcome.blocked).toMatch(/property_not_verified|no_valid_mandate/);
      expect(await handlers(leaseCaseId)).toEqual(['業者', '屋主']);
    });
  });
});
