import type { PGliteInterface } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import seedJson from '../registry/section-code/seed.json';
import type { SectionCodeSeed } from '../registry/section-code/types';
import { PLATFORM_ORG_ID } from '../auth/config';
import { threeThirds, twoHalves, withApplicant } from '../ownership/outcome-cases';
import type { RosterInput } from '../ownership/roster';
import { pgliteDriver } from './drivers';
import { asRole, createTestDb, type TestDb } from './test-harness';
import { newUlid } from './ulid';
import { createWithTx, type OrgTx, type WithTx } from './with-tx';

// MIL-225 資料段一：規則 2，第二位共有人加入同一筆物件（migration 0072_ownership_rosters）。
// 一律以 app_rw 從外部觀察，看 registry 的列時才用 asRole 換成 app_owner。
// 真實 PostgreSQL 的同時通過在 ownership-join.pg.test.ts。
//
// 情境：王先生（甲）先通過核對，物件成立。謄本寫王先生與弟弟（乙）各二分之一。
// 弟弟送登錄申請，營運者填的所有權部與王先生的相同，按下通過，弟弟加入同一筆物件。
// 陳先生（丙）的謄本不同，仍然走個案。

const seed = seedJson as SectionCodeSeed;
const plain = seed.sections.find((s) => !s.canceled && s.aliasTownCodes.length === 0)!;
const k = { city: plain.cityCode, town: plain.townCode, section: plain.code };

let testDb: TestDb;
let db: PGliteInterface;
let withTx: WithTx;
const orgA = newUlid();
const orgB = newUlid();
const orgC = newUlid();
const partyA = newUlid();
const partyB = newUlid();
const partyC = newUlid();
const operatorId = newUlid();

beforeAll(async () => {
  testDb = await createTestDb();
});
afterAll(() => testDb.close());

const owner = <T>(fn: () => Promise<T>) => asRole(db, 'app_owner', fn);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;
const ownerRows = (sql: string, params: unknown[] = []) => owner(async () => (await db.query<Row>(sql, params)).rows);

beforeEach(async () => {
  db = await testDb.fresh();
  withTx = createWithTx(pgliteDriver(db));
  await owner(async () => {
    await db.query(`INSERT INTO control.orgs (id, name) VALUES ($1, '甲方'), ($2, '乙方'), ($3, '丙方')`, [orgA, orgB, orgC]);
    for (const [partyId, userId, name] of [
      [partyA, newUlid(), '甲方成員'],
      [partyB, newUlid(), '乙方成員'],
      [partyC, newUlid(), '丙方成員'],
      [newUlid(), operatorId, '營運者'],
    ] as const) {
      await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, $3)`, [partyId, `${partyId.toLowerCase()}@example.com`, name]);
      await db.query(`INSERT INTO control.users (id, party_id) VALUES ($1, $2)`, [userId, partyId]);
    }
    await db.query(`INSERT INTO control.org_memberships (id, org_id, user_id, role) VALUES ($1, $2, $3, 'admin')`, [newUlid(), PLATFORM_ORG_ID, operatorId]);
    // 各方的成員在自己的組織裡：動資料的交易會確認（議題 #1789）
    for (const [orgId, partyId] of [[orgA, partyA], [orgB, partyB], [orgC, partyC]]) {
      await db.query(`INSERT INTO control.org_memberships (id, org_id, user_id, role) SELECT $1, $2, u.id, 'staff' FROM control.users u WHERE u.party_id = $3`, [newUlid(), orgId, partyId]);
    }
  });
});

const asMember = <T>(orgId: string, partyId: string, fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId, partyId }, fn);
const asOperatorIn = <T>(orgId: string, ticket: string, fn: (tx: OrgTx) => Promise<T>) =>
  withTx({ kind: 'operator', operatorId, orgId, ticketId: ticket }, (tx) => fn(tx as OrgTx));
const asPlatform = <T>(fn: (tx: OrgTx) => Promise<T>) => asOperatorIn(PLATFORM_ORG_ID, 'desk:test', fn);

// ---------------------------------------------------------------------------
// 資料準備

let building = 5000;

async function createProperty(orgId: string, partyId: string) {
  return withTx({ kind: 'org', orgId, partyId }, async (tx) => {
    const anchorId = newUlid();
    const unitId = newUlid();
    const propertyId = newUlid();
    await tx.query('SELECT * FROM registry.create_pending_anchor($1, $2, $3)', [anchorId, unitId, '某地址']);
    await tx.query('INSERT INTO org.properties (id, org_id, rental_unit_id, name, address) VALUES ($1, $2, $3, $4, $5)', [propertyId, orgId, unitId, '物件', '某地址']);
    return { anchorId, unitId, propertyId };
  });
}

async function submit(orgId: string, partyId: string, anchorId: string) {
  const itemId = newUlid();
  const subId = newUlid();
  const { rows } = await withTx({ kind: 'org', orgId, partyId }, (tx) =>
    tx.query<{ node_id: string }>(
      'SELECT * FROM registry.submit_ownership_transcript($1, $2, $3, $4, $5, $6, false, NULL, NULL, NULL, NULL, $7, $8, 1234, $9, $10)',
      [anchorId, newUlid(), subId, itemId, '王大明', new Date('2026-11-09T00:00:00Z'), `org/${orgId}/transcripts/${subId}.pdf`, 'a'.repeat(64), 'application/pdf', '謄本.pdf'],
    ),
  );
  return { itemId, subId, nodeId: rows[0].node_id };
}

/** 建好物件、鍵與送件，等營運者判定。 */
async function applied(orgId: string, partyId: string, buildingNo: string) {
  const p = await createProperty(orgId, partyId);
  await withTx({ kind: 'org', orgId, partyId }, (tx) =>
    tx.query('SELECT * FROM registry.assign_anchor_key($1, $2, $3, $4, $5, NULL, $6)', [p.anchorId, k.city, k.town, k.section, buildingNo, newUlid()]),
  );
  return { ...p, ...(await submit(orgId, partyId, p.anchorId)), buildingNo };
}

const applicantMasked = (roster: RosterInput | null) => roster?.rows.find((r) => r.is_applicant)?.holder_masked ?? '王○明';

type DecideRow = { outcome: string; node_id: string | null; property_id: string | null; status: string | null };

const decideWith = (orgId: string, itemId: string, roster: RosterInput | null) =>
  asOperatorIn(orgId, `desk:decide:${itemId}`, async (tx) => {
    const { rows } = await tx.query<DecideRow>('SELECT * FROM registry.decide_ownership_check($1, true, true, $2, $3, $4, $5::jsonb)', [
      itemId,
      applicantMasked(roster),
      '謄本相符',
      newUlid(),
      roster ? JSON.stringify(roster) : null,
    ]);
    return rows[0];
  });

const precheckWith = (itemId: string, roster: RosterInput | null) =>
  asPlatform(async (tx) => (await tx.query<{ r: string }>('SELECT registry.precheck_ownership_conflict($1, true, true, $2, $3, $4, $5::jsonb) AS r', [itemId, applicantMasked(roster), '謄本相符', newUlid(), roster ? JSON.stringify(roster) : null])).rows[0].r);

const readRoster = (orgId: string, partyId: string, unitId: string) =>
  asMember(orgId, partyId, async (tx) => (await tx.query<Row>('SELECT * FROM registry.get_ownership_roster($1)', [unitId])).rows);

/** 王先生先通過核對（申請人是第 1 列）。 */
async function wangEstablished(roster: RosterInput = twoHalves(1)) {
  const buildingNo = String(++building);
  const a = await applied(orgA, partyA, buildingNo);
  const decided = await decideWith(orgA, a.itemId, roster);
  expect(decided.outcome).toBe('verified');
  return { a, buildingNo, decided };
}

/** 一個組織在自己的脈絡讀到的所有東西。弟弟加入前後，王先生的這份必須逐位元相同。 */
const everythingSeenBy = (orgId: string, partyId: string, unitId: string) =>
  asMember(orgId, partyId, async (tx) => {
    const q = async (sql: string, params: unknown[] = []) => (await tx.query<Row>(sql, params)).rows;
    return {
      properties: await q('SELECT * FROM org.properties ORDER BY id'),
      anchors: await q('SELECT * FROM registry.get_anchors_for_units($1)', [[unitId]]),
      details: await q('SELECT * FROM registry.get_unit_details($1)', [[unitId]]),
      groups: await q('SELECT * FROM registry.get_unit_groups($1)', [[unitId]]),
      siblings: await q('SELECT * FROM registry.get_sibling_units($1)', [unitId]),
      roster: await q('SELECT * FROM registry.get_ownership_roster($1)', [unitId]),
      submittable: await q('SELECT * FROM registry.submittable_unit_ids($1)', [[unitId]]),
      nodes: await q('SELECT * FROM org.ownership_nodes ORDER BY id'),
      submissions: await q('SELECT id, node_id, seq, claimed_owner_name, acquired_at, city_code, town_code, section_code, building_no, sub_no, submitted_at FROM org.ownership_submissions ORDER BY id'),
      notifications: await q('SELECT * FROM org.notifications ORDER BY id'),
      audit: await q('SELECT seq, actor_type, actor_id, action, object_type, object_id, payload, hash FROM audit.events ORDER BY seq'),
    };
  });

const auditCount = (orgId: string) => asMember(orgId, orgId === orgA ? partyA : orgId === orgB ? partyB : partyC, async (tx) => Number((await tx.query<Row>('SELECT count(*) AS n FROM audit.events')).rows[0].n));

// ---------------------------------------------------------------------------

describe('規則 2：弟弟加入王先生已成立的物件', () => {
  async function brotherJoins() {
    const { a, buildingNo, decided: wangDecided } = await wangEstablished();
    const b = await applied(orgB, partyB, buildingNo);
    const roster = twoHalves(2);
    expect(await precheckWith(b.itemId, roster)).toBe('clear');
    const decided = await decideWith(orgB, b.itemId, roster);
    return { a, b, buildingNo, decided, wangDecided };
  }

  it('通過：弟弟的節點轉已驗證，回傳形狀與物件成立相同，property_id 是他自己的物件', async () => {
    const { a, b, decided, wangDecided } = await brotherJoins();
    expect(decided).toEqual({ outcome: 'verified', node_id: b.nodeId, property_id: b.propertyId, status: 'verified', lapsed_count: 0 });
    // 與規則 1（王先生通過）逐欄同形
    expect(Object.keys(decided)).toEqual(Object.keys(wangDecided));
    expect((await ownerRows('SELECT status, resolution FROM registry.review_items WHERE id = $1', [b.itemId]))[0]).toEqual({ status: 'resolved', resolution: 'match' });
    expect((await ownerRows('SELECT outcome FROM registry.ownership_decisions WHERE node_id = $1', [b.nodeId]))).toEqual([{ outcome: 'verified' }]);
    expect(a.nodeId).not.toBe(b.nodeId);
    expect(wangDecided).toEqual({ outcome: 'verified', node_id: a.nodeId, property_id: a.propertyId, status: 'verified', lapsed_count: 0 });
  });

  it('物件只有一筆已成立：弟弟的錨點併入王先生的錨點，沒有成立時間，他自己的單位與 ID 持續有效', async () => {
    const { a, b } = await brotherJoins();
    const anchors = await ownerRows('SELECT id, status, merged_into_id, established_at IS NOT NULL AS established FROM registry.anchors WHERE id = ANY($1) ORDER BY id', [[a.anchorId, b.anchorId]]);
    const byId = Object.fromEntries(anchors.map((r) => [r.id, r]));
    expect(byId[a.anchorId]).toMatchObject({ established: true, merged_into_id: null });
    expect(byId[b.anchorId]).toMatchObject({ status: 'merged', merged_into_id: a.anchorId, established: false });
    expect((await ownerRows('SELECT count(*)::int AS n FROM registry.anchors WHERE established_at IS NOT NULL'))[0].n).toBe(1);
    // 租賃單位不動：狀態仍是 active，與規則 1 相同。弟弟用自己的單位 ID 讀到自己的資料
    const units = await ownerRows('SELECT id, status, merged_into_id FROM registry.rental_units WHERE id = ANY($1)', [[a.unitId, b.unitId]]);
    expect(units.find((u) => u.id === b.unitId)).toMatchObject({ status: 'active', merged_into_id: null });
    const details = await asMember(orgB, partyB, async (tx) => (await tx.query<Row>('SELECT * FROM registry.get_unit_details($1)', [[b.unitId]])).rows);
    expect(details).toEqual([expect.objectContaining({ unit_id: b.unitId, status: 'active', display_unit_id: b.unitId })]);
    // 物件的鍵沿合併鏈讀存續的錨點：弟弟讀得到已成立的鍵
    const anchorsSeen = await asMember(orgB, partyB, async (tx) => (await tx.query<Row>('SELECT * FROM registry.get_anchors_for_units($1)', [[b.unitId]])).rows);
    expect(anchorsSeen).toEqual([expect.objectContaining({ unit_id: b.unitId, anchor_id: b.anchorId, established: true })]);
  });

  it('已驗證的鍵：兩列，都帶並存標記，指向王先生那一份所有權部。沒有個案、沒有草稿、只有一份所有權部', async () => {
    const { a, b } = await brotherJoins();
    const rosterId = (await ownerRows('SELECT id FROM registry.ownership_rosters'))[0].id as string;
    const keys = await ownerRows('SELECT node_id, coexist_roster_id, coexist_conflict_id FROM registry.verified_ownership_keys ORDER BY verified_at, node_id');
    expect(keys).toHaveLength(2);
    expect(keys.map((r) => r.node_id).sort()).toEqual([a.nodeId, b.nodeId].sort());
    for (const r of keys) expect(r).toMatchObject({ coexist_roster_id: rosterId, coexist_conflict_id: null });
    expect(await ownerRows('SELECT 1 FROM registry.ownership_conflicts')).toEqual([]);
    expect(await ownerRows('SELECT 1 FROM registry.ownership_roster_drafts')).toEqual([]);
    expect(await ownerRows('SELECT 1 FROM registry.ownership_rosters')).toHaveLength(1);
  });

  it('補一筆對應：弟弟的節點對到他那一列，王先生的對應不變，所有權部的列不變', async () => {
    const { a, b } = await brotherJoins();
    const links = await ownerRows('SELECT row_no, org_id, node_id FROM registry.holdings ORDER BY row_no');
    expect(links).toEqual([
      { row_no: 1, org_id: orgA, node_id: a.nodeId },
      { row_no: 2, org_id: orgB, node_id: b.nodeId },
    ]);
    expect(await ownerRows('SELECT row_no, holder_masked, share_num, share_den FROM registry.ownership_roster_rows ORDER BY row_no')).toEqual([
      { row_no: 1, holder_masked: '王○明', share_num: 1, share_den: 2 },
      { row_no: 2, holder_masked: '王○華', share_num: 1, share_den: 2 },
    ]);
  });

  it('持有關係（#855 丁段）：兩位所有權人各由自己的組織認領，方式、應有部分與起日取自所有權部', async () => {
    const { a, b } = await brotherJoins();
    const rows = await ownerRows(
      `SELECT h.node_id, h.org_id, h.asset_type, h.asset_id, h.mode, h.share_num, h.share_den, h.potential_num, h.is_presumed, h.basis, h.source,
              (SELECT v.name FROM registry.titleholder_versions v WHERE v.titleholder_id = h.titleholder_id) AS name,
              (SELECT c.org_id FROM registry.titleholder_claims c WHERE c.titleholder_id = h.titleholder_id) AS claimed_by,
              (SELECT t.source FROM registry.titleholders t WHERE t.id = h.titleholder_id) AS titleholder_source
         FROM registry.holdings h ORDER BY h.row_no`,
    );
    expect(rows).toEqual([
      { node_id: a.nodeId, org_id: orgA, asset_type: 'property', asset_id: a.anchorId, mode: 'common', share_num: 1, share_den: 2, potential_num: null,
        is_presumed: false, basis: null, source: 'transcript', name: '王○明', claimed_by: orgA, titleholder_source: 'transcript' },
      { node_id: b.nodeId, org_id: orgB, asset_type: 'property', asset_id: a.anchorId, mode: 'common', share_num: 1, share_den: 2, potential_num: null,
        is_presumed: false, basis: null, source: 'transcript', name: '王○華', claimed_by: orgB, titleholder_source: 'transcript' },
    ]);
    expect(await ownerRows('SELECT 1 FROM registry.live_holdings')).toHaveLength(2);
    expect(await ownerRows('SELECT 1 FROM registry.holding_endings')).toEqual([]);
  });

  it('持有關係：節點失效時新增結束紀錄，持有關係本身不改，另一位不受影響', async () => {
    const { a, b } = await brotherJoins();
    await owner(() => db.query('DELETE FROM registry.verified_ownership_keys WHERE node_id = $1', [b.nodeId]));
    const endings = await ownerRows('SELECT h.node_id, e.reason, e.ended_on IS NOT NULL AS dated FROM registry.holding_endings e JOIN registry.holdings h ON h.id = e.holding_id');
    expect(endings).toEqual([{ node_id: b.nodeId, reason: 'node_lapsed', dated: true }]);
    expect((await ownerRows('SELECT node_id FROM registry.live_holdings')).map((r) => r.node_id)).toEqual([a.nodeId]);
    expect(await ownerRows('SELECT 1 FROM registry.holdings')).toHaveLength(2);
  });

  it('持有關係：只增不改。更新、刪除、清空與重複的結束紀錄都被擋下', async () => {
    const { b } = await brotherJoins();
    await owner(() => db.query('DELETE FROM registry.verified_ownership_keys WHERE node_id = $1', [b.nodeId]));
    await expect(owner(() => db.query('UPDATE registry.holdings SET is_presumed = true'))).rejects.toThrow(/只增不改/);
    await expect(owner(() => db.query('DELETE FROM registry.holding_endings'))).rejects.toThrow(/只增不改/);
    await expect(owner(() => db.query(`INSERT INTO registry.holding_endings (holding_id, ended_on, reason) SELECT holding_id, CURRENT_DATE, 'superseded' FROM registry.holding_endings`))).rejects.toThrow(/duplicate key|unique/i);
  });

  it('get_ownership_roster：兩人各回一列 is_mine。弟弟加入前讀不到', async () => {
    const { a, buildingNo } = await wangEstablished();
    const b = await applied(orgB, partyB, buildingNo);
    expect(await readRoster(orgB, partyB, b.unitId)).toEqual([]);
    await decideWith(orgB, b.itemId, twoHalves(2));
    expect((await readRoster(orgA, partyA, a.unitId)).map((r) => [r.row_no, r.holder_masked, r.is_mine])).toEqual([
      [1, '王○明', true],
      [2, '王○華', false],
    ]);
    expect((await readRoster(orgB, partyB, b.unitId)).map((r) => [r.row_no, r.holder_masked, r.is_mine])).toEqual([
      [1, '王○明', false],
      [2, '王○華', true],
    ]);
  });

  it('弟弟加入後 org_established_on 回 true，可以送出申請的單位包含他的單位', async () => {
    const { b } = await brotherJoins();
    const established = await owner(async () => {
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [orgB]);
      const r = await db.query<Row>('SELECT registry.org_established_on($1, $2) AS ok', [orgB, b.anchorId]);
      await db.query(`SELECT set_config('app.org_id', '', false)`);
      return r.rows[0].ok;
    });
    expect(established).toBe(true);
    const submittable = await asMember(orgB, partyB, async (tx) => (await tx.query<Row>('SELECT * FROM registry.submittable_unit_ids($1)', [[b.unitId]])).rows);
    expect(submittable).toEqual([{ submittable_unit_ids: b.unitId }]);
  });

  it('弟弟讀到的列印日期是自己謄本的，王先生讀到的仍是自己的，營運者讀到所有權部本身的', async () => {
    const { a, buildingNo } = await wangEstablished(); // 王先生的謄本列印日期是 2026-11-20
    const b = await applied(orgB, partyB, buildingNo);
    expect((await decideWith(orgB, b.itemId, twoHalves(2, '2026-11-25'))).outcome).toBe('verified');
    const printed = (orgId: string, partyId: string, unitId: string) =>
      asMember(orgId, partyId, async (tx) => (await tx.query<Row>('SELECT DISTINCT printed_on::text AS d FROM registry.get_ownership_roster($1)', [unitId])).rows);
    expect(await printed(orgB, partyB, b.unitId)).toEqual([{ d: '2026-11-25' }]);
    expect(await printed(orgA, partyA, a.unitId)).toEqual([{ d: '2026-11-20' }]);
    expect((await ownerRows('SELECT printed_on::text AS d, node_id FROM registry.holdings ORDER BY row_no')).map((r) => r.d)).toEqual([null, '2026-11-25']);
    const forItem = await asPlatform(async (tx) => (await tx.query<{ r: Row }>('SELECT registry.ownership_roster_for_item($1) AS r', [b.itemId])).rows[0].r);
    expect(forItem.printed_on).toBe('2026-11-20');
    // 弟弟的節點失效後，他讀不到所有權部，王先生不受影響
    await owner(async () => {
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [orgB]);
      await db.query('SELECT registry.lapse_ownership_node($1)', [b.nodeId]);
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    });
    expect(await readRoster(orgB, partyB, b.unitId)).toEqual([]);
    expect(await printed(orgA, partyA, a.unitId)).toEqual([{ d: '2026-11-20' }]);
  });

  it('營運者讀弟弟的項目：讀得到加入的那一份所有權部，申請人是第 2 列', async () => {
    const { b } = await brotherJoins();
    const r = await asPlatform(async (tx) => (await tx.query<{ r: Row }>('SELECT registry.ownership_roster_for_item($1) AS r', [b.itemId])).rows[0].r);
    expect(r.status).toBe('recorded');
    expect(r.rows.map((x: Row) => [x.row_no, x.is_applicant])).toEqual([
      [1, false],
      [2, true],
    ]);
  });

  it('弟弟加入後新增分租單位：成功，掛在他自己的錨點（MIL-225 資料段四）', async () => {
    const { b } = await brotherJoins();
    const { rows } = await asMember(orgB, partyB, (tx) => tx.query<{ anchor_id: string; suffix: string }>('SELECT * FROM registry.create_sublet_unit($1, $2, $3, NULL)', [b.unitId, newUlid(), '一樓']));
    expect(rows).toEqual([{ anchor_id: b.anchorId, unit_id: expect.any(String), suffix: '0001' }]);
  });

  it('同一個項目再判定一次：already_resolved，什麼都不再寫', async () => {
    const { b } = await brotherJoins();
    const before = await ownerRows('SELECT (SELECT count(*) FROM registry.verified_ownership_keys) AS keys, (SELECT count(*) FROM registry.holdings) AS links');
    const again = await decideWith(orgB, b.itemId, twoHalves(2));
    expect(again.outcome).toBe('already_resolved');
    expect(await ownerRows('SELECT (SELECT count(*) FROM registry.verified_ownership_keys) AS keys, (SELECT count(*) FROM registry.holdings) AS links')).toEqual(before);
  });
});

describe('規則 2：三位共有人', () => {
  it('第三位共有人加入第 3 列：三筆對應，三列已驗證的鍵，都帶同一個標記', async () => {
    const { a, buildingNo } = await wangEstablished(threeThirds(1));
    const b = await applied(orgB, partyB, buildingNo);
    expect((await decideWith(orgB, b.itemId, threeThirds(2))).outcome).toBe('verified');
    const c = await applied(orgC, partyC, buildingNo);
    expect(await precheckWith(c.itemId, threeThirds(3))).toBe('clear');
    expect((await decideWith(orgC, c.itemId, threeThirds(3))).outcome).toBe('verified');
    expect((await ownerRows('SELECT row_no, org_id FROM registry.holdings ORDER BY row_no')).map((r) => [r.row_no, r.org_id])).toEqual([
      [1, orgA],
      [2, orgB],
      [3, orgC],
    ]);
    const keys = await ownerRows('SELECT DISTINCT coexist_roster_id FROM registry.verified_ownership_keys');
    expect(keys).toHaveLength(1);
    expect(await ownerRows('SELECT count(*)::int AS n FROM registry.verified_ownership_keys')).toEqual([{ n: 3 }]);
    expect((await readRoster(orgC, partyC, c.unitId)).map((r) => r.is_mine)).toEqual([false, false, true]);
    expect((await readRoster(orgA, partyA, a.unitId)).map((r) => r.is_mine)).toEqual([true, false, false]);
  });
});

describe('其餘情況仍然開個案', () => {
  it('陳先生（謄本不同，列印日期較舊）：偵測回 held，存草稿。王先生與弟弟都不受影響（較新的是規則 3，見 ownership-change.test.ts）', async () => {
    const { a, buildingNo } = await wangEstablished();
    const b = await applied(orgB, partyB, buildingNo);
    await decideWith(orgB, b.itemId, twoHalves(2));
    const c = await applied(orgC, partyC, buildingNo);
    const chen: RosterInput = { printed_on: '2026-11-01', ownership_type: 'sole', rows: [{ registration_seq: '0001', holder_masked: '陳○生', share_num: null, share_den: null, is_applicant: true }] };
    expect(await precheckWith(c.itemId, chen)).toBe('held');
    expect(await ownerRows('SELECT status, decision FROM registry.ownership_conflicts')).toEqual([{ status: 'open', decision: null }]);
    expect(await ownerRows('SELECT node_id FROM registry.ownership_roster_drafts')).toEqual([{ node_id: c.nodeId }]);
    expect((await ownerRows('SELECT status FROM registry.anchors WHERE id = $1', [c.anchorId]))[0].status).not.toBe('merged');
    expect((await readRoster(orgA, partyA, a.unitId)).map((r) => r.is_mine)).toEqual([true, false]);
  });

  it('陳先生沒經過偵測，直接判定（兩個交易之間的競態）：回 held，存草稿', async () => {
    const { buildingNo } = await wangEstablished();
    const c = await applied(orgC, partyC, buildingNo);
    const chen = withApplicant(twoHalves(1), 1);
    chen.rows[0].holder_masked = '陳○生';
    const r = await decideWith(orgC, c.itemId, chen);
    expect(r).toMatchObject({ outcome: 'held', status: 'pending_verification' });
    expect(await ownerRows('SELECT 1 FROM registry.ownership_roster_drafts')).toHaveLength(1);
    expect(await ownerRows('SELECT 1 FROM registry.holdings')).toHaveLength(1);
  });

  it('申請人的列已有活的對應：弟弟之後有人也申請第 2 列，開個案', async () => {
    const { buildingNo } = await wangEstablished();
    const b = await applied(orgB, partyB, buildingNo);
    await decideWith(orgB, b.itemId, twoHalves(2));
    const c = await applied(orgC, partyC, buildingNo);
    expect(await precheckWith(c.itemId, twoHalves(2))).toBe('held');
    expect(await precheckWith((await applied(orgC, partyC, String(++building))).itemId, twoHalves(2))).toBe('clear');
  });

  it('沒有所有權部（NULL）：既有的物件有所有權部，或沒有，都開個案', async () => {
    const { buildingNo } = await wangEstablished();
    const b = await applied(orgB, partyB, buildingNo);
    expect(await precheckWith(b.itemId, null)).toBe('held');
    const r = await decideWith(orgB, b.itemId, null);
    expect(r.outcome).toBe('held');
    // 既有的物件沒有所有權部
    const second = String(++building);
    const first = await applied(orgA, partyA, second);
    expect((await decideWith(orgA, first.itemId, null)).outcome).toBe('verified');
    const later = await applied(orgC, partyC, second);
    expect(await precheckWith(later.itemId, twoHalves(2))).toBe('held');
  });

  it('偵測回 clear，但判定時鎖內重算的結果不同：以鎖內的為準', async () => {
    // 兩個申請都還在核對。偵測時沒有已成立的物件，回 clear
    const buildingNo = String(++building);
    const a = await applied(orgA, partyA, buildingNo);
    const b = await applied(orgB, partyB, buildingNo);
    expect(await precheckWith(b.itemId, twoHalves(2))).toBe('clear');
    // 王先生先通過，所有權部是三人各三分之一
    expect((await decideWith(orgA, a.itemId, threeThirds(1))).outcome).toBe('verified');
    // 弟弟的所有權部是兩人各二分之一，與既有的不同：判定時改走個案，列印日期相同所以不是所有權變更
    const r = await decideWith(orgB, b.itemId, twoHalves(2));
    expect(r.outcome).toBe('held');
    expect(await ownerRows('SELECT 1 FROM registry.ownership_conflicts')).toHaveLength(1);
  });

  it('偵測回 clear，判定時所有權部與既有的相同：改走加入。兩位共有人先後通過，兩人都成為共有人', async () => {
    const buildingNo = String(++building);
    const a = await applied(orgA, partyA, buildingNo);
    const b = await applied(orgB, partyB, buildingNo);
    expect(await precheckWith(a.itemId, twoHalves(1))).toBe('clear');
    expect(await precheckWith(b.itemId, twoHalves(2))).toBe('clear');
    expect((await decideWith(orgA, a.itemId, twoHalves(1))).outcome).toBe('verified');
    expect((await decideWith(orgB, b.itemId, twoHalves(2))).outcome).toBe('verified');
    expect((await ownerRows('SELECT org_id FROM registry.holdings ORDER BY row_no')).map((r) => r.org_id)).toEqual([orgA, orgB]);
    expect((await ownerRows('SELECT count(*)::int AS n FROM registry.anchors WHERE established_at IS NOT NULL'))[0].n).toBe(1);
  });

  it('兩位共有人填了同一列：後判定的開個案，不以唯一索引的錯誤結束', async () => {
    const buildingNo = String(++building);
    const a = await applied(orgA, partyA, buildingNo);
    const b = await applied(orgB, partyB, buildingNo);
    expect((await decideWith(orgA, a.itemId, twoHalves(1))).outcome).toBe('verified');
    const r = await decideWith(orgB, b.itemId, twoHalves(1));
    expect(r.outcome).toBe('held');
    expect(await ownerRows('SELECT count(*)::int AS n FROM registry.verified_ownership_keys')).toEqual([{ n: 1 }]);
  });
});

describe('不洩漏：王先生的每一個回應，在弟弟加入之前與之後逐位元相同', () => {
  it('物件、錨點、單位、所有權部、對應列、通知、節點、送件、稽核鏈都不變', async () => {
    const { a, buildingNo } = await wangEstablished();
    const before = await everythingSeenBy(orgA, partyA, a.unitId);
    expect(before.roster).toHaveLength(2);
    expect(before.audit.length).toBeGreaterThan(0);

    // 弟弟申請、偵測、判定通過，全程王先生的組織沒有被碰到
    const b = await applied(orgB, partyB, buildingNo);
    expect(await everythingSeenBy(orgA, partyA, a.unitId)).toEqual(before);
    expect(await precheckWith(b.itemId, twoHalves(2))).toBe('clear');
    expect(await everythingSeenBy(orgA, partyA, a.unitId)).toEqual(before);
    expect((await decideWith(orgB, b.itemId, twoHalves(2))).outcome).toBe('verified');

    const after = await everythingSeenBy(orgA, partyA, a.unitId);
    expect(after).toEqual(before);
    expect(JSON.stringify(after)).toBe(JSON.stringify(before));
    // 沒有任何通知寫進王先生的組織
    expect(after.notifications).toEqual(before.notifications);
  });

  it('弟弟被個案擋住（不是加入）時，王先生的回應同樣不變', async () => {
    const { a, buildingNo } = await wangEstablished();
    const before = await everythingSeenBy(orgA, partyA, a.unitId);
    const c = await applied(orgC, partyC, buildingNo);
    const chen: RosterInput = { printed_on: '2026-11-01', ownership_type: 'sole', rows: [{ registration_seq: null, holder_masked: '陳○生', share_num: null, share_den: null, is_applicant: true }] };
    expect(await precheckWith(c.itemId, chen)).toBe('held');
    expect(await everythingSeenBy(orgA, partyA, a.unitId)).toEqual(before);
  });

  it('加入的一方：登錄方的鏈與規則 1 一樣，只多營運者的存取事件，偵測與預覽不進他的組織', async () => {
    const { buildingNo } = await wangEstablished();
    const b = await applied(orgB, partyB, buildingNo);
    const base = await auditCount(orgB);
    await precheckWith(b.itemId, twoHalves(2));
    await asPlatform((tx) => tx.query('SELECT registry.preview_ownership_outcome($1, true, true, $2, $3::jsonb)', [b.itemId, '王○華', JSON.stringify(twoHalves(2))]));
    expect(await auditCount(orgB)).toBe(base);
    await decideWith(orgB, b.itemId, twoHalves(2));
    // 與王先生通過時相同：營運者進入組織的存取事件。沒有任何事件提到別的組織
    const events = await asMember(orgB, partyB, async (tx) => (await tx.query<Row>('SELECT action, payload FROM audit.events ORDER BY seq')).rows);
    expect(JSON.stringify(events)).not.toContain(orgA);
    expect(JSON.stringify(events)).not.toContain(partyA);
  });

  it('弟弟看到的所有權部只有他自己謄本上已有的資料，回應不含任何 ID', async () => {
    const { a, buildingNo } = await wangEstablished();
    const b = await applied(orgB, partyB, buildingNo);
    await decideWith(orgB, b.itemId, twoHalves(2));
    const rows = await readRoster(orgB, partyB, b.unitId);
    expect(Object.keys(rows[0]).sort()).toEqual(
      ['cause_occurred_on', 'holder_masked', 'is_mine', 'ownership_type', 'printed_on', 'recorded', 'registered_on', 'registration_reason', 'registration_reason_other', 'registration_seq', 'row_count', 'row_no', 'share_den', 'share_num', 'share_presumed'].sort(),
    );
    // 弟弟的謄本與王先生的相同，所以內容與王先生讀到的逐欄相同，只有 is_mine 不同
    const wang = await readRoster(orgA, partyA, a.unitId);
    const withoutMine = (list: Row[]) =>
      list.map((r) => {
        const copy = { ...r };
        delete copy.is_mine;
        return copy;
      });
    expect(withoutMine(rows)).toEqual(withoutMine(wang));
    const text = JSON.stringify(rows);
    for (const id of [orgA, orgB, partyA, partyB, operatorId, a.nodeId, b.nodeId, a.anchorId, b.anchorId, a.itemId, b.itemId]) expect(text).not.toContain(id);
  });

  it('業者（只有營運資料列）在加入前後都讀不到所有權部', async () => {
    const { a, buildingNo } = await wangEstablished();
    // 在別人的單位上放一列營運資料：app_rw 不能這樣寫（properties_a_origin_guard），改用 app_owner 進入組織脈絡寫入
    await asRole(db, 'app_owner', async () => {
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [orgC]);
      try {
        await db.query(`INSERT INTO org.properties (id, org_id, rental_unit_id, name, address) VALUES ($1, $2, $3, '營運資料', '某地址')`, [newUlid(), orgC, a.unitId]);
      } finally {
        await db.query(`SELECT set_config('app.org_id', '', false)`);
      }
    });
    expect(await readRoster(orgC, partyC, a.unitId)).toEqual([]);
    const b = await applied(orgB, partyB, buildingNo);
    await decideWith(orgB, b.itemId, twoHalves(2));
    expect(await readRoster(orgC, partyC, a.unitId)).toEqual([]);
    expect(await readRoster(orgC, partyC, b.unitId)).toEqual([]);
  });
});

describe('共有人各自的營運資料互相讀不到', () => {
  it('弟弟加入後，兩人各自的物件列、自訂名稱與備註互相看不到', async () => {
    const { a, buildingNo } = await wangEstablished();
    await asMember(orgA, partyA, (tx) => tx.query(`UPDATE org.properties SET name = '王先生的自訂名稱', note = '王先生的內部備註' WHERE rental_unit_id = $1`, [a.unitId]));
    const b = await applied(orgB, partyB, buildingNo);
    await decideWith(orgB, b.itemId, twoHalves(2));
    await asMember(orgB, partyB, (tx) => tx.query(`UPDATE org.properties SET name = '弟弟的自訂名稱', note = '弟弟的內部備註' WHERE rental_unit_id = $1`, [b.unitId]));
    const seenByA = await asMember(orgA, partyA, async (tx) => (await tx.query<Row>('SELECT name, note FROM org.properties')).rows);
    const seenByB = await asMember(orgB, partyB, async (tx) => (await tx.query<Row>('SELECT name, note FROM org.properties')).rows);
    expect(seenByA).toEqual([{ name: '王先生的自訂名稱', note: '王先生的內部備註' }]);
    expect(seenByB).toEqual([{ name: '弟弟的自訂名稱', note: '弟弟的內部備註' }]);
  });
});
