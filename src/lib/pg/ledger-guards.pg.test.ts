import { Client, type Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pgDriver } from './drivers';
import { fromPgClient } from './executor';
import { seedLedgerCase, seedLedgerMember, setCaseState } from './ledger-test-kit';
import { migrate } from './migrate';
import { closeTestPool, createTestPool, dropTestDatabase } from './pg-database-kit';
import { withClusterLock } from './pg-test-support';
import { MIGRATIONS_DIR } from './test-harness';
import { newUlid } from './ulid';
import { createWithTx, type OrgTx, type WithTx } from './with-tx';

// #1721：migration 0620 的資料庫防線在真實 PostgreSQL 並行時的行為。
// 寫入都用原始 SQL，不經應用程式的鎖與檢查：測的是「應用程式忘了鎖」時，資料庫自己擋不擋得住。
// PGlite 只有單一連線，測不到。只在有 TEST_DATABASE_URL 時執行，說明見 src/lib/pg/pg-integration.test.ts。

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
    ({ accountId } = await seedLedgerMember(withTx, orgA));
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

  describe('已結束的案件不得新增分錄', () => {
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
  });

  describe('配置', () => {
    it('同一期同時寫 8 筆各 1 萬的配置：只有 3 筆成立，合計不超過應收 3 萬', async () => {
      const caseId = await newCase('active');
      const period = await periodOf(caseId, '2026-11');
      const results = await Promise.allSettled(Array.from({ length: 8 }, () => inOrg((tx) => allocate(tx, caseId, period, 10000))));
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(3);
      for (const failed of results.filter((r) => r.status === 'rejected')) expect(outcome(failed)).toMatch(/配置合計超過應收金額/);
      const total = await admin.query<{ n: number }>(`SELECT coalesce(sum(amount), 0)::int AS n FROM org.receipt_allocations WHERE period_id = $1 AND active`, [period]);
      expect(total.rows[0].n).toBe(30000);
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
