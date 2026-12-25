import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fromPgClient } from '../pg/executor';
import { migrate } from '../pg/migrate';
import { dropTestDatabase } from '../pg/pg-database-kit';
import { withClusterLock } from '../pg/pg-test-support';
import { MIGRATIONS_DIR } from '../pg/test-harness';
import { newUlid } from '../pg/ulid';

// #1260 與 #1605 在真實 PostgreSQL 的驗證：同一個單位、或同一個物件的整戶與分租單位，兩件租約或兩件轉租同時送簽、期間重疊時，只有一個成功。
// 檢查鎖的是整個物件（存續的錨點），不是單位：只鎖單位時，整戶與分租單位各鎖各的，兩件都會成功。
// 兩件都先建成草稿，再由兩個連線同時把案件改成簽署中：送簽在資料庫做的就是這一步，期間寫進鏡像（registry.case_terms）時由觸發器檢查。
// 只在有 TEST_DATABASE_URL 時執行，說明見 pg-integration.test.ts。

type Kind = 'lease' | 'sublease';
type Unit = 'whole' | 'room';
const GUARDS = ['properties_a_origin_guard', 'properties_build_guard'];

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
    for (const client of [first, second]) await client.query(`SELECT set_config('app.org_id', $1, false)`, [org]);
  });
  afterAll(async () => {
    await second.end();
    await first.end();
    await dropTestDatabase(adminUrl!, dbName);
  });

  /** 一個新的物件：整戶與一個分租單位。單位的來源與建立守門不是這裡要測的，物件列直接寫入。 */
  async function property(): Promise<Record<Unit, string>> {
    const [anchor, whole, room] = [newUlid(), newUlid(), newUlid()];
    await first.query(`INSERT INTO registry.anchors (id, status, address) VALUES ($1, 'pending_verification', '地址')`, [anchor]);
    await first.query(
      `INSERT INTO registry.rental_units (id, anchor_id, suffix, unit_type, created_by_org) VALUES ($1, $3, '0000', 'whole', $4), ($2, $3, '0001', 'sublet', $4)`,
      [whole, room, anchor, org],
    );
    for (const guard of GUARDS) await first.query(`ALTER TABLE org.properties DISABLE TRIGGER ${guard}`);
    for (const unitId of [whole, room]) {
      await first.query(`INSERT INTO org.properties (id, org_id, rental_unit_id, name, address) VALUES ($1, $2, $3, '物件', '地址')`, [newUlid(), org, unitId]);
    }
    for (const guard of GUARDS) await first.query(`ALTER TABLE org.properties ENABLE TRIGGER ${guard}`);
    return { whole, room };
  }
  async function draft(kind: Kind, unitId: string): Promise<string> {
    const id = newUlid();
    await first.query(
      `INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title, rental_unit_id, term_start, term_end)
       VALUES ($1, $2, $3, 'draft', $4, '案件', $5, '2027-01-01', '2027-12-31')`,
      [id, org, kind, kind === 'lease' ? 'self_managed' : null, unitId],
    );
    return id;
  }
  const sign = (client: Client, caseId: string) => client.query(`UPDATE org.cases SET state = 'signing' WHERE id = $1`, [caseId]);

  async function race(kind: Kind, firstUnit: Unit, secondUnit: Unit): Promise<{ second: string | undefined; constraint: string | undefined; signing: number }> {
    const units = await property();
    const [a, b] = [await draft(kind, units[firstUnit]), await draft(kind, units[secondUnit])];
    await first.query('BEGIN');
    await sign(first, a);
    await second.query('BEGIN');
    // 第二個交易等物件的鎖，第一個提交後才檢查，看到重疊而失敗
    const outcome = sign(second, b).then(
      () => ({ code: 'ok' as string | undefined, constraint: undefined as string | undefined }),
      (error: { code?: string; constraint?: string }) => ({ code: error.code, constraint: error.constraint }),
    );
    await new Promise((resolve) => setTimeout(resolve, 200));
    await first.query('COMMIT');
    const result = await outcome;
    await second.query(result.code === 'ok' ? 'COMMIT' : 'ROLLBACK');
    const { rows } = await first.query(`SELECT 1 FROM org.cases WHERE id = ANY($1) AND state = 'signing'`, [[a, b]]);
    return { second: result.code, constraint: result.constraint, signing: rows.length };
  }

  describe.each(['lease', 'sublease'] as const)('%s', (kind) => {
    const sameUnit = { second: '23P01', constraint: `case_terms_${kind}_same_unit_overlap`, signing: 1 };
    const wholeAndRoom = { second: '23P01', constraint: `case_terms_${kind}_whole_sublet_overlap`, signing: 1 };

    it('同一個單位的兩件同時送簽：後到的拿到 23P01，只有一件送出', async () => {
      expect(await race(kind, 'whole', 'whole')).toEqual(sameUnit);
      expect(await race(kind, 'room', 'room')).toEqual(sameUnit);
    });

    it('整戶先送簽、分租單位同時送簽：分租單位拿到 23P01，只有一件送出', async () => {
      expect(await race(kind, 'whole', 'room')).toEqual(wholeAndRoom);
    });

    it('分租單位先送簽、整戶同時送簽：整戶拿到 23P01，只有一件送出', async () => {
      expect(await race(kind, 'room', 'whole')).toEqual(wholeAndRoom);
    });
  });
});
