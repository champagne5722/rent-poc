import { cpSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PGlite, type PGliteInterface } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { pgliteDriver } from './drivers';
import type { SqlExecutor } from './executor';
import { databaseDay, insertRawReceipt, seedLedgerCase, seedLedgerOrg, type LedgerCaseOptions, type LedgerTestOrg } from './receipt-limits-test-kit';
import { migrate } from './migrate';
import { createTestDb, MIGRATIONS_DIR, type TestDb } from './test-harness';
import { createWithTx, type OrgTx, type WithTx } from './with-tx';

// #1721：入帳日期與押金上限的資料庫規則（migration 0622），用原始 SQL 寫入，不經 confirmReceipt。
// 第一段是裝好之後擋不擋得住；第二段是裝在已經有不符資料的資料庫上：不得失敗、不改寫、印出筆數，失敗了能重跑。
// 並行在 src/app/api/cases/case-receipts-limits.pg.test.ts。

const LIMITS = '0622_receipt_limits.sql';
const OLD_LEASE: LedgerCaseOptions = { term: { start: '2023-03-01', end: '2024-02-29' } };

const actions = (withTx: WithTx, org: LedgerTestOrg) => {
  const inOrg = <T>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: org.orgId }, fn);
  return {
    inOrg,
    newCase: (options: LedgerCaseOptions = {}) => inOrg((tx) => seedLedgerCase(tx, org.orgId, options)),
    raw: (caseId: string, valueDate: string, over: { amount?: number; purpose?: 'security_deposit' | 'rent' } = {}) =>
      inOrg((tx) => insertRawReceipt(tx, { caseId, accountId: org.accountId, valueDate, ...over })),
    day: (offset = 0) => inOrg((tx) => databaseDay(tx, offset)),
    violations: async () =>
      Object.fromEntries(
        (await inOrg((tx) => tx.query<{ category: string; verdict: string; n: string }>('SELECT category, verdict, n::text AS n FROM org.receipt_limit_violations()'))).rows.map((r) => [r.category, [r.verdict, Number(r.n)]]),
      ),
  };
};
const counts = (future: number, early: number, over: number, unknown: number) => ({
  value_date_after_recorded_day: ['mismatch', future],
  value_date_before_lease: ['mismatch', early],
  deposit_over_expected: ['mismatch', over],
  signing_date_missing: ['unknown', unknown],
});

describe('資料庫擋下填錯的入帳（#1721）', () => {
  let testDb: TestDb;
  let a: ReturnType<typeof actions>;

  beforeAll(async () => {
    testDb = await createTestDb();
  }, 120_000);
  afterAll(() => testDb.close());
  beforeEach(async () => {
    const db: PGliteInterface = await testDb.fresh();
    const withTx = createWithTx(pgliteDriver(db));
    a = actions(withTx, await seedLedgerOrg(db, withTx));
  });
  const refusedBy = (constraint: string) => ({ code: '23514', constraint });

  it('入帳日：明天擋下，今天可以；下限前一天擋下，當天可以', async () => {
    const caseId = await a.newCase(OLD_LEASE);
    await expect(a.raw(caseId, await a.day(1))).rejects.toMatchObject(refusedBy('receipt_confirmations_value_date_not_future'));
    await expect(a.raw(caseId, '2023-02-28')).rejects.toMatchObject(refusedBy('receipt_confirmations_value_date_not_before_lease'));
    await a.raw(caseId, await a.day());
    await a.raw(caseId, '2023-03-01', { purpose: 'rent' });
    expect(await a.violations()).toEqual(counts(0, 0, 0, 0));
  });

  it('沒有簽約日的紀錄：擋下', async () => {
    const caseId = await a.newCase({ signing: null });
    await expect(a.raw(caseId, '2026-11-08')).rejects.toMatchObject(refusedBy('receipt_confirmations_signing_date_known'));
  });

  it('押金：剛好等於約定金額可以，再多 1 元擋下；租金不受限制', async () => {
    const caseId = await a.newCase();
    await a.raw(caseId, '2026-11-08', { amount: 60000 });
    await expect(a.raw(caseId, '2026-11-08', { amount: 1 })).rejects.toMatchObject(refusedBy('receipt_confirmations_deposit_within_expected'));
    await a.raw(caseId, '2026-11-08', { amount: 999999, purpose: 'rent' });
    expect(await a.violations()).toEqual(counts(0, 0, 0, 0));
  });
});

describe('裝在已經有不符資料的資料庫上（#1721）', () => {
  let db: PGlite;
  let a: ReturnType<typeof actions>;
  let before: string;
  let oldDir: string;
  let overpaid: string;
  const notices: string[] = [];
  const executor: SqlExecutor = {
    query: ((sql: string, params?: unknown[]) => db.query(sql, params)) as SqlExecutor['query'],
    exec: (sql) => db.exec(sql, { onNotice: (notice) => void notices.push(notice.message ?? '') }),
  };
  const asPostgres = async <T>(fn: () => Promise<T>) => {
    await db.exec('RESET ROLE');
    try {
      return await fn();
    } finally {
      await db.exec('SET ROLE app_rw');
    }
  };
  const install = () => asPostgres(() => migrate(executor, { dir: MIGRATIONS_DIR, runAs: 'app_owner' }));
  /** 全部帳務資料的內容。 */
  const snapshot = () =>
    asPostgres(async () =>
      JSON.stringify(
        await Promise.all(
          ['receipt_confirmations', 'ledger_journals', 'ledger_entries', 'deposit_ledgers'].map(async (table) => (await db.query(`SELECT to_jsonb(t) AS row FROM org.${table} t ORDER BY id`)).rows),
        ),
      ),
    );
  const installed = () =>
    asPostgres(async () => ({
      trigger: (await db.query(`SELECT 1 FROM pg_trigger WHERE tgname = 'receipt_confirmation_limits'`)).rows.length,
      function: (await db.query(`SELECT 1 FROM pg_proc WHERE proname IN ('case_receipt_floor', 'receipt_limit_violations')`)).rows.length,
      policy: (await db.query(`SELECT 1 FROM pg_policies WHERE policyname = 'inventory_read'`)).rows.length,
    }));

  beforeAll(async () => {
    oldDir = mkdtempSync(path.join(os.tmpdir(), 'receipt-limits-migrate-'));
    for (const name of readdirSync(MIGRATIONS_DIR)) if (name < LIMITS) cpSync(path.join(MIGRATIONS_DIR, name), path.join(oldDir, name));
    db = new PGlite();
    await db.waitReady;
    await migrate(db, { dir: oldDir, runAs: 'app_owner' });
    await db.exec('SET ROLE app_rw');
    const withTx = createWithTx(pgliteDriver(db));
    a = actions(withTx, await seedLedgerOrg(db, withTx));
    const other = actions(withTx, await seedLedgerOrg(db, withTx));

    // 兩個組織合計：晚於登錄當天 1 筆、早於下限 2 筆、超收 1 件、分不清 2 筆，另有 2 筆正常的
    const normal = await a.newCase(OLD_LEASE);
    await a.raw(normal, '2023-03-01');
    await a.raw(normal, '2099-01-01', { purpose: 'rent' });
    await a.raw(normal, '1900-01-01', { purpose: 'rent' });
    overpaid = await a.newCase();
    await a.raw(overpaid, '2026-11-08', { amount: 180000 });
    const unsigned = await a.newCase({ signing: null });
    await a.raw(unsigned, '2026-11-08');
    await a.raw(unsigned, '1900-01-01');
    await other.raw(await other.newCase(OLD_LEASE), '2023-02-28');
    before = await snapshot();
  }, 300_000);
  afterAll(async () => {
    await db.close();
    rmSync(oldDir, { recursive: true, force: true });
  });

  it('中途失敗：整個檔回滾，沒有留下一半的規則', async () => {
    await asPostgres(() => db.exec(`CREATE FUNCTION org.receipt_confirmation_limits() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$`));
    await expect(install()).rejects.toThrow(/already exists/);
    expect(await installed()).toEqual({ trigger: 0, function: 0, policy: 0 });
    await asPostgres(() => db.exec('DROP FUNCTION org.receipt_confirmation_limits()'));
    notices.length = 0;
  });

  it('重跑成功：不因為既有的不符資料失敗，印出合計筆數，分不清的寫分不清', async () => {
    expect(await install()).toContain(LIMITS);
    expect(notices.filter((line) => line.startsWith('入帳既有資料盤點'))).toEqual([
      '入帳既有資料盤點（不符）：入帳日晚於登錄當天的入帳 1 筆（只列出，不改寫）',
      '入帳既有資料盤點（不符）：入帳日早於簽約日與租約開始日的入帳 2 筆（只列出，不改寫）',
      '入帳既有資料盤點（不符）：押金餘額超過約定金額的案件 1 筆（只列出，不改寫）',
      '入帳既有資料盤點（分不清）：案件沒有簽約日的紀錄，無法判斷入帳日的入帳 2 筆（只列出，不改寫）',
    ]);
    expect(await installed()).toEqual({ trigger: 1, function: 2, policy: 0 });
  });

  it('既有的帳一筆都沒有改寫；同一個算法隨時能再數一次，只數自己組織的', async () => {
    expect(await snapshot()).toBe(before);
    expect(await a.violations()).toEqual(counts(1, 1, 1, 2));
  });

  it('既有的超收案件：不得再登錄押金，租金照常能登錄', async () => {
    await expect(a.raw(overpaid, '2026-11-08', { amount: 1 })).rejects.toMatchObject({ constraint: 'receipt_confirmations_deposit_within_expected' });
    await a.raw(overpaid, '2026-11-08', { purpose: 'rent' });
  });

  it('再跑一次：沒有待執行的 migration', async () => {
    expect(await install()).toEqual([]);
  });
});
