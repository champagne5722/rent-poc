import { Client } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { fromPgClient } from '../pg/executor';
import { migrate } from '../pg/migrate';
import { dropTestDatabase } from '../pg/pg-database-kit';
import { withClusterLock } from '../pg/pg-test-support';
import { MIGRATIONS_DIR } from '../pg/test-harness';
import { newUlid } from '../pg/ulid';

// #1260 與 #1605 在真實 PostgreSQL 的驗證：同一個單位、或同一個物件的整戶與分租單位，兩件租約或兩件轉租同時送簽、期間重疊時，只有一個成功。
// 檢查鎖的是整個物件（存續的錨點），不是單位：只鎖單位時，整戶與分租單位各鎖各的，兩件都會成功。
// 直接寫案件期間的鏡像（registry.case_terms）：送簽就是案件離開草稿、期間寫進鏡像，期間不得重疊的觸發器掛在這張表上。
// 只在有 TEST_DATABASE_URL 時執行，說明見 pg-integration.test.ts。

type Kind = 'lease' | 'sublease';

const adminUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!adminUrl)('租約與轉租的期間重疊：真實 PostgreSQL 併發', () => {
  const dbName = `late_sublet_${Math.random().toString(36).slice(2, 10)}`;
  const urlFor = (db: string) => {
    const u = new URL(adminUrl!);
    u.pathname = `/${db}`;
    return u.toString();
  };
  let first: Client;
  let second: Client;
  const org = newUlid();
  const anchor = newUlid();
  const whole = newUlid();
  const room = newUlid();

  beforeAll(async () => {
    const root = new Client({ connectionString: adminUrl });
    await root.connect();
    await root.query(`CREATE DATABASE ${dbName}`);
    await root.end();
    first = new Client({ connectionString: urlFor(dbName) });
    await first.connect();
    await withClusterLock(adminUrl!, async () => {
      await migrate(fromPgClient(first), { dir: MIGRATIONS_DIR, runAs: 'app_owner' });
    });
    second = new Client({ connectionString: urlFor(dbName) });
    await second.connect();
    await first.query(`INSERT INTO control.orgs (id, name) VALUES ($1, '甲')`, [org]);
    await first.query(`INSERT INTO registry.anchors (id, status, address) VALUES ($1, 'pending_verification', '地址')`, [anchor]);
    await first.query(
      `INSERT INTO registry.rental_units (id, anchor_id, suffix, unit_type, created_by_org) VALUES ($1, $3, '0000', 'whole', $4), ($2, $3, '0001', 'sublet', $4)`,
      [whole, room, anchor, org],
    );
  });
  afterAll(async () => {
    await second.end();
    await first.end();
    await dropTestDatabase(adminUrl!, dbName);
  });
  beforeEach(async () => {
    await first.query(`DELETE FROM registry.case_terms`);
  });

  const sign = (client: Client, kind: Kind, unitId: string) =>
    client.query(
      `INSERT INTO registry.case_terms (case_id, rental_unit_id, org_id, case_kind, state, term_start, term_end, changed_at)
       VALUES ($1, $2, $3, $4, 'signing', '2027-01-01', '2027-12-31', now())`,
      [newUlid(), unitId, org, kind],
    );

  async function race(kind: Kind, firstUnit: string, secondUnit: string): Promise<{ second: string | undefined; constraint: string | undefined; rows: number }> {
    await first.query('BEGIN');
    await sign(first, kind, firstUnit);
    await second.query('BEGIN');
    // 第二個交易等物件的鎖，第一個提交後才檢查，看到重疊而失敗
    const outcome = sign(second, kind, secondUnit).then(
      () => ({ code: 'ok' as string | undefined, constraint: undefined as string | undefined }),
      (error: { code?: string; constraint?: string }) => ({ code: error.code, constraint: error.constraint }),
    );
    await new Promise((resolve) => setTimeout(resolve, 200));
    await first.query('COMMIT');
    const result = await outcome;
    await second.query(result.code === 'ok' ? 'COMMIT' : 'ROLLBACK');
    const { rows } = await first.query(`SELECT 1 FROM registry.case_terms`);
    return { second: result.code, constraint: result.constraint, rows: rows.length };
  }

  describe.each(['lease', 'sublease'] as const)('%s', (kind) => {
    it('同一個單位的兩件同時送簽：後到的拿到 23P01，只留一件', async () => {
      expect(await race(kind, whole, whole)).toEqual({ second: '23P01', constraint: `case_terms_${kind}_same_unit_overlap`, rows: 1 });
      await first.query('DELETE FROM registry.case_terms');
      expect(await race(kind, room, room)).toEqual({ second: '23P01', constraint: `case_terms_${kind}_same_unit_overlap`, rows: 1 });
    });

    it('整戶先送簽、分租單位同時送簽：分租單位拿到 23P01，只留一件', async () => {
      expect(await race(kind, whole, room)).toEqual({ second: '23P01', constraint: `case_terms_${kind}_whole_sublet_overlap`, rows: 1 });
    });

    it('分租單位先送簽、整戶同時送簽：整戶拿到 23P01，只留一件', async () => {
      expect(await race(kind, room, whole)).toEqual({ second: '23P01', constraint: `case_terms_${kind}_whole_sublet_overlap`, rows: 1 });
    });
  });
});
