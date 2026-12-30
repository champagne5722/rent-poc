import type { PGliteInterface } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import seedJson from '../registry/section-code/seed.json';
import type { SectionCodeSeed } from '../registry/section-code/types';
import { PLATFORM_ORG_ID } from '../auth/config';
import { LAPSED_NOTIFICATION } from '../ownership/messages';
import { HALF, row, roster as makeRoster, twoHalves, withApplicant } from '../ownership/outcome-cases';
import { CHANGE_CASES, type ChangeCase } from '../ownership/ownership-change-cases';
import type { RosterInput } from '../ownership/roster';
import { pgliteDriver } from './drivers';
import { asRole, createTestDb, type TestDb } from './test-harness';
import { newUlid } from './ulid';
import { createWithTx, type OrgTx, type WithTx } from './with-tx';

// MIL-225 資料段二：規則 3（所有權變更）的資料庫函式（migration 0072_ownership_rosters）。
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
    await db.query(`INSERT INTO control.orgs (id, name) VALUES ($1, '甲方'), ($2, '乙方'), ($3, '丁方'), ($4, '丙方')`, [orgA, orgB, orgD, orgC]);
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
    // 各方的成員在自己的組織裡：動資料的交易會確認（議題 #1789）
    for (const [orgId, partyId] of Object.entries(PARTY_OF)) {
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
                (SELECT count(*) FROM registry.holdings) AS links, (SELECT count(*) FROM registry.ownership_rosters) AS rosters,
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
    expect((await ownerRows('SELECT carried FROM registry.holdings WHERE roster_id = $1', [rosterId])).map((r) => r.carried)).toEqual([false]);
    const [col] = await ownerRows(
      `SELECT is_nullable, column_default FROM information_schema.columns WHERE table_schema = 'registry' AND table_name = 'holdings' AND column_name = 'carried'`,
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
    const [l] = await ownerRows('SELECT printed_on, carried FROM registry.holdings WHERE roster_id = $1', [rosterId]);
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

// ---------------------------------------------------------------------------
// 流程：判定、失效、通知、不洩漏

const CHEN_BOUGHT_HALF = makeRoster('common', [row('王○明', '0001', HALF), row('陳○生', '0003', HALF, true)], '2026-11-26');
const CHEN_BOUGHT_ALL = makeRoster('sole', [row('陳○生', '0001', null, true)], '2026-11-26');

const noticeWith = (count = 50) => ({
  kind: LAPSED_NOTIFICATION.kind,
  title: LAPSED_NOTIFICATION.title,
  body: LAPSED_NOTIFICATION.body,
  ids: Array.from({ length: count }, () => newUlid()),
});

type Notice = ReturnType<typeof noticeWith> | null;

/** 判定。confirm 預設 true，通知內容預設 50 個編號（與 TypeScript 的流程相同）。 */
function decideChange(orgId: string, itemId: string, input: RosterInput, opts: { confirm?: boolean; notice?: Notice } = {}) {
  const notice = opts.notice === undefined ? noticeWith() : opts.notice;
  return asOperatorIn(orgId, `desk:decide:${itemId}`, async (tx) => {
    const { rows } = await tx.query<DecideRow>('SELECT * FROM registry.decide_ownership_check($1, true, true, $2, $3, $4, $5::jsonb, $6, $7::jsonb)', [
      itemId,
      applicantMasked(input),
      '謄本相符',
      newUlid(),
      JSON.stringify(input),
      opts.confirm ?? true,
      notice ? JSON.stringify(notice) : null,
    ]);
    return { row: rows[0], notice };
  });
}

type Preview = { outcome: string; lapsing_org_count?: number; active_case_count?: number } | null;
const previewOf = (itemId: string, input: RosterInput) =>
  asPlatform(async (tx) => {
    const r = (await tx.query<{ r: Preview }>('SELECT registry.preview_ownership_outcome($1, true, true, $2, $3::jsonb) AS r', [itemId, applicantMasked(input), JSON.stringify(input)])).rows[0].r;
    const org = (await tx.query<{ v: string }>(`SELECT current_setting('app.org_id', true) AS v`)).rows[0].v;
    return { preview: r, orgAfter: org };
  });

const readRosterAs = (orgId: string, unitId: string) =>
  asMember(orgId, PARTY_OF[orgId], async (tx) => (await tx.query<Row>('SELECT * FROM registry.get_ownership_roster($1)', [unitId])).rows);

/** 一個組織在自己的脈絡讀到的所有東西。規則 3 通過前後，留下來的共有人的這份必須逐位元相同。 */
const everythingSeenBy = (orgId: string, unitId: string) =>
  asMember(orgId, PARTY_OF[orgId], async (tx) => {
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

const eventsOf = (orgId: string) =>
  asMember(orgId, PARTY_OF[orgId], async (tx) => (await tx.query<Row>('SELECT seq, actor_type, action, object_type, object_id, payload FROM audit.events ORDER BY seq')).rows);
const platformEvents = () => asPlatform(async (tx) => (await tx.query<Row>('SELECT seq, actor_type, action, object_type, object_id, payload FROM audit.events ORDER BY seq')).rows);
const notificationsOf = (orgId: string) =>
  asMember(orgId, PARTY_OF[orgId], async (tx) => (await tx.query<Row>('SELECT id, kind, title, body, link_path, read_at FROM org.notifications ORDER BY id')).rows);

const snapshot = () =>
  ownerRows(
    `SELECT (SELECT count(*) FROM registry.ownership_decisions) AS decisions, (SELECT count(*) FROM registry.verified_ownership_keys) AS keys,
            (SELECT count(*) FROM registry.holdings) AS links, (SELECT count(*) FROM registry.ownership_rosters) AS rosters,
            (SELECT count(*) FROM registry.ownership_roster_rows) AS roster_rows, (SELECT count(*) FROM registry.ownership_conflicts) AS conflicts,
            (SELECT count(*) FROM registry.ownership_roster_drafts) AS drafts, (SELECT string_agg(status, ',' ORDER BY id) FROM registry.review_items) AS items,
            (SELECT string_agg(status || ':' || id, ',' ORDER BY id) FROM registry.anchors) AS anchors`,
  ).then((r) => r[0]);

/** 每個組織的節點。組織表有 RLS，所以逐一用各自的脈絡讀。 */
async function nodeStatuses() {
  const all: Row[] = [];
  for (const org of [orgA, orgB, orgD, orgC]) {
    all.push(...(await asMember(org, PARTY_OF[org], async (tx) => (await tx.query<Row>('SELECT id, org_id, status FROM org.ownership_nodes')).rows)));
  }
  return all.sort((x, y) => (x.id < y.id ? -1 : 1));
}

const addCase = (orgId: string, unitId: string, state: string) =>
  asMember(orgId, PARTY_OF[orgId], (tx) =>
    tx.query(`INSERT INTO org.cases (id, org_id, case_kind, state, business_type, rental_unit_id, title) VALUES ($1, $2, 'lease', $3, 'self_managed', $4, '案件')`, [newUlid(), orgId, state, unitId]),
  );

/** 王先生（甲，第 1 列）先通過，弟弟（乙，第 2 列，謄本列印日期 11-25）加入。丙是陳先生，登錄同一個建號，等營運者判定。 */
async function brotherSold() {
  const buildingNo = String(++building);
  const a = await applied(orgA, buildingNo);
  expect((await decideWith(orgA, a.itemId, twoHalves(1))).outcome).toBe('verified');
  const b = await applied(orgB, buildingNo);
  expect((await decideWith(orgB, b.itemId, twoHalves(2, '2026-11-25'))).outcome).toBe('verified');
  const c = await applied(orgC, buildingNo);
  return { a, b, c, buildingNo };
}

describe('規則 3：弟弟把二分之一賣給陳先生', () => {
  it('預覽回 ownership_change 與兩個數字，不寫任何表，不進任何組織，app.org_id 還原', async () => {
    const { b, c } = await brotherSold();
    // 弟弟有兩件進行中的案件與一件已結案的
    for (const state of ['active', 'signing', 'closed']) await addCase(orgB, b.unitId, state);
    const before = await snapshot();
    const eventsB = (await eventsOf(orgB)).length;
    const { preview, orgAfter } = await previewOf(c.itemId, CHEN_BOUGHT_HALF);
    expect(preview).toEqual({ outcome: 'ownership_change', lapsing_org_count: 1, active_case_count: 2 });
    expect(orgAfter).toBe(PLATFORM_ORG_ID);
    expect(await snapshot()).toEqual(before);
    expect((await eventsOf(orgB)).length).toBe(eventsB);
    // 預覽不洩漏任何 ID 或名稱
    expect(JSON.stringify(preview)).not.toMatch(/[0-9A-HJKMNP-TV-Z]{26}/);
  });

  it('沒有第二道確認：什麼都不寫，回 needs_confirmation', async () => {
    const { a, b, c } = await brotherSold();
    const before = await snapshot();
    const seenA = await everythingSeenBy(orgA, a.unitId);
    const seenB = await everythingSeenBy(orgB, b.unitId);
    const nodes = await nodeStatuses();
    const { row: r } = await decideChange(orgC, c.itemId, CHEN_BOUGHT_HALF, { confirm: false });
    expect(r).toMatchObject({ outcome: 'needs_confirmation', node_id: c.nodeId, property_id: null, status: 'pending_verification', lapsed_count: 0 });
    expect(await snapshot()).toEqual(before);
    expect(await everythingSeenBy(orgA, a.unitId)).toEqual(seenA);
    expect(await everythingSeenBy(orgB, b.unitId)).toEqual(seenB);
    expect(await nodeStatuses()).toEqual(nodes);
    expect((await platformEvents()).filter((e) => e.action === 'ownership.change.apply')).toEqual([]);
  });

  it('確認後：王先生留下，弟弟失效，陳先生成為共有人，物件只有一筆已成立的', async () => {
    const { a, b, c } = await brotherSold();
    const { row: r, notice } = await decideChange(orgC, c.itemId, CHEN_BOUGHT_HALF);
    expect(r).toEqual({ outcome: 'verified', node_id: c.nodeId, property_id: c.propertyId, status: 'verified', lapsed_count: 1 });

    // 節點
    const statuses = Object.fromEntries((await nodeStatuses()).map((n) => [n.id, n.status]));
    expect(statuses).toEqual({ [a.nodeId]: 'verified', [b.nodeId]: 'lapsed', [c.nodeId]: 'verified' });
    // 已驗證的鍵：弟弟的列刪除
    const rosters = await ownerRows('SELECT id, printed_on::text AS printed_on, source_node_id, row_count FROM registry.ownership_rosters ORDER BY printed_on');
    expect(rosters).toHaveLength(2);
    const [r1, r2] = rosters;
    expect(r2.source_node_id).toBe(c.nodeId);
    const keys = await ownerRows('SELECT node_id, coexist_roster_id, coexist_conflict_id FROM registry.verified_ownership_keys ORDER BY node_id');
    expect(keys.map((x) => x.node_id).sort()).toEqual([a.nodeId, c.nodeId].sort());
    // 王先生的列在弟弟加入時已標成舊的所有權部，標記不改。陳先生的列標成新的
    expect(Object.fromEntries(keys.map((x) => [x.node_id, x.coexist_roster_id]))).toEqual({ [a.nodeId]: r1.id, [c.nodeId]: r2.id });
    for (const x of keys) expect(x.coexist_conflict_id).toBeNull();
    // 對應：舊的所有權部不動。新的所有權部有王先生帶過來的一筆與陳先生自己的一筆
    const links = await ownerRows('SELECT roster_id, row_no, node_id, carried, printed_on::text AS printed_on FROM registry.holdings ORDER BY roster_id, row_no');
    expect(links.filter((l) => l.roster_id === r1.id).map((l) => [l.row_no, l.node_id, l.carried, l.printed_on])).toEqual([
      [1, a.nodeId, false, null],
      [2, b.nodeId, false, '2026-11-25'],
    ]);
    expect(links.filter((l) => l.roster_id === r2.id).map((l) => [l.row_no, l.node_id, l.carried, l.printed_on])).toEqual([
      [1, a.nodeId, true, null],
      [2, c.nodeId, false, '2026-11-26'],
    ]);
    // 持有關係的結束：弟弟的節點失效，他的持有關係結束（node_lapsed）。王先生的舊持有關係被帶到新所有權部的那一筆取代（superseded）。
    // 陳先生的持有關係沒有結束紀錄。同一位所有權人（王先生）前後兩筆指到同一位所有權人
    const endings = await ownerRows(
      `SELECT h.node_id, h.roster_id, e.reason FROM registry.holding_endings e JOIN registry.holdings h ON h.id = e.holding_id ORDER BY e.reason, h.node_id`,
    );
    expect(endings.map((x) => [x.node_id, x.roster_id, x.reason])).toEqual([
      [b.nodeId, r1.id, 'node_lapsed'],
      [a.nodeId, r1.id, 'superseded'],
    ]);
    expect((await ownerRows('SELECT roster_id, node_id FROM registry.live_holdings ORDER BY node_id')).map((x) => [x.node_id, x.roster_id]).sort()).toEqual(
      [[a.nodeId, r2.id], [c.nodeId, r2.id]].sort(),
    );
    const wang = await ownerRows('SELECT DISTINCT titleholder_id FROM registry.holdings WHERE node_id = $1', [a.nodeId]);
    expect(wang).toHaveLength(1);
    // 物件只有一筆已成立的，陳先生的錨點併入。沒有個案
    expect((await ownerRows('SELECT count(*)::int AS n FROM registry.anchors WHERE established_at IS NOT NULL'))[0].n).toBe(1);
    expect((await ownerRows('SELECT status, merged_into_id FROM registry.anchors WHERE id = $1', [c.anchorId]))[0]).toEqual({ status: 'merged', merged_into_id: a.anchorId });
    expect(await ownerRows('SELECT 1 FROM registry.ownership_conflicts')).toHaveLength(0);
    expect((await ownerRows('SELECT status, resolution FROM registry.review_items WHERE id = $1', [c.itemId]))[0]).toEqual({ status: 'resolved', resolution: 'match' });

    // 通知：弟弟收到一則固定文字，編號取自第一個。王先生與陳先生這一邊沒有失效通知
    const nb = await notificationsOf(orgB);
    expect(nb).toEqual([{ id: notice!.ids[0], kind: LAPSED_NOTIFICATION.kind, title: LAPSED_NOTIFICATION.title, body: LAPSED_NOTIFICATION.body, link_path: `/properties/${b.propertyId}`, read_at: null }]);
    expect(await notificationsOf(orgC)).toEqual([]);

    // 平台鏈：一筆事件，只記失效的節點數
    const platform = (await platformEvents()).filter((e) => e.action === 'ownership.change.apply');
    expect(platform).toEqual([expect.objectContaining({ actor_type: 'operator', object_type: 'ownership_roster', object_id: r2.id, payload: { lapsed_node_count: 1 } })]);
    expect(JSON.stringify(platform)).not.toMatch(new RegExp(`${orgA}|${orgB}|${orgC}|${a.nodeId}|${b.nodeId}`));
  });

  it('失效的組織的鏈有 operator.access 與 rental_right.revoke，工單號只含它自己的節點，不含這一邊的任何 ID', async () => {
    const { a, b, c } = await brotherSold();
    const before = (await eventsOf(orgB)).length;
    await decideChange(orgC, c.itemId, CHEN_BOUGHT_HALF);
    const events = (await eventsOf(orgB)).slice(before);
    expect(events.map((e) => e.action)).toEqual(['operator.access', 'rental_right.revoke']);
    expect(events[0]).toMatchObject({ actor_type: 'operator', payload: { ticket: `desk:lapse:${b.nodeId}` } });
    expect(events[1]).toMatchObject({ object_type: 'ownership_node', object_id: b.nodeId, payload: { outcome: 'lapsed' } });
    const text = JSON.stringify(events);
    for (const id of [orgA, orgC, a.nodeId, c.nodeId, c.itemId, c.propertyId, c.anchorId]) expect(text).not.toContain(id);
  });

  it('app.org_id 與 app.ticket_id 在函式結束後與進入前相同', async () => {
    const { c } = await brotherSold();
    const ticket = `desk:decide:${c.itemId}`;
    const seen = await asOperatorIn(orgC, ticket, async (tx) => {
      const get = async () => (await tx.query<{ org: string; ticket: string }>(`SELECT current_setting('app.org_id', true) AS org, current_setting('app.ticket_id', true) AS ticket`)).rows[0];
      const entering = await get();
      await tx.query('SELECT * FROM registry.decide_ownership_check($1, true, true, $2, $3, $4, $5::jsonb, true, $6::jsonb)', [
        c.itemId,
        '陳○生',
        '謄本相符',
        newUlid(),
        JSON.stringify(CHEN_BOUGHT_HALF),
        JSON.stringify(noticeWith()),
      ]);
      return { entering, leaving: await get() };
    });
    expect(seen.entering).toEqual({ org: orgC, ticket });
    expect(seen.leaving).toEqual(seen.entering);
  });

  it('王先生的物件、通知與稽核鏈，在陳先生登錄、預覽、通過之前與之後逐位元相同。所有權部是唯一會變的回應', async () => {
    const { a, c } = await brotherSold();
    const before = await everythingSeenBy(orgA, a.unitId);
    expect(before.roster.map((x) => [x.row_no, x.holder_masked, x.is_mine])).toEqual([
      [1, '王○明', true],
      [2, '王○華', false],
    ]);
    await previewOf(c.itemId, CHEN_BOUGHT_HALF);
    expect(await everythingSeenBy(orgA, a.unitId)).toEqual(before);
    await decideChange(orgC, c.itemId, CHEN_BOUGHT_HALF, { confirm: false });
    expect(await everythingSeenBy(orgA, a.unitId)).toEqual(before);
    await decideChange(orgC, c.itemId, CHEN_BOUGHT_HALF);
    const after = await everythingSeenBy(orgA, a.unitId);
    // 所有權部以外的每一項都逐位元相同
    const { roster: beforeRoster, ...beforeRest } = before;
    const { roster: afterRoster, ...afterRest } = after;
    expect(afterRest).toEqual(beforeRest);
    expect(JSON.stringify(afterRest)).toBe(JSON.stringify(beforeRest));
    // 沒有任何通知與稽核事件寫進王先生的組織
    expect(after.notifications).toEqual(before.notifications);
    expect(after.audit).toEqual(before.audit);
    // 所有權部：列是新的遮罩名單，自己的列仍是第 1 列，列印日期是 NULL
    expect(afterRoster.map((x) => [x.row_no, x.holder_masked, x.is_mine])).toEqual([
      [1, '王○明', true],
      [2, '陳○生', false],
    ]);
    expect(afterRoster.every((x) => x.printed_on === null)).toBe(true);
    expect(beforeRoster.every((x) => x.printed_on !== null)).toBe(true);
  });

  it('王先生讀到的所有權部不含誰交的、何時交的、別人的 ID 與列印日期', async () => {
    const { a, c } = await brotherSold();
    await decideChange(orgC, c.itemId, CHEN_BOUGHT_HALF);
    const rows = await readRosterAs(orgA, a.unitId);
    expect(rows.map((x) => [x.row_no, x.holder_masked, x.is_mine])).toEqual([
      [1, '王○明', true],
      [2, '陳○生', false],
    ]);
    // 欄位只有所有權部本身的欄位，沒有來源、時間或 ID
    expect(Object.keys(rows[0]).sort()).toEqual(
      ['cause_occurred_on', 'holder_masked', 'is_mine', 'ownership_type', 'printed_on', 'recorded', 'registered_on', 'registration_reason', 'registration_reason_other', 'registration_seq', 'row_count', 'row_no', 'share_den', 'share_num', 'share_presumed'],
    );
    const text = JSON.stringify(rows);
    for (const id of [orgC, c.nodeId, c.itemId, c.anchorId, c.unitId, c.propertyId, orgB]) expect(text).not.toContain(id);
    expect(text).not.toContain('2026-11-26');
    expect(text).not.toMatch(/[0-9A-HJKMNP-TV-Z]{26}/);
    expect(rows.every((x) => x.printed_on === null)).toBe(true);
  });

  it('規則 2（加入）不影響王先生：他的所有權部回應在弟弟加入前後逐位元相同（含列印日期）', async () => {
    const buildingNo = String(++building);
    const a = await applied(orgA, buildingNo);
    expect((await decideWith(orgA, a.itemId, twoHalves(1))).outcome).toBe('verified');
    const before = await readRosterAs(orgA, a.unitId);
    const b = await applied(orgB, buildingNo);
    expect((await decideWith(orgB, b.itemId, twoHalves(2, '2026-11-25'))).outcome).toBe('verified');
    expect(await readRosterAs(orgA, a.unitId)).toEqual(before);
    expect(before.every((x) => x.printed_on !== null)).toBe(true);
  });

  it('陳先生讀到自己謄本的內容與列印日期，自己的列是第 2 列', async () => {
    const { c } = await brotherSold();
    await decideChange(orgC, c.itemId, CHEN_BOUGHT_HALF);
    const rows = await readRosterAs(orgC, c.unitId);
    expect(rows.map((x) => [x.row_no, x.holder_masked, x.is_mine, x.recorded])).toEqual([
      [1, '王○明', false, true],
      [2, '陳○生', true, true],
    ]);
    expect(new Date(rows[0].printed_on).toISOString().slice(0, 10)).toBe('2026-11-26');
    expect(JSON.stringify(rows)).not.toContain('王○華');
  });

  it('弟弟失效後讀不到所有權部，也不能建立分租單位、送出申請，只能封存', async () => {
    const { b, c } = await brotherSold();
    await decideChange(orgC, c.itemId, CHEN_BOUGHT_HALF);
    expect(await readRosterAs(orgB, b.unitId)).toEqual([]);
    // 弟弟的錨點是加入時併入的。資料段四之後，加入的共有人在節點核對期間能新增分租單位。失效後被擋，錯誤碼與一般屋主的失效相同
    const sublet = await asMember(orgB, partyB, (tx) => tx.query('SELECT * FROM registry.create_sublet_unit($1, $2, $3)', [b.unitId, newUlid(), '房間']).then(() => 'ok', (e: { code?: string }) => e.code));
    expect(sublet).toBe('PE001');
    expect(await asMember(orgB, partyB, async (tx) => (await tx.query('SELECT * FROM registry.submittable_unit_ids($1)', [[b.unitId]])).rows)).toEqual([]);
    const rename = await asMember(orgB, partyB, (tx) => tx.query(`UPDATE org.properties SET name = '改名' WHERE rental_unit_id = $1`, [b.unitId]).then(() => 'ok', (e: { code?: string }) => e.code));
    expect(rename).toBe('PE001');
    const archive = await asMember(orgB, partyB, (tx) => tx.query(`UPDATE org.properties SET archived_at = now() WHERE rental_unit_id = $1 RETURNING id`, [b.unitId]).then((r) => r.rows.length));
    expect(archive).toBe(1);
  });

  it('先成立的一方失效（陳先生買下整間）：不能建立分租單位、不能改物件，只能封存。重新送謄本走一般的流程', async () => {
    const { a, c } = await brotherSold();
    await decideChange(orgC, c.itemId, CHEN_BOUGHT_ALL);
    const sublet = await asMember(orgA, partyA, (tx) => tx.query('SELECT * FROM registry.create_sublet_unit($1, $2, $3)', [a.unitId, newUlid(), '房間']).then(() => 'ok', (e: { code?: string }) => e.code));
    expect(sublet).toBe('PE001');
    expect(await asMember(orgA, partyA, async (tx) => (await tx.query('SELECT * FROM registry.submittable_unit_ids($1)', [[a.unitId]])).rows)).toEqual([]);
    const rename = await asMember(orgA, partyA, (tx) => tx.query(`UPDATE org.properties SET name = '改名' WHERE rental_unit_id = $1`, [a.unitId]).then(() => 'ok', (e: { code?: string }) => e.code));
    expect(rename).toBe('PE001');
    // 重新送謄本：產生新的節點與審核項目，與一般的申請相同
    const again = await submit(orgA, a.anchorId);
    expect((await ownerRows(`SELECT status FROM registry.review_items WHERE id = $1`, [again.itemId]))[0].status).toBe('open');
    expect((await nodeStatuses()).find((n) => n.id === again.nodeId)!.status).toBe('pending_verification');
  });

  it('失效的組織已建立的案件與合約不動', async () => {
    const { b, c } = await brotherSold();
    await addCase(orgB, b.unitId, 'active');
    await decideChange(orgC, c.itemId, CHEN_BOUGHT_HALF);
    expect(await asMember(orgB, partyB, async (tx) => (await tx.query('SELECT state FROM org.cases')).rows)).toEqual([{ state: 'active' }]);
  });
});

describe('規則 3：陳先生買下整間', () => {
  it('王先生與弟弟都失效，各收到一則固定文字的通知，編號依節點 ID 排序取用', async () => {
    const { a, b, c } = await brotherSold();
    const { row: r, notice } = await decideChange(orgC, c.itemId, CHEN_BOUGHT_ALL);
    expect(r).toMatchObject({ outcome: 'verified', lapsed_count: 2 });
    const statuses = Object.fromEntries((await nodeStatuses()).map((n) => [n.id, n.status]));
    expect(statuses).toEqual({ [a.nodeId]: 'lapsed', [b.nodeId]: 'lapsed', [c.nodeId]: 'verified' });

    const [first, second] = [a, b].sort((x, y) => (x.nodeId < y.nodeId ? -1 : 1));
    expect((await notificationsOf(first.orgId))[0].id).toBe(notice!.ids[0]);
    expect((await notificationsOf(second.orgId))[0].id).toBe(notice!.ids[1]);
    for (const o of [orgA, orgB]) {
      const ns = await notificationsOf(o);
      expect(ns).toHaveLength(1);
      expect(ns[0]).toMatchObject({ kind: LAPSED_NOTIFICATION.kind, title: LAPSED_NOTIFICATION.title, body: LAPSED_NOTIFICATION.body });
      expect(ns[0].body).not.toMatch(/其他|另一|別人|別的|有人|已有|占用|取得|新的所有權人|陳/);
    }
    // 兩邊的鏈都有 operator.access 與 rental_right.revoke
    for (const [o, node] of [[orgA, a.nodeId], [orgB, b.nodeId]] as const) {
      const events = (await eventsOf(o)).filter((e) => e.action === 'operator.access' || e.action === 'rental_right.revoke');
      expect(events.slice(-2).map((e) => e.action)).toEqual(['operator.access', 'rental_right.revoke']);
      expect(events.at(-2)).toMatchObject({ payload: { ticket: `desk:lapse:${node}` } });
    }
    expect((await platformEvents()).filter((e) => e.action === 'ownership.change.apply')).toEqual([expect.objectContaining({ payload: { lapsed_node_count: 2 } })]);
  });

  it('已驗證的鍵只剩陳先生，沒有標記，與規則 1 相同。沒有人帶過去', async () => {
    const { c } = await brotherSold();
    await decideChange(orgC, c.itemId, CHEN_BOUGHT_ALL);
    expect(await ownerRows('SELECT node_id, coexist_roster_id, coexist_conflict_id FROM registry.verified_ownership_keys')).toEqual([{ node_id: c.nodeId, coexist_roster_id: null, coexist_conflict_id: null }]);
    expect(await ownerRows('SELECT node_id, carried FROM registry.holdings WHERE carried')).toEqual([]);
  });

  it('陳先生讀到的所有權部：單獨所有，自己的列是第 1 列。王先生讀不到', async () => {
    const { a, c } = await brotherSold();
    await decideChange(orgC, c.itemId, CHEN_BOUGHT_ALL);
    const rows = await readRosterAs(orgC, c.unitId);
    expect(rows.map((x) => [x.ownership_type, x.row_no, x.holder_masked, x.is_mine, x.recorded])).toEqual([['sole', 1, '陳○生', true, true]]);
    expect(await readRosterAs(orgA, a.unitId)).toEqual([]);
  });

  it('預覽的兩個數字與實際失效的數量相同', async () => {
    const { a, b, c } = await brotherSold();
    await addCase(orgA, a.unitId, 'active');
    await addCase(orgB, b.unitId, 'active');
    const { preview } = await previewOf(c.itemId, CHEN_BOUGHT_ALL);
    expect(preview).toEqual({ outcome: 'ownership_change', lapsing_org_count: 2, active_case_count: 2 });
    const { row: r } = await decideChange(orgC, c.itemId, CHEN_BOUGHT_ALL);
    expect(r.lapsed_count).toBe(preview!.lapsing_org_count);
    expect((await nodeStatuses()).filter((n) => n.status === 'lapsed')).toHaveLength(preview!.lapsing_org_count!);
  });
});

describe('規則 3：不換的情況，什麼都不失效', () => {
  it('新謄本比較新但對應無法分辨：開個案，存草稿，沒有人失效', async () => {
    const { a, b, c } = await brotherSold();
    // 陳先生那一列對到王先生那一列（同名同次序）
    const ambiguous = makeRoster('common', [row('王○明', '0001', [1, 3], true), row('陳○生', '0003', [2, 3])], '2026-11-26');
    expect((await previewOf(c.itemId, ambiguous)).preview).toEqual({ outcome: 'conflict' });
    const { row: r } = await decideChange(orgC, c.itemId, ambiguous);
    expect(r).toMatchObject({ outcome: 'held', status: 'pending_verification', lapsed_count: 0 });
    expect(Object.fromEntries((await nodeStatuses()).map((n) => [n.id, n.status]))).toMatchObject({ [a.nodeId]: 'verified', [b.nodeId]: 'verified', [c.nodeId]: 'pending_verification' });
    expect(await ownerRows('SELECT status FROM registry.ownership_conflicts')).toEqual([{ status: 'open' }]);
    expect(await ownerRows('SELECT 1 FROM registry.ownership_roster_drafts')).toHaveLength(1);
    expect(await ownerRows('SELECT 1 FROM registry.ownership_rosters')).toHaveLength(1);
    expect((await platformEvents()).filter((e) => e.action === 'ownership.change.apply')).toEqual([]);
  });

  it('新謄本不同但列印日期比較舊：開個案（規則 4）', async () => {
    const { c } = await brotherSold();
    const older = makeRoster('sole', [row('陳○生', '0001', null, true)], '2026-11-01');
    const { row: r } = await decideChange(orgC, c.itemId, older);
    expect(r).toMatchObject({ outcome: 'held', lapsed_count: 0 });
    expect(await ownerRows(`SELECT 1 FROM registry.verified_ownership_keys`)).toHaveLength(2);
  });

  it('別的組織有已驗證的鍵卻沒有活的對應（例如營運者決定並存的一方）：無法分辨，開個案', async () => {
    const { c } = await brotherSold();
    const extra = await applied(orgD, c.buildingNo);
    const [existing] = await ownerRows('SELECT city_code, town_code, section_code, building_no, sub_no, coexist_roster_id FROM registry.verified_ownership_keys LIMIT 1');
    // 直接寫一列已驗證的鍵，沒有對應。守門觸發器接受有標記的列
    await owner(() =>
      db.query(
        `INSERT INTO registry.verified_ownership_keys (node_id, org_id, anchor_id, city_code, town_code, section_code, building_no, sub_no, coexist_roster_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [extra.nodeId, orgD, extra.anchorId, existing.city_code, existing.town_code, existing.section_code, existing.building_no, existing.sub_no, existing.coexist_roster_id],
      ),
    );
    expect((await previewOf(c.itemId, CHEN_BOUGHT_ALL)).preview).toEqual({ outcome: 'conflict' });
  });

  it('沒有帶所有權部：開個案，與規則 3 無關', async () => {
    const { c } = await brotherSold();
    const r = await asOperatorIn(orgC, 'desk:decide', async (tx) =>
      (await tx.query<DecideRow>('SELECT * FROM registry.decide_ownership_check($1, true, true, $2, $3, $4, NULL, true, $5::jsonb)', [c.itemId, '陳○生', '謄本相符', newUlid(), JSON.stringify(noticeWith())])).rows[0],
    );
    expect(r.outcome).toBe('held');
  });
});

describe('規則 3：輸入檢查與授權', () => {
  it('確認了但沒有失效通知的內容，或編號不夠：22023，什麼都沒寫', async () => {
    const { c } = await brotherSold();
    const before = await snapshot();
    await expect(decideChange(orgC, c.itemId, CHEN_BOUGHT_HALF, { notice: null })).rejects.toThrow(/失效通知的內容/);
    await expect(decideChange(orgC, c.itemId, CHEN_BOUGHT_HALF, { notice: noticeWith(0) })).rejects.toThrow(/失效通知的內容/);
    expect(await snapshot()).toEqual(before);
  });

  it('通知的內容不合格（種類不對、本文太長、編號不是 ULID）：22023', async () => {
    const { c } = await brotherSold();
    const bad = (patch: object) => ({ ...noticeWith(), ...patch });
    await expect(decideChange(orgC, c.itemId, CHEN_BOUGHT_HALF, { notice: bad({ kind: 'property.verification_passed' }) })).rejects.toThrow(/通知的內容不合格/);
    await expect(decideChange(orgC, c.itemId, CHEN_BOUGHT_HALF, { notice: bad({ body: 'x'.repeat(1001) }) })).rejects.toThrow(/通知的內容不合格/);
    await expect(decideChange(orgC, c.itemId, CHEN_BOUGHT_HALF, { notice: bad({ ids: ['不是ULID'] }) })).rejects.toThrow(/通知的內容不合格/);
  });

  it('組織成員與不是平台成員的營運者不能判定，也不能預覽', async () => {
    const { c } = await brotherSold();
    const call = (tx: OrgTx) => tx.query('SELECT * FROM registry.decide_ownership_check($1, true, true, $2, $3, $4, $5::jsonb, true, NULL)', [c.itemId, '陳○生', '謄本相符', newUlid(), JSON.stringify(CHEN_BOUGHT_HALF)]);
    await expect(asMember(orgC, partyC, call)).rejects.toThrow(/只有平台營運者/);
    await expect(asOperatorIn(orgC, 'desk:x', call, newUlid())).rejects.toThrow(/只有平台營運者/);
    const preview = (tx: OrgTx) => tx.query('SELECT registry.preview_ownership_outcome($1, true, true, $2, $3::jsonb)', [c.itemId, '陳○生', JSON.stringify(CHEN_BOUGHT_HALF)]);
    await expect(asMember(orgC, partyC, preview)).rejects.toThrow(/只有平台營運者/);
    await expect(asOperatorIn(orgC, 'desk:x', preview)).rejects.toThrow(/只有平台營運者/);
  });

  it('內部函式與稽核入口 app_rw 沒有 EXECUTE，定義者函式固定 search_path', async () => {
    const rows = await ownerRows(
      `SELECT n.nspname || '.' || p.proname AS name, has_function_privilege('app_rw', p.oid, 'EXECUTE') AS rw, has_function_privilege('public', p.oid, 'EXECUTE') AS pub, p.prosecdef AS definer, p.proconfig
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE (n.nspname = 'registry' AND p.proname IN ('ownership_change_plan', 'record_ownership_roster', 'classify_ownership_outcome'))
           OR (n.nspname = 'audit' AND p.proname IN ('append_platform_ownership_change', 'lock_platform_chain'))
        ORDER BY 1`,
    );
    expect(rows.map((r) => [r.name, r.rw, r.pub, r.definer])).toEqual([
      ['audit.append_platform_ownership_change', false, false, true],
      ['audit.lock_platform_chain', false, false, true],
      ['registry.classify_ownership_outcome', false, false, true],
      ['registry.ownership_change_plan', false, false, true],
      ['registry.record_ownership_roster', false, false, true],
    ]);
    for (const r of rows) expect((r.proconfig as string[]).find((c) => c.startsWith('search_path='))).toMatch(/pg_temp$/);
  });

  it('預覽與判定函式只有一個簽名，app_rw 有 EXECUTE，PUBLIC 沒有', async () => {
    const rows = await ownerRows(
      `SELECT p.proname, pg_get_function_result(p.oid) AS result, has_function_privilege('app_rw', p.oid, 'EXECUTE') AS rw, has_function_privilege('public', p.oid, 'EXECUTE') AS pub
         FROM pg_proc p WHERE p.pronamespace = 'registry'::regnamespace AND p.proname IN ('preview_ownership_outcome', 'decide_ownership_check', 'precheck_ownership_conflict') ORDER BY 1`,
    );
    expect(rows.map((r) => [r.proname, r.rw, r.pub])).toEqual([
      ['decide_ownership_check', true, false],
      ['precheck_ownership_conflict', true, false],
      ['preview_ownership_outcome', true, false],
    ]);
    expect(rows[2].result).toBe('jsonb');
  });
});

describe('規則 3：偵測與同一個鍵的先後', () => {
  it('偵測：所有權變更回 clear，不開個案；無法分辨回 held', async () => {
    const { c } = await brotherSold();
    const precheck = (input: RosterInput) =>
      asPlatform(async (tx) => (await tx.query<{ r: string }>('SELECT registry.precheck_ownership_conflict($1, true, true, $2, $3, $4, $5::jsonb) AS r', [c.itemId, applicantMasked(input), '謄本相符', newUlid(), JSON.stringify(input)])).rows[0].r);
    expect(await precheck(CHEN_BOUGHT_HALF)).toBe('clear');
    expect(await ownerRows('SELECT 1 FROM registry.ownership_conflicts')).toHaveLength(0);
    expect(await precheck(makeRoster('common', [row('王○明', '0001', [1, 3], true), row('陳○生', '0003', [2, 3])], '2026-11-26'))).toBe('held');
  });

  it('兩份所有權變更先後通過：第二份在鎖內重算。沒有唯一索引的錯誤，鍵上最後只有一組活的節點', async () => {
    const { a, c } = await brotherSold();
    const d = await applied(orgD, c.buildingNo);
    // 丁先通過（買下整間），再輪到丙：丙的謄本比丁新而且與丁不同
    expect((await decideChange(orgD, d.itemId, makeRoster('sole', [row('丁○生', '0001', null, true)], '2026-11-26'))).row.outcome).toBe('verified');
    const second = await decideChange(orgC, c.itemId, makeRoster('sole', [row('陳○生', '0001', null, true)], '2026-11-27'));
    expect(second.row).toMatchObject({ outcome: 'verified', lapsed_count: 1 });
    expect(await ownerRows('SELECT org_id FROM registry.verified_ownership_keys')).toEqual([{ org_id: orgC }]);
    expect((await nodeStatuses()).find((n) => n.id === a.nodeId)!.status).toBe('lapsed');
  });
});
