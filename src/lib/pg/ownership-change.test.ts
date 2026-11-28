import type { PGliteInterface } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import seedJson from '../registry/section-code/seed.json';
import type { SectionCodeSeed } from '../registry/section-code/types';
import { PLATFORM_ORG_ID } from '../auth/config';
import { withApplicant } from '../ownership/outcome-cases';
import { CHANGE_CASES, type ChangeCase } from '../ownership/ownership-change-cases';
import type { RosterInput } from '../ownership/roster';
import { pgliteDriver } from './drivers';
import { asRole, createTestDb, type TestDb } from './test-harness';
import { newUlid } from './ulid';
import { createWithTx, type OrgTx, type WithTx } from './with-tx';

// MIL-225 資料段二：規則 3（所有權變更）的資料庫函式（migration 0096）。
// 同一份案例表（ownership-change-cases.ts）與 TypeScript 的 classifyOwnershipOutcome、planOwnershipChange 對照。
// 判定、失效、通知與不洩漏的流程在本檔後半。

const seed = seedJson as SectionCodeSeed;
const plain = seed.sections.find((s) => !s.canceled && s.aliasTownCodes.length === 0)!;
const k = { city: plain.cityCode, town: plain.townCode, section: plain.code };

let testDb: TestDb;
let db: PGliteInterface;
let withTx: WithTx;
const orgA = newUlid();
const orgB = newUlid();
const orgD = newUlid();
const orgC = newUlid();
const partyA = newUlid();
const partyB = newUlid();
const partyD = newUlid();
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
    await db.query(`INSERT INTO control.orgs (id, name, kind) VALUES ($1, '甲方', 'owner'), ($2, '乙方', 'owner'), ($3, '丁方', 'owner'), ($4, '丙方', 'owner')`, [orgA, orgB, orgD, orgC]);
    for (const [partyId, userId, name] of [
      [partyA, newUlid(), '甲方成員'],
      [partyB, newUlid(), '乙方成員'],
      [partyD, newUlid(), '丁方成員'],
      [partyC, newUlid(), '丙方成員'],
      [newUlid(), operatorId, '營運者'],
    ] as const) {
      await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, $3)`, [partyId, `${partyId.toLowerCase()}@example.com`, name]);
      await db.query(`INSERT INTO control.users (id, party_id) VALUES ($1, $2)`, [userId, partyId]);
    }
    await db.query(`INSERT INTO control.org_memberships (id, org_id, user_id, role) VALUES ($1, $2, $3, 'admin')`, [newUlid(), PLATFORM_ORG_ID, operatorId]);
  });
});

const asMember = <T>(orgId: string, partyId: string, fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId, partyId }, fn);
const asOperatorIn = <T>(orgId: string, ticket: string, fn: (tx: OrgTx) => Promise<T>, id = operatorId) =>
  withTx({ kind: 'operator', operatorId: id, orgId, ticketId: ticket }, (tx) => fn(tx as OrgTx));
const asPlatform = <T>(fn: (tx: OrgTx) => Promise<T>, id = operatorId) => asOperatorIn(PLATFORM_ORG_ID, 'desk:test', fn, id);

// ---------------------------------------------------------------------------
// 資料準備

const PARTY_OF: Record<string, string> = { [orgA]: partyA, [orgB]: partyB, [orgD]: partyD, [orgC]: partyC };
let building = 5000;

async function createProperty(orgId: string) {
  return withTx({ kind: 'org', orgId, partyId: PARTY_OF[orgId] }, async (tx) => {
    const anchorId = newUlid();
    const unitId = newUlid();
    const propertyId = newUlid();
    await tx.query('SELECT * FROM registry.create_pending_anchor($1, $2, $3)', [anchorId, unitId, '某地址']);
    await tx.query('INSERT INTO org.properties (id, org_id, rental_unit_id, name, address) VALUES ($1, $2, $3, $4, $5)', [propertyId, orgId, unitId, '物件', '某地址']);
    return { anchorId, unitId, propertyId };
  });
}

async function setKey(orgId: string, anchorId: string, buildingNo: string) {
  await withTx({ kind: 'org', orgId, partyId: PARTY_OF[orgId] }, (tx) =>
    tx.query('SELECT * FROM registry.assign_anchor_key($1, $2, $3, $4, $5, NULL, $6)', [anchorId, k.city, k.town, k.section, buildingNo, newUlid()]),
  );
}

async function submit(orgId: string, anchorId: string) {
  const itemId = newUlid();
  const subId = newUlid();
  const { rows } = await withTx({ kind: 'org', orgId, partyId: PARTY_OF[orgId] }, (tx) =>
    tx.query<{ node_id: string }>(
      'SELECT * FROM registry.submit_ownership_transcript($1, $2, $3, $4, $5, $6, false, NULL, NULL, NULL, NULL, $7, $8, 1234, $9, $10)',
      [anchorId, newUlid(), subId, itemId, '王大明', new Date('2026-11-09T00:00:00Z'), `org/${orgId}/transcripts/${subId}.pdf`, 'a'.repeat(64), 'application/pdf', '謄本.pdf'],
    ),
  );
  return { itemId, subId, nodeId: rows[0].node_id };
}

async function applied(orgId: string, buildingNo: string) {
  const p = await createProperty(orgId);
  await setKey(orgId, p.anchorId, buildingNo);
  const s = await submit(orgId, p.anchorId);
  return { ...p, ...s, buildingNo, orgId };
}

type Applied = Awaited<ReturnType<typeof applied>>;

const applicantMasked = (roster: RosterInput | null) => roster?.rows.find((r) => r.is_applicant)?.holder_masked ?? '王○明';

type DecideRow = { outcome: string; node_id: string | null; property_id: string | null; status: string | null; lapsed_count?: number | null };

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

describe('規則 3 的判定與列對應：與 TypeScript 的共用案例逐案相同', () => {
  /** 甲先成立，joined 的共有人依序（乙、丁）加入，回傳舊所有權部的 ID。 */
  async function setup(c: ChangeCase, buildingNo: string) {
    const first = await applied(orgA, buildingNo);
    expect((await decideWith(orgA, first.itemId, c.existing)).outcome).toBe('verified');
    const joinedOrgs = [orgB, orgD];
    const joinedNodes = new Map<number, { orgId: string; nodeId: string }>();
    for (const [i, j] of c.joined.entries()) {
      const org = joinedOrgs[i];
      const second = await applied(org, buildingNo);
      expect((await decideWith(org, second.itemId, withApplicant(c.existing, j.row))).outcome).toBe('verified');
      joinedNodes.set(j.row, { orgId: org, nodeId: second.nodeId });
      if (j.state === 'lapsed') await lapse(org, second.nodeId);
    }
    const oldRoster = (await ownerRows('SELECT id FROM registry.ownership_rosters WHERE anchor_id = $1 ORDER BY printed_on DESC, recorded_at DESC LIMIT 1', [first.anchorId]))[0].id as string;
    return { first, joinedNodes, oldRoster };
  }

  async function run(c: ChangeCase) {
    const buildingNo = String(++building);
    const { first, joinedNodes, oldRoster } = await setup(c, buildingNo);
    const claimant = await applied(orgC, buildingNo);
    const key = (await ownerRows(`SELECT payload -> 'claimed_key' AS key FROM registry.review_items WHERE id = $1`, [claimant.itemId]))[0].key as Record<string, string>;
    const masked = applicantMasked(c.incoming);
    const normalized = (await ownerRows('SELECT registry.normalize_ownership_roster($1::jsonb, $2) AS r', [JSON.stringify(c.incoming), masked]))[0].r;
    const keyArgs = [key.city_code, key.town_code, key.section_code, key.building_no, key.sub_no];
    const [r] = await ownerRows('SELECT * FROM registry.classify_ownership_outcome($1, $2, $3, $4, $5, $6, $7::jsonb)', [orgC, ...keyArgs, JSON.stringify(normalized)]);
    const plan = await ownerRows('SELECT * FROM registry.ownership_change_plan($1, $2, $3, $4, $5, $6, $7, $8::jsonb)', [oldRoster, orgC, ...keyArgs, JSON.stringify(normalized)]);
    const preview = await asPlatform(async (tx) =>
      (await tx.query<{ r: string | null }>('SELECT registry.preview_ownership_outcome($1, true, true, $2, $3::jsonb) AS r', [claimant.itemId, masked, JSON.stringify(c.incoming)])).rows[0].r,
    );
    return { r, plan, preview, first, joinedNodes, oldRoster };
  }

  it.each(CHANGE_CASES.map((c) => [c.name, c] as const))('%s', async (_name, c) => {
    const { r, plan, preview, first, joinedNodes, oldRoster } = await run(c);
    expect(r.outcome).toBe(c.expected.outcome);
    expect(r.survivor_anchor_id).toBe(first.anchorId);
    expect(r.matched_row_no).toBeNull();
    // 預覽函式與判定函式回同一個結果
    expect(typeof preview === 'string' ? preview : (preview as unknown as { outcome: string }).outcome).toBe(c.expected.outcome);

    if (c.expected.outcome === 'ownership_change') {
      expect(r.matched_roster_id).toBe(oldRoster);
      const carry = plan.filter((p) => p.kind === 'carry').map((p) => [p.old_row_no, p.new_row_no]);
      const lapses = plan.filter((p) => p.kind === 'lapse').map((p) => p.old_row_no);
      expect(plan.filter((p) => p.kind === 'ambiguous')).toHaveLength(0);
      expect(carry.sort()).toEqual([...c.expected.carry].sort());
      expect(lapses.sort()).toEqual([...c.expected.lapse].sort());
      // 帶過去與失效的節點，是舊所有權部那一列活的對應的節點
      const founderRow = c.existing.rows.findIndex((x) => x.is_applicant) + 1;
      const nodeOfRow = (row: number) => (row === founderRow ? first.nodeId : joinedNodes.get(row)?.nodeId);
      for (const p of plan) expect(p.node_id).toBe(nodeOfRow(p.old_row_no));
      // 計畫不洩漏別的資料：每一列只有節點、組織、錨點與兩個列號
      expect(Object.keys(plan[0] ?? {}).sort()).toEqual(['anchor_id', 'kind', 'new_row_no', 'node_id', 'old_row_no', 'org_id']);
    } else {
      expect(r.matched_roster_id).toBeNull();
      // 列印日期比較新才會走到列對應：無法分辨時只回一列 ambiguous
      const newer = c.incoming.printed_on > c.existing.printed_on;
      if (newer) expect(plan.map((p) => p.kind)).toEqual(['ambiguous']);
    }
  });

  it('計算本身不寫任何表', async () => {
    const c = CHANGE_CASES[0];
    const buildingNo = String(++building);
    await setup(c, buildingNo);
    const claimant = await applied(orgC, buildingNo);
    const counts = async () =>
      (await ownerRows(
        `SELECT (SELECT count(*) FROM registry.ownership_decisions) AS decisions, (SELECT count(*) FROM registry.verified_ownership_keys) AS keys,
                (SELECT count(*) FROM registry.ownership_roster_links) AS links, (SELECT count(*) FROM registry.ownership_rosters) AS rosters,
                (SELECT count(*) FROM registry.ownership_conflicts) AS conflicts`,
      ))[0];
    const before = await counts();
    await asPlatform(async (tx) => tx.query('SELECT registry.preview_ownership_outcome($1, true, true, $2, $3::jsonb)', [claimant.itemId, applicantMasked(c.incoming), JSON.stringify(c.incoming)]));
    expect(await counts()).toEqual(before);
  });
});

describe('所有權部的對應：帶過來的標記與延遲檢查', () => {
  const twoRows: RosterInput = {
    printed_on: '2026-11-20',
    ownership_type: 'common',
    rows: [
      { registration_seq: '0001', holder_masked: '王○明', share_num: 1, share_den: 2, is_applicant: true },
      { registration_seq: '0002', holder_masked: '王○華', share_num: 1, share_den: 2, is_applicant: false },
    ],
  };

  async function founded() {
    const a = await applied(orgA, String(++building));
    expect((await decideWith(orgA, a.itemId, twoRows)).outcome).toBe('verified');
    const rosterId = (await ownerRows('SELECT id FROM registry.ownership_rosters WHERE anchor_id = $1', [a.anchorId]))[0].id as string;
    return { a, rosterId };
  }

  it('既有的對應 carried 是 false，欄位不可為空', async () => {
    const { rosterId } = await founded();
    expect((await ownerRows('SELECT carried FROM registry.ownership_roster_links WHERE roster_id = $1', [rosterId])).map((r) => r.carried)).toEqual([false]);
    const [col] = await ownerRows(
      `SELECT is_nullable, column_default FROM information_schema.columns WHERE table_schema = 'registry' AND table_name = 'ownership_roster_links' AND column_name = 'carried'`,
    );
    expect(col).toEqual({ is_nullable: 'NO', column_default: 'false' });
  });

  it('record_ownership_roster 只剩一個簽名，app_rw 與 PUBLIC 沒有 EXECUTE，固定 search_path', async () => {
    const rows = await ownerRows(
      `SELECT pg_get_function_arguments(p.oid) AS args, has_function_privilege('app_rw', p.oid, 'EXECUTE') AS rw, has_function_privilege('public', p.oid, 'EXECUTE') AS pub, p.prosecdef AS definer, p.proconfig
         FROM pg_proc p WHERE p.pronamespace = 'registry'::regnamespace AND p.proname IN ('record_ownership_roster', 'ownership_change_plan')
        ORDER BY p.proname`,
    );
    expect(rows).toHaveLength(2);
    expect(rows[1].args).toMatch(/p_stamp_link_date boolean DEFAULT false$/);
    for (const r of rows) {
      expect(r.rw).toBe(false);
      expect(r.pub).toBe(false);
      expect(r.definer).toBe(true);
      expect((r.proconfig as string[]).find((c) => c.startsWith('search_path='))).toMatch(/pg_temp$/);
    }
  });

  it('規則 1 的申請人那一筆對應沒有列印日期，也不是帶過來的', async () => {
    const { rosterId } = await founded();
    const [l] = await ownerRows('SELECT printed_on, carried FROM registry.ownership_roster_links WHERE roster_id = $1', [rosterId]);
    expect(l).toEqual({ printed_on: null, carried: false });
  });

  it('record_ownership_roster：節點不屬於這個組織，或不在存續錨點的合併鏈上，或錨點不是存續的，都被拒絕', async () => {
    const a = await applied(orgA, String(++building));
    expect((await decideWith(orgA, a.itemId, twoRows)).outcome).toBe('verified');
    const other = await applied(orgB, String(++building));
    const normalized = (await ownerRows('SELECT registry.normalize_ownership_roster($1::jsonb, $2) AS r', [JSON.stringify(twoRows), '王○明']))[0].r;
    const record = (rosterId: string, anchorId: string, nodeId: string, orgId: string) =>
      owner(async () => {
        await db.query(`SELECT set_config('app.org_id', $1, false)`, [orgId]);
        try {
          await db.query('SELECT registry.record_ownership_roster($1, $2, $3, $4, $5, $6::jsonb, $7)', [rosterId, anchorId, nodeId, orgId, newUlid(), JSON.stringify(normalized), operatorId]);
        } finally {
          await db.query(`SELECT set_config('app.org_id', '', false)`);
        }
      });
    // 乙的節點還在待驗證
    await expect(record(newUlid(), other.anchorId, other.nodeId, orgB)).rejects.toThrow(/已驗證節點/);
    // 甲的節點記在乙的錨點：存續錨點不同
    await expect(record(newUlid(), other.anchorId, a.nodeId, orgA)).rejects.toThrow(/已驗證節點/);
    // 錨點已併入別的錨點：不是存續的
    await owner(() => db.query(`UPDATE registry.anchors SET status = 'merged', merged_into_id = $2 WHERE id = $1`, [other.anchorId, a.anchorId]));
    await expect(record(newUlid(), other.anchorId, a.nodeId, orgA)).rejects.toThrow(/存續的錨點/);
  });
});
