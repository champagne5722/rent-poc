import { NextRequest } from 'next/server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { callAs, overlapping, pausableDriver, setupPgRouteDb, type ConcurrentRouteDb, type PausableDriver } from '@/lib/pg/concurrent-route-test-kit';
import { useTxDriver as installTxDriver, withTx } from '@/lib/pg/database';
import { insertRawReceipt, seedLedgerCase } from '@/lib/pg/receipt-limits-test-kit';
import { TEST_PARTY_ID, TEST_USER_ID } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import type { OrgTx } from '@/lib/pg/with-tx';
import type { RequestContext } from '@/lib/request-context';
import { POST as postReceipt } from './[id]/receipts/route';

// #1721：同時登錄多筆押金時，合計不得超過約定金額。真實 PostgreSQL，只在有 TEST_DATABASE_URL 時執行。
// 第一段走使用者的入口（POST /api/cases/[id]/receipts）。第二段用原始 SQL 寫入，不經應用程式的鎖與檢查，測資料庫自己擋不擋得住。

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/concurrent-route-test-kit')).callerRequestContext,
}));

const adminUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!adminUrl)('同時登錄押金：真實 PostgreSQL', () => {
  let db: ConcurrentRouteDb;
  let pausable: PausableDriver;
  let rc: RequestContext;
  const accountId = newUlid();

  beforeAll(async () => {
    db = await setupPgRouteDb(adminUrl!, 8);
    pausable = pausableDriver(db.driver);
    installTxDriver(pausable.driver);
    rc = { kind: 'org', orgId: db.kit.orgA, hasPracticeEntity: false, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role: 'admin', requestId: 't' };
    await inA((tx) =>
      tx.query(
        `INSERT INTO org.payment_accounts (id, org_id, name, holder_kind, holder_name, account_kind, bank_code, account_last4)
         VALUES ($1, $2, '王先生的帳戶', 'other', '王先生', 'general', '812', '0123')`,
        [accountId, db.kit.orgA],
      ),
    );
  }, 120_000);
  afterAll(() => db.close());

  const inA = <T,>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: db.kit.orgA }, fn);
  /** 約定押金 60000 的案件。 */
  const newCase = () => inA((tx) => seedLedgerCase(tx, db.kit.orgA));
  const deposit = async (caseId: string, amount: number) => {
    const body = { idempotencyKey: `form-${newUlid()}`, purpose: 'security_deposit', amount, valueDate: '2026-11-08', paymentAccountId: accountId };
    const request = new NextRequest('http://localhost/api/x', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const res = await callAs(rc, () => postReceipt(request, { params: Promise.resolve({ id: caseId }) }));
    const { code, acceptable } = (await res.json()) as { code?: string; acceptable?: number };
    return { status: res.status, code, acceptable };
  };
  const balance = async (caseId: string) =>
    (await inA((tx) => tx.query<{ n: number }>(`SELECT coalesce(sum(credit - debit), 0)::int AS n FROM org.ledger_entries WHERE account = 'liability.deposit.' || $1`, [caseId]))).rows[0].n;

  it('兩個人同時各登錄 4 萬：後到的等先到的提交，照最新的餘額擋下，最多還能登錄 2 萬', async () => {
    const caseId = await newCase();
    const [first, second] = await overlapping(db, pausable.pauseAfter(/INSERT INTO org\.receipt_confirmations/), () => deposit(caseId, 40000), () => deposit(caseId, 40000));
    expect(first).toMatchObject({ status: 201 });
    expect(second).toEqual({ status: 422, code: 'deposit_exceeds_expected', acceptable: 20000 });
    expect(await balance(caseId)).toBe(40000);
  });

  it('同時送出 8 筆各 2 萬，重複 5 回：每回都只成立 3 筆，餘額是 6 萬', async () => {
    for (let round = 1; round <= 5; round += 1) {
      const caseId = await newCase();
      const results = await Promise.all(Array.from({ length: 8 }, () => deposit(caseId, 20000)));
      expect(results.map((r) => r.status).sort(), `第 ${round} 回`).toEqual([201, 201, 201, 422, 422, 422, 422, 422]);
      expect(await balance(caseId)).toBe(60000);
    }
  });

  it('不經應用程式的檢查，兩個交易同時寫入各 4 萬的押金入帳：後到的等先到的提交，資料庫只收一筆', async () => {
    const caseId = await newCase();
    const raw = (checkNow: boolean) =>
      inA(async (tx) => {
        await insertRawReceipt(tx, { caseId, accountId, valueDate: '2026-11-08', amount: 40000 });
        // 檢查在提交時才做。先到的提前檢查，才能停在「已經鎖住押金台帳、還沒提交」的時候
        if (checkNow) await tx.query('SET CONSTRAINTS ALL IMMEDIATE');
        return 'written';
      });
    const results = await overlapping(db, pausable.pauseAfter(/SET CONSTRAINTS ALL IMMEDIATE/), () => raw(true), () => raw(false).catch((error: { constraint?: string }) => error.constraint));
    expect(results).toEqual(['written', 'receipt_confirmations_deposit_within_expected']);
    expect(await balance(caseId)).toBe(40000);
  });

  it('交易的快照比別人提交的押金舊：直接拒絕，不照舊的餘額放行', async () => {
    const caseId = await newCase();
    await db.kit.asOwner(async (owner) => {
      await owner.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
      try {
        await owner.query('SET LOCAL ROLE app_rw');
        await owner.query(`SELECT set_config('app.org_id', $1, true)`, [db.kit.orgA]);
        await owner.query('SELECT 1 FROM org.cases LIMIT 1'); // 快照固定在這裡
        expect((await deposit(caseId, 40000)).status).toBe(201);
        await insertRawReceipt(owner as unknown as OrgTx, { caseId, accountId, valueDate: '2026-11-08', amount: 40000 });
        await expect(owner.query('COMMIT')).rejects.toMatchObject({ constraint: 'receipt_confirmations_deposit_reads_latest' });
      } finally {
        await owner.query('ROLLBACK');
      }
    });
    expect(await balance(caseId)).toBe(40000);
  });
});
