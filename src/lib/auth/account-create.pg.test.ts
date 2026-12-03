import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { useTxDriver as installTxDriver, withTx } from '../pg/database';
import { pgDriver } from '../pg/drivers';
import { createPgTestDatabase, type PgTestDatabase } from '../pg/pg-database-kit';
import { createAccount, ensureSeedOwnerAccounts } from './account-service';

// #424 在真實 PostgreSQL 的驗證：PGlite 是單連線，測不出的併發建立。
// 只在有 TEST_DATABASE_URL 時執行，說明見 pg-integration.test.ts。

const adminUrl = process.env.TEST_DATABASE_URL;
const NOW = new Date('2026-12-03T10:00:00Z');

describe.skipIf(!adminUrl)('明確建立帳號：真實 PostgreSQL 的併發', () => {
  let db: PgTestDatabase;

  beforeAll(async () => {
    db = await createPgTestDatabase(adminUrl!, 8);
    installTxDriver(pgDriver(db.pool));
  });
  afterAll(async () => {
    installTxDriver(undefined);
    await db.close();
  });

  const count = (table: 'parties' | 'users', email: string) =>
    withTx({ kind: 'control' }, async (tx) => {
      const sql =
        table === 'parties'
          ? 'SELECT count(*) AS n FROM control.parties WHERE email = $1'
          : 'SELECT count(*) AS n FROM control.users u JOIN control.parties p ON p.id = u.party_id WHERE p.email = $1';
      return Number((await tx.query<{ n: string }>(sql, [email])).rows[0].n);
    });

  it('八個請求同時建立同一個 email，只有一個帳號，只有一個 created 是 true', async () => {
    const results = await Promise.all(
      Array.from({ length: 8 }, () => withTx({ kind: 'control' }, (tx) => createAccount(tx, { email: 'race@example.com', now: NOW }))),
    );
    expect(new Set(results.map((r) => r.account.userId)).size).toBe(1);
    expect(results.filter((r) => r.created)).toHaveLength(1);
    expect(await count('parties', 'race@example.com')).toBe(1);
    expect(await count('users', 'race@example.com')).toBe(1);
  });

  it('同時重跑預設屋主的建立，只有一個帳號與一筆成員資格', async () => {
    const env = { SEED_OWNER_EMAIL: 'seed-owner@example.com' };
    await Promise.all(Array.from({ length: 4 }, () => withTx({ kind: 'control' }, (tx) => ensureSeedOwnerAccounts(tx, { now: NOW, env }))));
    const members = await withTx({ kind: 'control' }, async (tx) =>
      (
        await tx.query(
          `SELECT 1 FROM control.org_memberships m JOIN control.users u ON u.id = m.user_id
             JOIN control.parties p ON p.id = u.party_id WHERE p.email = 'seed-owner@example.com'`,
        )
      ).rows.length,
    );
    expect(members).toBe(1);
    expect(await count('users', 'seed-owner@example.com')).toBe(1);
  });
});
