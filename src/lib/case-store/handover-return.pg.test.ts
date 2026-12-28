import { NextRequest } from 'next/server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { POST as postRenewal } from '@/app/api/cases/[id]/renewal/route';
import { runScanTimers } from '../jobs/scan-timers';
import { timerRegistry } from '../jobs/timers';
import { callAs, overlapping, pausableDriver, setupPgRouteDb, type ConcurrentRouteDb, type PausableDriver } from '../pg/concurrent-route-test-kit';
import { useTxDriver as installTxDriver, withTx } from '../pg/database';
import { TEST_PARTY_ID, type RouteDb } from '../pg/route-test-kit';
import type { OrgTx } from '../pg/with-tx';
import type { RequestContext } from '../request-context';
import { grantPropertyToPractice } from './entry-test-kit';
import { onContractOutcomeForCase } from './contract-subscription';
import { custodies, day, OWNER, OWNER_USER, seedManagedLease, seedNextMandate, seedPeople } from './handover-test-kit';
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

  it('舊委託到期換手和新委託生效同時：不互等，接續的案件不換手，連到新的委託', async () => {
    const granted = await property();
    const { leaseCaseId } = await seedManagedLease(kit, { validUntil: day(-1), granted, createdNow: true });
    const next = await seedNextMandate(kit, granted, { start: day(0), end: day(300) }, 'signing');
    const paused = pausable.pauseAfter(/lock_mandate_leases/);
    const activating = practice((tx) => onContractOutcomeForCase(tx, next.contractId, { type: 'completed' }));
    await paused.reached;
    const expiring = daily();
    await expect.poll(() => db.lockWaiters!(), { timeout: 10_000 }).toBeGreaterThan(0);
    paused.resume();
    await Promise.all([activating, expiring]);
    await daily();
    expect(await handlers(leaseCaseId)).toEqual(['業者']);
    expect(await linkedTo(leaseCaseId)).toBe(next.caseId);
  });

  it('屋主建立續約和換回業者同時：先開始的續約成立，之後才換回，兩邊都不壞', async () => {
    const granted = await property();
    const { leaseCaseId } = await seedManagedLease(kit, { validUntil: day(-3), granted, createdNow: true });
    await daily();
    expect(await handlers(leaseCaseId)).toEqual(['業者', '屋主']);
    await seedNextMandate(kit, granted, { start: day(0), end: day(300) });
    const [renewed] = await overlapping(
      db,
      pausable.pauseAfter(/INSERT INTO org\.case_renewals/),
      () => callAs(owner(), async () => {
        const res = await postRenewal(new NextRequest('http://localhost/api/x', { method: 'POST' }), { params: Promise.resolve({ id: leaseCaseId }) });
        return { status: res.status, body: await res.json() };
      }),
      daily,
    );
    expect(renewed.status, JSON.stringify(renewed.body)).toBe(201);
    expect(await handlers(leaseCaseId)).toEqual(['業者', '屋主', '業者']);
    // 續約是屋主自己的案件，換回之後仍在屋主那裡
    const { rows } = await withTx({ kind: 'org', orgId: kit.orgB }, (tx) => tx.query('SELECT 1 FROM org.cases WHERE id = $1', [renewed.body.data.case_id]));
    expect(rows).toHaveLength(1);
  });

  it('委託終止前一刻建立的新案件還沒提交：終止時看不到它，下一次對帳換手', async () => {
    const granted = await property();
    const { mandate, leaseCaseId } = await seedManagedLease(kit, { granted, createdNow: true });
    const paused = pausable.pauseAfter(/INSERT INTO org\.cases/);
    const creating = practice((tx) =>
      createCaseFromProperty(tx, {
        orgId: kit.orgA,
        hostRole: 'practice',
        lessorPartyId: TEST_PARTY_ID,
        property: { id: granted.propertyId, name: '地址', address: '地址', rental_unit_id: granted.unitId },
        caseKind: 'lease',
      }, new Date()),
    );
    await paused.reached;
    await kit.asOwner(async (x) => {
      await x.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
      await x.query(`UPDATE org.cases SET state = 'terminated' WHERE id = $1`, [mandate.caseId]);
      await x.query(`SELECT set_config('app.org_id', '', false)`);
    });
    const handedOver = () => practice(async (tx) => (await tx.query<{ n: number }>('SELECT registry.hand_over_ended_mandate($1, clock_timestamp(), false) AS n', [mandate.caseId])).rows[0].n);
    expect(await handedOver()).toBe(1);
    paused.resume();
    const created = await creating;
    expect([await handlers(leaseCaseId), await handlers(created)]).toEqual([['業者', '屋主'], ['業者']]);
    await daily();
    expect(await handlers(created)).toEqual(['業者', '屋主']);
  });
});
