import type { PGliteInterface } from '@electric-sql/pglite';
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { establishDirect } from './established-test-kit';
import { pgliteDriver } from './drivers';
import { asRole, createTestDb, type TestDb } from './test-harness';
import { newUlid } from './ulid';
import { createWithTx, type OrgTx, type WithTx } from './with-tx';

// MIL-210 後半資料段二：業者的閘與權源接點（migration 0030_properties）。
// 1. 閘：registry.org_established_on 與 submittable_unit_ids 只認自己的節點，新增分租單位與設備的閘是 registry.org_may_build_on。
// 2. 守門觸發器補洞：app_rw 新增或改指向的物件列，單位必須是自己建的（properties_a_origin_guard）。
// 3. 業者建的分租單位跟著申請失效：列記來源申請，申請無效時業者讀不到列，也讀不到它的錨點。
// 4. practice_co_owner_consent_met 改用 request_valid_for_unit。
// 路由層的完整測試在 src/app/api/mandate-requests/practice-gate.route.test.ts。

let testDb: TestDb;
let db: PGliteInterface;
let withTx: WithTx;
const owner = <T>(fn: () => Promise<T>) => asRole(db, 'app_owner', fn);

const ownerOrg = newUlid();
const practiceOrg = newUlid();
const rivalOrg = newUlid();
const ownerParty = newUlid();
const practiceParty = newUlid();
const entityId = newUlid();
const hash = (n: string) => createHash('sha256').update(n).digest('hex');
const HOUR = 3_600_000;

const asOwnerOrg = <T>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: ownerOrg, partyId: ownerParty }, fn);
const asPractice = <T>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: practiceOrg, partyId: practiceParty }, fn);
const asRival = <T>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: rivalOrg }, fn);

beforeAll(async () => {
  testDb = await createTestDb();
});
afterAll(() => testDb.close());

beforeEach(async () => {
  db = await testDb.fresh();
  withTx = createWithTx(pgliteDriver(db));
  await owner(async () => {
    await db.query(
      `INSERT INTO control.orgs (id, name, kind) VALUES ($1, '王先生', 'owner'), ($2, '甲業者', 'practice'), ($3, '乙業者', 'practice')`,
      [ownerOrg, practiceOrg, rivalOrg],
    );
    for (const [partyId, label] of [[ownerParty, 'owner'], [practiceParty, 'practice']] as const) {
      await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, $3)`, [partyId, `${label}-gate@example.com`, label]);
    }
    await db.query(`INSERT INTO registry.practice_entities (id, tax_id, name, entity_type, org_id) VALUES ($1, '12345678', '甲業者有限公司', 'company', $2)`, [entityId, practiceOrg]);
  });
});

let managerSeq = 0;
async function seedManager(): Promise<string> {
  managerSeq += 1;
  const party = newUlid();
  const practitioner = newUlid();
  const employment = newUlid();
  const serial = String(500000 + managerSeq);
  const key = `rental_housing_manager:112:內授營:${serial}`;
  await owner(async () => {
    await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, $3)`, [party, `gate-mgr-${managerSeq}@example.com`, `管理人員${managerSeq}`]);
    await db.query(
      `INSERT INTO registry.practitioners (id, party_id, certificate_kind, cert_year, cert_word, cert_serial, certificate_key, issued_on, valid_until, state)
       VALUES ($1, $2, 'rental_housing_manager', '112', '內授營', $3, $4, '2024-03-01', '2036-03-01', 'verified')`,
      [practitioner, party, serial, key],
    );
    await db.query(
      `INSERT INTO registry.practitioner_employments (id, practitioner_id, certificate_key, certificate_kind, entity_id, state, started_on)
       VALUES ($1, $2, $3, 'rental_housing_manager', $4, 'verified', '2026-01-01')`,
      [employment, practitioner, key, entityId],
    );
  });
  return employment;
}

let buildingSeq = 0;
/** 屋主登錄一個已成立的租賃單位，屋主的節點是活的。 */
async function seedUnit(): Promise<{ unitId: string; propertyId: string; anchorId: string }> {
  const anchorId = newUlid();
  const unitId = newUlid();
  const propertyId = newUlid();
  await asOwnerOrg(async (tx) => {
    await tx.query('SELECT * FROM registry.create_pending_anchor($1, $2, $3)', [anchorId, unitId, '台北市大安區某路 1 號']);
    await tx.query(`INSERT INTO org.properties (id, org_id, rental_unit_id, name, address, note) VALUES ($1, $2, $3, '屋主的自訂名稱', '台北市大安區某路 1 號', '屋主的備註')`, [propertyId, ownerOrg, unitId]);
    buildingSeq += 1;
    await tx.query('SELECT * FROM registry.assign_anchor_key($1, $2, $3, $4, $5, NULL, $6)', [anchorId, 'A', '02', '0021', String(30000 + buildingSeq), newUlid()]);
  });
  await establishDirect(db, ownerOrg, anchorId);
  await owner(async () => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [ownerOrg]);
    try {
      const { rows } = await db.query<{ id: string }>(`SELECT id FROM org.ownership_nodes WHERE anchor_id = $1 AND status = 'verified'`, [anchorId]);
      await db.query(
        `INSERT INTO registry.verified_ownership_keys (node_id, org_id, anchor_id, city_code, town_code, section_code, building_no, sub_no)
         VALUES ($1, $2, $3, 'A', '02', '0021', $4, '')`,
        [rows[0].id, ownerOrg, anchorId, String(30000 + buildingSeq)],
      );
    } finally {
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    }
  });
  return { unitId, propertyId, anchorId };
}

/** 接受過的申請（甲業者），含指定的單位，並在甲業者的組織建來源列（正式流程在 accept_mandate_request 裡建）。 */
async function acceptedRequest(unitIds: readonly string[], options: { kind?: 'management' | 'master_lease' } = {}): Promise<{ id: string; sourceRows: string[] }> {
  const id = newUlid();
  const manager = await seedManager();
  const now = Date.now();
  const created = new Date(now - 3000 * HOUR);
  const sourceRows: string[] = [];
  await owner(async () => {
    await db.query(
      `INSERT INTO registry.mandate_requests
         (id, kind, practice_org_id, entity_id, created_by_party_id, code_hash, status, created_at, link_expires_at,
          owner_org_id, claimed_at, submitted_at, accepted_at, manager_employment_id)
       VALUES ($1, $2, $3, $4, $5, $6, 'accepted', $7, $8, $9, $10, $11, $12, $13)`,
      [id, options.kind ?? 'management', practiceOrg, entityId, practiceParty, hash(id), created, new Date(created.getTime() + 168 * HOUR), ownerOrg, created, new Date(now - 1000 * HOUR), new Date(now - HOUR), manager],
    );
    for (const u of unitIds) await db.query('INSERT INTO registry.mandate_request_units (request_id, rental_unit_id) VALUES ($1, $2)', [id, u]);
    // 來源列：以管理者身分直接寫（正式流程只在 accept_mandate_request 裡建立）
    await db.exec('RESET ROLE');
    try {
      for (const u of unitIds) {
        const rowId = newUlid();
        await db.query(`INSERT INTO org.properties (id, org_id, rental_unit_id, name, address, source_request_id) VALUES ($1, $2, $3, '地址', '地址', $4)`, [rowId, practiceOrg, u, id]);
        sourceRows.push(rowId);
      }
    } finally {
      await db.exec('SET ROLE app_owner');
    }
  });
  return { id, sourceRows };
}

const endRequest = (id: string) =>
  owner(() => db.query(`UPDATE registry.mandate_requests SET status = 'ended', closed_at = now(), closed_by = 'owner' WHERE id = $1`, [id]));

const failure = async (fn: () => Promise<unknown>) => {
  try {
    await fn();
  } catch (error) {
    const e = error as { code?: string; message?: string; detail?: string; constraint?: string; table?: string; schema?: string };
    return { code: e.code, message: e.message, detail: e.detail, constraint: e.constraint, table: e.table, schema: e.schema };
  }
  return null;
};

/** 以管理者身分進入組織脈絡執行內部函式。 */
const inContext = <T>(orgId: string, sql: string, params: unknown[]): Promise<T> =>
  owner(async () => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [orgId]);
    try {
      return (await db.query<{ v: T }>(sql, params)).rows[0].v;
    } finally {
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    }
  });

const mayBuild = (orgId: string, anchorId: string) => inContext<boolean>(orgId, 'SELECT registry.org_may_build_on($1, $2) AS v', [orgId, anchorId]);
const established = (orgId: string, anchorId: string) => inContext<boolean>(orgId, 'SELECT registry.org_established_on($1, $2) AS v', [orgId, anchorId]);

/** 業者在 sourceUnit 的錨點下新增分租單位，並建自己的物件列（與 createSubletUnit 同樣的兩步）。 */
const practiceAddsSublet = (sourceUnitId: string, label = '301') =>
  asPractice(async (tx) => {
    const unitId = newUlid();
    await tx.query('SELECT * FROM registry.create_sublet_unit($1, $2, $3, NULL)', [sourceUnitId, unitId, label]);
    const propertyId = newUlid();
    await tx.query(`INSERT INTO org.properties (id, org_id, rental_unit_id, name, address) VALUES ($1, $2, $3, '業者的分租單位', '某地址')`, [propertyId, practiceOrg, unitId]);
    return { unitId, propertyId };
  });

describe('閘：自己的節點與申請分開判定', () => {
  it('org_may_build_on 與 org_established_on 都是內部函式：app_rw 不能直接呼叫', async () => {
    const unit = await seedUnit();
    await expect(asOwnerOrg((tx) => tx.query('SELECT registry.org_may_build_on($1, $2)', [ownerOrg, unit.anchorId]))).rejects.toThrow(/permission denied/);
    await expect(asOwnerOrg((tx) => tx.query('SELECT registry.org_established_on($1, $2)', [ownerOrg, unit.anchorId]))).rejects.toThrow(/permission denied/);
  });

  it('org_established_on 只認自己的已核對節點，申請不算；org_may_build_on 多認有效的申請', async () => {
    const unit = await seedUnit();
    const request = await acceptedRequest([unit.unitId]);
    expect(await established(ownerOrg, unit.anchorId)).toBe(true);
    expect(await mayBuild(ownerOrg, unit.anchorId)).toBe(true);
    expect(await established(practiceOrg, unit.anchorId)).toBe(false);
    expect(await mayBuild(practiceOrg, unit.anchorId)).toBe(true);
    // 別的業者沒有申請：兩個都是 false
    expect(await established(rivalOrg, unit.anchorId)).toBe(false);
    expect(await mayBuild(rivalOrg, unit.anchorId)).toBe(false);
    await endRequest(request.id);
    expect(await mayBuild(practiceOrg, unit.anchorId)).toBe(false);
    expect(await mayBuild(ownerOrg, unit.anchorId)).toBe(true);
  });

  it('申請含的單位在別的錨點時，這個錨點的閘仍然關著', async () => {
    const unit = await seedUnit();
    const other = await seedUnit();
    await acceptedRequest([other.unitId]);
    expect(await mayBuild(practiceOrg, other.anchorId)).toBe(true);
    expect(await mayBuild(practiceOrg, unit.anchorId)).toBe(false);
  });

  it('submittable_unit_ids 只列自己的節點已核對的單位，業者因為申請持有的單位不列', async () => {
    const unit = await seedUnit();
    await acceptedRequest([unit.unitId]);
    const ids = (org: <T>(fn: (tx: OrgTx) => Promise<T>) => Promise<T>) =>
      org(async (tx) => (await tx.query<{ submittable_unit_ids: string }>('SELECT * FROM registry.submittable_unit_ids($1::text[])', [[unit.unitId]])).rows.map((r) => r.submittable_unit_ids));
    expect(await ids(asOwnerOrg)).toEqual([unit.unitId]);
    expect(await ids(asPractice)).toEqual([]);
  });
});

describe('create_sublet_unit：業者靠申請建分租單位', () => {
  it('申請有效：成功，單位記建立者與來源申請', async () => {
    const unit = await seedUnit();
    const request = await acceptedRequest([unit.unitId]);
    const sublet = await practiceAddsSublet(unit.unitId);
    const rows = await owner(async () => (await db.query<{ created_by_org: string; created_via_request_id: string; suffix: string }>(
      'SELECT created_by_org, created_via_request_id, suffix FROM registry.rental_units WHERE id = $1', [sublet.unitId])).rows);
    expect(rows).toEqual([{ created_by_org: practiceOrg, created_via_request_id: request.id, suffix: '0001' }]);
  });

  it('屋主自己建的分租單位：記建立者，不記來源申請', async () => {
    const unit = await seedUnit();
    const created = await asOwnerOrg(async (tx) => {
      const unitId = newUlid();
      await tx.query('SELECT * FROM registry.create_sublet_unit($1, $2, $3, NULL)', [unit.unitId, unitId, '301']);
      await tx.query(`INSERT INTO org.properties (id, org_id, rental_unit_id, name, address) VALUES ($1, $2, $3, '屋主的分租單位', '某地址')`, [newUlid(), ownerOrg, unitId]);
      return unitId;
    });
    const rows = await owner(async () => (await db.query('SELECT created_by_org, created_via_request_id FROM registry.rental_units WHERE id = $1', [created])).rows);
    expect(rows).toEqual([{ created_by_org: ownerOrg, created_via_request_id: null }]);
    // 屋主的列沒有來源
    const props = await asOwnerOrg(async (tx) => (await tx.query('SELECT source_request_id FROM org.properties WHERE rental_unit_id = $1', [created])).rows);
    expect(props).toEqual([{ source_request_id: null }]);
  });

  it('申請結束：來源單位對業者不可見，得到 P0002，與別人的單位和不存在的單位相同，什麼都沒建', async () => {
    const unit = await seedUnit();
    const request = await acceptedRequest([unit.unitId]);
    await endRequest(request.id);
    const probe = (org: <T>(fn: (tx: OrgTx) => Promise<T>) => Promise<T>, id: string) =>
      failure(() => org((tx) => tx.query('SELECT * FROM registry.create_sublet_unit($1, $2, $3, NULL)', [id, newUlid(), '301'])));
    const missing = await probe(asPractice, newUlid());
    expect(missing?.code).toBe('P0002');
    expect(await probe(asPractice, unit.unitId)).toEqual(missing);
    expect(await probe(asRival, unit.unitId)).toEqual(missing);
    const count = await owner(async () => (await db.query<{ n: number }>('SELECT count(*)::int AS n FROM registry.rental_units')).rows[0].n);
    expect(count).toBe(1);
  });
});

describe('守門觸發器補洞：沒有來源的物件列只能指向自己建的單位', () => {
  const insertRow = (tx: OrgTx, orgId: string, unitId: string) =>
    tx.query(`INSERT INTO org.properties (id, org_id, rental_unit_id, name, address) VALUES ($1, $2, $3, 'n', 'a')`, [newUlid(), orgId, unitId]);

  it('乙業者拿屋主的單位 ID 建物件列：被擋，回應與單位不存在逐位元相同，而且讀不到錨點', async () => {
    const unit = await seedUnit();
    const attempt = (id: string) => failure(() => asRival((tx) => insertRow(tx, rivalOrg, id)));
    const missing = await attempt(newUlid());
    expect(missing?.code).toBe('23503');
    const real = await attempt(unit.unitId);
    // 細節含呼叫者自己送的 ID，其餘逐位元相同
    expect({ ...real, detail: undefined }).toEqual({ ...missing, detail: undefined });
    expect(real?.detail).toContain(unit.unitId);
    const reads = await asRival(async (tx) => ({
      anchors: (await tx.query('SELECT * FROM registry.get_anchors_for_units($1::text[])', [[unit.unitId]])).rows,
      details: (await tx.query('SELECT * FROM registry.get_unit_details($1::text[])', [[unit.unitId]])).rows,
      props: (await tx.query('SELECT id FROM org.properties')).rows,
    }));
    expect(reads).toEqual({ anchors: [], details: [], props: [] });
  });

  it('甲業者有有效的申請，仍然不能自己建一列沒有來源的物件列指向屋主的單位', async () => {
    const unit = await seedUnit();
    await acceptedRequest([unit.unitId]);
    const attempt = await failure(() => asPractice((tx) => insertRow(tx, practiceOrg, unit.unitId)));
    expect(attempt?.code).toBe('23503');
  });

  it('改指向也一樣：UPDATE rental_unit_id 指向別人的單位被擋，指向自己的單位照常', async () => {
    const unit = await seedUnit();
    const mine = await asRival(async (tx) => {
      const a = newUlid();
      const u = newUlid();
      const p = newUlid();
      await tx.query('SELECT * FROM registry.create_pending_anchor($1, $2, $3)', [a, u, '乙的地址']);
      await tx.query(`INSERT INTO org.properties (id, org_id, rental_unit_id, name, address) VALUES ($1, $2, $3, 'n', 'a')`, [p, rivalOrg, u]);
      const u2 = newUlid();
      await tx.query('SELECT * FROM registry.create_pending_anchor($1, $2, $3)', [newUlid(), u2, '乙的另一個地址']);
      return { p, u, u2 };
    });
    const toOthers = await failure(() => asRival((tx) => tx.query('UPDATE org.properties SET rental_unit_id = $2 WHERE id = $1', [mine.p, unit.unitId])));
    const toMissing = await failure(() => asRival((tx) => tx.query('UPDATE org.properties SET rental_unit_id = $2 WHERE id = $1', [mine.p, newUlid()])));
    expect(toOthers?.code).toBe('23503');
    expect({ ...toOthers, detail: undefined }).toEqual({ ...toMissing, detail: undefined });
    await asRival((tx) => tx.query('UPDATE org.properties SET rental_unit_id = $2 WHERE id = $1', [mine.p, mine.u2]));
  });

  it('正常的登錄與新增分租單位不被擋：自己建的單位，物件列照常建立，來源是空值', async () => {
    const unit = await seedUnit();
    const sublet = await asOwnerOrg(async (tx) => {
      const unitId = newUlid();
      await tx.query('SELECT * FROM registry.create_sublet_unit($1, $2, $3, NULL)', [unit.unitId, unitId, '201']);
      const id = newUlid();
      await tx.query(`INSERT INTO org.properties (id, org_id, rental_unit_id, name, address) VALUES ($1, $2, $3, 'n', 'a')`, [id, ownerOrg, unitId]);
      return id;
    });
    const rows = await asOwnerOrg(async (tx) => (await tx.query<{ id: string; source_request_id: string | null }>('SELECT id, source_request_id FROM org.properties ORDER BY id')).rows);
    expect(rows.map((r) => r.source_request_id)).toEqual([null, null]);
    expect(rows.map((r) => r.id)).toContain(sublet);
  });

  it('空值的單位 ID 照舊由 NOT NULL 限制回應', async () => {
    const error = await failure(() => asRival((tx) => tx.query(`INSERT INTO org.properties (id, org_id, rental_unit_id, name, address) VALUES ($1, $2, NULL, 'n', 'a')`, [newUlid(), rivalOrg])));
    expect(error?.code).toBe('23502');
  });

  it('舊資料（單位沒有 created_by_org）：自己在那個錨點有已核對節點的組織能建，沒有節點的組織不能，自己新增的待驗證節點不算', async () => {
    const unit = await seedUnit();
    await owner(() => db.query('UPDATE registry.rental_units SET created_by_org = NULL WHERE id = $1', [unit.unitId]));
    // 同一個單位只有一列沒封存的營運資料，先封存原本那一列
    await asOwnerOrg((tx) => tx.query('UPDATE org.properties SET archived_at = now() WHERE rental_unit_id = $1', [unit.unitId]));
    expect(await failure(() => asOwnerOrg((tx) => insertRow(tx, ownerOrg, unit.unitId)))).toBeNull();
    expect((await failure(() => asRival((tx) => insertRow(tx, rivalOrg, unit.unitId))))?.code).toBe('23503');
    // 乙業者知道錨點 ID 也一樣：app_rw 能新增待驗證的節點，但它不算
    await asRival((tx) => tx.query('INSERT INTO org.ownership_nodes (id, org_id, anchor_id) VALUES ($1, $2, $3)', [newUlid(), rivalOrg, unit.anchorId]));
    expect((await failure(() => asRival((tx) => insertRow(tx, rivalOrg, unit.unitId))))?.code).toBe('23503');
  });

  it('管理者與定義者的寫入不受影響（接受申請時由 app_owner 建來源列）', async () => {
    const unit = await seedUnit();
    const request = await acceptedRequest([unit.unitId]);
    expect(request.sourceRows).toHaveLength(1);
    expect(await asPractice(async (tx) => (await tx.query('SELECT id FROM org.properties')).rows)).toEqual([{ id: request.sourceRows[0] }]);
  });
});

describe('業者建的分租單位跟著申請失效', () => {
  const readAll = (unitId: string) =>
    asPractice(async (tx) => ({
      props: (await tx.query('SELECT id, source_request_id FROM org.properties WHERE rental_unit_id = $1', [unitId])).rows,
      anchors: (await tx.query('SELECT * FROM registry.get_anchors_for_units($1::text[])', [[unitId]])).rows,
      details: (await tx.query('SELECT * FROM registry.get_unit_details($1::text[])', [[unitId]])).rows,
      groups: (await tx.query('SELECT * FROM registry.get_unit_groups($1::text[])', [[unitId]])).rows,
      siblings: (await tx.query('SELECT * FROM registry.get_sibling_units($1)', [unitId])).rows,
      verification: (await tx.query('SELECT * FROM registry.accepted_unit_verification($1)', [unitId])).rows,
      grants: (await tx.query('SELECT * FROM registry.caller_unit_grants($1)', [unitId])).rows,
    }));

  it('申請有效：物件列的來源由資料庫帶入，業者讀得到列、錨點、單位與同一產權的單位', async () => {
    const unit = await seedUnit();
    const request = await acceptedRequest([unit.unitId]);
    const sublet = await practiceAddsSublet(unit.unitId);
    const seen = await readAll(sublet.unitId);
    expect(seen.props).toEqual([{ id: sublet.propertyId, source_request_id: request.id }]);
    expect(seen.anchors).toHaveLength(1);
    expect(seen.details).toHaveLength(1);
    expect(seen.groups).toHaveLength(1);
    expect(seen.verification).toEqual([{ established: true, status: 'verified' }]);
    expect(seen.grants).toEqual([{ request_id: request.id, kind: 'management' }]);
    // 同一產權的單位：業者看得到自己持有的整戶與分租單位，property_id 由呼叫端補
    expect(seen.siblings.map((r: Record<string, unknown>) => r.suffix)).toEqual(['0000', '0001']);
    expect(seen.siblings.map((r: Record<string, unknown>) => r.property_id)).toEqual([null, null]);
  });

  it('屋主的讀取不因為業者建了分租單位而改變', async () => {
    const unit = await seedUnit();
    await acceptedRequest([unit.unitId]);
    const readOwner = () =>
      asOwnerOrg(async (tx) => ({
        props: (await tx.query('SELECT id FROM org.properties ORDER BY id')).rows,
        siblings: (await tx.query('SELECT * FROM registry.get_sibling_units($1)', [unit.unitId])).rows,
        details: (await tx.query('SELECT * FROM registry.get_unit_details($1::text[])', [[unit.unitId]])).rows,
      }));
    const before = JSON.stringify(await readOwner());
    const sublet = await practiceAddsSublet(unit.unitId);
    expect(JSON.stringify(await readOwner())).toBe(before);
    // 屋主讀不到業者的分租單位
    expect(await asOwnerOrg(async (tx) => (await tx.query('SELECT * FROM registry.get_unit_details($1::text[])', [[sublet.unitId]])).rows)).toEqual([]);
  });

  it.each(['結束', '失效', '屋主賣掉房子'] as const)('申請%s：分租單位列、錨點、同一產權的單位與其他讀取都讀不到，與單位不存在逐位元相同', async (how) => {
    const unit = await seedUnit();
    const request = await acceptedRequest([unit.unitId]);
    const sublet = await practiceAddsSublet(unit.unitId);
    if (how === '結束') await endRequest(request.id);
    if (how === '失效') await owner(() => db.query(`UPDATE registry.mandate_requests SET accepted_at = accepted_at - interval '31 days' WHERE id = $1`, [request.id]));
    if (how === '屋主賣掉房子') {
      await owner(async () => {
        await db.query(`SELECT set_config('app.org_id', $1, false)`, [ownerOrg]);
        try {
          const { rows } = await db.query<{ id: string }>(`SELECT id FROM org.ownership_nodes WHERE status = 'verified'`);
          for (const row of rows) await db.query('SELECT registry.lapse_ownership_node($1)', [row.id]);
        } finally {
          await db.query(`SELECT set_config('app.org_id', '', false)`);
        }
      });
    }
    const gone = JSON.stringify(await readAll(sublet.unitId));
    expect(gone).toBe(JSON.stringify(await readAll(newUlid())));
    expect(JSON.parse(gone).props).toEqual([]);
    // 整戶的來源列也讀不到
    expect(JSON.stringify(await readAll(unit.unitId))).toBe(JSON.stringify(await readAll(newUlid())));
    // 資料還在，只是讀不到
    const raw = await owner(async () => {
      await db.exec('RESET ROLE');
      try {
        return (await db.query<{ n: number }>('SELECT count(*)::int AS n FROM org.properties WHERE org_id = $1', [practiceOrg])).rows[0].n;
      } finally {
        await db.exec('SET ROLE app_owner');
      }
    });
    expect(raw).toBe(2);
  });

  it('app_rw 不能自己指定來源，也不能改、刪來源列，也不能把別的列改指向因為申請建的分租單位', async () => {
    const unit = await seedUnit();
    const request = await acceptedRequest([unit.unitId]);
    const sublet = await practiceAddsSublet(unit.unitId);
    const own = await asPractice(async (tx) => {
      const unitId = newUlid();
      const propertyId = newUlid();
      await tx.query('SELECT * FROM registry.create_pending_anchor($1, $2, $3)', [newUlid(), unitId, '業者自己的物件']);
      await tx.query(`INSERT INTO org.properties (id, org_id, rental_unit_id, name, address) VALUES ($1, $2, $3, 'n', 'a')`, [propertyId, practiceOrg, unitId]);
      return { unitId, propertyId };
    });
    // 指定來源
    expect(
      (await failure(() => asPractice((tx) =>
        tx.query(`INSERT INTO org.properties (id, org_id, rental_unit_id, name, address, source_request_id) VALUES ($1, $2, $3, 'n', 'a', $4)`, [newUlid(), practiceOrg, own.unitId, request.id]))))?.code,
    ).toBe('42501');
    // 改、刪來源列。因為申請建的分租單位列的內容欄位，業者能改（MIL-212 資料段二）；來源欄位不能
    expect(await failure(() => asPractice((tx) => tx.query(`UPDATE org.properties SET name = 'x' WHERE id = $1`, [sublet.propertyId])))).toBeNull();
    expect((await failure(() => asPractice((tx) => tx.query(`UPDATE org.properties SET source_request_id = NULL WHERE id = $1`, [sublet.propertyId]))))?.code).toBe('42501');
    // 已成立的物件不得刪除（觸發器先擋，55000）。來源列的刪除另有 42501
    expect(['42501', '55000']).toContain((await failure(() => asPractice((tx) => tx.query('DELETE FROM org.properties WHERE id = $1', [sublet.propertyId]))))?.code);
    // 把自己的列改指向因為申請建的分租單位：沒有來源的列會在申請無效後仍然讀得到
    expect(
      (await failure(() => asPractice((tx) => tx.query('UPDATE org.properties SET rental_unit_id = $2 WHERE id = $1', [own.propertyId, sublet.unitId]))))?.code,
    ).toBe('42501');
  });

  it('同一份申請對同一個分租單位最多一列：業者再建一列指向它，被唯一索引擋下', async () => {
    const unit = await seedUnit();
    await acceptedRequest([unit.unitId]);
    const sublet = await practiceAddsSublet(unit.unitId);
    const again = await failure(() =>
      asPractice((tx) => tx.query(`INSERT INTO org.properties (id, org_id, rental_unit_id, name, address) VALUES ($1, $2, $3, 'n2', 'a')`, [newUlid(), practiceOrg, sublet.unitId])),
    );
    expect(again?.code).toBe('23505');
  });

  it('別的業者拿同一個分租單位 ID 建物件列：被擋，與單位不存在相同', async () => {
    const unit = await seedUnit();
    await acceptedRequest([unit.unitId]);
    const sublet = await practiceAddsSublet(unit.unitId);
    const attempt = (id: string) => failure(() => asRival((tx) => tx.query(`INSERT INTO org.properties (id, org_id, rental_unit_id, name, address) VALUES ($1, $2, $3, 'n', 'a')`, [newUlid(), rivalOrg, id])));
    const missing = await attempt(newUlid());
    expect({ ...(await attempt(sublet.unitId)), detail: undefined }).toEqual({ ...missing, detail: undefined });
  });
});

describe('practice_co_owner_consent_met 用 request_valid_for_unit', () => {
  const met = (requestId: string, unitId: string) =>
    asPractice(async (tx) => (await tx.query<{ ok: boolean }>('SELECT registry.practice_co_owner_consent_met($1, $2) AS ok', [requestId, unitId])).rows[0].ok);

  it('申請有效：沒有所有權部的舊物件算達標', async () => {
    const unit = await seedUnit();
    const request = await acceptedRequest([unit.unitId]);
    expect(await met(request.id, unit.unitId)).toBe(true);
  });

  it('申請結束、接受後 31 天失效、屋主賣掉房子：回 false', async () => {
    const unit = await seedUnit();
    const ended = await acceptedRequest([unit.unitId]);
    await endRequest(ended.id);
    expect(await met(ended.id, unit.unitId)).toBe(false);

    const second = await seedUnit();
    const stale = await acceptedRequest([second.unitId]);
    await owner(() => db.query(`UPDATE registry.mandate_requests SET accepted_at = accepted_at - interval '31 days' WHERE id = $1`, [stale.id]));
    expect(await met(stale.id, second.unitId)).toBe(false);
  });

  it('不在申請裡的單位、別人的申請、不存在的申請都是 false', async () => {
    const unit = await seedUnit();
    const other = await seedUnit();
    const request = await acceptedRequest([unit.unitId]);
    expect(await met(request.id, other.unitId)).toBe(false);
    expect(await met(newUlid(), unit.unitId)).toBe(false);
    expect(await asRival(async (tx) => (await tx.query<{ ok: boolean }>('SELECT registry.practice_co_owner_consent_met($1, $2) AS ok', [request.id, unit.unitId])).rows[0].ok)).toBe(false);
  });

  it('業者因為申請建的分租單位：同一個錨點的所有權部，算出的結果相同', async () => {
    const unit = await seedUnit();
    const request = await acceptedRequest([unit.unitId]);
    const sublet = await practiceAddsSublet(unit.unitId);
    expect(await met(request.id, sublet.unitId)).toBe(true);
    await endRequest(request.id);
    expect(await met(request.id, sublet.unitId)).toBe(false);
  });
});

describe('caller_unit_grants 與 request_kinds_of', () => {
  it('回業者因為哪幾份有效的申請持有單位，最早接受的在前；別人與無效的申請零列', async () => {
    const unit = await seedUnit();
    const first = await acceptedRequest([unit.unitId], { kind: 'master_lease' });
    const grants = (org: <T>(fn: (tx: OrgTx) => Promise<T>) => Promise<T>, unitId: string) =>
      org(async (tx) => (await tx.query('SELECT * FROM registry.caller_unit_grants($1)', [unitId])).rows);
    expect(await grants(asPractice, unit.unitId)).toEqual([{ request_id: first.id, kind: 'master_lease' }]);
    expect(await grants(asRival, unit.unitId)).toEqual([]);
    expect(await grants(asOwnerOrg, unit.unitId)).toEqual([]);
    expect(await grants(asPractice, newUlid())).toEqual([]);
    await endRequest(first.id);
    expect(await grants(asPractice, unit.unitId)).toEqual([]);
  });

  it('request_kinds_of 只回呼叫者自己的申請', async () => {
    const unit = await seedUnit();
    const request = await acceptedRequest([unit.unitId], { kind: 'master_lease' });
    const kinds = (org: <T>(fn: (tx: OrgTx) => Promise<T>) => Promise<T>) =>
      org(async (tx) => (await tx.query('SELECT * FROM registry.request_kinds_of($1::text[])', [[request.id, newUlid()]])).rows);
    expect(await kinds(asPractice)).toEqual([{ request_id: request.id, kind: 'master_lease' }]);
    expect(await kinds(asRival)).toEqual([]);
    expect(await kinds(asOwnerOrg)).toEqual([]);
  });
});
