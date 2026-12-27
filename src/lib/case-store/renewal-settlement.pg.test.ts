import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { pgDriver } from '../pg/drivers';
import { createPgTestDatabase } from '../pg/pg-database-kit';
import { MIGRATIONS_DIR } from '../pg/test-harness';
import { newUlid } from '../pg/ulid';
import { createWithTx } from '../pg/with-tx';
import { ownerTransactions } from './case-custodies-suite';
import { describeRenewalSettlement } from './renewal-settlement-suite';

// 真實 PostgreSQL 版。只在有 TEST_DATABASE_URL 時執行。連線池 4 條：兩個執行真的同時進行。
const adminUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!adminUrl)('真實 PostgreSQL', () => {
  describeRenewalSettlement(
    '續約起租日到了',
    async () => {
      const dbh = await createPgTestDatabase(adminUrl!, 4);
      const [orgA, orgB] = [newUlid(), newUlid()];
      await dbh.owner.query(`INSERT INTO control.orgs (id, name) VALUES ($1, '甲'), ($2, '乙')`, [orgA, orgB]);
      const asOwner = ownerTransactions(async (sql, params) => ({ rows: (await dbh.owner.query(sql, params)).rows }));
      const launchCounts = async () => {
        const sql = await readFile(path.join(MIGRATIONS_DIR, '0560_renewal_settlement.sql'), 'utf8');
        const block = sql.slice(sql.indexOf('CREATE POLICY launch_count_read'));
        const lines: string[] = [];
        const listen = (notice: { message?: string }) => lines.push(notice.message ?? '');
        dbh.owner.on('notice', listen);
        try {
          await asOwner(() => dbh.owner.query(block));
        } finally {
          dbh.owner.off('notice', listen);
        }
        return lines.map((line) => Number(/ (\d+) 件/.exec(line)?.[1]));
      };
      return { withTx: createWithTx(pgDriver(dbh.pool)), asOwner, launchCounts, orgA, orgB, close: () => dbh.close() };
    },
    { concurrentConnections: true },
  );
  it('有連線資料庫', () => expect(adminUrl).toBeTruthy());
});
