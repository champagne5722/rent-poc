import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pgDriver } from './drivers';
import { keyAndEstablishPg } from './established-test-kit';
import { createPgTestDatabase, type PgTestDatabase } from './pg-database-kit';
import { newUlid } from './ulid';
import { createWithTx, type WithTx } from './with-tx';

// MIL-225 資料段四：加入的共有人新增分租單位與修正建號，在真實 PostgreSQL 上驗證（migration 0030_properties）。
// PGlite 的角色與權限模型與真實 PostgreSQL 不同。這裡確認：
//   1. 加入的共有人（錨點已併入存續的錨點）新增分租單位，掛在自己的錨點，後綴與存續的錨點各算各的。
//   2. 兩個並行的新增拿到不同的後綴（錨點列的鎖），共有人與先成立的一方並行也不互相等待或死結。
//   3. 失效的一方得到 PE001，什麼都沒寫。
//   4. 修正建號：加入的共有人與一般屋主回傳相同的形狀，排一張項目，不改任何錨點的鍵。
// 完整的情境表在 co-owner-build.test.ts（PGlite）。只在有 TEST_DATABASE_URL 時執行，說明見 pg-integration.test.ts。

const adminUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!adminUrl)('加入的共有人新增分租單位與修正建號（真實 PostgreSQL）', () => {
  let dbh: PgTestDatabase;
  let withTx: WithTx;
  const wangOrg = newUlid();
  const brotherOrg = newUlid();
  const wangParty = newUlid();
  const brotherParty = newUlid();

  const as = <T>(orgId: string, partyId: string, fn: Parameters<WithTx>[1]) => withTx({ kind: 'org', orgId, partyId }, fn as never) as Promise<T>;
  const asWang = <T>(fn: Parameters<WithTx>[1]) => as<T>(wangOrg, wangParty, fn);
  const asBrother = <T>(fn: Parameters<WithTx>[1]) => as<T>(brotherOrg, brotherParty, fn);

  beforeAll(async () => {
    dbh = await createPgTestDatabase(adminUrl!, 8);
    withTx = createWithTx(pgDriver(dbh.pool));
    await dbh.owner.query(`INSERT INTO control.orgs (id, name, kind) VALUES ($1, '王先生', 'owner'), ($2, '弟弟', 'owner')`, [wangOrg, brotherOrg]);
    await dbh.owner.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'wang-d4@example.com', 'w'), ($2, 'brother-d4@example.com', 'b')`, [wangParty, brotherParty]);
    for (const [orgId, partyId] of [[wangOrg, wangParty], [brotherOrg, brotherParty]]) {
      const userId = newUlid();
      await dbh.owner.query(`INSERT INTO control.users (id, party_id) VALUES ($1, $2)`, [userId, partyId]);
      await dbh.owner.query(`INSERT INTO control.org_memberships (id, org_id, user_id, role) VALUES ($1, $2, $3, 'admin')`, [newUlid(), orgId, userId]);
    }
  });

  afterAll(async () => {
    await dbh?.close();
  });

  interface Unit {
    unitId: string;
    anchorId: string;
    nodeId: string;
  }
  let seq = 0;

  /** 王先生登錄一個物件並讓它成立。 */
  async function wangEstablished(): Promise<Unit> {
    const anchorId = newUlid();
    const unitId = newUlid();
    await asWang(async (tx) => {
      await tx.query('SELECT * FROM registry.create_pending_anchor($1, $2, $3)', [anchorId, unitId, '台北市大安區某路 1 號']);
      await tx.query(`INSERT INTO org.properties (id, org_id, rental_unit_id, name, address) VALUES ($1, $2, $3, '王先生的物件', '某地址')`, [newUlid(), wangOrg, unitId]);
    });
    await keyAndEstablishPg(dbh.owner, withTx, wangOrg, anchorId);
    const { rows } = await dbh.owner.query<{ id: string }>(`SELECT id FROM org.ownership_nodes WHERE anchor_id = $1 AND org_id = $2 AND status = 'verified'`, [anchorId, wangOrg]);
    await dbh.owner.query(
      `INSERT INTO registry.verified_ownership_keys (node_id, org_id, anchor_id, city_code, town_code, section_code, building_no, sub_no)
       SELECT $1, $2, a.id, a.city_code, a.town_code, a.section_code, a.building_no, coalesce(a.sub_no, '') FROM registry.anchors a WHERE a.id = $3`,
      [rows[0].id, wangOrg, anchorId],
    );
    return { unitId, anchorId, nodeId: rows[0].id };
  }

  /** 弟弟加入：自己登錄並補建號，節點核對通過，錨點併入王先生的錨點，租賃單位不動。 */
  async function brotherJoined(survivor: Unit): Promise<Unit> {
    seq += 1;
    const anchorId = newUlid();
    const unitId = newUlid();
    const nodeId = newUlid();
    const building = String(60000 + seq);
    await asBrother(async (tx) => {
      await tx.query('SELECT * FROM registry.create_pending_anchor($1, $2, $3)', [anchorId, unitId, '台北市大安區某路 1 號']);
      await tx.query(`INSERT INTO org.properties (id, org_id, rental_unit_id, name, address) VALUES ($1, $2, $3, '弟弟的物件', '某地址')`, [newUlid(), brotherOrg, unitId]);
      await tx.query('SELECT * FROM registry.assign_anchor_key($1, $2, $3, $4, $5, NULL, $6)', [anchorId, 'A', '02', '0021', building, newUlid()]);
      await tx.query('INSERT INTO org.ownership_nodes (id, org_id, anchor_id) VALUES ($1, $2, $3)', [nodeId, brotherOrg, anchorId]);
    });
    await dbh.owner.query('SET ROLE app_owner');
    try {
      await dbh.owner.query(`SELECT set_config('app.org_id', $1, false)`, [brotherOrg]);
      await dbh.owner.query(
        `UPDATE org.ownership_nodes SET status = 'verified', key_match = true, holder_match = true, holder_masked = '王○明', checked_at = now(), status_changed_at = now() WHERE id = $1`,
        [nodeId],
      );
      await dbh.owner.query(
        `INSERT INTO registry.verified_ownership_keys (node_id, org_id, anchor_id, city_code, town_code, section_code, building_no, sub_no)
         VALUES ($1, $2, $3, 'A', '02', '0021', $4, '000')`,
        [nodeId, brotherOrg, anchorId, building],
      );
      await dbh.owner.query('SELECT registry.merge_anchor_into_survivor($1, $2)', [anchorId, survivor.anchorId]);
    } finally {
      await dbh.owner.query(`SELECT set_config('app.org_id', '', false)`);
      await dbh.owner.query('RESET ROLE');
    }
    return { unitId, anchorId, nodeId };
  }

  const lapse = async (orgId: string, nodeId: string) => {
    await dbh.owner.query('SET ROLE app_owner');
    try {
      await dbh.owner.query(`SELECT set_config('app.org_id', $1, false)`, [orgId]);
      await dbh.owner.query('SELECT registry.lapse_ownership_node($1)', [nodeId]);
    } finally {
      await dbh.owner.query(`SELECT set_config('app.org_id', '', false)`);
      await dbh.owner.query('RESET ROLE');
    }
  };

  const addSublet = <T extends { anchor_id: string; unit_id: string; suffix: string }>(fn: typeof asWang, orgId: string, sourceUnitId: string, label = '301') =>
    fn<T>(async (tx) => {
      const unitId = newUlid();
      const { rows } = await tx.query('SELECT * FROM registry.create_sublet_unit($1, $2, $3, NULL)', [sourceUnitId, unitId, label]);
      await tx.query(`INSERT INTO org.properties (id, org_id, rental_unit_id, name, address) VALUES ($1, $2, $3, '分租單位', '某地址')`, [newUlid(), orgId, unitId]);
      return rows[0] as T;
    });
  const failure = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
    } catch (error) {
      const e = error as { code?: string; message?: string };
      return { code: e.code, message: e.message };
    }
    return null;
  };

  it('弟弟新增分租單位：掛在他自己的錨點，與王先生各自從 0001 起', async () => {
    const wang = await wangEstablished();
    const brother = await brotherJoined(wang);
    const w = await addSublet(asWang, wangOrg, wang.unitId);
    const b = await addSublet(asBrother, brotherOrg, brother.unitId);
    expect(w).toMatchObject({ anchor_id: wang.anchorId, suffix: '0001' });
    expect(b).toMatchObject({ anchor_id: brother.anchorId, suffix: '0001' });
    const { rows } = await dbh.owner.query<{ created_by_org: string; created_via_request_id: string | null }>('SELECT created_by_org, created_via_request_id FROM registry.rental_units WHERE id = $1', [b.unit_id]);
    expect(rows).toEqual([{ created_by_org: brotherOrg, created_via_request_id: null }]);
  });

  it('並行：弟弟同時新增兩個，後綴不重複；弟弟與王先生同時新增，各自成功，沒有死結', async () => {
    const wang = await wangEstablished();
    const brother = await brotherJoined(wang);
    const [b1, b2] = await Promise.all([addSublet(asBrother, brotherOrg, brother.unitId, 'B1'), addSublet(asBrother, brotherOrg, brother.unitId, 'B2')]);
    expect([b1.suffix, b2.suffix].sort()).toEqual(['0001', '0002']);
    const [w1, b3] = await Promise.all([addSublet(asWang, wangOrg, wang.unitId, 'W1'), addSublet(asBrother, brotherOrg, brother.unitId, 'B3')]);
    expect(w1).toMatchObject({ anchor_id: wang.anchorId, suffix: '0001' });
    expect(b3).toMatchObject({ anchor_id: brother.anchorId, suffix: '0003' });
  });

  it('節點已失效：PE001，什麼都沒寫', async () => {
    const wang = await wangEstablished();
    const brother = await brotherJoined(wang);
    await lapse(brotherOrg, brother.nodeId);
    const before = (await dbh.owner.query<{ n: number }>('SELECT count(*)::int AS n FROM registry.rental_units')).rows[0].n;
    const result = await failure(() => asBrother((tx) => tx.query('SELECT * FROM registry.create_sublet_unit($1, $2, $3, NULL)', [brother.unitId, newUlid(), '301'])));
    expect(result).toMatchObject({ code: 'PE001' });
    expect((await dbh.owner.query<{ n: number }>('SELECT count(*)::int AS n FROM registry.rental_units')).rows[0].n).toBe(before);
  });

  it('修正建號：弟弟與一般屋主回傳相同的形狀，排一張項目，不改任何錨點的鍵', async () => {
    const wang = await wangEstablished();
    const brother = await brotherJoined(wang);
    const keys = () => dbh.owner.query('SELECT id, city_code, town_code, section_code, building_no, sub_no, status FROM registry.anchors ORDER BY id');
    const before = (await keys()).rows;
    const call = (fn: typeof asWang, anchorId: string, building: string) =>
      fn<Array<{ outcome: string; item_id: string | null; property_id: string | null }>>(async (tx) => (await tx.query('SELECT * FROM registry.assign_anchor_key($1, $2, $3, $4, $5, NULL, $6)', [anchorId, 'A', '02', '0021', building, newUlid()])).rows);
    const alone = await call(asWang, wang.anchorId, '69998');
    const joined = await call(asBrother, brother.anchorId, '69999');
    expect(joined).toEqual(alone);
    expect(joined).toEqual([{ outcome: 'rekey_queued', item_id: null, property_id: null }]);
    expect((await keys()).rows).toEqual(before);
    const items = await dbh.owner.query<{ subject_id: string }>(`SELECT subject_id FROM registry.review_items WHERE type = 'anchor_rekey' AND status = 'open' AND subject_id = $1`, [brother.anchorId]);
    expect(items.rows).toHaveLength(1);
  });
});
