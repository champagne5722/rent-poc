import { Client } from 'pg';
import { describe, expect, it } from 'vitest';
import { pgDriver } from '../pg/drivers';
import { createPgTestDatabase } from '../pg/pg-database-kit';
import { newUlid } from '../pg/ulid';
import { createWithTx } from '../pg/with-tx';
import { describeCaseCustodies, handOver, ownerTransactions } from './case-custodies-suite';

// 真實 PostgreSQL 版。只在有 TEST_DATABASE_URL 時執行。
const adminUrl = process.env.TEST_DATABASE_URL;

async function openDb() {
  const dbh = await createPgTestDatabase(adminUrl!, 4);
  const [orgA, orgB] = [newUlid(), newUlid()];
  await dbh.owner.query(`INSERT INTO control.orgs (id, name) VALUES ($1, '甲'), ($2, '乙')`, [orgA, orgB]);
  const asOwner = ownerTransactions(async (sql, params) => ({ rows: (await dbh.owner.query(sql, params)).rows }));
  return { dbh, env: { withTx: createWithTx(pgDriver(dbh.pool)), asOwner, orgA, orgB, close: () => dbh.close() } };
}

describe.skipIf(!adminUrl)('真實 PostgreSQL', () => {
  describeCaseCustodies('經手紀錄', async () => (await openDb()).env);

  it('兩個交易同時換手：後到的排隊，只有一個成功，案件仍只有一個經手方', async () => {
    const { dbh, env } = await openDb();
    try {
      const caseId = newUlid();
      await env.withTx({ kind: 'org', orgId: env.orgA }, (tx) =>
        tx.query(`INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title) VALUES ($1, $2, 'lease', 'active', 'self_managed', '案件')`, [caseId, env.orgA]),
      );
      // 第一個交易換手但還沒提交時，第二條管理者連線同時換手
      const url = new URL(adminUrl!);
      url.pathname = `/${(await dbh.owner.query<{ name: string }>('SELECT current_database() AS name')).rows[0].name}`;
      const second = new Client({ connectionString: url.toString() });
      await second.connect();
      try {
        const asSecondOwner = ownerTransactions(async (sql, params) => ({ rows: (await second.query(sql, params)).rows }));
        let waiting: Promise<unknown> | undefined;
        await env.asOwner(async (query) => {
          // 直接寫經手紀錄：正式的函式由上層先鎖住並判斷，這裡看的是資料庫的最後一道
          await handOver(query, { orgId: env.orgA, caseId, to: env.orgB, gap: '0 seconds' });
          waiting = asSecondOwner((q) => handOver(q, { orgId: env.orgA, caseId, to: env.orgB, gap: '0 seconds' })).then(
            () => '成功',
            (error: { constraint?: string }) => error.constraint,
          );
          await new Promise((resolve) => setTimeout(resolve, 300));
        });
        expect(await waiting).toBe('case_custodies_one_open');
      } finally {
        await second.end();
      }
      const { rows } = await dbh.owner.query('SELECT handler_org_id, ended_at IS NULL AS open FROM org.case_custodies WHERE case_id = $1 ORDER BY started_at', [caseId]);
      expect(rows).toEqual([
        { handler_org_id: env.orgA, open: false },
        { handler_org_id: env.orgB, open: true },
      ]);
    } finally {
      await dbh.close();
    }
  }, 120_000);
});
