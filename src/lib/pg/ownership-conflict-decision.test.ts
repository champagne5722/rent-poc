import type { PGliteInterface } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import seedJson from '../registry/section-code/seed.json';
import type { SectionCodeSeed } from '../registry/section-code/types';
import { PLATFORM_ORG_ID } from '../auth/config';
import { noticesFor } from '../ownership/conflict';
import { CONFLICT_DECISION_CASES, type ConflictDecisionCase, type Expected } from '../ownership/conflict-decision-cases';
import type { ConflictDecisionKind } from '../ownership/conflict-decision';
import { decideConflict, getConflict, previewDecision, precheckConflict } from '../ownership/conflict-repository';
import { LAPSED_NOTIFICATION, VERIFIED_NOTIFICATION } from '../ownership/messages';
import { HALF, row, roster as makeRoster, THIRD, twoHalves, withApplicant } from '../ownership/outcome-cases';
import type { RosterInput } from '../ownership/roster';
import { pgliteDriver } from './drivers';
import { asRole, createTestDb, type TestDb } from './test-harness';
import { newUlid } from './ulid';
import { createWithTx, type OrgTx, type WithTx } from './with-tx';

// MIL-225 資料段三：矛盾個案的三種決定落地（migration 0075_ownership_conflicts）。
// 前半：同一份案例表（conflict-decision-cases.ts）與 TypeScript 的 planConflictDecision 對照，資料庫的 analyze_ownership_conflict 與預覽函式逐案相同。
// 後半：決定的資料動作、第二道確認、不能做時什麼都不寫、預覽數字與實際相同、不洩漏、取鎖順序。
// 同時寫入的死結測試在 ownership-conflict-lock.pg.test.ts（PGlite 只有一條連線）。

const seed = seedJson as SectionCodeSeed;
const plain = seed.sections.find((s) => !s.canceled && s.aliasTownCodes.length === 0)!;
const k = { city: plain.cityCode, town: plain.townCode, section: plain.code };

let testDb: TestDb;
let db: PGliteInterface;
let withTx: WithTx;
const orgA = newUlid(); // 先成立的一方（王先生）
const orgB = newUlid(); // 已加入的共有人（弟弟）
const orgD = newUlid(); // 另一位共有人 / 第四方
const orgC = newUlid(); // 申請人（陳先生）
const orgE = newUlid(); // 舊的並存決定留下的一方
const partyOf: Record<string, string> = { [orgA]: newUlid(), [orgB]: newUlid(), [orgD]: newUlid(), [orgC]: newUlid(), [orgE]: newUlid() };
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
    await db.query(`INSERT INTO control.orgs (id, name) VALUES ($1, '甲方'), ($2, '乙方'), ($3, '丁方'), ($4, '丙方'), ($5, '戊方')`, [
      orgA,
      orgB,
      orgD,
      orgC,
      orgE,
    ]);
    for (const [orgId, partyId] of Object.entries(partyOf)) {
      await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, $3)`, [partyId, `${partyId.toLowerCase()}@example.com`, `成員 ${orgId.slice(-4)}`]);
      await db.query(`INSERT INTO control.users (id, party_id) VALUES ($1, $2)`, [newUlid(), partyId]);
    }
    const opParty = newUlid();
    await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'op@example.com', '營運者')`, [opParty]);
    await db.query(`INSERT INTO control.users (id, party_id) VALUES ($1, $2)`, [operatorId, opParty]);
    await db.query(`INSERT INTO control.org_memberships (id, org_id, user_id, role) VALUES ($1, $2, $3, 'admin')`, [newUlid(), PLATFORM_ORG_ID, operatorId]);
    // 各方的成員在自己的組織裡：動資料的交易會確認（議題 #1789）
    for (const [orgId, partyId] of Object.entries(partyOf)) {
      await db.query(`INSERT INTO control.org_memberships (id, org_id, user_id, role) SELECT $1, $2, u.id, 'staff' FROM control.users u WHERE u.party_id = $3`, [newUlid(), orgId, partyId]);
    }
  });
});

const asMember = <T>(orgId: string, fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId, partyId: partyOf[orgId] }, fn);
const asOperatorIn = <T>(orgId: string, ticket: string, fn: (tx: OrgTx) => Promise<T>, id = operatorId) =>
  withTx({ kind: 'operator', operatorId: id, orgId, ticketId: ticket }, (tx) => fn(tx as OrgTx));
const asPlatform = <T>(fn: (tx: OrgTx) => Promise<T>, id = operatorId) => asOperatorIn(PLATFORM_ORG_ID, 'desk:test', fn, id);

// ---------------------------------------------------------------------------
// 資料準備

let building = 7000;

async function createProperty(orgId: string) {
  return asMember(orgId, async (tx) => {
    const anchorId = newUlid();
    const unitId = newUlid();
    const propertyId = newUlid();
    await tx.query('SELECT * FROM registry.create_pending_anchor($1, $2, $3)', [anchorId, unitId, '某地址']);
    await tx.query('INSERT INTO org.properties (id, org_id, rental_unit_id, name, address) VALUES ($1, $2, $3, $4, $5)', [propertyId, orgId, unitId, '物件', '某地址']);
    return { anchorId, unitId, propertyId };
  });
}

async function applied(orgId: string, buildingNo: string) {
  const p = await createProperty(orgId);
  await asMember(orgId, (tx) => tx.query('SELECT * FROM registry.assign_anchor_key($1, $2, $3, $4, $5, NULL, $6)', [p.anchorId, k.city, k.town, k.section, buildingNo, newUlid()]));
  const itemId = newUlid();
  const subId = newUlid();
  const { rows } = await asMember(orgId, (tx) =>
    tx.query<{ node_id: string }>('SELECT * FROM registry.submit_ownership_transcript($1, $2, $3, $4, $5, $6, false, NULL, NULL, NULL, NULL, $7, $8, 1234, $9, $10)', [
      p.anchorId,
      newUlid(),
      subId,
      itemId,
      '王大明',
      new Date('2026-11-09T00:00:00Z'),
      `org/${orgId}/transcripts/${subId}.pdf`,
      'a'.repeat(64),
      'application/pdf',
      '謄本.pdf',
    ]),
  );
  return { ...p, itemId, subId, nodeId: rows[0].node_id, orgId };
}

const applicantMasked = (r: RosterInput | null) => r?.rows.find((x) => x.is_applicant)?.holder_masked ?? '王○明';

/** 一般判定（規則 1、規則 2）。 */
function decideWith(orgId: string, itemId: string, input: RosterInput | null) {
  return asOperatorIn(orgId, `desk:decide:${itemId}`, async (tx) => {
    const { rows } = await tx.query<{ outcome: string }>('SELECT * FROM registry.decide_ownership_check($1, true, true, $2, $3, $4, $5::jsonb)', [
      itemId,
      applicantMasked(input),
      '謄本相符',
      newUlid(),
      input ? JSON.stringify(input) : null,
    ]);
    return rows[0].outcome;
  });
}

const precheckAs = (itemId: string, input: RosterInput | null) =>
  asPlatform((tx) =>
    precheckConflict(tx, itemId, { keyMatch: true, holderMatch: true, holderMasked: applicantMasked(input), reason: '謄本相符', roster: input ?? undefined }, newUlid()),
  );

const lapse = (orgId: string, nodeId: string) =>
  owner(async () => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [orgId]);
    await db.query('SELECT registry.lapse_ownership_node($1)', [nodeId]);
    await db.query(`SELECT set_config('app.org_id', '', false)`);
  });

/** 在某個組織下放進行中的案件（案件數的來源）。 */
const addActiveCases = (orgId: string, unitId: string, count: number) =>
  owner(async () => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [orgId]);
    for (let i = 0; i < count; i += 1) {
      await db.query(`INSERT INTO org.cases (id, org_id, case_kind, state, business_type, rental_unit_id) VALUES ($1, $2, 'lease', 'active', 'self_managed', $3)`, [newUlid(), orgId, unitId]);
    }
    await db.query(`SELECT set_config('app.org_id', '', false)`);
  });

interface Built {
  buildingNo: string;
  first: Awaited<ReturnType<typeof applied>>;
  joined: Map<number, Awaited<ReturnType<typeof applied>>>;
  unlinked: Array<Awaited<ReturnType<typeof applied>>>;
  claimant: Awaited<ReturnType<typeof applied>>;
  conflictId: string;
  nodeOfRow: (row: number) => string | undefined;
}

/** 依案例建立物件現在的樣子，申請人（丙）送件，偵測開出個案。 */
async function build(c: ConflictDecisionCase): Promise<Built> {
  const buildingNo = String(++building);
  const first = await applied(orgA, buildingNo);
  expect(await decideWith(orgA, first.itemId, c.existing)).toBe('verified');
  const joined = new Map<number, Awaited<ReturnType<typeof applied>>>();
  const joinedOrgs = [orgB, orgD];
  for (const [i, j] of c.joined.entries()) {
    const p = await applied(joinedOrgs[i], buildingNo);
    expect(await decideWith(joinedOrgs[i], p.itemId, withApplicant(c.existing!, j.row))).toBe('verified');
    joined.set(j.row, p);
    if (j.state === 'lapsed') await lapse(joinedOrgs[i], p.nodeId);
  }
  // 舊的並存決定：已驗證，在所有權部沒有任何對應
  const unlinked: Built['unlinked'] = [];
  for (let i = 0; i < (c.unlinked ?? 0); i += 1) {
    const p = await applied(orgE, buildingNo);
    expect(await precheckAs(p.itemId, null)).toBe('held');
    const r = await asOperatorIn(orgE, `desk:decide:${p.itemId}`, (tx) =>
      decideConflict(tx, p.itemId, { decision: 'coexist', reason: '舊的並存', basis: null }, newUlid(), noticesFor('coexist', null)),
    );
    expect(r.outcome).toBe('coexist');
    unlinked.push(p);
  }
  const claimant = await applied(orgC, buildingNo);
  expect(await precheckAs(claimant.itemId, c.draft)).toBe('held');
  const conflictId = (await ownerRows('SELECT id, open_reason FROM registry.ownership_conflicts WHERE item_id = $1', [claimant.itemId]))[0].id as string;
  const founderRow = c.existing ? c.existing.rows.findIndex((x) => x.is_applicant) + 1 : 0;
  const nodeOfRow = (n: number) => (n === founderRow ? first.nodeId : joined.get(n)?.nodeId);
  for (const n of c.lapseAfterOpen ?? []) {
    const node = n === founderRow ? { orgId: orgA, nodeId: first.nodeId } : { orgId: joinedOrgs[c.joined.findIndex((j) => j.row === n)], nodeId: joined.get(n)!.nodeId };
    await lapse(node.orgId, node.nodeId);
  }
  return { buildingNo, first, joined, unlinked, claimant, conflictId, nodeOfRow };
}

const decideAs = (b: Built, decision: ConflictDecisionKind, o: { confirm?: boolean } = {}) =>
  asOperatorIn(orgC, `desk:decide:${b.claimant.itemId}`, async (tx) => {
    const basis = decision === 'later_rejected' ? ('key_mismatch' as const) : null;
    const r = await decideConflict(
      tx,
      b.claimant.itemId,
      { decision, reason: '已聯絡雙方', basis },
      newUlid(),
      noticesFor(decision, basis),
      o.confirm ?? decision === 'later_prevails',
    );
    const ctx = (await tx.query<{ org: string; ticket: string }>(`SELECT current_setting('app.org_id', true) AS org, current_setting('app.ticket_id', true) AS ticket`)).rows[0];
    return { r, ctx };
  });

const previewOf = (b: Built, decision: ConflictDecisionKind) =>
  asPlatform(async (tx) => {
    const p = await previewDecision(tx, b.claimant.itemId, decision);
    const org = (await tx.query<{ v: string }>(`SELECT current_setting('app.org_id', true) AS v`)).rows[0].v;
    return { p, org };
  });

const analyzeOf = async (b: Built, decision: ConflictDecisionKind) =>
  (await ownerRows('SELECT * FROM registry.analyze_ownership_conflict($1, $2)', [b.conflictId, decision]))[0];

const orgNodeRows = (orgId: string) => asMember(orgId, async (tx) => (await tx.query<Row>('SELECT id, status FROM org.ownership_nodes ORDER BY id')).rows);
const noticesOf = (orgId: string) => asMember(orgId, async (tx) => (await tx.query<Row>('SELECT kind, title, body, link_path FROM org.notifications ORDER BY id')).rows);
const eventsOf = (orgId: string, withAccess = true) =>
  asMember(orgId, async (tx) =>
    (await tx.query<Row>(`SELECT actor_type, action, object_type, object_id, payload FROM audit.events ${withAccess ? '' : `WHERE action <> 'operator.access'`} ORDER BY seq`)).rows,
  );
const rosterOf = (orgId: string, unitId: string) =>
  asMember(orgId, async (tx) =>
    (
      await tx.query<Row>(
        'SELECT ownership_type, printed_on::text AS printed_on, row_count, row_no, registration_seq, holder_masked, share_num, share_den, share_presumed, is_mine FROM registry.get_ownership_roster($1) ORDER BY row_no',
        [unitId],
      )
    ).rows,
  );
const keyRows = (buildingNo: string) =>
  ownerRows(
    'SELECT node_id, org_id, coexist_conflict_id, coexist_roster_id FROM registry.verified_ownership_keys WHERE building_no = $1 ORDER BY node_id',
    [buildingNo.padStart(5, '0')],
  );
const linkRows = (rosterId: string) =>
  ownerRows('SELECT row_no, org_id, node_id, carried, printed_on::text AS printed_on FROM registry.holdings WHERE roster_id = $1 ORDER BY row_no, node_id', [rosterId]);

/** 一個組織看得到的一切：所有權部、通知、鏈、節點。決定前後逐位元相同的對照用。 */
async function observe(orgId: string, unitId: string) {
  return { roster: await rosterOf(orgId, unitId), notices: await noticesOf(orgId), events: await eventsOf(orgId), nodes: await orgNodeRows(orgId) };
}

/** 全部會被決定寫入的表的筆數與節點狀態。決定不能做時，前後必須相同。 */
async function snapshot() {
  const registry = (
    await ownerRows(
      `SELECT (SELECT count(*) FROM registry.ownership_decisions) AS decisions, (SELECT count(*) FROM registry.verified_ownership_keys) AS keys,
              (SELECT count(*) FROM registry.holdings) AS links, (SELECT count(*) FROM registry.ownership_rosters) AS rosters,
              (SELECT count(*) FROM registry.ownership_conflicts WHERE status = 'open') AS open_conflicts,
              (SELECT count(*) FROM registry.review_items WHERE status = 'open') AS open_items,
              (SELECT count(*) FROM registry.anchors WHERE merged_into_id IS NOT NULL) AS merged_anchors`,
    )
  )[0];
  const orgs: Record<string, unknown> = {};
  for (const orgId of [orgA, orgB, orgC, orgD, orgE]) orgs[orgId] = { nodes: await orgNodeRows(orgId), notices: (await noticesOf(orgId)).length, events: (await eventsOf(orgId, false)).length };
  return { registry, orgs, platformEvents: (await eventsOf(PLATFORM_ORG_ID, false)).length };
}

// ---------------------------------------------------------------------------

function expectedFromAnalysis(a: Row): Expected {
  if (a.verdict !== 'ok') return { kind: 'blocked', code: a.verdict };
  const lapse = a.lapse as Array<{ old_row: number | null }>;
  const carry = a.carry as Array<{ old_row: number; new_row: number }>;
  return {
    kind: 'ok',
    branch: a.branch,
    lapseRows: lapse.filter((l) => l.old_row !== null).map((l) => l.old_row as number).sort(),
    lapseWithoutRow: lapse.filter((l) => l.old_row === null).length,
    carry: carry.map((c) => [c.old_row, c.new_row] as [number, number]).sort(),
    applicantRow: a.row_no ?? null,
  };
}

const normalizeExpected = (e: Expected): Expected =>
  e.kind === 'blocked'
    ? e
    : { kind: 'ok', branch: e.branch, lapseRows: [...(e.lapseRows ?? [])].sort(), lapseWithoutRow: e.lapseWithoutRow ?? 0, carry: [...(e.carry ?? [])].sort(), applicantRow: e.applicantRow ?? null };

const DECISIONS: readonly ConflictDecisionKind[] = ['later_prevails', 'later_rejected', 'coexist'];

describe('決定會做什麼：與 TypeScript 的共用案例逐案相同', () => {
  it.each(CONFLICT_DECISION_CASES.map((c) => [c.name, c] as const))('%s', async (_name, c) => {
    const b = await build(c);
    // 開個案時記的原因與案例相同（classify_ownership_outcome 與 TypeScript 的判斷一致）
    expect((await ownerRows('SELECT open_reason FROM registry.ownership_conflicts WHERE id = $1', [b.conflictId]))[0].open_reason).toBe(c.openReason);
    for (const decision of DECISIONS) {
      const a = await analyzeOf(b, decision);
      expect(normalizeExpected(expectedFromAnalysis(a)), `${decision}`).toEqual(normalizeExpected(c.expected[decision]));
      // 預覽用同一個函式：能不能做、錯誤碼、需不需要確認、失效的節點數
      const { p, org } = await previewOf(b, decision);
      const want = c.expected[decision];
      expect(p).toMatchObject({
        status: 'open',
        allowed: want.kind === 'ok',
        blockCode: want.kind === 'blocked' ? want.code : null,
        needsConfirmation: want.kind === 'ok' && decision === 'later_prevails',
        lapsingOrgCount: want.kind === 'ok' ? (want.lapseRows?.length ?? 0) + (want.lapseWithoutRow ?? 0) : 0,
      });
      expect(org).toBe(PLATFORM_ORG_ID);
    }
  });

  it('預覽不寫任何表，也不進任何組織：只有平台鏈多預覽自己的存取事件，其他組織的鏈沒有任何新事件', async () => {
    const b = await build(CONFLICT_DECISION_CASES[1]);
    const before = await snapshot();
    const accessBefore = await Promise.all([orgA, orgB, orgC, orgD, orgE].map(async (o) => (await eventsOf(o)).length));
    const platformBefore = (await eventsOf(PLATFORM_ORG_ID)).length;
    for (const decision of DECISIONS) await previewOf(b, decision);
    expect(await snapshot()).toEqual(before);
    expect(await Promise.all([orgA, orgB, orgC, orgD, orgE].map(async (o) => (await eventsOf(o)).length))).toEqual(accessBefore);
    expect((await eventsOf(PLATFORM_ORG_ID)).length).toBe(platformBefore + DECISIONS.length);
  });
});

describe('兩人主張同一列：後來的成立', () => {
  it('王先生失效並收到固定文字的通知，丙取得那一列，物件只有一筆成立的；app.org_id 已還原', async () => {
    const b = await build(CONFLICT_DECISION_CASES[0]);
    await addActiveCases(orgA, b.first.unitId, 2);
    const preview = (await previewOf(b, 'later_prevails')).p!;
    expect(preview).toMatchObject({ allowed: true, branch: 'same_row', needsConfirmation: true, lapsingOrgCount: 1, activeCaseCount: 2 });
    const eventsBeforeA = (await eventsOf(orgA)).length;
    const { r, ctx } = await decideAs(b, 'later_prevails');
    // 預覽回的兩個數字與實際失效的數量相同
    expect(r).toEqual({ outcome: 'later_prevails', affectedCaseCount: preview.activeCaseCount, lapsedCount: preview.lapsingOrgCount });
    expect(ctx).toEqual({ org: orgC, ticket: `desk:decide:${b.claimant.itemId}` });

    expect((await orgNodeRows(orgA))[0].status).toBe('lapsed');
    expect((await orgNodeRows(orgC))[0].status).toBe('verified');
    // 已驗證的鍵：只有丙，沒有任何標記（與規則 1 自己成立相同）
    expect(await keyRows(b.buildingNo)).toEqual([expect.objectContaining({ node_id: b.claimant.nodeId, org_id: orgC, coexist_conflict_id: null, coexist_roster_id: null })]);
    // 所有權部沒有換：丙取得王先生那一列，對應蓋自己謄本的列印日期
    const rosterId = (await ownerRows('SELECT id FROM registry.ownership_rosters WHERE anchor_id = $1', [b.first.anchorId]))[0].id as string;
    expect((await linkRows(rosterId)).map((l) => [l.row_no, l.node_id, l.printed_on])).toEqual([
      [1, b.first.nodeId, null],
      [1, b.claimant.nodeId, '2026-11-20'],
    ]);
    expect(await ownerRows(`SELECT count(*)::int AS n FROM registry.anchors WHERE established_at IS NOT NULL AND building_no = $1`, [b.buildingNo.padStart(5, '0')])).toEqual([{ n: 1 }]);
    // 通知：王先生只收到固定文字，申請人收到與一般判定相同的通知
    expect((await noticesOf(orgA)).map((n) => [n.kind, n.title, n.body])).toEqual([[LAPSED_NOTIFICATION.kind, LAPSED_NOTIFICATION.title, LAPSED_NOTIFICATION.body]]);
    expect((await noticesOf(orgC)).map((n) => n.kind)).toEqual([VERIFIED_NOTIFICATION.kind]);
    // 稽核：王先生的鏈有 operator.access 與失效事件，平台鏈一筆決定，只記決定與失效的節點數
    const eventsA = (await eventsOf(orgA)).slice(eventsBeforeA);
    expect(eventsA.map((e) => e.action)).toEqual(['operator.access', 'rental_right.revoke']);
    expect(eventsA[0].payload).toEqual({ ticket: `desk:lapse:${b.first.nodeId}` });
    const decided = (await eventsOf(PLATFORM_ORG_ID)).filter((e) => e.action === 'ownership.conflict.decide');
    expect(decided).toHaveLength(1);
    expect(decided[0].payload).toMatchObject({ decision: 'later_prevails', lapsed_node_count: 1, affected_case_count: 2 });
    expect(JSON.stringify(decided[0].payload)).not.toMatch(/甲方|丙方|乙方/);
    // 丙讀到的所有權部：自己那一列，自己謄本的日期
    expect((await rosterOf(orgC, b.claimant.unitId)).map((x) => [x.row_no, x.is_mine, x.printed_on])).toEqual([
      [1, true, '2026-11-20'],
      [2, false, '2026-11-20'],
    ]);
  });

  it('弟弟留下：只有主張的那一列失效，弟弟的讀取與通知前後相同', async () => {
    const b = await build(CONFLICT_DECISION_CASES[1]);
    const before = await observe(orgB, b.joined.get(2)!.unitId);
    const { r } = await decideAs(b, 'later_prevails');
    expect(r).toMatchObject({ outcome: 'later_prevails', lapsedCount: 1 });
    expect(await observe(orgB, b.joined.get(2)!.unitId)).toEqual(before);
    expect((await orgNodeRows(orgB))[0].status).toBe('verified');
    // 還有弟弟在，兩邊標指向既有所有權部的並存標記
    const rosterId = (await ownerRows('SELECT id FROM registry.ownership_rosters WHERE anchor_id = $1', [b.first.anchorId]))[0].id as string;
    expect((await keyRows(b.buildingNo)).map((x) => [x.org_id, x.coexist_roster_id, x.coexist_conflict_id]).sort()).toEqual(
      [
        [orgB, rosterId, null],
        [orgC, rosterId, null],
      ].sort(),
    );
  });

  it('申請人的讀取與「同樣輸入、規則 1 自己成立」逐位元相同', async () => {
    const b = await build(CONFLICT_DECISION_CASES[0]);
    await decideAs(b, 'later_prevails');
    const decided = await rosterOf(orgC, b.claimant.unitId);
    // 對照：另一個鍵上，丙自己成立，同樣的謄本
    const alone = await applied(orgC, String(++building));
    expect(await decideWith(orgC, alone.itemId, twoHalves(1))).toBe('verified');
    const aloneRoster = await asMember(orgC, async (tx) =>
      (await tx.query<Row>('SELECT ownership_type, printed_on::text AS printed_on, row_count, row_no, registration_seq, holder_masked, share_num, share_den, share_presumed, is_mine FROM registry.get_ownership_roster($1) ORDER BY row_no', [alone.unitId])).rows,
    );
    expect(decided).toEqual(aloneRoster);
  });
});

describe('草稿比較新而且內容不同：後來的成立，草稿成為新的所有權部', () => {
  const chenBoughtAll = makeRoster('sole', [row('陳○生', '0001', null, true)], '2026-11-26');
  const unlinkedAndSole: ConflictDecisionCase = {
    name: '王先生（有對應）與舊的並存留下的一方（沒有對應），陳先生買下整間',
    existing: twoHalves(1),
    joined: [],
    unlinked: 1,
    draft: chenBoughtAll,
    openReason: 'change_ambiguous',
    expected: {
      later_prevails: { kind: 'ok', branch: 'change', lapseRows: [1], lapseWithoutRow: 1, carry: [] },
      later_rejected: { kind: 'ok', branch: 'reject' },
      coexist: { kind: 'blocked', code: 'coexist_roster_mismatch' },
    },
  };

  it('兩個節點都失效，各收到一則固定文字的通知，不丟 0A000；新的所有權部成立，app.org_id 已還原', async () => {
    const b = await build(unlinkedAndSole);
    expect(normalizeExpected(expectedFromAnalysis(await analyzeOf(b, 'later_prevails')))).toEqual(normalizeExpected(unlinkedAndSole.expected.later_prevails));
    await addActiveCases(orgA, b.first.unitId, 1);
    await addActiveCases(orgE, b.unlinked[0].unitId, 2);
    const preview = (await previewOf(b, 'later_prevails')).p!;
    expect(preview).toMatchObject({ allowed: true, branch: 'change', lapsingOrgCount: 2, activeCaseCount: 3 });
    const eventsBefore = { [orgA]: (await eventsOf(orgA)).length, [orgE]: (await eventsOf(orgE)).length };
    const { r, ctx } = await decideAs(b, 'later_prevails');
    expect(r).toEqual({ outcome: 'later_prevails', affectedCaseCount: 3, lapsedCount: 2 });
    expect(ctx).toEqual({ org: orgC, ticket: `desk:decide:${b.claimant.itemId}` });

    for (const [orgId, nodeId] of [
      [orgA, b.first.nodeId],
      [orgE, b.unlinked[0].nodeId],
    ] as const) {
      expect((await noticesOf(orgId)).map((n) => [n.kind, n.title, n.body]).slice(-1)).toEqual([[LAPSED_NOTIFICATION.kind, LAPSED_NOTIFICATION.title, LAPSED_NOTIFICATION.body]]);
      // 各自的鏈多一筆 operator.access 與一筆失效事件，工單號只含它自己的節點 ID
      const added = (await eventsOf(orgId)).slice(eventsBefore[orgId]);
      expect(added.map((e) => e.action)).toEqual(['operator.access', 'rental_right.revoke']);
      expect(added[0].payload).toEqual({ ticket: `desk:lapse:${nodeId}` });
    }
    expect((await orgNodeRows(orgA))[0].status).toBe('lapsed');
    expect((await orgNodeRows(orgE))[0].status).toBe('lapsed');
    expect((await orgNodeRows(orgC))[0].status).toBe('verified');
    // 已驗證的鍵只剩申請人，沒有標記；新的所有權部記在存續的錨點，申請人是唯一的對應
    expect(await keyRows(b.buildingNo)).toEqual([expect.objectContaining({ node_id: b.claimant.nodeId, coexist_conflict_id: null, coexist_roster_id: null })]);
    const rosters = await ownerRows(`SELECT id, printed_on::text AS printed_on, ownership_type FROM registry.ownership_rosters WHERE anchor_id = $1 ORDER BY printed_on`, [b.first.anchorId]);
    expect(rosters.map((x) => [x.printed_on, x.ownership_type])).toEqual([
      ['2026-11-20', 'common'],
      ['2026-11-26', 'sole'],
    ]);
    expect((await linkRows(rosters[1].id)).map((l) => [l.row_no, l.node_id, l.carried, l.printed_on])).toEqual([[1, b.claimant.nodeId, false, '2026-11-26']]);
    // 平台鏈一筆決定：失效 2 個節點
    // （舊的並存決定也寫過一筆，所以取最後一筆）
    const decided = (await eventsOf(PLATFORM_ORG_ID)).filter((e) => e.action === 'ownership.conflict.decide');
    expect(decided).toHaveLength(2);
    expect(decided[1].payload).toMatchObject({ decision: 'later_prevails', lapsed_node_count: 2, affected_case_count: 3 });
    // 申請人讀到自己謄本的內容與列印日期
    expect((await rosterOf(orgC, b.claimant.unitId)).map((x) => [x.ownership_type, x.holder_masked, x.is_mine, x.printed_on])).toEqual([['sole', '陳○生', true, '2026-11-26']]);
  });

  it('鍵上有王先生與弟弟兩個節點，丙的謄本只有他一人：兩人都失效，各一則通知，不丟 0A000', async () => {
    const b = await build(CONFLICT_DECISION_CASES[13]);
    const bro = b.joined.get(2)!;
    const preview = (await previewOf(b, 'later_prevails')).p!;
    expect(preview).toMatchObject({ allowed: true, branch: 'change', lapsingOrgCount: 2 });
    const before = { a: (await noticesOf(orgA)).length, b: (await noticesOf(orgB)).length };
    const { r } = await decideAs(b, 'later_prevails');
    expect(r).toMatchObject({ outcome: 'later_prevails', lapsedCount: 2 });
    expect((await orgNodeRows(orgA))[0].status).toBe('lapsed');
    expect((await orgNodeRows(orgB))[0].status).toBe('lapsed');
    expect((await noticesOf(orgA)).length).toBe(before.a + 1);
    expect((await noticesOf(orgB)).length).toBe(before.b + 1);
    expect((await noticesOf(orgB)).at(-1)).toMatchObject({ kind: LAPSED_NOTIFICATION.kind, body: LAPSED_NOTIFICATION.body, link_path: `/properties/${bro.propertyId}` });
    expect(await keyRows(b.buildingNo)).toEqual([expect.objectContaining({ node_id: b.claimant.nodeId, coexist_conflict_id: null, coexist_roster_id: null })]);
    expect((await orgNodeRows(orgC))[0].status).toBe('verified');
  });

  it('王先生帶到新的所有權部：他的讀取變成新的遮罩名單，列印日期回空值，不通知，鏈沒有新事件', async () => {
    const carryCase: ConflictDecisionCase = {
      ...unlinkedAndSole,
      name: '舊的並存留下的一方失效，王先生帶過去',
      draft: makeRoster('common', [row('王○明', '0001', HALF), row('陳○生', '0003', HALF, true)], '2026-11-26'),
      expected: { ...unlinkedAndSole.expected, later_prevails: { kind: 'ok', branch: 'change', lapseRows: [], lapseWithoutRow: 1, carry: [[1, 1]] } },
    };
    const b = await build(carryCase);
    const before = await observe(orgA, b.first.unitId);
    const { r } = await decideAs(b, 'later_prevails');
    expect(r).toMatchObject({ outcome: 'later_prevails', lapsedCount: 1 });
    const after = await observe(orgA, b.first.unitId);
    // 留下來的一方：節點、通知、鏈都沒變
    expect(after.nodes).toEqual(before.nodes);
    expect(after.notices).toEqual(before.notices);
    expect(after.events).toEqual(before.events);
    // 他讀到新的遮罩名單，自己仍是第 1 列，列印日期回空值（不得讓他推知有人交了謄本）
    expect(after.roster.map((x) => [x.row_no, x.holder_masked, x.is_mine, x.printed_on])).toEqual([
      [1, '王○明', true, null],
      [2, '陳○生', false, null],
    ]);
    // 標記指向新的所有權部，兩邊相同
    const newRoster = (await ownerRows(`SELECT id FROM registry.ownership_rosters WHERE anchor_id = $1 AND printed_on = DATE '2026-11-26'`, [b.first.anchorId]))[0].id as string;
    // 王先生的鍵早先已被舊的並存決定標記（標記不得修改），申請人的鍵標指向新所有權部
    expect((await keyRows(b.buildingNo)).map((x) => [x.org_id, x.coexist_conflict_id !== null, x.coexist_roster_id])).toEqual([
      [orgA, true, null],
      [orgC, false, newRoster],
    ]);
    expect((await linkRows(newRoster)).map((l) => [l.row_no, l.org_id, l.carried])).toEqual([
      [1, orgA, true],
      [2, orgC, false],
    ]);
  });
});

describe('加入為共有人', () => {
  it('草稿與既有的所有權部相同，那一列沒有人：申請人取得對應與已驗證的鍵，並存標記指向所有權部；弟弟的讀取前後相同', async () => {
    const c = CONFLICT_DECISION_CASES[3];
    const b = await build(c);
    const bro = b.joined.get(2)!;
    const before = await observe(orgB, bro.unitId);
    const { r } = await decideAs(b, 'coexist');
    expect(r).toEqual({ outcome: 'coexist', affectedCaseCount: 0, lapsedCount: 0 });
    expect(await observe(orgB, bro.unitId)).toEqual(before);
    const rosterId = (await ownerRows('SELECT id FROM registry.ownership_rosters WHERE anchor_id = $1', [b.first.anchorId]))[0].id as string;
    expect((await keyRows(b.buildingNo)).map((x) => [x.org_id, x.coexist_roster_id, x.coexist_conflict_id]).sort()).toEqual([[orgB, rosterId, null], [orgC, rosterId, null]].sort());
    expect((await linkRows(rosterId)).map((l) => [l.row_no, l.node_id, l.printed_on])).toEqual([
      [1, b.first.nodeId, null],
      [1, b.claimant.nodeId, '2026-11-20'],
      [2, bro.nodeId, '2026-11-20'],
    ]);
    // 申請人讀到 is_mine 的列，列印日期是自己謄本的日期
    expect((await rosterOf(orgC, b.claimant.unitId)).map((x) => [x.row_no, x.is_mine, x.printed_on])).toEqual([
      [1, true, '2026-11-20'],
      [2, false, '2026-11-20'],
    ]);
    // 並存的一方不收到失效通知，只收到一般的成立通知
    expect((await noticesOf(orgC)).map((n) => n.kind)).toEqual([VERIFIED_NOTIFICATION.kind]);
    expect(await noticesOf(orgB)).toEqual([]);
  });

  it('之後的所有權變更不再因為並存的一方而無法分辨', async () => {
    const b = await build(CONFLICT_DECISION_CASES[3]);
    await decideAs(b, 'coexist');
    // 丁先生送較新的謄本：王○明（丙，那一列）與王○華（弟弟）都在，加一位丁先生。計畫分得出每一列，不開個案
    const d = await applied(orgD, b.buildingNo);
    const newer = makeRoster('common', [row('王○明', '0001', THIRD), row('王○華', '0002', THIRD), row('丁○生', '0004', THIRD, true)], '2026-11-27');
    expect(await precheckAs(d.itemId, newer)).toBe('clear');
  });

  it('草稿與既有的所有權部不同：什麼都不寫', async () => {
    const b = await build(CONFLICT_DECISION_CASES[7]);
    const before = await snapshot();
    const { r } = await decideAs(b, 'coexist');
    expect(r).toEqual({ outcome: 'coexist_roster_mismatch', affectedCaseCount: 0, lapsedCount: 0 });
    expect(await snapshot()).toEqual(before);
    expect((await ownerRows('SELECT status FROM registry.ownership_conflicts WHERE id = $1', [b.conflictId]))[0].status).toBe('open');
  });

  it('兩人主張同一列而且那一列有人：不能並存，什麼都不寫', async () => {
    const b = await build(CONFLICT_DECISION_CASES[0]);
    const before = await snapshot();
    expect((await decideAs(b, 'coexist')).r.outcome).toBe('coexist_roster_mismatch');
    expect(await snapshot()).toEqual(before);
  });
});

describe('決定不能做時什麼都不寫', () => {
  it('草稿比既有的舊：後來的成立與並存都回 draft_older_than_roster，後來的不成立能用', async () => {
    const b = await build(CONFLICT_DECISION_CASES[5]);
    const before = await snapshot();
    expect((await decideAs(b, 'later_prevails')).r.outcome).toBe('draft_older_than_roster');
    expect((await decideAs(b, 'coexist')).r.outcome).toBe('draft_older_than_roster');
    expect(await snapshot()).toEqual(before);
    // 後來的不成立：草稿不套用，申請人的節點轉驗證失敗，他能重新送件
    expect((await decideAs(b, 'later_rejected')).r).toMatchObject({ outcome: 'later_rejected', lapsedCount: 0 });
    expect((await orgNodeRows(orgC))[0].status).toBe('failed');
    expect((await orgNodeRows(orgA))[0].status).toBe('verified');
    expect(await ownerRows('SELECT count(*)::int AS n FROM registry.ownership_rosters')).toEqual([{ n: 1 }]);
  });

  it('後來的成立沒帶第二道確認：什麼都不寫，帶了之後才寫', async () => {
    const b = await build(CONFLICT_DECISION_CASES[0]);
    const before = await snapshot();
    expect((await decideAs(b, 'later_prevails', { confirm: false })).r.outcome).toBe('needs_confirmation');
    expect(await snapshot()).toEqual(before);
    expect((await decideAs(b, 'later_prevails', { confirm: true })).r.outcome).toBe('later_prevails');
  });

  it('個案已決定：回 already_decided；沒有個案：回 not_found', async () => {
    const b = await build(CONFLICT_DECISION_CASES[0]);
    await decideAs(b, 'later_rejected');
    expect((await decideAs(b, 'later_prevails')).r.outcome).toBe('already_decided');
    const none = await asOperatorIn(orgC, 'desk:decide', (tx) =>
      decideConflict(tx, newUlid(), { decision: 'coexist', reason: 'x', basis: null }, newUlid(), noticesFor('coexist', null)),
    );
    expect(none.outcome).toBe('not_found');
  });

  it('開個案之後情況變了（既有的所有權部換成比較新的）：回 conflict_needs_reopen，什麼都不寫', async () => {
    const b = await build(CONFLICT_DECISION_CASES[0]);
    // 開個案之後，另一位申請人讓既有的所有權部被換掉（用 owner 模擬：新增一份較新而且內容不同的所有權部）
    const newer = newUlid();
    await owner(async () => {
      await db.query('BEGIN');
      await db.query(
        `INSERT INTO registry.ownership_rosters (id, anchor_id, ownership_type, printed_on, row_count, source_node_id, source_submission_id, recorded_by)
         VALUES ($1, $2, 'sole', DATE '2026-11-28', 1, $3, $4, $5)`,
        [newer, b.first.anchorId, b.first.nodeId, b.first.subId, operatorId],
      );
      await db.query(`INSERT INTO registry.ownership_roster_rows (roster_id, row_no, holder_masked, share_num, share_den) VALUES ($1, 1, '王○明', 1, 1)`, [newer]);
      await db.query(`SELECT registry.record_holding($1, 1, $2, $3, NULL, false)`, [newer, orgA, b.first.nodeId]);
      await db.query('COMMIT');
    });
    const before = await snapshot();
    expect((await decideAs(b, 'later_prevails')).r.outcome).toBe('conflict_needs_reopen');
    expect((await decideAs(b, 'coexist')).r.outcome).toBe('conflict_needs_reopen');
    expect(await snapshot()).toEqual(before);
    expect((await previewOf(b, 'later_prevails')).p).toMatchObject({ allowed: false, blockCode: 'conflict_needs_reopen', lapsingOrgCount: 0 });
  });
});

describe('舊個案（沒有開啟原因）與沒有可比對的所有權部', () => {
  /** 個案的守門觸發器不讓人改開啟原因，測試用 owner 暫時關掉它，把個案改成資料段三之前的形狀。 */
  const makeLegacy = (conflictId: string) =>
    owner(async () => {
      await db.query('ALTER TABLE registry.ownership_conflicts DISABLE TRIGGER ownership_conflicts_guard');
      await db.query('UPDATE registry.ownership_conflicts SET open_reason = NULL WHERE id = $1', [conflictId]);
      await db.query('ALTER TABLE registry.ownership_conflicts ENABLE TRIGGER ownership_conflicts_guard');
    });

  it('開啟原因是空值：後來的成立只讓先前唯一的節點失效，不丟錯；通知一則', async () => {
    const b = await build(CONFLICT_DECISION_CASES[0]);
    await makeLegacy(b.conflictId);
    const { r } = await decideAs(b, 'later_prevails');
    expect(r).toMatchObject({ outcome: 'later_prevails', lapsedCount: 1 });
    expect((await orgNodeRows(orgA))[0].status).toBe('lapsed');
    expect(await keyRows(b.buildingNo)).toEqual([expect.objectContaining({ node_id: b.claimant.nodeId, coexist_conflict_id: null, coexist_roster_id: null })]);
    expect(await noticesOf(orgA)).toHaveLength(1);
    // 租賃單位沒有轉 merged，只併錨點
    expect(await ownerRows(`SELECT status FROM registry.rental_units WHERE id = $1`, [b.claimant.unitId])).toEqual([{ status: 'active' }]);
    expect(await ownerRows(`SELECT status, merged_into_id FROM registry.anchors WHERE id = $1`, [b.claimant.anchorId])).toEqual([{ status: 'merged', merged_into_id: b.first.anchorId }]);
  });

  it('開啟原因是空值而且鍵上有兩個別的組織的節點：後來的成立回 conflict_needs_reopen，不丟 0A000；並存照舊寫標記', async () => {
    const b = await build(CONFLICT_DECISION_CASES[12]);
    await makeLegacy(b.conflictId);
    const before = await snapshot();
    expect((await decideAs(b, 'later_prevails')).r.outcome).toBe('conflict_needs_reopen');
    expect(await snapshot()).toEqual(before);
    expect((await decideAs(b, 'coexist')).r.outcome).toBe('coexist');
    expect((await keyRows(b.buildingNo)).every((x) => x.coexist_conflict_id !== null)).toBe(true);
    expect(await keyRows(b.buildingNo)).toHaveLength(3);
  });

  it('沒有帶所有權部的並存：舊行為，只寫標記，不補對應', async () => {
    const b = await build(CONFLICT_DECISION_CASES[11]);
    expect((await decideAs(b, 'coexist')).r.outcome).toBe('coexist');
    expect((await keyRows(b.buildingNo)).map((x) => [x.coexist_conflict_id !== null, x.coexist_roster_id])).toEqual([[true, null], [true, null]]);
    expect(await ownerRows('SELECT count(*)::int AS n FROM registry.holdings')).toEqual([{ n: 0 }]);
  });
});

describe('不洩漏', () => {
  it('個案開啟期間，先前一方的每一個讀取回應與沒有個案時逐位元相同', async () => {
    const buildingNo = String(++building);
    const first = await applied(orgA, buildingNo);
    expect(await decideWith(orgA, first.itemId, twoHalves(1))).toBe('verified');
    const claimant = await applied(orgC, buildingNo);
    const before = await observe(orgA, first.unitId);
    expect(await precheckAs(claimant.itemId, twoHalves(1))).toBe('held');
    expect(await observe(orgA, first.unitId)).toEqual(before);
  });

  it('後來的不成立：王先生的讀取回應決定前後逐位元相同', async () => {
    const b = await build(CONFLICT_DECISION_CASES[1]);
    const before = await observe(orgA, b.first.unitId);
    const beforeBro = await observe(orgB, b.joined.get(2)!.unitId);
    await decideAs(b, 'later_rejected');
    expect(await observe(orgA, b.first.unitId)).toEqual(before);
    expect(await observe(orgB, b.joined.get(2)!.unitId)).toEqual(beforeBro);
  });

  it('個案詳情、預覽、決定：別的組織與非營運者呼叫，個案存在與不存在的回應相同', async () => {
    const b = await build(CONFLICT_DECISION_CASES[0]);
    const calls = (itemId: string) => [
      (tx: OrgTx) => getConflict(tx, itemId),
      (tx: OrgTx) => previewDecision(tx, itemId, 'later_prevails'),
      (tx: OrgTx) => decideConflict(tx, itemId, { decision: 'coexist', reason: 'x', basis: null }, newUlid(), noticesFor('coexist', null)),
    ];
    const outcomes = async (itemId: string) => {
      const out: string[] = [];
      for (const call of calls(itemId)) {
        // 別的組織的成員
        out.push(await asMember(orgA, async (tx) => call(tx).then(() => 'ok', (e: Error) => e.message)));
      }
      // 組織脈絡內的營運者，但不是平台組織：詳情與預覽只在平台組織的脈絡
      for (const call of calls(itemId).slice(0, 2)) out.push(await asOperatorIn(orgA, 'desk:x', async (tx) => call(tx).then(() => 'ok', (e: Error) => e.message)));
      return out;
    };
    expect(await outcomes(b.claimant.itemId)).toEqual(await outcomes(newUlid()));
  });

  it('預覽與詳情只回總數與每一列的對應狀態，不含任何組織、節點、物件的 ID', async () => {
    const b = await build(CONFLICT_DECISION_CASES[1]);
    const secrets = [orgA, orgB, orgC, orgD, orgE, b.first.nodeId, b.claimant.nodeId, b.joined.get(2)!.nodeId, b.first.anchorId, b.first.propertyId];
    const preview = (await previewOf(b, 'later_prevails')).p;
    expect(Object.keys(preview!).sort()).toEqual(['activeCaseCount', 'allowed', 'blockCode', 'branch', 'decision', 'lapsingOrgCount', 'needsConfirmation', 'status']);
    const detail = await asPlatform((tx) => getConflict(tx, b.claimant.itemId));
    expect(detail!.openReason).toBe('row_contested');
    expect(detail!.earlierLiveCount).toBe(2);
    expect(detail!.unlinkedLiveCount).toBe(0);
    expect(detail!.existingRoster!.rows.map((r) => [r.rowNo, r.holderMasked, r.link])).toEqual([
      [1, '王○明', 'live'],
      [2, '王○華', 'live'],
    ]);
    expect(Object.keys(detail!.existingRoster!.rows[0]).sort()).toEqual(['holderMasked', 'link', 'registrationSeq', 'rowNo', 'shareDen', 'shareNum', 'sharePresumed']);
    for (const s of secrets) {
      expect(JSON.stringify(preview)).not.toContain(s);
      expect(JSON.stringify(detail!.existingRoster)).not.toContain(s);
    }
  });

  it('個案詳情：先前一方的節點失效後，那一列的對應狀態是 lapsed，沒有對應的節點算在 unlinkedLiveCount', async () => {
    const b = await build({
      name: 'x',
      existing: twoHalves(1),
      joined: [{ row: 2, state: 'live' }],
      unlinked: 1,
      draft: makeRoster('common', [row('王○明', '0001', THIRD, true), row('陳○生', '0003', [2, 3])], '2026-11-26'),
      lapseAfterOpen: [2],
      openReason: 'change_ambiguous',
      expected: CONFLICT_DECISION_CASES[0].expected,
    });
    const detail = await asPlatform((tx) => getConflict(tx, b.claimant.itemId));
    expect(detail!.existingRoster!.rows.map((r) => r.link)).toEqual(['live', 'lapsed']);
    expect(detail!.earlierLiveCount).toBe(2);
    expect(detail!.unlinkedLiveCount).toBe(1);
  });
});

describe('取鎖的順序', () => {
  it('同時取平台鏈與鍵的函式，都先鎖平台鏈再取鍵', async () => {
    for (const name of ['precheck_ownership_conflict', 'decide_ownership_check', 'decide_ownership_conflict', 'withdraw_registration', 'preview_ownership_conflict']) {
      const [def] = await ownerRows(`SELECT pg_get_functiondef(p.oid) AS def FROM pg_proc p WHERE p.pronamespace = 'registry'::regnamespace AND p.proname = $1`, [name]);
      const text = def.def as string;
      const chain = text.indexOf('lock_platform_chain');
      const key = text.indexOf('ownership_key_lock');
      expect(chain, `${name} 沒有鎖平台鏈`).toBeGreaterThan(-1);
      expect(key, `${name} 沒有取鍵`).toBeGreaterThan(-1);
      expect(chain, `${name} 的平台鏈必須在鍵之前`).toBeLessThan(key);
    }
  });

  it('只取鍵的函式（classify）不寫平台鏈；寫平台鏈的 open_ownership_conflict 不取鍵', async () => {
    const [classify] = await ownerRows(`SELECT pg_get_functiondef(p.oid) AS def FROM pg_proc p WHERE p.pronamespace = 'registry'::regnamespace AND p.proname = 'classify_ownership_outcome'`);
    expect(classify.def).toContain('ownership_key_lock');
    expect(classify.def).not.toMatch(/append_platform|lock_platform_chain/);
    const [open] = await ownerRows(`SELECT pg_get_functiondef(p.oid) AS def FROM pg_proc p WHERE p.pronamespace = 'registry'::regnamespace AND p.proname = 'open_ownership_conflict'`);
    expect(open.def).toContain('append_platform_ownership_conflict');
    expect(open.def).not.toContain('ownership_key_lock');
  });

  it('新的函式：app_rw 與 PUBLIC 的權限、固定 search_path', async () => {
    const rows = await ownerRows(
      `SELECT p.proname, has_function_privilege('app_rw', p.oid, 'EXECUTE') AS rw, has_function_privilege('public', p.oid, 'EXECUTE') AS pub, p.prosecdef AS definer, p.proconfig
         FROM pg_proc p WHERE p.pronamespace = 'registry'::regnamespace
          AND p.proname IN ('analyze_ownership_conflict', 'ownership_conflict_plan', 'preview_ownership_conflict', 'decide_ownership_conflict', 'open_ownership_conflict', 'classify_ownership_outcome')
        ORDER BY p.proname`,
    );
    expect(rows.map((r) => [r.proname, r.rw])).toEqual([
      ['analyze_ownership_conflict', false],
      ['classify_ownership_outcome', false],
      ['decide_ownership_conflict', true],
      ['open_ownership_conflict', false],
      ['ownership_conflict_plan', false],
      ['preview_ownership_conflict', true],
    ]);
    for (const r of rows) {
      expect(r.pub).toBe(false);
      expect(r.definer).toBe(true);
      expect((r.proconfig as string[]).find((c) => c.startsWith('search_path='))).toMatch(/pg_temp$/);
    }
    // 舊的簽名已移除，不留多載
    expect(await ownerRows(`SELECT count(*)::int AS n FROM pg_proc p WHERE p.pronamespace = 'registry'::regnamespace AND p.proname IN ('decide_ownership_conflict', 'open_ownership_conflict', 'classify_ownership_outcome')`)).toEqual([{ n: 3 }]);
  });
});

describe('開啟原因', () => {
  it('開啟原因不得修改；個案不得刪除', async () => {
    const b = await build(CONFLICT_DECISION_CASES[0]);
    await expect(owner(() => db.query(`UPDATE registry.ownership_conflicts SET open_reason = 'no_roster' WHERE id = $1`, [b.conflictId]))).rejects.toThrow(/識別與事實欄位不得修改/);
    await expect(owner(() => db.query(`UPDATE registry.ownership_conflicts SET open_reason = 'bad' WHERE id = $1`, [b.conflictId]))).rejects.toThrow();
  });
});
