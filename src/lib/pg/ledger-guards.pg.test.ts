import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Client, type Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pgDriver } from './drivers';
import { fromPgClient } from './executor';
import { confirmReceipt } from '../ledger/confirm-receipt';
import { lockCase } from '../case-store/case-lock';
import { seedLedgerCase, seedLedgerMember, setCaseState } from './ledger-test-kit';
import { migrate } from './migrate';
import { closeTestPool, createTestPool, dropTestDatabase } from './pg-database-kit';
import { withClusterLock } from './pg-test-support';
import { MIGRATIONS_DIR } from './test-harness';
import { newUlid } from './ulid';
import { createWithTx, type OrgTx, type WithTx } from './with-tx';

// #1721：帳務的資料庫防線在真實 PostgreSQL 並行時的行為。PGlite 只有單一連線，測不到。
// 只在有 TEST_DATABASE_URL 時執行，說明見 src/lib/pg/pg-integration.test.ts。
//
// 分兩段，順序固定：
// 1. 第一階段（db/migrations/ 的 0621）：必須和 #1721 之前的程式並存。舊版順序的入帳（只鎖押金台帳）和新版的入帳確認
//    （先鎖案件、再鎖押金台帳）同時送出時不得互等。
// 2. 第二階段（db/staged/ledger_guards_phase2.sql，測試自己套上）：寫入都用原始 SQL，不經應用程式的鎖與檢查，
//    測的是「應用程式忘了鎖」時，資料庫自己擋不擋得住。

/** 帳務防線第二階段的 SQL。還不是 migration，測試跑完 db/migrations/ 之後自己套；搬成 migration 之後這一段拿掉。 */
const LEDGER_GUARDS_PHASE2_SQL = readFileSync(fileURLToPath(new URL('../../../db/staged/ledger_guards_phase2.sql', import.meta.url)), 'utf8');

const adminUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!adminUrl)('帳務的資料庫防線：真實 PostgreSQL 並行', () => {
  const dbName = `ledger_guard_${Math.random().toString(36).slice(2, 10)}`;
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
    pool = createTestPool({ connectionString: urlFor('app_rw', 'rw-test', dbName), max: 8 });
    withTx = createWithTx(pgDriver(pool));
    ({ accountId, partyId } = await seedLedgerMember(withTx, orgA));
  });
  afterAll(async () => {
    await closeTestPool(pool);
    await admin.end();
    await dropTestDatabase(adminUrl!, dbName);
  });

  const inOrg = <T>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: orgA }, fn);
  const newCase = (state = 'settling') => inOrg((tx) => seedLedgerCase(tx, orgA, { state }));
  async function writeJournal(tx: OrgTx, caseId: string): Promise<void> {
    const journalId = newUlid();
    await tx.query(
      `INSERT INTO org.ledger_journals (id, org_id, case_id, business_event_type, business_event_id, effective_date)
       VALUES ($1, $2, $3, 'receipt_confirmed', $1, '2026-11-08')`,
      [journalId, orgA, caseId],
    );
    await tx.query(
      `INSERT INTO org.ledger_entries (id, org_id, case_id, journal_id, line_no, account, debit, credit) VALUES
         ($1, $2, $3, $4, 1, $5, 100, 0), ($6, $2, $3, $4, 2, 'income.rent.' || $3, 0, 100)`,
      [newUlid(), orgA, caseId, journalId, `asset.bank.${accountId}`, newUlid()],
    );
  }
  const journalCount = async (caseId: string) => (await admin.query<{ n: number }>(`SELECT count(*)::int AS n FROM org.ledger_journals WHERE case_id = $1`, [caseId])).rows[0].n;
  const stateOf = async (caseId: string) => (await admin.query<{ state: string }>(`SELECT state FROM org.cases WHERE id = $1`, [caseId])).rows[0].state;
  const periodOf = async (caseId: string, key: string) =>
    (await admin.query<{ id: string }>(`SELECT id FROM org.receivable_periods WHERE case_id = $1 AND period_key = $2`, [caseId, key])).rows[0].id;
  const allocate = (tx: OrgTx, caseId: string, period: string, amount: number) =>
    tx.query(`INSERT INTO org.receipt_allocations (id, org_id, case_id, period_id, source, source_id, amount) VALUES ($1, $2, $3, $4, 'receipt', $1, $5)`, [newUlid(), orgA, caseId, period, amount]);
  const gate = () => {
    let open!: () => void;
    const closed = new Promise<void>((resolve) => {
      open = resolve;
    });
    return { open, closed };
  };
  const pause = (ms: number) => new Promise<'waiting'>((resolve) => setTimeout(() => resolve('waiting'), ms));
  const outcome = (result: PromiseSettledResult<unknown>) => (result.status === 'fulfilled' ? 'ok' : String((result.reason as Error).message));

  /** 舊版（#1721 之前）入帳確認的順序：只鎖押金台帳，不鎖案件，再寫分錄。 */
  const oldVersionReceipt = (tx: OrgTx, caseId: string) => tx.query(`SELECT status FROM org.deposit_ledgers WHERE case_id = $1 FOR UPDATE`, [caseId]).then(() => writeJournal(tx, caseId));
  const newVersionReceipt = (caseId: string) =>
    inOrg((tx) =>
      confirmReceipt(tx, { source: 'manual', externalId: newUlid(), caseId, purpose: 'rent', amount: 100, valueDate: '2026-11-08', paymentAccountId: accountId, recordedByPartyId: partyId, onBehalf: false }),
    );

  describe('第一階段（migration 0621）：和舊版程式並存', () => {
    it('舊版順序與新版的入帳同時送出 20 回：都成立，不互等', async () => {
      for (let round = 0; round < 20; round += 1) {
        const caseId = await newCase('active');
        const [older, newer] = await Promise.allSettled([inOrg((tx) => oldVersionReceipt(tx, caseId)), newVersionReceipt(caseId)]);
        expect([outcome(older), newer.status === 'fulfilled' && newer.value.ok ? 'ok' : outcome(newer)], `第 ${round + 1} 回`).toEqual(['ok', 'ok']);
        expect(await journalCount(caseId)).toBe(2);
      }
    });

    it('固定先後：舊版先鎖押金台帳、新版先鎖案件，再各自往下走，仍然都成立', async () => {
      const caseId = await newCase('active');
      const ledgerLocked = gate();
      const caseLocked = gate();
      const older = inOrg(async (tx) => {
        await tx.query(`SELECT status FROM org.deposit_ledgers WHERE case_id = $1 FOR UPDATE`, [caseId]);
        ledgerLocked.open();
        await caseLocked.closed;
        await writeJournal(tx, caseId);
      });
      await ledgerLocked.closed;
      const newer = inOrg(async (tx) => {
        await lockCase(tx, caseId);
        caseLocked.open();
        await tx.query(`SELECT status FROM org.deposit_ledgers WHERE case_id = $1 FOR UPDATE`, [caseId]);
        await writeJournal(tx, caseId);
      });
      expect((await Promise.allSettled([older, newer])).map(outcome)).toEqual(['ok', 'ok']);
    });

    it('同一期同時寫 8 筆各 1 萬的配置：只有 3 筆成立，合計不超過應收 3 萬', async () => {
      const caseId = await newCase('active');
      const period = await periodOf(caseId, '2026-11');
      const results = await Promise.allSettled(Array.from({ length: 8 }, () => inOrg((tx) => allocate(tx, caseId, period, 10000))));
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(3);
      for (const failed of results.filter((r) => r.status === 'rejected')) expect(outcome(failed)).toMatch(/配置合計超過應收金額/);
      const total = await admin.query<{ n: number }>(`SELECT coalesce(sum(amount), 0)::int AS n FROM org.receipt_allocations WHERE period_id = $1 AND active`, [period]);
      expect(total.rows[0].n).toBe(30000);
    });
  });

  describe('第二階段（db/staged/ledger_guards_phase2.sql）：應用程式忘了鎖時，資料庫自己擋', () => {
    beforeAll(async () => {
      // 和 migration 相同的執行方式：app_owner 的身分，一個交易
      await admin.query('SET ROLE app_owner');
      try {
        await admin.query(`BEGIN;\n${LEDGER_GUARDS_PHASE2_SQL}\nCOMMIT;`);
      } finally {
        await admin.query('RESET ROLE');
      }
    });

    it('這就是不能和舊版程式並存的原因：舊版先鎖押金台帳、新版先鎖案件，兩個交易互等，資料庫中止其中一個', async () => {
      const caseId = await newCase('active');
      const ledgerLocked = gate();
      const caseLocked = gate();
      const older = inOrg(async (tx) => {
        await tx.query(`SELECT status FROM org.deposit_ledgers WHERE case_id = $1 FOR UPDATE`, [caseId]);
        ledgerLocked.open();
        await caseLocked.closed;
        // 分錄的觸發器現在要鎖案件列，而它被新版的交易鎖著
        await writeJournal(tx, caseId);
      });
      await ledgerLocked.closed;
      const newer = inOrg(async (tx) => {
        await lockCase(tx, caseId);
        caseLocked.open();
        await tx.query(`SELECT status FROM org.deposit_ledgers WHERE case_id = $1 FOR UPDATE`, [caseId]);
        await writeJournal(tx, caseId);
      });
      const results = (await Promise.allSettled([older, newer])).map(outcome);
      expect(results.filter((r) => r === 'ok')).toHaveLength(1);
      expect(results.filter((r) => /deadlock detected/.test(r))).toHaveLength(1);
    });

    it('結案還沒提交時寫分錄：分錄等結案提交，之後被擋下', async () => {
      const caseId = await newCase();
      const closedUncommitted = gate();
      const mayCommit = gate();
      const closing = inOrg(async (tx) => {
        await setCaseState(tx, caseId, 'closed');
        closedUncommitted.open();
        await mayCommit.closed;
      });
      await closedUncommitted.closed;
      const journal = inOrg((tx) => writeJournal(tx, caseId)).then(
        () => 'ok',
        (error: Error) => error.message,
      );
      expect(await Promise.race([journal, pause(500)])).toBe('waiting');
      mayCommit.open();
      await closing;
      expect(await journal).toMatch(/案件已結束，不得新增分錄/);
      expect([await stateOf(caseId), await journalCount(caseId)]).toEqual(['closed', 0]);
    });

    it('分錄還沒提交時結案：結案等分錄提交，兩個都成立，分錄在結案之前', async () => {
      const caseId = await newCase();
      const written = gate();
      const mayCommit = gate();
      const journal = inOrg(async (tx) => {
        await writeJournal(tx, caseId);
        written.open();
        await mayCommit.closed;
      });
      await written.closed;
      const closing = inOrg((tx) => setCaseState(tx, caseId, 'closed')).then(() => 'done');
      expect(await Promise.race([closing, pause(500)])).toBe('waiting');
      mayCommit.open();
      await journal;
      expect(await closing).toBe('done');
      expect([await stateOf(caseId), await journalCount(caseId)]).toEqual(['closed', 1]);
    });

    it('不控制先後，同時送出 20 回：結案之後沒有再多出分錄', async () => {
      for (let round = 0; round < 20; round += 1) {
        const caseId = await newCase();
        const [journal] = await Promise.allSettled([inOrg((tx) => writeJournal(tx, caseId)), inOrg((tx) => setCaseState(tx, caseId, 'closed'))]);
        expect(['ok', '案件已結束，不得新增分錄'], `第 ${round + 1} 回`).toContain(outcome(journal));
        expect(await stateOf(caseId)).toBe('closed');
        // 分錄成立代表它先提交；之後再寫一定被擋
        await expect(inOrg((tx) => writeJournal(tx, caseId))).rejects.toThrow(/案件已結束/);
        expect(await journalCount(caseId)).toBe(journal.status === 'fulfilled' ? 1 : 0);
      }
    });

    it('同時寫配置與取消期別 20 回：不會留下「已取消的期別上有有效配置」', async () => {
      for (let round = 0; round < 20; round += 1) {
        const caseId = await newCase('active');
        const period = await periodOf(caseId, '2026-12');
        const [allocation, cancel] = await Promise.allSettled([
          inOrg((tx) => allocate(tx, caseId, period, 30000)),
          inOrg((tx) => tx.query(`UPDATE org.receivable_periods SET state = 'cancelled' WHERE id = $1`, [period])),
        ]);
        const pair = `${outcome(allocation)}／${outcome(cancel)}`;
        expect(['ok／應收期別還有有效的配置，不得取消', '應收期別已取消，不得再配置／ok'], `第 ${round + 1} 回`).toContain(pair);
        const left = await admin.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM org.receipt_allocations a JOIN org.receivable_periods p ON p.id = a.period_id WHERE a.period_id = $1 AND a.active AND p.state = 'cancelled'`,
          [period],
        );
        expect(left.rows[0].n).toBe(0);
      }
    });
  });
});
