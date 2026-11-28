import { copyFile, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PGlite, type PGliteInterface } from '@electric-sql/pglite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PLATFORM_ORG_ID } from '../auth/config';
import { pgliteDriver } from './drivers';
import { migrate } from './migrate';
import { asRole, MIGRATIONS_DIR } from './test-harness';
import { newUlid } from './ulid';
import { createWithTx, type OrgTx, type WithTx } from './with-tx';

// MIL-221：0089 把既有資料轉成「登錄是申請，核對通過物件才成立」。
// 做法：先只套用 0087 以前的 migration，用舊的函式（8 個參數的補建號、舊的後來的成立）造出舊形狀的資料，
// 記下每個組織讀得到的一切，再套用 0088 與 0089，比對轉換前後。

const OLD_FILES = /^00(0\d|[0-7]\d|8[0-7])_/; // 0000 到 0087
let dir: string;
let db: PGliteInterface;
let withTx: WithTx;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'mil221-migrations-'));
  for (const name of await readdir(MIGRATIONS_DIR)) {
    if (OLD_FILES.test(name)) await copyFile(path.join(MIGRATIONS_DIR, name), path.join(dir, name));
  }
  db = new PGlite();
  await db.waitReady;
  await migrate(db, { dir, runAs: 'app_owner' });
  await db.exec('SET ROLE app_rw');
  withTx = createWithTx(pgliteDriver(db));
}, 120_000);

afterEach(async () => {
  await db.close();
  await rm(dir, { recursive: true, force: true });
});

const owner = <T>(fn: () => Promise<T>) => asRole(db, 'app_owner', fn);
const ownerRows = (sql: string, params: unknown[] = []) => owner(async () => (await db.query<Record<string, any>>(sql, params)).rows); // eslint-disable-line @typescript-eslint/no-explicit-any

async function applyNewMigrations() {
  for (const name of ['0088_registration_application.sql', '0089_registration_application_convert.sql']) {
    await copyFile(path.join(MIGRATIONS_DIR, name), path.join(dir, name));
  }
  await db.exec('RESET ROLE');
  await migrate(db, { dir, runAs: 'app_owner' });
  await db.exec('SET ROLE app_rw');
}

const orgs = { a: newUlid(), b: newUlid(), c: newUlid(), d: newUlid(), e: newUlid(), f: newUlid() };
const parties = Object.fromEntries(Object.keys(orgs).map((k) => [k, newUlid()])) as Record<keyof typeof orgs, string>;
const operatorUser = newUlid();
const K = (building: string) => ({ city: 'A', town: '02', section: '0021', building });

const asMember = <T>(org: keyof typeof orgs, fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: orgs[org], partyId: parties[org] }, fn);
const asOperatorIn = <T>(orgId: string, fn: (tx: OrgTx) => Promise<T>) =>
  withTx({ kind: 'operator', operatorId: operatorUser, orgId, ticketId: 'desk:test' }, (tx) => fn(tx as OrgTx));

async function seedOrgs() {
  await owner(async () => {
    for (const [k, id] of Object.entries(orgs)) {
      await db.query(`INSERT INTO control.orgs (id, name, kind) VALUES ($1, $2, 'owner')`, [id, `組織${k}`]);
      await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, $3)`, [parties[k as keyof typeof orgs], `${k}@example.com`, `成員${k}`]);
    }
    const operatorParty = newUlid();
    await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'op@example.com', '營運者')`, [operatorParty]);
    await db.query(`INSERT INTO control.users (id, party_id) VALUES ($1, $2)`, [operatorUser, operatorParty]);
    await db.query(`INSERT INTO control.org_memberships (id, org_id, user_id, role) VALUES ($1, $2, $3, 'admin')`, [newUlid(), PLATFORM_ORG_ID, operatorUser]);
  });
}

/** 舊的登錄：建物件，再用 8 個參數的補建號（0076 的版本）。回傳物件與錨點 ID 和補建號的結果。 */
async function oldRegister(org: keyof typeof orgs, building: string) {
  return asMember(org, async (tx) => {
    const anchorId = newUlid();
    const unitId = newUlid();
    const propertyId = newUlid();
    await tx.query('SELECT * FROM registry.create_pending_anchor($1, $2, $3)', [anchorId, unitId, '某地址']);
    await tx.query('INSERT INTO org.properties (id, org_id, rental_unit_id, name, address) VALUES ($1, $2, $3, $4, $5)', [propertyId, orgs[org], unitId, '物件', '某地址']);
    const k = K(building);
    const { rows } = await tx.query<{ outcome: string }>('SELECT * FROM registry.assign_anchor_key($1, $2, $3, $4, $5, NULL, $6, $7)', [
      anchorId,
      k.city,
      k.town,
      k.section,
      k.building,
      newUlid(),
      newUlid(),
    ]);
    return { anchorId, unitId, propertyId, outcome: rows[0].outcome };
  });
}

async function oldSubmit(org: keyof typeof orgs, anchorId: string) {
  const itemId = newUlid();
  const subId = newUlid();
  const { rows } = await asMember(org, (tx) =>
    tx.query<{ node_id: string }>(
      'SELECT * FROM registry.submit_ownership_transcript($1, $2, $3, $4, $5, $6, false, NULL, NULL, NULL, NULL, $7, $8, 1234, $9, $10)',
      [anchorId, newUlid(), subId, itemId, '王大明', new Date('2026-11-01T00:00:00Z'), `org/${orgs[org]}/t/${subId}.pdf`, 'a'.repeat(64), 'application/pdf', '謄本.pdf'],
    ),
  );
  return { itemId, nodeId: rows[0].node_id };
}

const oldDecide = (org: keyof typeof orgs, itemId: string) =>
  asOperatorIn(orgs[org], (tx) =>
    tx.query<{ outcome: string }>('SELECT * FROM registry.decide_ownership_check($1, true, true, $2, $3, $4)', [itemId, '王○明', '謄本相符', newUlid()]),
  );

const notice = (kind: string) => ({ id: newUlid(), kind, title: '通知', body: '內容' });

/** 每個組織讀得到的物件與建號。 */
async function viewOf(org: keyof typeof orgs) {
  return asMember(org, async (tx) => {
    const { rows: props } = await tx.query<{ id: string; rental_unit_id: string }>('SELECT id, rental_unit_id FROM org.properties ORDER BY id');
    const { rows: anchors } = await tx.query<{ unit_id: string; city_code: string | null; building_no: string | null }>(
      // 內部狀態（status）不外露，所以不比：撞號的後來一方原本是待驗證，轉換後是已建號
      'SELECT unit_id, city_code, building_no FROM registry.get_anchors_for_units($1::text[]) ORDER BY unit_id',
      [props.map((p) => p.rental_unit_id)],
    );
    const { rows: nodes } = await tx.query<{ id: string; status: string }>('SELECT id, status FROM org.ownership_nodes ORDER BY id');
    return { props: props.map((p) => p.id), anchors, nodes };
  });
}

/** 造出舊形狀的資料，回傳各情況的 ID。 */
async function seedOldShape() {
  await seedOrgs();
  // 1. 甲先登錄 K1 並通過核對
  const a1 = await oldRegister('a', '1001');
  const s1 = await oldSubmit('a', a1.anchorId);
  expect((await oldDecide('a', s1.itemId)).rows[0].outcome).toBe('verified');
  // 2. 乙登錄同一個鍵：舊流程撞號，鍵只存在審核項目，乙的錨點沒有鍵
  const b1 = await oldRegister('b', '1001');
  expect(b1.outcome).toBe('collision_queued');
  // 3. 丙只登錄、沒有核對
  const c1 = await oldRegister('c', '1002');
  // 4. 丁通過核對後把物件刪了：錨點仍持有鍵與已驗證的列
  const d1 = await oldRegister('d', '1003');
  const sd = await oldSubmit('d', d1.anchorId);
  await oldDecide('d', sd.itemId);
  await asMember('d', (tx) => tx.query('DELETE FROM org.properties WHERE id = $1', [d1.propertyId]));
  // 5. 戊通過核對；己登錄同一個鍵、通過核對後被停住，營運者決定「後來的成立」（舊缺陷：鍵仍在戊的錨點）
  const e1 = await oldRegister('e', '1004');
  const se = await oldSubmit('e', e1.anchorId);
  await oldDecide('e', se.itemId);
  const f1 = await oldRegister('f', '1004');
  expect(f1.outcome).toBe('collision_queued');
  const sf = await oldSubmit('f', f1.anchorId);
  expect((await oldDecide('f', sf.itemId)).rows[0].outcome).toBe('held');
  const decided = await asOperatorIn(orgs.f, (tx) =>
    tx.query<{ outcome: string }>('SELECT * FROM registry.decide_ownership_conflict($1, $2, $3, NULL, $4, $5::jsonb, $6::jsonb)', [
      sf.itemId,
      'later_prevails',
      '已聯絡雙方',
      newUlid(),
      JSON.stringify(notice('property.verification_passed')),
      JSON.stringify(notice('property.verification_lapsed')),
    ]),
  );
  expect(decided.rows[0].outcome).toBe('later_prevails');
  // 6. 另有一張撞號超限的警示項目
  await owner(() =>
    db.query(`INSERT INTO registry.review_items (id, type, subject_type, subject_id, payload) VALUES ($1, 'anchor_collision_limit', 'org', $2, '{}'::jsonb)`, [newUlid(), orgs.b]),
  );
  return { a1, b1, c1, d1, e1, f1 };
}

const anchorRow = async (anchorId: string) =>
  (await ownerRows('SELECT status, city_code, building_no, established_at IS NOT NULL AS est FROM registry.anchors WHERE id = $1', [anchorId]))[0];

describe('0089：舊形狀的資料轉成登錄申請與已成立的物件', () => {
  it('每一類的轉換結果，與各組織讀得到的物件轉換前後相同', async () => {
    const ids = await seedOldShape();
    const before = Object.fromEntries(await Promise.all((Object.keys(orgs) as Array<keyof typeof orgs>).map(async (o) => [o, await viewOf(o)])));

    await applyNewMigrations();

    // 甲：通過核對、還有物件列：已成立
    expect(await anchorRow(ids.a1.anchorId)).toEqual({ status: 'keyed', city_code: 'A', building_no: '01001', est: true });
    // 乙：撞號的後來一方，宣稱的鍵寫回自己的錨點，未成立
    expect(await anchorRow(ids.b1.anchorId)).toEqual({ status: 'keyed', city_code: 'A', building_no: '01001', est: false });
    // 丙：只登錄的申請，未成立，鍵不變
    expect(await anchorRow(ids.c1.anchorId)).toEqual({ status: 'keyed', city_code: 'A', building_no: '01002', est: false });
    // 丁：已成立又被刪除：沒有物件列指著，不轉成已成立（列在轉換的筆數裡，由主控決定怎麼處理）
    expect(await anchorRow(ids.d1.anchorId)).toMatchObject({ est: false });
    // 戊與己：後來的成立的舊缺陷。已驗證的鍵屬於己，己成立並取得鍵；戊的節點已失效，成為未成立的申請
    expect(await anchorRow(ids.f1.anchorId)).toEqual({ status: 'keyed', city_code: 'A', building_no: '01004', est: true });
    expect(await anchorRow(ids.e1.anchorId)).toEqual({ status: 'keyed', city_code: 'A', building_no: '01004', est: false });
    // 建號 1001 與 1004 各只有一個已成立的錨點
    expect(await ownerRows(`SELECT building_no, count(*)::int AS n FROM registry.anchors WHERE established_at IS NOT NULL GROUP BY building_no ORDER BY building_no`)).toEqual([
      { building_no: '01001', n: 1 },
      { building_no: '01004', n: 1 },
    ]);

    // 未結的撞號與超限項目關閉
    expect(await ownerRows(`SELECT count(*)::int AS n FROM registry.review_items WHERE type IN ('anchor_collision', 'anchor_collision_limit') AND status = 'open'`)).toEqual([{ n: 0 }]);
    expect(await ownerRows(`SELECT DISTINCT resolution FROM registry.review_items WHERE type IN ('anchor_collision', 'anchor_collision_limit') AND status = 'resolved' AND resolution = 'converted'`)).toEqual([
      { resolution: 'converted' },
    ]);

    // 轉換不改任何存取：各組織讀得到的物件、建號與節點轉換前後逐位元相同
    for (const o of Object.keys(orgs) as Array<keyof typeof orgs>) expect(await viewOf(o)).toEqual(before[o]);
    // 沒有新增或移除物件列，沒有動節點
    expect(await ownerRows('SELECT status FROM registry.anchors WHERE established_at IS NOT NULL ORDER BY building_no')).toHaveLength(2);
  });

  it('可以重跑：第二次執行不改任何列', async () => {
    await seedOldShape();
    await applyNewMigrations();
    const snapshot = () => ownerRows('SELECT id, status, city_code, building_no, established_at, updated_at FROM registry.anchors ORDER BY id');
    const items = () => ownerRows('SELECT id, status, resolution, resolved_at FROM registry.review_items ORDER BY id');
    const before = { anchors: await snapshot(), items: await items() };
    const sql = await readFile(path.join(MIGRATIONS_DIR, '0089_registration_application_convert.sql'), 'utf8');
    await db.exec('RESET ROLE');
    await db.exec('SET ROLE app_owner');
    await db.exec(sql);
    await db.exec('SET ROLE app_rw');
    expect({ anchors: await snapshot(), items: await items() }).toEqual(before);
  });

  it('轉換後守門觸發器恢復：沒有營運者的脈絡不能設成立時間', async () => {
    const ids = await seedOldShape();
    await applyNewMigrations();
    await expect(owner(() => db.query('UPDATE registry.anchors SET established_at = now() WHERE id = $1', [ids.c1.anchorId]))).rejects.toThrow(/只有平台營運者/);
  });

  it('節點已核對就是物件已成立：轉換後每個還有物件列的錨點，成立與否等於它（或併入它的錨點）有沒有已驗證的鍵', async () => {
    await seedOldShape();
    await applyNewMigrations();
    const rows = await ownerRows(
      `SELECT a.id, a.established_at IS NOT NULL AS est,
              EXISTS (SELECT 1 FROM registry.verified_ownership_keys v JOIN registry.anchors va ON va.id = v.anchor_id
                       WHERE v.anchor_id = a.id OR va.merged_into_id = a.id) AS ver
         FROM registry.anchors a
        WHERE a.status NOT IN ('merged', 'retired')
          AND EXISTS (SELECT 1 FROM registry.rental_units u WHERE u.anchor_id = a.id AND u.holder_count > 0)`,
    );
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) expect({ id: r.id, est: r.est }).toEqual({ id: r.id, est: r.ver });
  });

  it('兩個應成立的錨點有相同的建號：migration 失敗，說明數量，不自己挑一個', async () => {
    const ids = await seedOldShape();
    // 造出舊資料的壞狀態：丙的錨點也有已驗證的鍵，與甲相同（移除只防新資料的索引與觸發器）
    await owner(async () => {
      await db.query('DROP INDEX registry.verified_ownership_keys_one_per_key');
      await db.query('DROP TRIGGER verified_ownership_keys_guard ON registry.verified_ownership_keys');
      await db.query(
        `INSERT INTO registry.verified_ownership_keys (node_id, org_id, anchor_id, city_code, town_code, section_code, building_no, sub_no)
         SELECT $1, $2, $3, city_code, town_code, section_code, building_no, sub_no FROM registry.verified_ownership_keys WHERE building_no = '01001'`,
        [newUlid(), orgs.c, ids.c1.anchorId],
      );
    });
    await expect(applyNewMigrations()).rejects.toThrow(/1 個建號同時有多個應成立的錨點/);
    // 0089 失敗時沒有改任何列
    expect(await ownerRows('SELECT count(*)::int AS n FROM registry.anchors WHERE established_at IS NOT NULL')).toEqual([{ n: 0 }]);
  });
});
