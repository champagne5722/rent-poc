import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import seedJson from '../registry/section-code/seed.json';
import type { SectionCodeSeed } from '../registry/section-code/types';
import { PLATFORM_ORG_ID } from '../auth/config';
import { threeThirds, twoHalves } from '../ownership/outcome-cases';
import type { RosterInput } from '../ownership/roster';
import { pgDriver } from './drivers';
import { createPgTestDatabase, type PgTestDatabase } from './pg-database-kit';
import { newUlid } from './ulid';
import { createWithTx, type OrgTx, type WithTx } from './with-tx';

// MIL-225 資料段一：加入為共有人在真實 PostgreSQL 上的行為。
// PGlite 只有一條連線，測不到同時通過。這裡讓多位共有人的核對同時送出，確認：
//   1. 沒有任何一方以唯一索引的錯誤結束。
//   2. 兩人都成為共有人，或其中一人走個案。
//   3. 一個鍵只有一筆已成立的物件，每個已驗證的節點恰好有一筆活的對應。
// 只在有 TEST_DATABASE_URL 時執行，說明見 pg-integration.test.ts。
// 流程與審核台相同：先在平台脈絡偵測，再進登錄方的組織判定。

const adminUrl = process.env.TEST_DATABASE_URL;
const seed = seedJson as SectionCodeSeed;
const plain = seed.sections.find((s) => !s.canceled && s.aliasTownCodes.length === 0)!;
const k = { city: plain.cityCode, town: plain.townCode, section: plain.code };

const applicantMasked = (roster: RosterInput) => roster.rows.find((r) => r.is_applicant)!.holder_masked;

describe.skipIf(!adminUrl)('加入為共有人（真實 PostgreSQL）', () => {
  let dbh: PgTestDatabase;
  let withTx: WithTx;
  const operatorId = newUlid();
  const orgs = [newUlid(), newUlid(), newUlid()];
  const parties = [newUlid(), newUlid(), newUlid()];

  beforeAll(async () => {
    dbh = await createPgTestDatabase(adminUrl!, 12);
    withTx = createWithTx(pgDriver(dbh.pool));
    await dbh.owner.query(`INSERT INTO control.orgs (id, name, kind) VALUES ($1, '甲', 'owner'), ($2, '乙', 'owner'), ($3, '丙', 'owner')`, orgs);
    for (const [i, partyId] of parties.entries()) {
      await dbh.owner.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, $3)`, [partyId, `${partyId.toLowerCase()}@example.com`, `成員${i}`]);
    }
    const opParty = newUlid();
    await dbh.owner.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'op@example.com', '營運者')`, [opParty]);
    await dbh.owner.query(`INSERT INTO control.users (id, party_id) VALUES ($1, $2)`, [operatorId, opParty]);
    await dbh.owner.query(`INSERT INTO control.org_memberships (id, org_id, user_id, role) VALUES ($1, $2, $3, 'admin')`, [newUlid(), PLATFORM_ORG_ID, operatorId]);
  });

  afterAll(async () => {
    await dbh?.close();
  });

  const asMember = <T>(i: number, fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: orgs[i], partyId: parties[i] }, fn);
  const asOperatorIn = <T>(orgId: string, ticket: string, fn: (tx: OrgTx) => Promise<T>) =>
    withTx({ kind: 'operator', operatorId, orgId, ticketId: ticket }, (tx) => fn(tx as OrgTx));

  /** 組織 i 登錄鍵並送件。 */
  async function submitted(i: number, building: string) {
    const anchorId = newUlid();
    const unitId = newUlid();
    await asMember(i, async (tx) => {
      await tx.query('SELECT * FROM registry.create_pending_anchor($1, $2, $3)', [anchorId, unitId, '某地址']);
      await tx.query('INSERT INTO org.properties (id, org_id, rental_unit_id, name, address) VALUES ($1, $2, $3, $4, $5)', [newUlid(), orgs[i], unitId, '物件', '某地址']);
      await tx.query('SELECT * FROM registry.assign_anchor_key($1, $2, $3, $4, $5, NULL, $6)', [anchorId, k.city, k.town, k.section, building, newUlid()]);
    });
    const itemId = newUlid();
    const subId = newUlid();
    const { rows } = await asMember(i, (tx) =>
      tx.query<{ node_id: string }>('SELECT * FROM registry.submit_ownership_transcript($1, $2, $3, $4, $5, $6, false, NULL, NULL, NULL, NULL, $7, $8, 1, $9, $10)', [
        anchorId,
        newUlid(),
        subId,
        itemId,
        '王大明',
        new Date('2026-11-09T00:00:00Z'),
        `org/${orgs[i]}/transcripts/${subId}.pdf`,
        'a'.repeat(64),
        'application/pdf',
        'x.pdf',
      ]),
    );
    return { itemId, nodeId: rows[0].node_id, anchorId, unitId };
  }

  /** 與審核台的流程相同：平台脈絡偵測，clear 才進登錄方的組織判定。回 verified、failed 或 held。 */
  async function flow(i: number, itemId: string, roster: RosterInput): Promise<string> {
    const masked = applicantMasked(roster);
    const pre = await asOperatorIn(PLATFORM_ORG_ID, `desk:precheck:${itemId}`, async (tx) => {
      const { rows } = await tx.query<{ r: string }>('SELECT registry.precheck_ownership_conflict($1, true, true, $2, $3, $4, $5::jsonb) AS r', [itemId, masked, '相符', newUlid(), JSON.stringify(roster)]);
      return rows[0].r;
    });
    if (pre === 'held') return 'held';
    return asOperatorIn(orgs[i], `desk:decide:${itemId}`, async (tx) => {
      const { rows } = await tx.query<{ outcome: string }>('SELECT * FROM registry.decide_ownership_check($1, true, true, $2, $3, $4, $5::jsonb)', [itemId, masked, '相符', newUlid(), JSON.stringify(roster)]);
      return rows[0].outcome;
    });
  }

  const read = (i: number, unitId: string) =>
    asMember(i, async (tx) => (await tx.query<{ row_no: number; is_mine: boolean }>('SELECT row_no, is_mine FROM registry.get_ownership_roster($1) ORDER BY row_no', [unitId])).rows);

  /** 一個鍵上的不變量：已成立的物件只有一個，每個已驗證的鍵剛好有一筆活的對應，活的對應沒有兩個佔同一列或同一個組織。 */
  async function assertInvariants(building: string, nodeIds: string[]) {
    const key = building.padStart(5, '0');
    const keys = (await dbh.owner.query<{ node_id: string; coexist_roster_id: string | null; coexist_conflict_id: string | null }>(
      `SELECT node_id, coexist_roster_id, coexist_conflict_id FROM registry.verified_ownership_keys WHERE building_no = $1`, [key])).rows;
    expect(keys.map((r) => r.node_id).every((n) => nodeIds.includes(n))).toBe(true);
    if (keys.length > 1) for (const r of keys) expect(r.coexist_roster_id ?? r.coexist_conflict_id).not.toBeNull();
    const links = (await dbh.owner.query<{ roster_id: string; row_no: number; org_id: string; node_id: string }>(
      `SELECT k.roster_id, k.row_no, k.org_id, k.node_id FROM registry.ownership_roster_links k WHERE k.node_id = ANY($1)`, [nodeIds])).rows;
    // 每個已驗證的鍵剛好一筆對應
    for (const r of keys) expect(links.filter((l) => l.node_id === r.node_id)).toHaveLength(1);
    expect(new Set(links.map((l) => `${l.roster_id}/${l.row_no}`)).size).toBe(links.length);
    expect(new Set(links.map((l) => `${l.roster_id}/${l.org_id}`)).size).toBe(links.length);
    const established = (await dbh.owner.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM registry.anchors WHERE established_at IS NOT NULL AND building_no = $1`, [key])).rows[0].n;
    expect(Number(established)).toBe(1);
  }

  it('兩位共有人同時通過：兩人都成為共有人，沒有唯一索引的錯誤', async () => {
    const a = await submitted(0, '9101');
    const b = await submitted(1, '9101');
    const results = await Promise.all([flow(0, a.itemId, twoHalves(1)), flow(1, b.itemId, twoHalves(2))]);
    expect(results).toEqual(['verified', 'verified']);
    await assertInvariants('9101', [a.nodeId, b.nodeId]);
    const rosters = (await dbh.owner.query('SELECT 1 FROM registry.ownership_rosters WHERE source_node_id = ANY($1)', [[a.nodeId, b.nodeId]])).rows;
    expect(rosters).toHaveLength(1);
    expect(await read(0, a.unitId)).toEqual([{ row_no: 1, is_mine: true }, { row_no: 2, is_mine: false }]);
    expect(await read(1, b.unitId)).toEqual([{ row_no: 1, is_mine: false }, { row_no: 2, is_mine: true }]);
  });

  it('兩位共有人同時通過，對調順序：結果相同', async () => {
    const a = await submitted(0, '9102');
    const b = await submitted(1, '9102');
    const results = await Promise.all([flow(1, b.itemId, twoHalves(2)), flow(0, a.itemId, twoHalves(1))]);
    expect(results).toEqual(['verified', 'verified']);
    await assertInvariants('9102', [a.nodeId, b.nodeId]);
  });

  it('三位共有人同時通過：三人都成為共有人', async () => {
    const a = await submitted(0, '9103');
    const b = await submitted(1, '9103');
    const c = await submitted(2, '9103');
    const results = await Promise.all([flow(0, a.itemId, threeThirds(1)), flow(1, b.itemId, threeThirds(2)), flow(2, c.itemId, threeThirds(3))]);
    expect(results).toEqual(['verified', 'verified', 'verified']);
    await assertInvariants('9103', [a.nodeId, b.nodeId, c.nodeId]);
    expect((await dbh.owner.query('SELECT 1 FROM registry.ownership_roster_links WHERE node_id = ANY($1)', [[a.nodeId, b.nodeId, c.nodeId]])).rows).toHaveLength(3);
  });

  it('兩人同時主張同一列：一人通過，另一人走個案，不以唯一索引的錯誤結束', async () => {
    const a = await submitted(0, '9104');
    const b = await submitted(1, '9104');
    const results = await Promise.all([flow(0, a.itemId, twoHalves(1)), flow(1, b.itemId, twoHalves(1))]);
    expect([...results].sort()).toEqual(['held', 'verified']);
    await assertInvariants('9104', [a.nodeId, b.nodeId]);
    expect((await dbh.owner.query('SELECT 1 FROM registry.ownership_conflicts WHERE later_node_id = ANY($1)', [[a.nodeId, b.nodeId]])).rows).toHaveLength(1);
  });

  it('三方同時通過，其中一方的謄本不同而且列印日期比較舊：不丟錯，不變量成立（較新的是規則 3，見 ownership-change.pg.test.ts）', async () => {
    const a = await submitted(0, '9105');
    const b = await submitted(1, '9105');
    const c = await submitted(2, '9105');
    const chen: RosterInput = { printed_on: '2026-11-01', ownership_type: 'sole', rows: [{ registration_seq: '0001', holder_masked: '陳○生', share_num: null, share_den: null, is_applicant: true }] };
    const results = await Promise.all([flow(0, a.itemId, twoHalves(1)), flow(1, b.itemId, twoHalves(2)), flow(2, c.itemId, chen)]);
    // 陳先生若最先通過（物件還沒成立，規則 1），之後王先生與弟弟的謄本比他新而且不同，是規則 3，沒有第二道確認時回 needs_confirmation，什麼都不寫
    expect(results.every((r) => r === 'verified' || r === 'held' || r === 'needs_confirmation')).toBe(true);
    expect(results.filter((r) => r === 'verified').length).toBeGreaterThanOrEqual(1);
    const nodeIds = [a.nodeId, b.nodeId, c.nodeId];
    await assertInvariants('9105', nodeIds);
    const keys = (await dbh.owner.query('SELECT 1 FROM registry.verified_ownership_keys WHERE node_id = ANY($1)', [nodeIds])).rows;
    expect(keys).toHaveLength(results.filter((r) => r === 'verified').length);
  });

  it('王先生先通過，弟弟之後再通過：真實 RLS 下 is_mine 與讀取都正確', async () => {
    const a = await submitted(0, '9106');
    expect(await flow(0, a.itemId, twoHalves(1))).toBe('verified');
    const before = await read(0, a.unitId);
    const b = await submitted(1, '9106');
    expect(await read(1, b.unitId)).toEqual([]);
    expect(await flow(1, b.itemId, twoHalves(2))).toBe('verified');
    expect(await read(0, a.unitId)).toEqual(before);
    expect(await read(1, b.unitId)).toEqual([{ row_no: 1, is_mine: false }, { row_no: 2, is_mine: true }]);
    // 沒有權限的組織仍然讀不到
    expect(await read(2, a.unitId)).toEqual([]);
    await assertInvariants('9106', [a.nodeId, b.nodeId]);
  });
});
