import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { PGliteInterface } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { pgliteDriver } from './drivers';
import { seedLedgerCase, seedLedgerOrg, setCaseState, type LedgerTestOrg } from './ledger-test-kit';
import { asRole, createTestDb, type TestDb } from './test-harness';
import { newUlid } from './ulid';
import { createWithTx, type OrgTx, type WithTx } from './with-tx';

// #1721：帳務防線第二階段（db/staged/ledger_guards_phase2.sql）。它還不是 migration，要等 #1721 的程式上線之後的下一次部署才加，
// 原因是它會讓舊版程式的正常操作失敗（這裡有一項測試把它固定下來）。測試先跑完 db/migrations/，再套暫存檔。
// 搬成 migration 之後，把 applyPhase2 拿掉。並行的行為在 ledger-guards.pg.test.ts。

/** 帳務防線第二階段的 SQL。還不是 migration，測試跑完 db/migrations/ 之後自己套；搬成 migration 之後這一段拿掉。 */
const LEDGER_GUARDS_PHASE2_SQL = readFileSync(fileURLToPath(new URL('../../../db/staged/ledger_guards_phase2.sql', import.meta.url)), 'utf8');

describe('帳務的資料庫防線，第二階段（db/staged/ledger_guards_phase2.sql）', () => {
  let testDb: TestDb;
  let db: PGliteInterface;
  let withTx: WithTx;
  let org: LedgerTestOrg;

  beforeAll(async () => {
    testDb = await createTestDb();
  });
  afterAll(() => testDb.close());
  beforeEach(async () => {
    db = await testDb.fresh();
    withTx = createWithTx(pgliteDriver(db));
    org = await seedLedgerOrg(db, withTx);
  });

  /** 和 migration 相同的執行方式：app_owner 的身分，一個交易。 */
  const applyPhase2 = () => asRole(db, 'app_owner', () => db.exec(`BEGIN;\n${LEDGER_GUARDS_PHASE2_SQL}\nCOMMIT;`));
  const inOrg = <T>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: org.orgId }, fn);
  const newCase = (state = 'active') => inOrg((tx) => seedLedgerCase(tx, org.orgId, { state }));
  const periodId = async (caseId: string, key: string) =>
    (await inOrg((tx) => tx.query<{ id: string }>(`SELECT id FROM org.receivable_periods WHERE case_id = $1 AND period_key = $2`, [caseId, key]))).rows[0].id;
  const allocate = (tx: OrgTx, caseId: string, period: string, amount: number) => {
    const id = newUlid();
    return tx
      .query(`INSERT INTO org.receipt_allocations (id, org_id, case_id, period_id, source, source_id, amount) VALUES ($1, $2, $3, $4, 'receipt', $1, $5)`, [id, org.orgId, caseId, period, amount])
      .then(() => id);
  };
  const cancelPeriod = (tx: OrgTx, period: string) => tx.query(`UPDATE org.receivable_periods SET state = 'cancelled' WHERE id = $1 AND state = 'active'`, [period]);
  async function writeJournal(tx: OrgTx, caseId: string): Promise<void> {
    const journalId = newUlid();
    await tx.query(
      `INSERT INTO org.ledger_journals (id, org_id, case_id, business_event_type, business_event_id, effective_date) VALUES ($1, $2, $3, 'receipt_confirmed', $1, '2026-11-08')`,
      [journalId, org.orgId, caseId],
    );
    await tx.query(
      `INSERT INTO org.ledger_entries (id, org_id, case_id, journal_id, line_no, account, debit, credit) VALUES
         ($1, $2, $3, $4, 1, $5, 100, 0), ($6, $2, $3, $4, 2, 'income.rent.' || $3, 0, 100)`,
      [newUlid(), org.orgId, caseId, journalId, `asset.bank.${org.accountId}`, newUlid()],
    );
  }

  it('控制組：還沒套暫存檔時，期別上有有效配置也能取消（第一階段的行為）', async () => {
    const caseId = await newCase();
    const period = await periodId(caseId, '2026-12');
    await inOrg((tx) => allocate(tx, caseId, period, 100));
    await expect(inOrg((tx) => cancelPeriod(tx, period))).resolves.toBeTruthy();
  });

  describe('套上第二階段之後', () => {
    beforeEach(applyPhase2);

    it('期別還有有效配置：取消被擋下；配置失效後才能取消', async () => {
      const caseId = await newCase();
      const period = await periodId(caseId, '2026-12');
      const allocation = await inOrg((tx) => allocate(tx, caseId, period, 100));
      await expect(inOrg((tx) => cancelPeriod(tx, period))).rejects.toThrow(/還有有效的配置，不得取消/);
      await inOrg(async (tx) => {
        await tx.query(`UPDATE org.receipt_allocations SET active = false, invalidated_at = now() WHERE id = $1`, [allocation]);
        await cancelPeriod(tx, period);
      });
      const { rows } = await inOrg((tx) => tx.query<{ state: string }>(`SELECT state FROM org.receivable_periods WHERE id = $1`, [period]));
      expect(rows[0].state).toBe('cancelled');
    });

    it('這就是不能和舊版程式並存的原因：舊版的取消應收期別（不先讓配置失效）會被擋下', async () => {
      const caseId = await newCase();
      const period = await periodId(caseId, '2026-12');
      await inOrg((tx) => allocate(tx, caseId, period, 30000));
      // 舊版 src/lib/case-ledger/open.ts 的語句原樣
      await expect(inOrg((tx) => tx.query(`UPDATE org.receivable_periods SET state = 'cancelled' WHERE id = $1 AND state = 'active'`, [period]))).rejects.toMatchObject({
        code: '23514',
        constraint: 'receivable_periods_cancel_without_allocations',
      });
    });

    it('沒有配置的期別照常取消；已取消的期別改別的欄位不受影響', async () => {
      const caseId = await newCase();
      const period = await periodId(caseId, '2026-12');
      await inOrg((tx) => cancelPeriod(tx, period));
      await expect(inOrg((tx) => tx.query(`UPDATE org.receivable_periods SET overdue_at = now() WHERE id = $1`, [period]))).resolves.toBeTruthy();
    });

    it('已結束的案件不得新增分錄的規則不變：別的交易結束之後擋下，同一個交易內先後都不擋', async () => {
      const [ended, sameTx] = [await newCase('settling'), await newCase('settling')];
      await inOrg((tx) => setCaseState(tx, ended, 'closed'));
      await expect(inOrg((tx) => writeJournal(tx, ended))).rejects.toThrow(/案件已結束，不得新增分錄/);
      await inOrg(async (tx) => {
        await writeJournal(tx, sameTx);
        await setCaseState(tx, sameTx, 'closed');
        await writeJournal(tx, sameTx);
      });
      const { rows } = await inOrg((tx) => tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM org.ledger_journals WHERE case_id = $1`, [sameTx]));
      expect(rows[0].n).toBe(2);
    });

    it('能重複執行：再套一次不會出錯，規則照舊', async () => {
      await applyPhase2();
      const caseId = await newCase();
      const period = await periodId(caseId, '2026-12');
      await inOrg((tx) => allocate(tx, caseId, period, 100));
      await expect(inOrg((tx) => cancelPeriod(tx, period))).rejects.toThrow(/還有有效的配置/);
    });
  });
});
