import type { PGliteInterface } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import seedJson from '../registry/section-code/seed.json';
import type { SectionCodeSeed } from '../registry/section-code/types';
import { PLATFORM_ORG_ID } from '../auth/config';
import { OUTCOME_CASES, withApplicant, type OutcomeCase } from '../ownership/outcome-cases';
import type { RosterInput } from '../ownership/roster';
import { pgliteDriver } from './drivers';
import { asRole, createTestDb, type TestDb } from './test-harness';
import { newUlid } from './ulid';
import { createWithTx, type OrgTx, type WithTx } from './with-tx';

// MIL-225 資料段一：結果判定函式與它依賴的約束（migration 0072_ownership_rosters）。
// 同一份案例表（outcome-cases.ts）與 TypeScript 的 classifyOwnershipOutcome 對照。
// 兩位共有人加入的流程、不洩漏與並發在 ownership-join.test.ts。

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
const outsiderId = newUlid();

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
      [newUlid(), outsiderId, '外人'],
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
const asOperatorIn = <T>(orgId: string, ticket: string, fn: (tx: OrgTx) => Promise<T>, id = operatorId) =>
  withTx({ kind: 'operator', operatorId: id, orgId, ticketId: ticket }, (tx) => fn(tx as OrgTx));
const asPlatform = <T>(fn: (tx: OrgTx) => Promise<T>, id = operatorId) => asOperatorIn(PLATFORM_ORG_ID, 'desk:test', fn, id);

// ---------------------------------------------------------------------------
// 資料準備

let building = 3000;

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

async function setKey(orgId: string, partyId: string, anchorId: string, buildingNo: string) {
  await withTx({ kind: 'org', orgId, partyId }, (tx) =>
    tx.query('SELECT * FROM registry.assign_anchor_key($1, $2, $3, $4, $5, NULL, $6)', [anchorId, k.city, k.town, k.section, buildingNo, newUlid()]),
  );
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

async function applied(orgId: string, partyId: string, buildingNo: string) {
  const p = await createProperty(orgId, partyId);
  await setKey(orgId, partyId, p.anchorId, buildingNo);
  const s = await submit(orgId, partyId, p.anchorId);
  return { ...p, ...s, buildingNo };
}

const applicantMasked = (roster: RosterInput | null) => roster?.rows.find((r) => r.is_applicant)?.holder_masked ?? '王○明';

type DecideRow = { outcome: string; node_id: string | null; property_id: string | null; status: string | null };

function decideWith(orgId: string, itemId: string, roster: RosterInput | null) {
  return asOperatorIn(orgId, `desk:decide:${itemId}`, async (tx) => {
    const { rows } = await tx.query<DecideRow>('SELECT * FROM registry.decide_ownership_check($1, true, true, $2, $3, $4, $5::jsonb)', [
      itemId,
      applicantMasked(roster),
      '謄本相符',
      newUlid(),
      roster ? JSON.stringify(roster) : null,
    ]);
    return rows[0];
  });
}

const lapse = (orgId: string, nodeId: string) =>
  owner(async () => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [orgId]);
    await db.query('SELECT registry.lapse_ownership_node($1)', [nodeId]);
    await db.query(`SELECT set_config('app.org_id', '', false)`);
  });

// ---------------------------------------------------------------------------

describe('classify_ownership_outcome：與 TypeScript 的共用案例逐案相同', () => {
  async function run(c: OutcomeCase) {
    const buildingNo = String(++building);
    let first: Awaited<ReturnType<typeof applied>> | null = null;
    let joinedNode: string | null = null;

    if (c.existing) {
      first = await applied(orgA, partyA, buildingNo);
      expect((await decideWith(orgA, first.itemId, c.existing.roster)).outcome).toBe('verified');
      if (c.existing.joined) {
        const j = c.existing.joined;
        const second = await applied(orgB, partyB, buildingNo);
        const joinRoster = withApplicant(c.existing.roster!, j.row);
        expect((await decideWith(orgB, second.itemId, joinRoster)).outcome).toBe('verified');
        joinedNode = second.nodeId;
        if (j.state === 'lapsed') await lapse(orgB, second.nodeId);
      }
    }

    const claimant = await applied(orgC, partyC, buildingNo);
    const claimantOrg = c.existing?.joined?.claimant ? orgB : orgC;
    const item = (await ownerRows(`SELECT payload -> 'claimed_key' AS key FROM registry.review_items WHERE id = $1`, [claimant.itemId]))[0];
    const key = item.key as Record<string, string>;
    const masked = applicantMasked(c.incoming);
    const normalized = c.incoming
      ? (await ownerRows('SELECT registry.normalize_ownership_roster($1::jsonb, $2) AS r', [JSON.stringify(c.incoming), masked]))[0].r
      : null;

    const before = await counts();
    const [r] = await ownerRows('SELECT * FROM registry.classify_ownership_outcome($1, $2, $3, $4, $5, $6, $7::jsonb)', [
      claimantOrg,
      key.city_code,
      key.town_code,
      key.section_code,
      key.building_no,
      key.sub_no,
      normalized ? JSON.stringify(normalized) : null,
    ]);
    expect(await counts()).toEqual(before);

    const preview =
      claimantOrg === orgC
        ? await asPlatform(async (tx) => (await tx.query<{ r: { outcome: string } | null }>('SELECT registry.preview_ownership_outcome($1, true, true, $2, $3::jsonb) AS r', [claimant.itemId, masked, c.incoming ? JSON.stringify(c.incoming) : null])).rows[0].r?.outcome)
        : null;
    return { r, first, joinedNode, preview, claimantOrg };
  }

  const counts = async () =>
    (await ownerRows(
      `SELECT (SELECT count(*) FROM registry.ownership_decisions) AS decisions, (SELECT count(*) FROM registry.verified_ownership_keys) AS keys,
              (SELECT count(*) FROM registry.holdings) AS links, (SELECT count(*) FROM registry.ownership_rosters) AS rosters,
              (SELECT count(*) FROM registry.ownership_conflicts) AS conflicts, (SELECT count(*) FROM registry.ownership_roster_drafts) AS drafts`,
    ))[0];

  it.each(OUTCOME_CASES.map((c) => [c.name, c] as const))('%s', async (_name, c) => {
    const { r, first, preview, claimantOrg } = await run(c);
    expect(r.outcome).toBe(c.expected);
    if (c.expected === 'join') {
      expect(r.matched_row_no).toBe(c.applicantRow);
      expect(r.matched_roster_id).toEqual(expect.any(String));
      expect(r.survivor_anchor_id).toBe(first!.anchorId);
    } else {
      expect(r.matched_row_no).toBeNull();
      // 規則 3 回舊的所有權部（要被取代的那一份），其他結果是 NULL（MIL-225 資料段二）
      if (c.expected === 'ownership_change') expect(r.matched_roster_id).toEqual(expect.any(String));
      else expect(r.matched_roster_id).toBeNull();
    }
    if (c.expected === 'establish') {
      expect(r.earlier_node_id).toBeNull();
    } else {
      expect(r.earlier_node_id).toBe(first!.nodeId);
    }
    // 預覽函式與判定函式回同一個結果（申請人是丙時才能比：預覽用審核項目自己的組織）
    if (claimantOrg === orgC) expect(preview).toBe(c.expected);
  });
});

describe('verified_ownership_keys：並存標記與守門觸發器', () => {
  async function establishedWithRoster() {
    const a = await applied(orgA, partyA, String(++building));
    const roster: RosterInput = {
      printed_on: '2026-11-20',
      ownership_type: 'common',
      rows: [
        { registration_seq: '0001', holder_masked: '王○明', share_num: 1, share_den: 2, is_applicant: true },
        { registration_seq: '0002', holder_masked: '王○華', share_num: 1, share_den: 2, is_applicant: false },
      ],
    };
    expect((await decideWith(orgA, a.itemId, roster)).outcome).toBe('verified');
    const rosterId = (await ownerRows('SELECT id FROM registry.ownership_rosters WHERE anchor_id = $1', [a.anchorId]))[0].id as string;
    return { a, rosterId };
  }

  const insertKey = (nodeId: string, orgId: string, anchorId: string, buildingNo: string, markers: { roster?: string | null; conflict?: string | null } = {}) =>
    owner(() =>
      db.query(
        `INSERT INTO registry.verified_ownership_keys (node_id, org_id, anchor_id, city_code, town_code, section_code, building_no, sub_no, coexist_roster_id, coexist_conflict_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, '000', $8, $9)`,
        [nodeId, orgId, anchorId, k.city, k.town, k.section, buildingNo, markers.roster ?? null, markers.conflict ?? null],
      ),
    );

  it('有 coexist_roster_id 的列可以與同一個鍵的列並存', async () => {
    const { a, rosterId } = await establishedWithRoster();
    const key = (await ownerRows('SELECT building_no FROM registry.verified_ownership_keys WHERE node_id = $1', [a.nodeId]))[0].building_no as string;
    await insertKey(newUlid(), orgB, a.anchorId, key, { roster: rosterId });
    expect(await ownerRows('SELECT 1 FROM registry.verified_ownership_keys WHERE building_no = $1', [key])).toHaveLength(2);
  });

  it('沒有標記的列，同一個鍵已有別的列時被擋下', async () => {
    const { a } = await establishedWithRoster();
    const key = (await ownerRows('SELECT building_no FROM registry.verified_ownership_keys WHERE node_id = $1', [a.nodeId]))[0].building_no as string;
    await expect(insertKey(newUlid(), orgB, a.anchorId, key)).rejects.toThrow(/必須有營運者的並存決定/);
  });

  it('標記指向的所有權部，錨點的鍵必須與這一列相同', async () => {
    const { a, rosterId } = await establishedWithRoster();
    await expect(insertKey(newUlid(), orgB, a.anchorId, '99999', { roster: rosterId })).rejects.toThrow(/錨點與這一列的鍵相同/);
  });

  it('標記指向不存在的所有權部：外鍵擋下', async () => {
    const { a } = await establishedWithRoster();
    const key = (await ownerRows('SELECT building_no FROM registry.verified_ownership_keys WHERE node_id = $1', [a.nodeId]))[0].building_no as string;
    await expect(insertKey(newUlid(), orgB, a.anchorId, key, { roster: newUlid() })).rejects.toThrow(/並存的標記必須指向一份所有權部/);
    // 守門觸發器先擋。外鍵是第二道
    const [fk] = await ownerRows(`SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'verified_ownership_keys_coexist_roster_id_fkey'`);
    expect(fk.def).toMatch(/REFERENCES registry\.ownership_rosters\(id\)/);
  });

  it('一列最多一種標記', async () => {
    const { a, rosterId } = await establishedWithRoster();
    const key = (await ownerRows('SELECT building_no FROM registry.verified_ownership_keys WHERE node_id = $1', [a.nodeId]))[0].building_no as string;
    await expect(insertKey(newUlid(), orgB, a.anchorId, key, { roster: rosterId, conflict: newUlid() })).rejects.toThrow(/並存的標記必須指向/);
    // 守門觸發器先擋。CHECK 是第二道
    const [check] = await ownerRows(`SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'verified_ownership_keys_one_marker'`);
    expect(check.def).toMatch(/coexist_conflict_id IS NULL\) OR \(coexist_roster_id IS NULL/);
  });

  it('已有的標記不得修改', async () => {
    const { a, rosterId } = await establishedWithRoster();
    const key = (await ownerRows('SELECT building_no FROM registry.verified_ownership_keys WHERE node_id = $1', [a.nodeId]))[0].building_no as string;
    const node = newUlid();
    await insertKey(node, orgB, a.anchorId, key, { roster: rosterId });
    await expect(owner(() => db.query('UPDATE registry.verified_ownership_keys SET coexist_roster_id = NULL WHERE node_id = $1', [node]))).rejects.toThrow(/並存的標記不得修改/);
  });

  it('第一列補標記：UPDATE 通過守門，標記之後不能改', async () => {
    const { a, rosterId } = await establishedWithRoster();
    await owner(() => db.query('UPDATE registry.verified_ownership_keys SET coexist_roster_id = $2 WHERE node_id = $1', [a.nodeId, rosterId]));
    expect((await ownerRows('SELECT coexist_roster_id FROM registry.verified_ownership_keys WHERE node_id = $1', [a.nodeId]))[0].coexist_roster_id).toBe(rosterId);
    await expect(owner(() => db.query('UPDATE registry.verified_ownership_keys SET coexist_roster_id = NULL WHERE node_id = $1', [a.nodeId]))).rejects.toThrow(/並存的標記不得修改/);
  });

  it('唯一索引只涵蓋兩種標記都是空的列', async () => {
    const [idx] = await ownerRows(`SELECT pg_get_indexdef(i.indexrelid) AS def FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid WHERE c.relname = 'verified_ownership_keys_one_per_key'`);
    expect(idx.def).toMatch(/coexist_conflict_id IS NULL\) AND \(coexist_roster_id IS NULL\)/);
  });
});

describe('holdings：活的持有關係的唯一性', () => {
  async function twoOwners() {
    const buildingNo = String(++building);
    const a = await applied(orgA, partyA, buildingNo);
    const roster: RosterInput = {
      printed_on: '2026-11-20',
      ownership_type: 'common',
      rows: [
        { registration_seq: '0001', holder_masked: '王○明', share_num: 1, share_den: 3, is_applicant: true },
        { registration_seq: '0002', holder_masked: '王○華', share_num: 1, share_den: 3, is_applicant: false },
        { registration_seq: '0003', holder_masked: '王○珍', share_num: 1, share_den: 3, is_applicant: false },
      ],
    };
    await decideWith(orgA, a.itemId, roster);
    const b = await applied(orgB, partyB, buildingNo);
    expect((await decideWith(orgB, b.itemId, withApplicant(roster, 2))).outcome).toBe('verified');
    const rosterId = (await ownerRows('SELECT id FROM registry.ownership_rosters'))[0].id as string;
    return { a, b, rosterId, roster };
  }

  const link = (rosterId: string, rowNo: number, orgId: string, nodeId: string) =>
    owner(() => db.query('SELECT registry.record_holding($1, $2, $3, $4, NULL, false)', [rosterId, rowNo, orgId, nodeId]));

  it('一個節點在一份所有權部最多一筆對應（主鍵是 roster_id 加 node_id）', async () => {
    const { a, rosterId } = await twoOwners();
    await expect(link(rosterId, 3, orgA, a.nodeId)).rejects.toThrow(/duplicate key|unique|已有活的對應/i);
  });

  it('活的對應：同一列不能再對應別的節點', async () => {
    const { rosterId } = await twoOwners();
    await expect(link(rosterId, 1, orgC, newUlid())).rejects.toThrow(/這一列已有活的對應/);
    await expect(link(rosterId, 2, orgC, newUlid())).rejects.toThrow(/這一列已有活的對應/);
  });

  it('活的對應：同一個組織不能再對應另一列', async () => {
    const { rosterId } = await twoOwners();
    await expect(link(rosterId, 3, orgA, newUlid())).rejects.toThrow(/這個組織在這份所有權部已有活的對應/);
    await expect(link(rosterId, 3, orgB, newUlid())).rejects.toThrow(/這個組織在這份所有權部已有活的對應/);
  });

  it('節點失效後，對應還在但不算活的：同一列與同一個組織都能再對應', async () => {
    const { b, rosterId } = await twoOwners();
    await lapse(orgB, b.nodeId);
    expect(await ownerRows('SELECT node_id FROM registry.holdings WHERE roster_id = $1 AND row_no = 2', [rosterId])).toHaveLength(1);
    // 乙方的舊節點不在已驗證的鍵了：丙方可以對應第 2 列，乙方也可以再對應第 3 列
    await link(rosterId, 2, orgC, newUlid());
    await link(rosterId, 3, orgB, newUlid());
    expect(await ownerRows('SELECT node_id FROM registry.holdings WHERE roster_id = $1', [rosterId])).toHaveLength(4);
  });

  it('對應仍然只增不改', async () => {
    const { rosterId } = await twoOwners();
    await expect(owner(() => db.query('UPDATE registry.holdings SET org_id = org_id WHERE roster_id = $1', [rosterId]))).rejects.toThrow(/只增不改/);
    await expect(owner(() => db.query('DELETE FROM registry.holdings WHERE roster_id = $1', [rosterId]))).rejects.toThrow(/只增不改/);
  });
});

describe('函式授權', () => {
  it('新的內部函式 app_rw 沒有 EXECUTE，預覽函式只給 app_rw 不給 PUBLIC', async () => {
    const rows = await ownerRows(
      `SELECT p.proname, has_function_privilege('app_rw', p.oid, 'EXECUTE') AS rw, has_function_privilege('public', p.oid, 'EXECUTE') AS pub, p.prosecdef AS definer, p.proconfig
         FROM pg_proc p WHERE p.pronamespace = 'registry'::regnamespace
          AND p.proname IN ('classify_ownership_outcome', 'anchor_survivor', 'merge_anchor_into_survivor', 'guard_holding', 'preview_ownership_outcome')
        ORDER BY 1`,
    );
    expect(rows.map((r) => [r.proname, r.rw, r.pub])).toEqual([
      ['anchor_survivor', false, false],
      ['classify_ownership_outcome', false, false],
      ['guard_holding', false, false],
      ['merge_anchor_into_survivor', false, false],
      ['preview_ownership_outcome', true, false],
    ]);
    // 定義者函式都固定 search_path，pg_temp 在最後
    for (const r of rows.filter((x) => x.definer)) {
      expect((r.proconfig as string[]).find((c) => c.startsWith('search_path='))).toMatch(/pg_temp$/);
    }
  });

  it('預覽函式：組織成員、非平台成員、營運者進入組織脈絡都被拒，業者也不行', async () => {
    const a = await applied(orgA, partyA, String(++building));
    const call = (tx: OrgTx) => tx.query('SELECT registry.preview_ownership_outcome($1, true, true, $2, NULL)', [a.itemId, '王○明']);
    await expect(asMember(orgA, partyA, call)).rejects.toThrow(/只有平台營運者/);
    await expect(asMember(orgB, partyB, call)).rejects.toThrow(/只有平台營運者/);
    await expect(asPlatform(call, outsiderId)).rejects.toThrow(/只有平台營運者/);
    await expect(asOperatorIn(orgA, 'desk:x', call)).rejects.toThrow(/只有平台營運者/);
  });

  it('預覽函式：項目不存在回 NULL，已結案回 resolved，不符回 failed，不合格的所有權部丟 22023', async () => {
    const a = await applied(orgA, partyA, String(++building));
    const preview = (itemId: string, key: boolean, holder: boolean, roster: unknown) =>
      asPlatform(async (tx) => (await tx.query<{ r: { outcome: string } | null }>('SELECT registry.preview_ownership_outcome($1, $2, $3, $4, $5::jsonb) AS r', [itemId, key, holder, '王○明', roster ? JSON.stringify(roster) : null])).rows[0].r?.outcome ?? null);
    expect(await preview(newUlid(), true, true, null)).toBeNull();
    expect(await preview(a.itemId, true, false, null)).toBe('failed');
    expect(await preview(a.itemId, true, true, null)).toBe('establish');
    await expect(preview(a.itemId, true, true, { printed_on: '2026-11-20', ownership_type: 'common', rows: [{ holder_masked: '王○明', share_num: 1, share_den: 2, is_applicant: true }, { holder_masked: '王○華', share_num: 1, share_den: 3 }] })).rejects.toThrow(/合計必須等於 1/);
    await decideWith(orgA, a.itemId, null);
    expect(await preview(a.itemId, true, true, null)).toBe('resolved');
  });
});
