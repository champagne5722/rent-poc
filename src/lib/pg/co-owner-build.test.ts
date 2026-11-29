import type { PGliteInterface } from '@electric-sql/pglite';
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { establishDirect } from './established-test-kit';
import { pgliteDriver } from './drivers';
import { asRole, createTestDb, type TestDb } from './test-harness';
import { newUlid } from './ulid';
import { createWithTx, type OrgTx, type WithTx } from './with-tx';

// MIL-225 資料段四：加入的共有人在自己的物件上新增分租單位與修正建號（migration 0108）。
// 加入的共有人（弟弟）的錨點已併入存續的錨點（王先生），租賃單位維持 active，節點是 verified。
// 這裡直接測兩個資料庫函式：create_sublet_unit 與 assign_anchor_key。路由層的完整測試在
// src/app/api/desk/ownership-join-writes.route.test.ts 與 ownership-join-build.route.test.ts。

let testDb: TestDb;
let db: PGliteInterface;
let withTx: WithTx;
const owner = <T>(fn: () => Promise<T>) => asRole(db, 'app_owner', fn);

const wangOrg = newUlid();
const brotherOrg = newUlid();
const practiceOrg = newUlid();
const rivalOrg = newUlid();
const wangParty = newUlid();
const brotherParty = newUlid();
const practiceParty = newUlid();
const entityId = newUlid();
const hash = (n: string) => createHash('sha256').update(n).digest('hex');
const HOUR = 3_600_000;

type AsOrg = <T>(fn: (tx: OrgTx) => Promise<T>) => Promise<T>;
const asWang: AsOrg = (fn) => withTx({ kind: 'org', orgId: wangOrg, partyId: wangParty }, fn);
const asBrother: AsOrg = (fn) => withTx({ kind: 'org', orgId: brotherOrg, partyId: brotherParty }, fn);
const asPractice: AsOrg = (fn) => withTx({ kind: 'org', orgId: practiceOrg, partyId: practiceParty }, fn);
const asRival: AsOrg = (fn) => withTx({ kind: 'org', orgId: rivalOrg }, fn);

beforeAll(async () => {
  testDb = await createTestDb();
});
afterAll(() => testDb.close());

beforeEach(async () => {
  db = await testDb.fresh();
  withTx = createWithTx(pgliteDriver(db));
  await owner(async () => {
    await db.query(
      `INSERT INTO control.orgs (id, name, kind) VALUES ($1, '王先生', 'owner'), ($2, '弟弟', 'owner'), ($3, '甲業者', 'practice'), ($4, '乙業者', 'practice')`,
      [wangOrg, brotherOrg, practiceOrg, rivalOrg],
    );
    for (const [partyId, label] of [[wangParty, 'wang'], [brotherParty, 'brother'], [practiceParty, 'practice']] as const) {
      await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, $3)`, [partyId, `${label}-d4@example.com`, label]);
    }
    await db.query(`INSERT INTO registry.practice_entities (id, tax_id, name, entity_type, org_id) VALUES ($1, '12345678', '甲業者有限公司', 'company', $2)`, [entityId, practiceOrg]);
  });
});

let seq = 0;
const failure = async (fn: () => Promise<unknown>) => {
  try {
    await fn();
  } catch (error) {
    const e = error as { code?: string; message?: string };
    return { code: e.code, message: e.message };
  }
  return null;
};

/** 以管理者身分進入組織脈絡執行。 */
const inContext = <T>(orgId: string, fn: () => Promise<T>): Promise<T> =>
  owner(async () => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [orgId]);
    try {
      return await fn();
    } finally {
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    }
  });

interface Unit {
  unitId: string;
  propertyId: string;
  anchorId: string;
  nodeId: string;
}

/** 王先生登錄一個已成立的租賃單位，節點已核對，已驗證的鍵有一列。 */
async function wangEstablished(): Promise<Unit> {
  seq += 1;
  const anchorId = newUlid();
  const unitId = newUlid();
  const propertyId = newUlid();
  const building = String(30000 + seq);
  await asWang(async (tx) => {
    await tx.query('SELECT * FROM registry.create_pending_anchor($1, $2, $3)', [anchorId, unitId, '台北市大安區某路 1 號']);
    await tx.query(`INSERT INTO org.properties (id, org_id, rental_unit_id, name, address) VALUES ($1, $2, $3, '王先生的物件', '台北市大安區某路 1 號')`, [propertyId, wangOrg, unitId]);
    await tx.query('SELECT * FROM registry.assign_anchor_key($1, $2, $3, $4, $5, NULL, $6)', [anchorId, 'A', '02', '0021', building, newUlid()]);
  });
  await establishDirect(db, wangOrg, anchorId);
  const nodeId = await inContext(wangOrg, async () => {
    const { rows } = await db.query<{ id: string }>(`SELECT id FROM org.ownership_nodes WHERE anchor_id = $1 AND status = 'verified'`, [anchorId]);
    await db.query(
      `INSERT INTO registry.verified_ownership_keys (node_id, org_id, anchor_id, city_code, town_code, section_code, building_no, sub_no)
       VALUES ($1, $2, $3, 'A', '02', '0021', $4, '000')`,
      [rows[0].id, wangOrg, anchorId, building],
    );
    return rows[0].id;
  });
  return { unitId, propertyId, anchorId, nodeId };
}

/**
 * 弟弟加入：自己登錄一個物件，節點核對通過之後，他的錨點併入王先生的錨點。租賃單位不動（0095）。
 * 弟弟的已驗證的鍵用另一個建號：這裡只需要「節點已核對、錨點已併入」，不需要共用所有權部。
 */
async function brotherJoined(survivor: Unit): Promise<Unit> {
  seq += 1;
  const anchorId = newUlid();
  const unitId = newUlid();
  const propertyId = newUlid();
  const building = String(40000 + seq);
  await asBrother(async (tx) => {
    await tx.query('SELECT * FROM registry.create_pending_anchor($1, $2, $3)', [anchorId, unitId, '台北市大安區某路 1 號']);
    await tx.query(`INSERT INTO org.properties (id, org_id, rental_unit_id, name, address) VALUES ($1, $2, $3, '弟弟的物件', '台北市大安區某路 1 號')`, [propertyId, brotherOrg, unitId]);
    await tx.query('SELECT * FROM registry.assign_anchor_key($1, $2, $3, $4, $5, NULL, $6)', [anchorId, 'A', '02', '0021', building, newUlid()]);
  });
  const nodeId = newUlid();
  await inContext(brotherOrg, async () => {
    await db.query('INSERT INTO org.ownership_nodes (id, org_id, anchor_id) VALUES ($1, $2, $3)', [nodeId, brotherOrg, anchorId]);
    await db.query(
      `UPDATE org.ownership_nodes SET status = 'verified', key_match = true, holder_match = true, holder_masked = '王○明', checked_at = now(), status_changed_at = now() WHERE id = $1`,
      [nodeId],
    );
    await db.query(
      `INSERT INTO registry.verified_ownership_keys (node_id, org_id, anchor_id, city_code, town_code, section_code, building_no, sub_no)
       VALUES ($1, $2, $3, 'A', '02', '0021', $4, '000')`,
      [nodeId, brotherOrg, anchorId, building],
    );
    await db.query('SELECT registry.merge_anchor_into_survivor($1, $2)', [anchorId, survivor.anchorId]);
  });
  return { unitId, propertyId, anchorId, nodeId };
}

const lapse = (orgId: string, nodeId: string) => inContext(orgId, () => db.query('SELECT registry.lapse_ownership_node($1)', [nodeId]));

/** 接受過的申請（甲業者），委託人是 ownerOrg，含指定的單位，並建甲業者的來源列。 */
async function acceptedRequest(ownerOrg: string, unitIds: readonly string[]): Promise<string> {
  const id = newUlid();
  const party = newUlid();
  const practitioner = newUlid();
  const employment = newUlid();
  const serial = String(700000 + seq++);
  const key = `rental_housing_manager:112:內授營:${serial}`;
  const now = Date.now();
  const created = new Date(now - 3000 * HOUR);
  await owner(async () => {
    await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, $3)`, [party, `d4-mgr-${serial}@example.com`, '管理人員']);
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
    await db.query(
      `INSERT INTO registry.mandate_requests
         (id, kind, practice_org_id, entity_id, created_by_party_id, code_hash, status, created_at, link_expires_at,
          owner_org_id, claimed_at, submitted_at, accepted_at, manager_employment_id)
       VALUES ($1, 'management', $2, $3, $4, $5, 'accepted', $6, $7, $8, $9, $10, $11, $12)`,
      [id, practiceOrg, entityId, practiceParty, hash(id), created, new Date(created.getTime() + 168 * HOUR), ownerOrg, created, new Date(now - 1000 * HOUR), new Date(now - HOUR), employment],
    );
    for (const u of unitIds) await db.query('INSERT INTO registry.mandate_request_units (request_id, rental_unit_id) VALUES ($1, $2)', [id, u]);
    await db.exec('RESET ROLE');
    try {
      for (const u of unitIds) {
        await db.query(`INSERT INTO org.properties (id, org_id, rental_unit_id, name, address, source_request_id) VALUES ($1, $2, $3, '地址', '地址', $4)`, [newUlid(), practiceOrg, u, id]);
      }
    } finally {
      await db.exec('SET ROLE app_owner');
    }
  });
  return id;
}

const addSublet = (org: AsOrg, orgId: string, sourceUnitId: string, label = '301') =>
  org(async (tx) => {
    const unitId = newUlid();
    const { rows } = await tx.query<{ anchor_id: string; unit_id: string; suffix: string }>('SELECT * FROM registry.create_sublet_unit($1, $2, $3, NULL)', [sourceUnitId, unitId, label]);
    await tx.query(`INSERT INTO org.properties (id, org_id, rental_unit_id, name, address) VALUES ($1, $2, $3, '分租單位', '某地址')`, [newUlid(), orgId, unitId]);
    return rows[0];
  });
const trySublet = (org: AsOrg, sourceUnitId: string) =>
  failure(() => org((tx) => tx.query('SELECT * FROM registry.create_sublet_unit($1, $2, $3, NULL)', [sourceUnitId, newUlid(), '301'])));
const rekey = (org: AsOrg, anchorId: string, building: string) =>
  org(async (tx) => (await tx.query<{ outcome: string; item_id: string | null; property_id: string | null }>(
    'SELECT * FROM registry.assign_anchor_key($1, $2, $3, $4, $5, NULL, $6)', [anchorId, 'A', '02', '0021', building, newUlid()])).rows);
const tryRekey = (org: AsOrg, anchorId: string, building: string) => failure(() => rekey(org, anchorId, building));
const unitCount = () => owner(async () => (await db.query<{ n: number }>('SELECT count(*)::int AS n FROM registry.rental_units')).rows[0].n);
const rekeyItems = () => owner(async () => (await db.query<{ subject_id: string; claimed: string }>(`SELECT subject_id, payload #>> '{claimed_key,building_no}' AS claimed FROM registry.review_items WHERE type = 'anchor_rekey' ORDER BY created_at`)).rows);

describe('create_sublet_unit：加入的共有人', () => {
  it('弟弟在自己的物件上新增分租單位：成功，掛在他自己的錨點（被併入的那一個），後綴從 0001 起，記建立者', async () => {
    const wang = await wangEstablished();
    const brother = await brotherJoined(wang);
    const created = await addSublet(asBrother, brotherOrg, brother.unitId);
    expect(created).toMatchObject({ anchor_id: brother.anchorId, suffix: '0001' });
    const row = await owner(async () => (await db.query('SELECT anchor_id, created_by_org, created_via_request_id, status, unit_type FROM registry.rental_units WHERE id = $1', [created.unit_id])).rows);
    expect(row).toEqual([{ anchor_id: brother.anchorId, created_by_org: brotherOrg, created_via_request_id: null, status: 'active', unit_type: 'sublet' }]);
  });

  it('兩位共有人各自取號，不共用編號：王先生建 0001 之後弟弟仍然拿 0001，存續的錨點下只有王先生自己的單位', async () => {
    const wang = await wangEstablished();
    const brother = await brotherJoined(wang);
    const w = await addSublet(asWang, wangOrg, wang.unitId, 'W1');
    const b = await addSublet(asBrother, brotherOrg, brother.unitId, 'B1');
    const b2 = await addSublet(asBrother, brotherOrg, brother.unitId, 'B2');
    expect([w.suffix, b.suffix, b2.suffix]).toEqual(['0001', '0001', '0002']);
    const survivorUnits = await owner(async () => (await db.query('SELECT suffix, created_by_org FROM registry.rental_units WHERE anchor_id = $1 ORDER BY suffix', [wang.anchorId])).rows);
    expect(survivorUnits).toEqual([{ suffix: '0000', created_by_org: wangOrg }, { suffix: '0001', created_by_org: wangOrg }]);
  });

  it('回傳的形狀與王先生自己新增時相同：三欄，順序相同', async () => {
    const wang = await wangEstablished();
    const brother = await brotherJoined(wang);
    const w = await addSublet(asWang, wangOrg, wang.unitId);
    const b = await addSublet(asBrother, brotherOrg, brother.unitId);
    expect(Object.keys(b)).toEqual(Object.keys(w));
  });

  it('弟弟的單位不出現在王先生看得到的列：王先生讀不到弟弟的分租單位，弟弟讀不到王先生的', async () => {
    const wang = await wangEstablished();
    const brother = await brotherJoined(wang);
    const w = await addSublet(asWang, wangOrg, wang.unitId, 'W1');
    const b = await addSublet(asBrother, brotherOrg, brother.unitId, 'B1');
    const siblings = (org: AsOrg, unitId: string) =>
      org(async (tx) => (await tx.query<{ unit_id: string }>('SELECT unit_id FROM registry.get_sibling_units($1) ORDER BY suffix', [unitId])).rows.map((r) => r.unit_id));
    expect(await siblings(asWang, wang.unitId)).toEqual([wang.unitId, w.unit_id]);
    expect(await siblings(asBrother, brother.unitId)).toEqual([brother.unitId, b.unit_id]);
    const visible = (org: AsOrg, ids: string[]) =>
      org(async (tx) => (await tx.query<{ id: string }>('SELECT id FROM org.properties WHERE rental_unit_id = ANY ($1::text[]) ORDER BY id', [ids])).rows.length);
    expect(await visible(asWang, [b.unit_id])).toBe(0);
    expect(await visible(asBrother, [w.unit_id])).toBe(0);
  });

  it('節點已失效：被擋，錯誤碼是 PE001（與一般屋主的失效相同），什麼都沒寫', async () => {
    const wang = await wangEstablished();
    const brother = await brotherJoined(wang);
    await lapse(brotherOrg, brother.nodeId);
    const before = await unitCount();
    expect(await trySublet(asBrother, brother.unitId)).toMatchObject({ code: 'PE001' });
    expect(await unitCount()).toBe(before);
    // 一般屋主的失效得到同樣的錯誤碼與文字
    const alone = await wangEstablished();
    await lapse(wangOrg, alone.nodeId);
    expect(await trySublet(asWang, alone.unitId)).toEqual(await trySublet(asBrother, brother.unitId));
  });

  it('舊的合併（整戶單位轉 merged）：仍然得到 55000，不能新增分租單位', async () => {
    const wang = await wangEstablished();
    const brother = await brotherJoined(wang);
    const sublet = await addSublet(asBrother, brotherOrg, brother.unitId);
    await owner(() => db.query(`UPDATE registry.rental_units SET status = 'merged', merged_into_id = $2 WHERE id = $1`, [brother.unitId, wang.unitId]));
    expect(await trySublet(asBrother, brother.unitId)).toMatchObject({ code: '55000' });
    // 來源是整戶以外的分租單位時，整戶單位已合併也擋下
    expect(await trySublet(asBrother, sublet.unit_id)).toMatchObject({ code: '55000' });
  });

  it('來源單位已停用：55000，與一般屋主相同', async () => {
    const wang = await wangEstablished();
    const brother = await brotherJoined(wang);
    await owner(() => db.query(`UPDATE registry.rental_units SET status = 'retired' WHERE id = $1`, [brother.unitId]));
    expect(await trySublet(asBrother, brother.unitId)).toMatchObject({ code: '55000' });
  });

  it('業者靠弟弟的有效申請持有他的單位：在 merged 的錨點上仍然得到 55000（0101 的行為不變），什麼都沒寫', async () => {
    const wang = await wangEstablished();
    const brother = await brotherJoined(wang);
    await acceptedRequest(brotherOrg, [brother.unitId]);
    const before = await unitCount();
    expect(await trySublet(asPractice, brother.unitId)).toMatchObject({ code: '55000' });
    expect(await unitCount()).toBe(before);
  });

  it('別的組織與不存在的單位：P0002，彼此相同', async () => {
    const wang = await wangEstablished();
    const brother = await brotherJoined(wang);
    const missing = await trySublet(asRival, newUlid());
    expect(missing).toMatchObject({ code: 'P0002' });
    expect(await trySublet(asRival, brother.unitId)).toEqual(missing);
    expect(await trySublet(asWang, brother.unitId)).toEqual(missing);
    expect(await trySublet(asBrother, wang.unitId)).toEqual(missing);
  });

  it('王先生自己的路徑不變：存續的錨點上照常新增，不受弟弟影響', async () => {
    const wang = await wangEstablished();
    await brotherJoined(wang);
    const created = await addSublet(asWang, wangOrg, wang.unitId);
    expect(created).toMatchObject({ anchor_id: wang.anchorId, suffix: '0001' });
  });
});

describe('assign_anchor_key：加入的共有人', () => {
  it('弟弟想改成不同的建號：與一般屋主相同，回 rekey_queued 並排一張項目，對象是他自己的錨點，不改任何錨點的鍵', async () => {
    const wang = await wangEstablished();
    const brother = await brotherJoined(wang);
    const keysBefore = await owner(async () => (await db.query('SELECT id, city_code, town_code, section_code, building_no, sub_no, status FROM registry.anchors ORDER BY id')).rows);
    const result = await rekey(asBrother, brother.anchorId, '41999');
    expect(result).toEqual([{ outcome: 'rekey_queued', item_id: null, property_id: null }]);
    expect(await rekeyItems()).toEqual([{ subject_id: brother.anchorId, claimed: '41999' }]);
    expect(await owner(async () => (await db.query('SELECT id, city_code, town_code, section_code, building_no, sub_no, status FROM registry.anchors ORDER BY id')).rows)).toEqual(keysBefore);
  });

  it('一般屋主做同樣的事得到同樣的回傳形狀', async () => {
    const wang = await wangEstablished();
    const alone = await rekey(asWang, wang.anchorId, '31999');
    const brother = await brotherJoined(wang);
    const joined = await rekey(asBrother, brother.anchorId, '41999');
    expect(joined).toEqual(alone);
  });

  it('想改成目前的建號：回 rekey_queued，什麼都不排', async () => {
    const wang = await wangEstablished();
    const brother = await brotherJoined(wang);
    const current = await owner(async () => (await db.query<{ building_no: string }>('SELECT building_no FROM registry.anchors WHERE id = $1', [brother.anchorId])).rows[0].building_no);
    expect(await rekey(asBrother, brother.anchorId, current)).toEqual([{ outcome: 'rekey_queued', item_id: null, property_id: null }]);
    expect(await rekeyItems()).toEqual([]);
  });

  it('再送一次不同的建號：前一張項目被取代，只留一張開啟中的項目', async () => {
    const wang = await wangEstablished();
    const brother = await brotherJoined(wang);
    await rekey(asBrother, brother.anchorId, '41998');
    await rekey(asBrother, brother.anchorId, '41999');
    const open = await owner(async () => (await db.query(`SELECT payload #>> '{claimed_key,building_no}' AS claimed FROM registry.review_items WHERE type = 'anchor_rekey' AND status = 'open'`)).rows);
    expect(open).toEqual([{ claimed: '41999' }]);
  });

  it('節點已失效：55000，與現在相同，什麼都沒排', async () => {
    const wang = await wangEstablished();
    const brother = await brotherJoined(wang);
    await lapse(brotherOrg, brother.nodeId);
    expect(await tryRekey(asBrother, brother.anchorId, '41999')).toMatchObject({ code: '55000' });
    expect(await rekeyItems()).toEqual([]);
  });

  it('舊的合併（整戶單位轉 merged）：55000', async () => {
    const wang = await wangEstablished();
    const brother = await brotherJoined(wang);
    await owner(() => db.query(`UPDATE registry.rental_units SET status = 'merged', merged_into_id = $2 WHERE id = $1`, [brother.unitId, wang.unitId]));
    expect(await tryRekey(asBrother, brother.anchorId, '41999')).toMatchObject({ code: '55000' });
    expect(await rekeyItems()).toEqual([]);
  });

  it('業者靠弟弟的有效申請看得到他的物件：與別人相同得到 P0002（這個函式從 0088 起就不讓業者進來，0108 不改），什麼都沒排', async () => {
    const wang = await wangEstablished();
    const brother = await brotherJoined(wang);
    await acceptedRequest(brotherOrg, [brother.unitId]);
    const missing = await tryRekey(asRival, newUlid(), '41999');
    expect(await tryRekey(asPractice, brother.anchorId, '41999')).toEqual(missing);
    expect(await rekeyItems()).toEqual([]);
  });

  it('別的組織與不存在的物件：P0002，彼此相同', async () => {
    const wang = await wangEstablished();
    const brother = await brotherJoined(wang);
    const missing = await tryRekey(asRival, newUlid(), '41999');
    expect(missing).toMatchObject({ code: 'P0002' });
    expect(await tryRekey(asRival, brother.anchorId, '41999')).toEqual(missing);
    expect(await tryRekey(asWang, brother.anchorId, '41999')).toEqual(missing);
  });

  it('還沒成立的物件照舊：待驗證的物件直接改鍵，回 keyed', async () => {
    const anchorId = newUlid();
    const unitId = newUlid();
    await asWang(async (tx) => {
      await tx.query('SELECT * FROM registry.create_pending_anchor($1, $2, $3)', [anchorId, unitId, '某地址']);
      await tx.query(`INSERT INTO org.properties (id, org_id, rental_unit_id, name, address) VALUES ($1, $2, $3, 'n', 'a')`, [newUlid(), wangOrg, unitId]);
    });
    expect((await rekey(asWang, anchorId, '50001'))[0].outcome).toBe('keyed');
    expect((await rekey(asWang, anchorId, '50002'))[0].outcome).toBe('keyed');
  });
});
