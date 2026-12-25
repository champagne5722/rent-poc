import { afterAll, describe, expect, it } from 'vitest';
import { useTxDriver as installTxDriver } from '../pg/database';
import { pgDriver } from '../pg/drivers';
import { createPgTestDatabase } from '../pg/pg-database-kit';
import { newUlid } from '../pg/ulid';
import { createWithTx } from '../pg/with-tx';
import { ownerTransactions } from './case-custodies-suite';
import { describeCaseHandler } from './handler-tx-suite';

// 真實 PostgreSQL 版。只在有 TEST_DATABASE_URL 時執行。
// 連線池只開 1 條：每個交易重用同一條連線，換組織的設定外洩到下一個交易時測試會失敗。
const adminUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!adminUrl)('真實 PostgreSQL', () => {
  afterAll(() => installTxDriver(undefined));
  describeCaseHandler('今天是誰經手', async () => {
    const dbh = await createPgTestDatabase(adminUrl!, 1);
    installTxDriver(pgDriver(dbh.pool));
    const [orgA, orgB] = [newUlid(), newUlid()];
    await dbh.owner.query(`INSERT INTO control.orgs (id, name) VALUES ($1, '甲'), ($2, '乙')`, [orgA, orgB]);
    const asOwner = ownerTransactions(async (sql, params) => ({ rows: (await dbh.owner.query(sql, params)).rows }));
    return { withTx: createWithTx(pgDriver(dbh.pool)), asOwner, orgA, orgB, close: () => dbh.close() };
  });
  it('有連線資料庫', () => expect(adminUrl).toBeTruthy());
});
