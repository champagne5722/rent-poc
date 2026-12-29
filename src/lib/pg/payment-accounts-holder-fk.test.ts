import type { PGliteInterface } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { pgliteDriver } from './drivers';
import { asRole, createTestDb, type TestDb } from './test-harness';
import { newUlid } from './ulid';
import { createWithTx, type OrgTx, type WithTx } from './with-tx';

// MIL-187：org.payment_accounts.holder_party_id 的外鍵。
// 外鍵是最後一道防線：應用層的持有人檢查（repository.test.ts）漏掉時，資料庫仍擋下不存在的 party。

const CONSTRAINT = 'payment_accounts_holder_party_fk';

describe('收款帳戶持有人的外鍵', () => {
  let testDb: TestDb;
  let db: PGliteInterface;
  let withTx: WithTx;
  const orgA = newUlid();

  beforeAll(async () => {
    testDb = await createTestDb();
  });
  afterAll(() => testDb.close());
  beforeEach(async () => {
    db = await testDb.fresh();
    withTx = createWithTx(pgliteDriver(db));
    await asRole(db, 'app_owner', () => db.query(`INSERT INTO control.orgs (id, name) VALUES ($1, 'A')`, [orgA]));
  });

  const inA = <T>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: orgA }, fn);

  async function newParty(): Promise<string> {
    const id = newUlid();
    await asRole(db, 'app_owner', () =>
      db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, '王大明')`, [id, `${id.toLowerCase()}@example.com`]),
    );
    return id;
  }

  const insertAccount = (partyId: string | null, kind = 'lessor', holderName: string | null = partyId === null ? '某人' : null) =>
    inA((tx) =>
      tx.query(
        `INSERT INTO org.payment_accounts (id, org_id, name, holder_kind, holder_party_id, holder_name, account_kind)
         VALUES ($1, current_setting('app.org_id', true), '帳戶', $2, $3, $4, 'cash')`,
        [newUlid(), kind, partyId, holderName],
      ),
    );

  it('持有人指到存在的 party 時可以寫入', async () => {
    await expect(insertAccount(await newParty())).resolves.toBeDefined();
  });

  it('持有人指到不存在的 party 時被外鍵擋下', async () => {
    await expect(insertAccount(newUlid())).rejects.toThrow(/payment_accounts_holder_party_fk|foreign key/i);
  });

  it('持有人是其他人（沒有 party）時不受外鍵影響', async () => {
    await expect(insertAccount(null, 'other')).resolves.toBeDefined();
  });

  it('持有人是當事人時不得存姓名，不是當事人時必須有姓名（migration 0611）', async () => {
    await expect(insertAccount(await newParty(), 'lessor', '抄來的姓名')).rejects.toThrow(/payment_accounts_holder_name_source/);
    await expect(insertAccount(null, 'other', null)).rejects.toThrow(/payment_accounts_holder_name_source/);
  });

  it('外鍵指向 control.parties 的主鍵，約束名稱固定', async () => {
    const { rows } = await db.query<{ def: string }>(
      `SELECT pg_get_constraintdef(c.oid) AS def FROM pg_constraint c WHERE c.conname = $1 AND c.conrelid = 'org.payment_accounts'::regclass`,
      [CONSTRAINT],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].def).toMatch(/FOREIGN KEY \(holder_party_id\) REFERENCES control\.parties\(id\)/);
  });
});
