import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { withTx } from '../pg/database';
import { setupRouteDb, type RouteDb } from '../pg/route-test-kit';
import { createAccount, ensureSeedOwnerAccounts, listIdentityOptions } from './account-service';
import { DEFAULT_OWNER_ORG_ID } from './config';

// 明確建立帳號（#424）。連線是 PGlite 的 app_rw。並發建立在真實 PostgreSQL 的測試見 account-create.pg.test.ts。

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());
beforeEach(() => kit.reset());

const NOW = new Date('2026-12-03T10:00:00Z');
const noFacts = { partyHasCaseMembership: async () => false };

const create = (email: string) => withTx({ kind: 'control' }, (tx) => createAccount(tx, { email, now: NOW }));
const count = (table: 'parties' | 'users', email?: string) =>
  withTx({ kind: 'control' }, async (tx) => {
    const sql =
      table === 'parties'
        ? 'SELECT count(*) AS n FROM control.parties WHERE $1::text IS NULL OR email = $1'
        : 'SELECT count(*) AS n FROM control.users u JOIN control.parties p ON p.id = u.party_id WHERE $1::text IS NULL OR p.email = $1';
    return Number((await tx.query<{ n: string }>(sql, [email ?? null])).rows[0].n);
  });

describe('createAccount', () => {
  it('第一次建立回 created: true，只建一個 party 與一個 user，沒有任何成員資格', async () => {
    const { account, created } = await create('new@example.com');
    expect(created).toBe(true);
    expect(account.displayName).toBeTruthy();
    expect(await count('parties', 'new@example.com')).toBe(1);
    expect(await count('users', 'new@example.com')).toBe(1);
    const options = await withTx({ kind: 'control' }, (tx) => listIdentityOptions(tx, account, noFacts));
    expect(options).toEqual([]);
  });

  it('重複建立同一個 email 沿用原帳號，created 是 false', async () => {
    const first = await create('same@example.com');
    const second = await create('same@example.com');
    expect(second.created).toBe(false);
    expect(second.account).toEqual(first.account);
    expect(await count('users', 'same@example.com')).toBe(1);
  });

  it('同時建立同一個 email 只有一個帳號', async () => {
    const results = await Promise.all([create('race@example.com'), create('race@example.com'), create('race@example.com')]);
    expect(new Set(results.map((r) => r.account.userId)).size).toBe(1);
    expect(results.filter((r) => r.created)).toHaveLength(1);
    expect(await count('parties', 'race@example.com')).toBe(1);
    expect(await count('users', 'race@example.com')).toBe(1);
  });

  it('party 早就存在（承租人送簽時建的）時沿用，只補 user', async () => {
    await kit.asOwner((db) =>
      db.query(`INSERT INTO control.parties (id, email, display_name, created_at) VALUES ('01HZZZZZZZZZZZZZZZZZZZZZZZ', 'party@example.com', '先建的', $1)`, [NOW.toISOString()]),
    );
    const { account, created } = await create('party@example.com');
    expect(created).toBe(true);
    expect(account.partyId).toBe('01HZZZZZZZZZZZZZZZZZZZZZZZ');
    expect(await count('parties', 'party@example.com')).toBe(1);
    expect(await count('users', 'party@example.com')).toBe(1);
  });
});

describe('ensureSeedOwnerAccounts', () => {
  const run = (env: Record<string, string>) => withTx({ kind: 'control' }, (tx) => ensureSeedOwnerAccounts(tx, { now: NOW, env }));
  const memberships = () =>
    withTx({ kind: 'control' }, async (tx) =>
      (await tx.query<{ org_id: string; role: string }>('SELECT org_id, role FROM control.org_memberships')).rows,
    );

  it('建立 SEED_OWNER_EMAIL 的帳號並加入預設組織 admin，不用登入', async () => {
    expect(await run({ SEED_OWNER_EMAIL: 'Owner@Example.com, second@example.com' })).toEqual([
      { email: 'owner@example.com', created: true },
      { email: 'second@example.com', created: true },
    ]);
    expect(await memberships()).toEqual([
      { org_id: DEFAULT_OWNER_ORG_ID, role: 'admin' },
      { org_id: DEFAULT_OWNER_ORG_ID, role: 'admin' },
    ]);
  });

  it('重跑沿用帳號，不重複建立，也不把被移除的成員加回來', async () => {
    await run({ SEED_OWNER_EMAIL: 'owner@example.com' });
    await kit.asOwner((db) => db.query('DELETE FROM control.org_memberships'));
    expect(await run({ SEED_OWNER_EMAIL: 'owner@example.com' })).toEqual([{ email: 'owner@example.com', created: false }]);
    expect(await count('users', 'owner@example.com')).toBe(1);
    expect(await memberships()).toEqual([]);
  });

  it('沒設定 SEED_OWNER_EMAIL 時不建立任何帳號', async () => {
    expect(await run({})).toEqual([]);
    expect(await count('users', 'owner@example.com')).toBe(0);
  });

  it('不處理營運者的環境變數', async () => {
    await run({ SEED_OWNER_EMAIL: 'owner@example.com', PLATFORM_OPERATOR_EMAILS: 'ops@example.com' });
    expect(await count('users', 'owner@example.com')).toBe(1);
    expect(await count('users', 'ops@example.com')).toBe(0);
  });
});
