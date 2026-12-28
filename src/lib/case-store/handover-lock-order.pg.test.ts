import { NextRequest } from 'next/server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { POST as postRepair } from '@/app/api/cases/[id]/repairs/route';
import { POST as postTerminate } from '@/app/api/cases/[id]/terminate/route';
import { callAs, overlapping, pausableDriver, setupPgRouteDb, type ConcurrentRouteDb, type PausableDriver } from '../pg/concurrent-route-test-kit';
import { useTxDriver as installTxDriver, withTx } from '../pg/database';
import { tapQueries } from '../pg/driver-test-kit';
import { TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '../pg/route-test-kit';
import type { OrgTx } from '../pg/with-tx';
import type { RequestContext } from '../request-context';
import { onContractOutcomeForCase } from './contract-subscription';
import { grantPropertyToPractice } from './entry-test-kit';
import { custodies, day, OWNER, OWNER_USER, rawRows, seedManagedLease, seedNextMandate, seedPeople, setMandateTerm } from './handover-test-kit';

// 上鎖順序與多單位並行的實跑證據（#1594 隔離盲審「權限與資料庫」一節，ADR-0122 決議 6）。兩條以上連線的真實 PostgreSQL，只在有 TEST_DATABASE_URL 時執行。
// 規則：寫入案件的交易在寫任何東西之前先鎖經手紀錄；順序是經手紀錄、合約、案件、押金台帳、收款帳戶、稽核鏈。
// 這裡不讀程式推論，直接記下交易實際送出的語句順序，並讓兩個交易真的撞在一起，看會不會互等。

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/concurrent-route-test-kit')).callerRequestContext,
}));

const adminUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!adminUrl)('上鎖順序與多單位並行（真實 PostgreSQL）', () => {
  let db: ConcurrentRouteDb;
  let kit: RouteDb;
  let pausable: PausableDriver;
  /** 每個交易實際送出的語句，依交易分開。只在 recording 為真時記。 */
  let recording = false;
  const transactions: string[][] = [];
  let people: Awaited<ReturnType<typeof seedPeople>>;
  beforeAll(async () => {
    db = await setupPgRouteDb(adminUrl!, 6);
    pausable = pausableDriver(db.driver);
    installTxDriver(
      tapQueries(pausable.driver, () => {
        const mine: string[] = [];
        if (recording) transactions.push(mine);
        return (sql) => void mine.push(sql);
      }),
    );
    kit = db.kit as RouteDb;
    people = await seedPeople(kit);
  });
  afterAll(() => db?.close());

  const owner = (): RequestContext => ({ kind: 'org', orgId: kit.orgB, hasPracticeEntity: false, userId: OWNER_USER, partyId: OWNER, role: 'admin', requestId: 't' });
  const admin = (): RequestContext => ({ kind: 'org', orgId: kit.orgA, hasPracticeEntity: true, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role: 'admin', requestId: 't' });
  const practice = <T,>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, fn);
  const handlers = async (caseId: string) => (await custodies(kit, caseId)).map((c) => (c.handler_org_id === kit.orgB ? '屋主' : '業者'));
  const req = (payload: unknown) => new NextRequest('http://localhost/api/x', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
  const repairAs = (rc: RequestContext, caseId: string) => callAs(rc, async () => (await postRepair(req({ description: '冷氣不冷' }), { params: Promise.resolve({ id: caseId }) })).status);
  const terminate = (mandateCaseId: string) => callAs(admin(), async () => (await postTerminate(req({ reason: '雙方合意終止' }), { params: Promise.resolve({ id: mandateCaseId }) })).status);
  const noticesOf = (orgId: string, link: string) => rawRows<{ kind: string }>(kit, orgId, `SELECT kind FROM org.notifications WHERE kind = 'mandate.handed_over' AND link_path = $1`, [link]);
  let used = false;
  /** 每次要一間新的房子（同一位屋主）。 */
  async function property() {
    if (!used) {
      used = true;
      return people;
    }
    return grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'management', submittedByPartyId: OWNER });
  }
  const firstIndex = (statements: string[], pattern: RegExp) => statements.findIndex((s) => pattern.test(s));

  it('委託生效的交易：先鎖標的單位上的經手紀錄，之後才第一次寫稽核鏈；換回只動已經鎖住的那幾筆，不在寫過稽核之後再去鎖別的單位', async () => {
    const [first, second] = [await property(), await property()];
    // 兩個單位各一件案件，都在空檔由屋主經手；第一個單位的新委託停在簽完的前一刻
    const a = await seedManagedLease(kit, { granted: first, createdNow: true });
    const b = await seedManagedLease(kit, { granted: second, createdNow: true });
    await setMandateTerm(kit, a.mandate.caseId, { start: day(-60), end: day(-3) });
    await setMandateTerm(kit, b.mandate.caseId, { start: day(-60), end: day(-3) });
    const next = await seedNextMandate(kit, first, { start: day(-1), end: day(300) }, 'signing');
    expect([await handlers(a.leaseCaseId), await handlers(b.leaseCaseId)]).toEqual([['業者', '屋主'], ['業者', '屋主']]);

    recording = true;
    transactions.length = 0;
    try {
      await practice((tx) => onContractOutcomeForCase(tx, next.contractId, { type: 'completed' }));
    } finally {
      recording = false;
    }
    const statements = transactions.flat();
    const [lock, audit, takeBack] = [firstIndex(statements, /org\.lock_mandate_leases/), firstIndex(statements, /audit\.append/), firstIndex(statements, /registry\.reconcile_case_handlers/)];
    expect(lock, '有鎖標的單位的經手紀錄').toBeGreaterThanOrEqual(0);
    expect(audit, '有寫稽核鏈').toBeGreaterThan(lock);
    expect(takeBack, '換回在同一個交易').toBeGreaterThan(lock);
    // 換回的範圍是這一件委託的標的單位：另一個單位的案件沒有被碰（它沒有新的委託，仍由屋主經手）
    expect([await handlers(a.leaseCaseId), await handlers(b.leaseCaseId)]).toEqual([['業者', '屋主', '業者'], ['業者', '屋主']]);
    expect(statements.filter((s) => /registry\.reconcile_case_handlers/.test(s))).toHaveLength(1);
  });

  it('委託生效和屋主在另一個單位的寫入同時：互不相等。屋主的交易停在手上握著那一件的經手紀錄，生效照樣做完', async () => {
    const [first, second] = [await property(), await property()];
    const a = await seedManagedLease(kit, { granted: first, createdNow: true });
    const b = await seedManagedLease(kit, { granted: second, createdNow: true });
    await setMandateTerm(kit, a.mandate.caseId, { start: day(-60), end: day(-3) });
    await setMandateTerm(kit, b.mandate.caseId, { start: day(-60), end: day(-3) });
    const next = await seedNextMandate(kit, first, { start: day(-1), end: day(300) }, 'signing');
    const paused = pausable.pauseAfter(/org\.enter_handled_record/);
    const writing = repairAs(owner(), b.leaseCaseId);
    await paused.reached;
    // 屋主的交易還沒提交。生效的交易不必等它
    await practice((tx) => onContractOutcomeForCase(tx, next.contractId, { type: 'completed' }));
    expect(await db.lockWaiters!()).toBe(0);
    paused.resume();
    expect(await writing).toBe(201);
    expect([await handlers(a.leaseCaseId), await handlers(b.leaseCaseId)]).toEqual([['業者', '屋主', '業者'], ['業者', '屋主']]);
  });

  it('委託生效和屋主在同一個單位的寫入同時，兩種先後都不互等：屋主先，生效等它提交再換回；生效先，屋主等到之後已經不是經手方', async () => {
    // 屋主先
    const first = await property();
    const a = await seedManagedLease(kit, { granted: first, createdNow: true });
    await setMandateTerm(kit, a.mandate.caseId, { start: day(-60), end: day(-3) });
    const nextA = await seedNextMandate(kit, first, { start: day(-1), end: day(300) }, 'signing');
    const [wrote] = await overlapping(db, pausable.pauseAfter(/org\.enter_handled_record/), () => repairAs(owner(), a.leaseCaseId), () => practice((tx) => onContractOutcomeForCase(tx, nextA.contractId, { type: 'completed' })));
    expect(wrote).toBe(201);
    expect(await handlers(a.leaseCaseId)).toEqual(['業者', '屋主', '業者']);

    // 生效先
    const second = await property();
    const b = await seedManagedLease(kit, { granted: second, createdNow: true });
    await setMandateTerm(kit, b.mandate.caseId, { start: day(-60), end: day(-3) });
    const nextB = await seedNextMandate(kit, second, { start: day(-1), end: day(300) }, 'signing');
    const [, refused] = await overlapping(db, pausable.pauseAfter(/org\.lock_mandate_leases/), () => practice((tx) => onContractOutcomeForCase(tx, nextB.contractId, { type: 'completed' })), () => repairAs(owner(), b.leaseCaseId));
    expect(refused).toBe(404);
    expect(await handlers(b.leaseCaseId)).toEqual(['業者', '屋主', '業者']);
  });

  it('兩個單位的委託同時終止：各鎖各的經手紀錄，不互等，各換一次，通知各一則', async () => {
    const [first, second] = [await property(), await property()];
    const a = await seedManagedLease(kit, { granted: first, createdNow: true });
    const b = await seedManagedLease(kit, { granted: second, createdNow: true });
    const paused = pausable.pauseAfter(/org\.lock_mandate_leases/);
    const one = terminate(a.mandate.caseId);
    await paused.reached;
    // 第一件停在握著自己那幾筆經手紀錄的地方；第二件不必等它
    expect(await terminate(b.mandate.caseId)).toBe(200);
    expect(await db.lockWaiters!()).toBe(0);
    paused.resume();
    expect(await one).toBe(200);
    expect([await handlers(a.leaseCaseId), await handlers(b.leaseCaseId)]).toEqual([['業者', '屋主'], ['業者', '屋主']]);
    for (const m of [a.mandate.caseId, b.mandate.caseId]) {
      expect(await noticesOf(kit.orgB, `/owner/cases/${m}`)).toHaveLength(1);
      expect(await noticesOf(kit.orgA, `/cases/${m}`)).toHaveLength(1);
    }
  });

  it('屋主與業者的交易同時補同一批到期的換手（兩個單位）：後到的等先到的提交，之後沒有要補的。每件只換一次，通知各一則', async () => {
    const [first, second] = [await property(), await property()];
    const a = await seedManagedLease(kit, { granted: first, createdNow: true });
    const b = await seedManagedLease(kit, { granted: second, createdNow: true });
    // 資料備好之後才讓兩件委託期滿：之後第一個交易要補兩件
    await setMandateTerm(kit, a.mandate.caseId, { start: day(-60), end: day(-1) });
    await setMandateTerm(kit, b.mandate.caseId, { start: day(-60), end: day(-1) });
    expect([await handlers(a.leaseCaseId), await handlers(b.leaseCaseId)]).toEqual([['業者'], ['業者']]);
    await overlapping(
      db,
      pausable.pauseAfter(/SELECT 1 AS owner_first/),
      // 屋主的交易開始時已經補完，停在還沒提交的地方
      () => withTx({ kind: 'org', orgId: kit.orgB }, (tx) => tx.query('SELECT 1 AS owner_first')),
      // 業者的交易開始時也要補同一批：等在經手紀錄的鎖上
      () => withTx({ kind: 'org', orgId: kit.orgA }, (tx) => tx.query('SELECT 1 AS practice_second')),
    );
    expect([await handlers(a.leaseCaseId), await handlers(b.leaseCaseId)]).toEqual([['業者', '屋主'], ['業者', '屋主']]);
    for (const m of [a.mandate.caseId, b.mandate.caseId]) {
      expect(await noticesOf(kit.orgB, `/owner/cases/${m}`)).toHaveLength(1);
      expect(await noticesOf(kit.orgA, `/cases/${m}`)).toHaveLength(1);
    }
  });

  it('補換手每個交易的成本：一家業者有 200 件進行中的代管租賃案件、沒有要補的，量 100 個交易', async () => {
    const granted = await property();
    const { leaseCaseId } = await seedManagedLease(kit, { granted, createdNow: true });
    // 直接複製成 200 件，不連到委託：沒有連結時要用單位去對委託，是比較貴的那一條路。只量「每個交易開始時查一次有沒有要補的」這一句
    await kit.asOwner(async (dbo) => {
      await dbo.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
      try {
        await dbo.exec('ALTER TABLE org.cases DISABLE TRIGGER USER');
        await dbo.query(
          `INSERT INTO org.cases (id, org_id, title, case_kind, business_type, state, property_id, rental_unit_id, created_at, updated_at)
           SELECT registry.new_ulid(), k.org_id, k.title, k.case_kind, k.business_type, 'active', k.property_id, k.rental_unit_id, k.created_at, k.updated_at
             FROM org.cases k, generate_series(1, 200) WHERE k.id = $1`,
          [leaseCaseId],
        );
        await dbo.exec('ALTER TABLE org.cases ENABLE TRIGGER USER');
        await dbo.query(
          `INSERT INTO org.case_custodies (org_id, case_id, handler_org_id, basis, basis_id, started_at)
           SELECT k.org_id, k.id, k.org_id, 'case_created', k.id, k.created_at FROM org.cases k
            WHERE k.org_id = $1 AND NOT EXISTS (SELECT 1 FROM org.case_custodies u WHERE u.org_id = k.org_id AND u.case_id = k.id)`,
          [kit.orgA],
        );
      } finally {
        await dbo.query(`SELECT set_config('app.org_id', '', false)`);
      }
    });
    const [{ n }] = await rawRows<{ n: number }>(kit, kit.orgA, `SELECT count(*)::int AS n FROM org.cases WHERE org_id = $1 AND case_kind = 'lease' AND business_type = 'managed' AND state = 'active' AND rental_unit_id = $2`, [kit.orgA, granted.unitId]);
    expect(n).toBeGreaterThanOrEqual(200);
    const time = async (orgId: string) => {
      const started = performance.now();
      for (let i = 0; i < 100; i += 1) await withTx({ kind: 'org', orgId }, (tx) => tx.query('SELECT 1'));
      return (performance.now() - started) / 100;
    };
    const [practiceMs, ownerMs] = [await time(kit.orgA), await time(kit.orgB)];
    console.info(`[handover-settle-cost] 業者的交易平均 ${practiceMs.toFixed(2)} 毫秒，屋主的交易平均 ${ownerMs.toFixed(2)} 毫秒（含 BEGIN、補換手的查詢、一句 SELECT 與 COMMIT；業者有 ${n} 件進行中的代管租賃案件）`);
    // 寬鬆的上限，只擋量級的退化（例如變成逐件呼叫函式）。實測值寫在 PR
    expect(practiceMs).toBeLessThan(100);
    expect(ownerMs).toBeLessThan(100);
  });
});
