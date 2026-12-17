import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pgDriver } from './drivers';
import { keyAndEstablishPg } from './established-test-kit';
import { createPgTestDatabase, type PgTestDatabase } from './pg-database-kit';
import { newUlid } from './ulid';
import { createWithTx, type WithTx } from './with-tx';

// MIL-210 後半資料段一：業者接受申請後看得到物件，在真實 PostgreSQL 上驗證（migration 0085_request_grants_and_cases）。
// PGlite 的角色與權限模型與真實 PostgreSQL 不同。這裡確認：
//   1. 接受時建的來源列：業者讀得到，別家業者讀不到，定義者身分（app_owner）看不到。
//   2. app_rw 對有來源的列的三種寫入（INSERT、UPDATE、DELETE）在真實 RLS 下都被拒。
//   3. 申請結束之後，讀取函式的回應與單位不存在逐位元相同。
//   4. 兩個接受同時發生：只建一份列，不死結。
// 只在有 TEST_DATABASE_URL 時執行，說明見 pg-integration.test.ts。

const adminUrl = process.env.TEST_DATABASE_URL;
const hash = (text: string) => createHash('sha256').update(text).digest('hex');

describe.skipIf(!adminUrl)('業者接受申請後看得到物件（真實 PostgreSQL）', () => {
  let dbh: PgTestDatabase;
  let withTx: WithTx;
  const practiceOrg = newUlid();
  const rivalOrg = newUlid();
  const ownerOrg = newUlid();
  const practiceParty = newUlid();
  const rivalParty = newUlid();
  const ownerParty = newUlid();
  const entityId = newUlid();
  const managerEmployment = newUlid();
  const now = new Date();

  const as = <T>(orgId: string, partyId: string, fn: Parameters<WithTx>[1]) => withTx({ kind: 'org', orgId, partyId }, fn as never) as Promise<T>;
  const asPractice = <T>(fn: Parameters<WithTx>[1]) => as<T>(practiceOrg, practiceParty, fn);
  const asRival = <T>(fn: Parameters<WithTx>[1]) => as<T>(rivalOrg, rivalParty, fn);
  const asOwner = <T>(fn: Parameters<WithTx>[1]) => as<T>(ownerOrg, ownerParty, fn);

  beforeAll(async () => {
    dbh = await createPgTestDatabase(adminUrl!, 8);
    withTx = createWithTx(pgDriver(dbh.pool));
    await dbh.owner.query(`INSERT INTO control.orgs (id, name, kind) VALUES ($1, '甲業者', 'practice'), ($2, '王先生', 'owner'), ($3, '乙業者', 'practice')`, [practiceOrg, ownerOrg, rivalOrg]);
    await dbh.owner.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'p@example.com', 'p'), ($2, 'o@example.com', 'o'), ($3, 'r@example.com', 'r')`, [practiceParty, ownerParty, rivalParty]);
    for (const [orgId, partyId] of [[practiceOrg, practiceParty], [ownerOrg, ownerParty], [rivalOrg, rivalParty]]) {
      const userId = newUlid();
      await dbh.owner.query(`INSERT INTO control.users (id, party_id) VALUES ($1, $2)`, [userId, partyId]);
      await dbh.owner.query(`INSERT INTO control.org_memberships (id, org_id, user_id, role) VALUES ($1, $2, $3, 'admin')`, [newUlid(), orgId, userId]);
    }
    await dbh.owner.query(`INSERT INTO registry.practice_entities (id, tax_id, name, entity_type, org_id) VALUES ($1, '12345678', '甲業者有限公司', 'company', $2)`, [entityId, practiceOrg]);
    await dbh.owner.query(`INSERT INTO registry.practice_licenses (id, entity_id, kind, state) VALUES ($1, $2, 'management', 'verified')`, [newUlid(), entityId]);
    const managerParty = newUlid();
    const practitioner = newUlid();
    await dbh.owner.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'm@example.com', 'm')`, [managerParty]);
    await dbh.owner.query(
      `INSERT INTO registry.practitioners (id, party_id, certificate_kind, cert_year, cert_word, cert_serial, certificate_key, issued_on, valid_until, state)
       VALUES ($1, $2, 'rental_housing_manager', '112', '內授營', '100001', 'rental_housing_manager:112:內授營:100001', '2024-03-01', '2036-03-01', 'verified')`,
      [practitioner, managerParty],
    );
    await dbh.owner.query(
      `INSERT INTO registry.practitioner_employments (id, practitioner_id, certificate_key, certificate_kind, entity_id, state, started_on)
       VALUES ($1, $2, 'rental_housing_manager:112:內授營:100001', 'rental_housing_manager', $3, 'verified', '2026-01-01')`,
      [managerEmployment, practitioner, entityId],
    );
  });

  afterAll(async () => {
    await dbh?.close();
  });

  /** 屋主登錄一個物件，讓它成立（補建號、成立時間、已核對的節點），並寫已驗證的鍵。 */
  async function establishedUnit(): Promise<{ unitId: string; anchorId: string }> {
    const anchorId = newUlid();
    const unitId = newUlid();
    await asOwner(async (tx) => {
      await tx.query('SELECT * FROM registry.create_pending_anchor($1, $2, $3)', [anchorId, unitId, '台北市大安區某路 1 號']);
      await tx.query('INSERT INTO org.properties (id, org_id, rental_unit_id, name, address, note) VALUES ($1, $2, $3, $4, $5, $6)', [newUlid(), ownerOrg, unitId, '屋主的自訂名稱', '台北市大安區某路 1 號', '屋主的備註']);
    });
    await keyAndEstablishPg(dbh.owner, withTx, ownerOrg, anchorId);
    const { rows } = await dbh.owner.query<{ id: string }>(`SELECT id FROM org.ownership_nodes WHERE anchor_id = $1 AND org_id = $2 AND status = 'verified'`, [anchorId, ownerOrg]);
    await dbh.owner.query(
      `INSERT INTO registry.verified_ownership_keys (node_id, org_id, anchor_id, city_code, town_code, section_code, building_no, sub_no)
       SELECT $1, $2, a.id, a.city_code, a.town_code, a.section_code, a.building_no, coalesce(a.sub_no, '') FROM registry.anchors a WHERE a.id = $3`,
      [rows[0].id, ownerOrg, anchorId],
    );
    return { unitId, anchorId };
  }

  /** 一份已送出、待業者接受的申請，含 unitIds。 */
  async function pendingRequest(unitIds: string[]): Promise<string> {
    const id = newUlid();
    await dbh.owner.query(
      `INSERT INTO registry.mandate_requests
         (id, kind, practice_org_id, entity_id, created_by_party_id, code_hash, status, created_at, link_expires_at, owner_org_id, claimed_at, submitted_at)
       VALUES ($1, 'management', $2, $3, $4, $5, 'pending_practice', $6, $7, $8, $6, $9)`,
      [id, practiceOrg, entityId, practiceParty, hash(id), new Date(now.getTime() - 7_200_000), new Date(now.getTime() + 86_400_000), ownerOrg, new Date(now.getTime() - 3_600_000)],
    );
    for (const u of unitIds) await dbh.owner.query('INSERT INTO registry.mandate_request_units (request_id, rental_unit_id) VALUES ($1, $2)', [id, u]);
    return id;
  }

  const accept = (id: string) =>
    asPractice<{ rows: Array<{ outcome: string }> }>((tx) => tx.query('SELECT * FROM registry.accept_mandate_request($1, $2, $3, $4)', [id, managerEmployment, newUlid(), now]));
  const endByOwner = (id: string) =>
    asOwner<{ rows: Array<{ outcome: string }> }>((tx) => tx.query('SELECT * FROM registry.end_mandate_request($1, $2, $3)', [id, newUlid(), now]));
  // 所有測試共用一個資料庫，所以一律只看某一份申請的來源列
  const sourceRowsOf = (fn: typeof asPractice, requestId: string) =>
    fn<{ rows: Array<{ id: string; rental_unit_id: string; source_request_id: string }> }>((tx) =>
      tx.query('SELECT id, rental_unit_id, source_request_id FROM org.properties WHERE source_request_id = $1 ORDER BY id', [requestId]),
    );
  const readFunctions = (fn: typeof asPractice, unitId: string) =>
    fn<{ anchors: unknown[]; details: unknown[]; groups: unknown[]; verification: unknown[] }>(async (tx) => ({
      anchors: (await tx.query('SELECT * FROM registry.get_anchors_for_units($1::text[])', [[unitId]])).rows,
      details: (await tx.query('SELECT * FROM registry.get_unit_details($1::text[])', [[unitId]])).rows,
      groups: (await tx.query('SELECT * FROM registry.get_unit_groups($1::text[])', [[unitId]])).rows,
      verification: (await tx.query('SELECT * FROM registry.accepted_unit_verification($1)', [unitId])).rows,
    }));

  it('接受後：業者讀得到來源列，別家業者讀不到，定義者身分（app_owner）看不到', async () => {
    const unit = await establishedUnit();
    const id = await pendingRequest([unit.unitId]);
    expect((await accept(id)).rows[0].outcome).toBe('accepted');
    const mine = (await sourceRowsOf(asPractice, id)).rows;
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ rental_unit_id: unit.unitId, source_request_id: id });
    expect((await sourceRowsOf(asRival, id)).rows).toEqual([]);
    expect((await sourceRowsOf(asOwner, id)).rows).toEqual([]);
    // 定義者身分：先進入業者組織脈絡，仍然看不到有來源的列
    await dbh.owner.query('SET ROLE app_owner');
    try {
      await dbh.owner.query(`SELECT set_config('app.org_id', $1, false)`, [practiceOrg]);
      expect((await dbh.owner.query('SELECT id FROM org.properties')).rows).toEqual([]);
    } finally {
      await dbh.owner.query(`SELECT set_config('app.org_id', '', false)`);
      await dbh.owner.query('RESET ROLE');
    }
    const seen = await readFunctions(asPractice, unit.unitId);
    expect(seen.anchors).toHaveLength(1);
    expect(seen.verification).toEqual([{ established: true, status: 'verified' }]);
    // 屋主的列、持有計數
    expect((await dbh.owner.query('SELECT holder_count FROM registry.rental_units WHERE id = $1', [unit.unitId])).rows[0].holder_count).toBe(2);
  });

  it('app_rw 對有來源的列的三種寫入：INSERT、UPDATE、DELETE 都被拒，列維持原樣', async () => {
    const unit = await establishedUnit();
    const id = await pendingRequest([unit.unitId]);
    await accept(id);
    const [row] = (await sourceRowsOf(asPractice, id)).rows;
    await expect(
      asPractice((tx) => tx.query('INSERT INTO org.properties (id, org_id, rental_unit_id, name, address, source_request_id) VALUES ($1, $2, $3, $4, $5, $6)', [newUlid(), practiceOrg, unit.unitId, 'x', 'x', id])),
      // 單位不是業者建的：資料段二的觸發器（properties_a_origin_guard）先擋，與單位不存在相同的外鍵錯誤
    ).rejects.toThrow(/foreign key|row-level security|有來源的物件/);
    await expect(asPractice((tx) => tx.query(`UPDATE org.properties SET note = '改' WHERE id = $1`, [row.id]))).rejects.toThrow(/row-level security|有來源的物件/);
    await expect(asPractice((tx) => tx.query('UPDATE org.properties SET source_request_id = NULL WHERE id = $1', [row.id]))).rejects.toThrow(/有來源的物件/);
    await expect(asPractice((tx) => tx.query('DELETE FROM org.properties WHERE id = $1', [row.id]))).rejects.toThrow(/有來源的物件不能刪除|已成立的物件不得刪除/);
    expect((await sourceRowsOf(asPractice, id)).rows).toEqual([row]);
    // 別家業者拿同一個申請 ID 與單位 ID 也寫不進去
    await expect(
      asRival((tx) => tx.query('INSERT INTO org.properties (id, org_id, rental_unit_id, name, address, source_request_id) VALUES ($1, $2, $3, $4, $5, $6)', [newUlid(), rivalOrg, unit.unitId, 'x', 'x', id])),
    ).rejects.toThrow(/foreign key|row-level security|有來源的物件/);
  });

  it('申請結束之後：業者與別家業者的讀取函式與單位不存在逐位元相同', async () => {
    const unit = await establishedUnit();
    const id = await pendingRequest([unit.unitId]);
    await accept(id);
    expect((await readFunctions(asPractice, unit.unitId)).anchors).toHaveLength(1);
    expect((await endByOwner(id)).rows[0].outcome).toBe('ended');
    const missing = JSON.stringify(await readFunctions(asPractice, newUlid()));
    expect(JSON.stringify(await readFunctions(asPractice, unit.unitId))).toBe(missing);
    expect(JSON.stringify(await readFunctions(asRival, unit.unitId))).toBe(missing);
    expect((await sourceRowsOf(asPractice, id)).rows).toEqual([]);
    // 列還在資料庫（管理者連線看得到）
    expect((await dbh.owner.query('SELECT 1 FROM org.properties WHERE source_request_id = $1', [id])).rows).toHaveLength(1);
  });

  it('屋主的所有權節點失效（房子賣掉）之後：業者讀不到', async () => {
    const unit = await establishedUnit();
    const id = await pendingRequest([unit.unitId]);
    await accept(id);
    const { rows } = await dbh.owner.query<{ id: string }>(`SELECT id FROM org.ownership_nodes WHERE anchor_id = $1 AND org_id = $2 AND status = 'verified'`, [unit.anchorId, ownerOrg]);
    // lapse_ownership_node 是定義者函式，受 org.ownership_nodes 的 RLS 約束：先進入屋主組織
    await dbh.owner.query('SET ROLE app_owner');
    try {
      await dbh.owner.query(`SELECT set_config('app.org_id', $1, false)`, [ownerOrg]);
      await dbh.owner.query('SELECT registry.lapse_ownership_node($1)', [rows[0].id]);
    } finally {
      await dbh.owner.query(`SELECT set_config('app.org_id', '', false)`);
      await dbh.owner.query('RESET ROLE');
    }
    expect((await sourceRowsOf(asPractice, id)).rows).toEqual([]);
    expect(JSON.stringify(await readFunctions(asPractice, unit.unitId))).toBe(JSON.stringify(await readFunctions(asPractice, newUlid())));
  });

  it('兩個接受同時發生：只有一個成功，只建一列', async () => {
    const unit = await establishedUnit();
    const id = await pendingRequest([unit.unitId]);
    const results = await Promise.all([accept(id), accept(id)]);
    expect(results.map((r) => r.rows[0].outcome).sort()).toEqual(['accepted', 'not_pending']);
    expect((await sourceRowsOf(asPractice, id)).rows).toHaveLength(1);
  });

  it('申請含 3 個單位：3 列都建立，物件列的 ID 是合法的 ULID', async () => {
    const units = [await establishedUnit(), await establishedUnit(), await establishedUnit()];
    const id = await pendingRequest(units.map((u) => u.unitId));
    await accept(id);
    const rows = (await sourceRowsOf(asPractice, id)).rows;
    expect(rows.map((r) => r.rental_unit_id).sort()).toEqual(units.map((u) => u.unitId).sort());
    for (const row of rows) expect(row.id).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
  });
});
