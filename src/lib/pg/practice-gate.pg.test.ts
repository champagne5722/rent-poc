import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pgDriver } from './drivers';
import { keyAndEstablishPg } from './established-test-kit';
import { createPgTestDatabase, type PgTestDatabase } from './pg-database-kit';
import { newUlid } from './ulid';
import { createWithTx, type WithTx } from './with-tx';

// MIL-210 後半資料段二：業者的閘與守門觸發器補洞，在真實 PostgreSQL 上驗證（migration 0101）。
// PGlite 的角色與權限模型與真實 PostgreSQL 不同。這裡確認：
//   1. 觸發器 properties_a_origin_guard：別的組織拿單位 ID 建物件列，錯誤與單位不存在逐欄相同，而且排在 properties_build_guard 之前。
//   2. 業者在受託的物件上建分租單位：列的來源由資料庫帶入（先觸發器、後 RLS 的 WITH CHECK），申請結束後讀不到列與錨點。
//   3. app_rw 不能指定來源，也不能改、刪來源列，不能把別的列改指向因為申請建的分租單位。
//   4. practice_co_owner_consent_met 在申請結束與失效後回 false。
// 只在有 TEST_DATABASE_URL 時執行，說明見 pg-integration.test.ts。

const adminUrl = process.env.TEST_DATABASE_URL;
const hash = (text: string) => createHash('sha256').update(text).digest('hex');

describe.skipIf(!adminUrl)('業者的閘與守門觸發器補洞（真實 PostgreSQL）', () => {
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

  const failure = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
    } catch (error) {
      const e = error as { code?: string; message?: string; detail?: string; constraint?: string; table?: string; schema?: string };
      return { code: e.code, message: e.message, detail: e.detail, constraint: e.constraint, table: e.table, schema: e.schema };
    }
    return null;
  };
  const addSublet = (sourceUnitId: string, label = '301') =>
    asPractice<{ unitId: string; propertyId: string }>(async (tx) => {
      const unitId = newUlid();
      await tx.query('SELECT * FROM registry.create_sublet_unit($1, $2, $3, NULL)', [sourceUnitId, unitId, label]);
      const propertyId = newUlid();
      await tx.query(`INSERT INTO org.properties (id, org_id, rental_unit_id, name, address) VALUES ($1, $2, $3, '業者的分租單位', '某地址')`, [propertyId, practiceOrg, unitId]);
      return { unitId, propertyId };
    });
  const readAll = (fn: typeof asPractice, unitId: string) =>
    fn<Record<string, unknown>>(async (tx) => ({
      props: (await tx.query('SELECT id, source_request_id FROM org.properties WHERE rental_unit_id = $1', [unitId])).rows,
      anchors: (await tx.query('SELECT * FROM registry.get_anchors_for_units($1::text[])', [[unitId]])).rows,
      details: (await tx.query('SELECT * FROM registry.get_unit_details($1::text[])', [[unitId]])).rows,
      groups: (await tx.query('SELECT * FROM registry.get_unit_groups($1::text[])', [[unitId]])).rows,
      siblings: (await tx.query('SELECT * FROM registry.get_sibling_units($1)', [unitId])).rows,
      verification: (await tx.query('SELECT * FROM registry.accepted_unit_verification($1)', [unitId])).rows,
      grants: (await tx.query('SELECT * FROM registry.caller_unit_grants($1)', [unitId])).rows,
    }));

  it('觸發器的順序：properties_a_origin_guard 排在所有其他 BEFORE 觸發器之前', async () => {
    const { rows } = await dbh.owner.query<{ tgname: string }>(
      `SELECT tgname FROM pg_trigger WHERE tgrelid = 'org.properties'::regclass AND NOT tgisinternal AND (tgtype & 2) = 2 AND (tgtype & 1) = 1 ORDER BY tgname`,
    );
    expect(rows[0].tgname).toBe('properties_a_origin_guard');
    expect(rows.map((r) => r.tgname)).toEqual(expect.arrayContaining(['properties_build_guard', 'properties_source_guard']));
  });

  it('乙業者拿屋主的單位 ID 建物件列：被擋，錯誤與單位不存在逐欄相同，而且讀不到錨點', async () => {
    const unit = await establishedUnit();
    const attempt = (id: string) =>
      failure(() => asRival((tx) => tx.query(`INSERT INTO org.properties (id, org_id, rental_unit_id, name, address) VALUES ($1, $2, $3, 'x', 'y')`, [newUlid(), rivalOrg, id])));
    const missing = await attempt(newUlid());
    expect(missing?.code).toBe('23503');
    const real = await attempt(unit.unitId);
    expect({ ...real, detail: undefined }).toEqual({ ...missing, detail: undefined });
    expect(real?.detail).toContain(unit.unitId);
    expect((await readAll(asRival, unit.unitId)).anchors).toEqual([]);
    // 帶設備的寫入也先得到同一個錯誤（觸發器的順序），不會先得到 PE001
    const withEquipment = await failure(() =>
      asRival((tx) => tx.query(`INSERT INTO org.properties (id, org_id, rental_unit_id, name, address, equipment) VALUES ($1, $2, $3, 'x', 'y', '[{"name":"冷氣","quantity":1}]'::jsonb)`, [newUlid(), rivalOrg, unit.unitId])),
    );
    expect(withEquipment?.code).toBe('23503');
  });

  it('甲業者有有效的申請，仍然不能自己建一列沒有來源的物件列指向屋主的單位', async () => {
    const unit = await establishedUnit();
    const id = await pendingRequest([unit.unitId]);
    expect((await accept(id)).rows[0].outcome).toBe('accepted');
    const attempt = await failure(() => asPractice((tx) => tx.query(`INSERT INTO org.properties (id, org_id, rental_unit_id, name, address) VALUES ($1, $2, $3, 'x', 'y')`, [newUlid(), practiceOrg, unit.unitId])));
    expect(attempt?.code).toBe('23503');
  });

  it('業者建分租單位：列的來源由資料庫帶入，申請結束後列與錨點都讀不到，與單位不存在逐位元相同，屋主不受影響', async () => {
    const unit = await establishedUnit();
    const id = await pendingRequest([unit.unitId]);
    await accept(id);
    const sublet = await addSublet(unit.unitId);
    const seen = await readAll(asPractice, sublet.unitId);
    expect(seen.props).toEqual([{ id: sublet.propertyId, source_request_id: id }]);
    expect(seen.anchors).toHaveLength(1);
    expect(seen.grants).toEqual([{ request_id: id, kind: 'management' }]);
    const ownerBefore = JSON.stringify(await readAll(asOwner, unit.unitId));
    expect((await readAll(asOwner, sublet.unitId)).details as unknown[]).toHaveLength(0);

    expect((await endByOwner(id)).rows[0].outcome).toBe('ended');
    const missing = JSON.stringify(await readAll(asPractice, newUlid()));
    expect(JSON.stringify(await readAll(asPractice, sublet.unitId))).toBe(missing);
    expect(JSON.stringify(await readAll(asRival, sublet.unitId))).toBe(missing);
    expect(JSON.stringify(await readAll(asPractice, unit.unitId))).toBe(missing);
    // 屋主的讀取回應不因為業者做了什麼而改變
    expect(JSON.stringify(await readAll(asOwner, unit.unitId))).toBe(ownerBefore);
    // 申請結束之後不能再建
    expect((await failure(() => addSublet(unit.unitId, '302')))?.code).toBe('P0002');
  });

  it('app_rw 不能指定來源，也不能改、刪來源列，也不能把別的列改指向因為申請建的分租單位', async () => {
    const unit = await establishedUnit();
    const id = await pendingRequest([unit.unitId]);
    await accept(id);
    const sublet = await addSublet(unit.unitId);
    const own = await asPractice<{ unitId: string; propertyId: string }>(async (tx) => {
      const unitId = newUlid();
      const propertyId = newUlid();
      await tx.query('SELECT * FROM registry.create_pending_anchor($1, $2, $3)', [newUlid(), unitId, '業者自己的物件']);
      await tx.query(`INSERT INTO org.properties (id, org_id, rental_unit_id, name, address) VALUES ($1, $2, $3, 'n', 'a')`, [propertyId, practiceOrg, unitId]);
      return { unitId, propertyId };
    });
    const code = (fn: () => Promise<unknown>) => failure(fn).then((f) => f?.code);
    expect(await code(() => asPractice((tx) => tx.query(`INSERT INTO org.properties (id, org_id, rental_unit_id, name, address, source_request_id) VALUES ($1, $2, $3, 'n', 'a', $4)`, [newUlid(), practiceOrg, own.unitId, id])))).toBe('42501');
    expect(await code(() => asPractice((tx) => tx.query(`UPDATE org.properties SET name = 'x' WHERE id = $1`, [sublet.propertyId])))).toBe('42501');
    expect(await code(() => asPractice((tx) => tx.query('UPDATE org.properties SET source_request_id = NULL WHERE id = $1', [sublet.propertyId])))).toBe('42501');
    expect(['42501', '55000']).toContain(await code(() => asPractice((tx) => tx.query('DELETE FROM org.properties WHERE id = $1', [sublet.propertyId]))));
    expect(await code(() => asPractice((tx) => tx.query('UPDATE org.properties SET rental_unit_id = $2 WHERE id = $1', [own.propertyId, sublet.unitId])))).toBe('42501');
  });

  it('practice_co_owner_consent_met：申請有效回 true（沒有所有權部的舊物件），結束與失效之後回 false', async () => {
    const unit = await establishedUnit();
    const id = await pendingRequest([unit.unitId]);
    await accept(id);
    const met = (requestId: string, unitId: string, fn: typeof asPractice = asPractice) =>
      fn<{ rows: Array<{ ok: boolean }> }>((tx) => tx.query('SELECT registry.practice_co_owner_consent_met($1, $2) AS ok', [requestId, unitId])).then((r) => r.rows[0].ok);
    expect(await met(id, unit.unitId)).toBe(true);
    expect(await met(id, unit.unitId, asRival)).toBe(false);
    const stale = await establishedUnit();
    const staleRequest = await pendingRequest([stale.unitId]);
    await accept(staleRequest);
    await dbh.owner.query(`UPDATE registry.mandate_requests SET accepted_at = accepted_at - interval '31 days' WHERE id = $1`, [staleRequest]);
    expect(await met(staleRequest, stale.unitId)).toBe(false);
    await endByOwner(id);
    expect(await met(id, unit.unitId)).toBe(false);
  });
});
