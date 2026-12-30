import { NextRequest } from 'next/server';
import { Client, type Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { terminateCasePeriods } from '@/lib/case-ledger';
import { lockCase } from '@/lib/case-store/case-lock';
import { confirmReceipt } from '@/lib/ledger/receipts';
import type { ReceiptCandidate } from '@/lib/ledger/receipt-types';
import { useTxDriver as installTxDriver } from '@/lib/pg/test-tx';
import { pgDriver } from '@/lib/pg/drivers';
import { fromPgClient } from '@/lib/pg/executor';
import { overlapping, pausableDriver, type PausableDriver } from '@/lib/pg/concurrent-route-test-kit';
import { lockWaiters } from '@/lib/pg/driver-test-kit';
import { ledgerFacts, moveToSettling, seedLedgerCase, seedLedgerMember } from '@/lib/pg/ledger-test-kit';
import { migrate } from '@/lib/pg/migrate';
import { closeTestPool, createTestPool, dropTestDatabase } from '@/lib/pg/pg-database-kit';
import { withClusterLock } from '@/lib/pg/pg-test-support';
import { actAsContext, ensureMember, TEST_USER_ID } from '@/lib/pg/route-test-kit';
import { MIGRATIONS_DIR } from '@/lib/pg/test-harness';
import { newUlid } from '@/lib/pg/ulid';
import { createWithTx, type OrgTx, type WithTx } from '@/lib/pg/with-tx';
import { POST as postCancelPeriods } from './[id]/ledger/cancel-periods/route';
import { POST as postReceipt } from './[id]/receipts/route';
import { POST as postSettlement } from './[id]/settlement/route';

// #1784（#1721 拆出）在真實 PostgreSQL 的驗證：取消應收期別、入帳、系統外結算同時送出時，帳只有一種結果。
// PGlite 只有單一連線，測不到。只在有 TEST_DATABASE_URL 時執行，說明見 src/lib/pg/pg-integration.test.ts。
// 不控制先後的測試走 route（正式入口：授權、交易、回應都是正式的那一份），同一個身分同時送出多個請求。
// 固定先後的測試把先到的一方停在交易中間，確認後到的一方真的在等資料庫的鎖（pg_stat_activity），才放行。
// 不用「等 500 毫秒還沒回來」推定在等鎖：那也可能只是還沒送到資料庫。
// 期別：2026-11、2026-12、2027-01 各 30000。終止日 2026-11-20 在第一期內，後兩期該取消。

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

const adminUrl = process.env.TEST_DATABASE_URL;
const TERMINATION = '2026-11-20';
const ROUNDS = 20;

describe.skipIf(!adminUrl)('取消應收期別、入帳、結算同時送出：真實 PostgreSQL', () => {
  const dbName = `prepaid_race_${Math.random().toString(36).slice(2, 10)}`;
  const urlFor = (user: string, password: string, db: string) => {
    const u = new URL(adminUrl!);
    u.username = user;
    u.password = password;
    u.pathname = `/${db}`;
    return u.toString();
  };
  let admin: Client;
  let pool: Pool;
  let withTx: WithTx;
  const orgA = newUlid();
  let pausable: PausableDriver;
  let accountId = '';
  let partyId = '';

  beforeAll(async () => {
    const root = new Client({ connectionString: adminUrl });
    await root.connect();
    await root.query(`CREATE DATABASE ${dbName}`);
    await root.end();
    const { username, password } = new URL(adminUrl!);
    admin = new Client({ connectionString: urlFor(decodeURIComponent(username), decodeURIComponent(password), dbName) });
    await admin.connect();
    await withClusterLock(adminUrl!, async () => {
      await migrate(fromPgClient(admin), { dir: MIGRATIONS_DIR, runAs: 'app_owner' });
      await admin.query(`ALTER ROLE app_rw PASSWORD 'rw-test'`);
    });
    await admin.query(`INSERT INTO control.orgs (id, name) VALUES ($1, 'A')`, [orgA]);
    pool = createTestPool({ connectionString: urlFor('app_rw', 'rw-test', dbName), max: 10 });
    pausable = pausableDriver(pgDriver(pool));
    installTxDriver(pausable.driver);
    withTx = createWithTx(pgDriver(pool));
    ({ partyId, accountId } = await seedLedgerMember(withTx, orgA));
    // route 看到的請求脈絡：甲組織的管理員。三個請求同一個身分，所以同時送出時脈絡不會互相蓋掉
    actAsContext({ kind: 'org', orgId: orgA, hasPracticeEntity: false, userId: TEST_USER_ID, partyId, role: 'admin', requestId: 't' });
    // 角色先寫好：改角色要等這位成員進行中的交易結束（議題 #1789），留到第一個請求才改，會和下面刻意停住的交易互等
    await ensureMember({ orgId: orgA, partyId, role: 'admin' });
    }, 300_000);
  afterAll(async () => {
    installTxDriver(undefined);
    await closeTestPool(pool);
    await admin.end();
    await dropTestDatabase(adminUrl!, dbName);
  });

  const inOrg = <T>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: orgA, partyId }, fn);
  const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
  const jsonReq = (payload: unknown) => new NextRequest('http://localhost/api/x', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
  const candidate = (caseId: string, over: Partial<ReceiptCandidate> = {}): ReceiptCandidate => ({
    source: 'manual', externalId: newUlid(), caseId, purpose: 'rent', amount: 90000, valueDate: '2026-11-08',
    paymentAccountId: accountId, recordedByPartyId: partyId, onBehalf: false, ...over,
  });
  /** 提前終止、已進到結算中的自管案件。prepaid 是已經預繳的租金。 */
  const settlingCase = (prepaid = 0) =>
    inOrg(async (tx) => {
      const caseId = await seedLedgerCase(tx, orgA);
      if (prepaid > 0) {
        const received = await confirmReceipt(tx, candidate(caseId, { amount: prepaid }));
        if (!received.ok) throw new Error(`入帳失敗：${received.failure.code}`);
      }
      await moveToSettling(tx, caseId, TERMINATION);
      return caseId;
    });
  const receiptRoute = (caseId: string, amount = 90000) =>
    postReceipt(jsonReq({ idempotencyKey: `form-${newUlid()}`, purpose: 'rent', amount, valueDate: '2026-11-08', paymentAccountId: accountId }), ctx(caseId));
  const cancelRoute = (caseId: string) => postCancelPeriods(jsonReq({ terminationDate: TERMINATION }), ctx(caseId));
  const settleRoute = (caseId: string) => postSettlement(jsonReq({ settledOn: '2026-01-15', note: '已在系統外結清' }), ctx(caseId));
  const stateOf = async (caseId: string) => (await admin.query<{ state: string }>(`SELECT state FROM org.cases WHERE id = $1`, [caseId])).rows[0].state;
  const books = async (caseId: string) => {
    const facts = await inOrg((tx) => ledgerFacts(tx, caseId));
    return { balances: facts.balances, activeAllocations: facts.activeAllocations, periods: facts.periods, byDate: facts.byDate };
  };
  /** 9 萬租金、後兩期已取消：租金 3 萬、預收 6 萬，全部記在入帳日。 */
  const AFTER = {
    balances: { 'asset.bank': 90000, 'income.rent': 30000, 'liability.prepaid_rent': 60000 },
    activeAllocations: [['2026-11', 30000]],
    periods: [
      ['2026-11', 'active'],
      ['2026-12', 'cancelled'],
      ['2027-01', 'cancelled'],
    ],
    byDate: [['2026-11-08', { 'asset.bank': 90000, 'income.rent': 30000, 'liability.prepaid_rent': 60000 }]],
  };
  const gate = () => {
    let open!: () => void;
    const closed = new Promise<void>((resolve) => {
      open = resolve;
    });
    return { open, closed };
  };
  const waiters = () => lockWaiters(async (sql) => (await admin.query(sql)).rows);
  /** 等到有連線卡在資料庫的鎖上，而且這個請求還沒有結果。 */
  const expectWaitingForLock = async (pending: Promise<unknown>) => {
    let settled = false;
    void pending.then(() => (settled = true), () => (settled = true));
    await vi.waitFor(async () => expect(await waiters()).toBeGreaterThan(0), { timeout: 5000 });
    expect(settled).toBe(false);
  };

  it('上鎖順序：案件被別的交易鎖住時，入帳的 route 在案件這一關等，還沒有鎖押金台帳', async () => {
    const caseId = await settlingCase();
    const caseLocked = gate();
    const release = gate();
    const holder = inOrg(async (tx) => {
      await lockCase(tx, caseId);
      caseLocked.open();
      await release.closed;
    });
    await caseLocked.closed;
    const receipt = receiptRoute(caseId, 100);
    await expectWaitingForLock(receipt);
    // 第三個交易鎖得到押金台帳：入帳還沒碰它。順序反過來（先鎖押金台帳、再等案件）的話，這裡會拿不到鎖
    await expect(inOrg((tx) => tx.query(`SELECT 1 FROM org.deposit_ledgers WHERE case_id = $1 FOR UPDATE NOWAIT`, [caseId]))).resolves.toBeTruthy();
    release.open();
    await holder;
    expect((await receipt).status).toBe(201);
  });

  it('不同案件不互相等待：一件案件被鎖住時，同組織另一件案件的入帳、取消與結算照樣完成', async () => {
    const [held, other] = [await settlingCase(), await settlingCase()];
    const caseLocked = gate();
    const release = gate();
    const holder = inOrg(async (tx) => {
      await lockCase(tx, held);
      caseLocked.open();
      await release.closed;
    });
    await caseLocked.closed;
    try {
      expect((await receiptRoute(other)).status).toBe(201);
      expect((await cancelRoute(other)).status).toBe(200);
      expect((await settleRoute(other)).status).toBe(201);
      expect(await waiters()).toBe(0);
    } finally {
      release.open();
      await holder;
    }
  });

  it('入帳寫好配置、還沒提交時送出取消：取消等入帳提交，再把那筆配置轉成預收', async () => {
    const caseId = await settlingCase();
    const written = gate();
    const mayCommit = gate();
    const receipt = inOrg(async (tx) => {
      const result = await confirmReceipt(tx, candidate(caseId));
      written.open();
      await mayCommit.closed;
      return result;
    });
    await written.closed;
    const cancel = inOrg((tx) => terminateCasePeriods(tx, caseId, TERMINATION));
    // 入帳還沒提交，取消不得先成立：先成立的話，它看不到那筆配置，租金會留在已取消的期別上
    await expectWaitingForLock(cancel);
    mayCommit.open();
    expect((await receipt).ok).toBe(true);
    expect(await cancel).toMatchObject({ ok: true, cancelledPeriods: ['2026-12', '2027-01'], releasedToPrepaid: 60000 });
    expect(await books(caseId)).toEqual(AFTER);
  });

  it('取消還沒提交時送出入帳：入帳等取消提交，只配到還生效的期別', async () => {
    const caseId = await settlingCase();
    const written = gate();
    const mayCommit = gate();
    const cancel = inOrg(async (tx) => {
      const result = await terminateCasePeriods(tx, caseId, TERMINATION);
      written.open();
      await mayCommit.closed;
      return result;
    });
    await written.closed;
    const receipt = inOrg((tx) => confirmReceipt(tx, candidate(caseId)));
    await expectWaitingForLock(receipt);
    mayCommit.open();
    expect(await cancel).toMatchObject({ ok: true, cancelledPeriods: ['2026-12', '2027-01'], releasedToPrepaid: 0 });
    expect(await receipt).toMatchObject({ ok: true, prepaid: 60000 });
    expect(await books(caseId)).toEqual(AFTER);
  });

  it(`入帳與取消的 route 同時送出 ${ROUNDS} 回：兩個都成立，帳都是租金 3 萬、預收 6 萬，已取消的期別上沒有有效配置`, async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const caseId = await settlingCase();
      const [receipt, cancel] = await Promise.all([receiptRoute(caseId), cancelRoute(caseId)]);
      expect([receipt.status, cancel.status], `第 ${round + 1} 回`).toEqual([201, 200]);
      expect(await books(caseId), `第 ${round + 1} 回`).toEqual(AFTER);
    }
  });

  it('結算先鎖到案件、看到還沒取消的期別：取消等它結束，結算被擋下，取消成立，再送一次結算就成立', async () => {
    const caseId = await settlingCase(90000);
    // 結算已鎖住案件、讀完還沒取消的期別，還沒回應
    const [settlement, cancel] = await overlapping({ lockWaiters: waiters }, pausable.pauseAfter(/FROM org\.receivable_periods/), () => settleRoute(caseId), () => cancelRoute(caseId));
    expect(settlement.status).toBe(409);
    expect((await settlement.json()).code).toBe('periods_pending_cancellation');
    expect(cancel.status).toBe(200);
    expect(await stateOf(caseId)).toBe('settling');
    expect(await books(caseId)).toEqual(AFTER);
    expect((await settleRoute(caseId)).status).toBe(201);
    expect(await stateOf(caseId)).toBe('closed');
    expect(await books(caseId)).toEqual(AFTER);
  });

  it('取消已改好期別、還沒提交：結算等它提交，直接成立', async () => {
    const caseId = await settlingCase(90000);
    const [cancel, settlement] = await overlapping({ lockWaiters: waiters }, pausable.pauseAfter(/UPDATE org\.receivable_periods/), () => cancelRoute(caseId), () => settleRoute(caseId));
    expect(cancel.status).toBe(200);
    expect(settlement.status).toBe(201);
    expect(await stateOf(caseId)).toBe('closed');
    expect(await books(caseId)).toEqual(AFTER);
  });

  it(`預繳後，取消與結算的 route 同時送出 ${ROUNDS} 回：取消一定成立；結算不是在取消之後成立，就是被擋下，再送一次就成立（兩種先後各自的結果由上面兩項固定）`, async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const caseId = await settlingCase(90000);
      const [cancel, settlement] = await Promise.all([cancelRoute(caseId), settleRoute(caseId)]);
      expect(cancel.status, `第 ${round + 1} 回`).toBe(200);
      expect([201, 409], `第 ${round + 1} 回`).toContain(settlement.status);
      if (settlement.status === 409) {
        expect((await settlement.json()).code).toBe('periods_pending_cancellation');
        expect(await stateOf(caseId)).toBe('settling');
        expect((await settleRoute(caseId)).status).toBe(201);
      }
      expect(await stateOf(caseId)).toBe('closed');
      // 不論哪一種，帳相同：沒有租金留在已取消的期別上
      expect(await books(caseId), `第 ${round + 1} 回`).toEqual(AFTER);
    }
  });

  it(`入帳、取消、結算三個 route 同時送出 ${ROUNDS} 回：案件不會帶著沒取消的期別結案，成立的入帳都照取消後的期別記帳`, async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const caseId = await settlingCase();
      const [receipt, cancel, settlement] = await Promise.all([receiptRoute(caseId), cancelRoute(caseId), settleRoute(caseId)]);
      expect(cancel.status, `第 ${round + 1} 回`).toBe(200);
      expect([201, 409], `第 ${round + 1} 回`).toContain(settlement.status);
      // 入帳先到就成立；結算先到，入帳被擋下，原因只能是案件已結束（#1781）
      expect([201, 409], `第 ${round + 1} 回`).toContain(receipt.status);
      if (receipt.status === 409) expect((await receipt.json()).code, `第 ${round + 1} 回`).toBe('case_ended');
      const facts = await books(caseId);
      expect(facts.periods, `第 ${round + 1} 回`).toEqual(AFTER.periods);
      expect(facts, `第 ${round + 1} 回`).toEqual(receipt.status === 201 ? AFTER : { balances: {}, activeAllocations: [], periods: AFTER.periods, byDate: [] });
    }
  });
});
