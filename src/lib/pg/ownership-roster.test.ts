import type { PGliteInterface } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import seedJson from '../registry/section-code/seed.json';
import type { SectionCodeSeed } from '../registry/section-code/types';
import { PLATFORM_ORG_ID } from '../auth/config';
import { noticesFor } from '../ownership/conflict';
import { decideConflict } from '../ownership/conflict-repository';
import { applicantHolderMasked, validateRoster } from '../ownership/roster';
import { ROSTER_CASES } from '../ownership/roster-cases';
import { pgliteDriver } from './drivers';
import { asRole, createTestDb, type TestDb } from './test-harness';
import { newUlid } from './ulid';
import { createWithTx, type OrgTx, type WithTx } from './with-tx';

// MIL-223 資料段：所有權部的資料表、驗證、寫入點、草稿與讀取函式（migration 0072_ownership_rosters）。
// 一律以 app_rw 從外部觀察；看 registry 的列或直接寫資料時才用 asRole 換成 app_owner。
// 真實 PostgreSQL 才測得到的部分（並發核對）在 ownership-roster.pg.test.ts。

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
const asA = <T>(fn: (tx: OrgTx) => Promise<T>) => asMember(orgA, partyA, fn);
const asB = <T>(fn: (tx: OrgTx) => Promise<T>) => asMember(orgB, partyB, fn);
/**
 * 在別人的單位上放一列營運資料，模擬舊資料或維運的寫入。app_rw 不能這樣寫：
 * 觸發器 properties_a_origin_guard 要求單位是自己建的，所以改用 app_owner 進入組織脈絡寫入。
 */
const plantOperationalRow = (orgId: string, unitId: string) =>
  owner(async () => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [orgId]);
    try {
      await db.query(`INSERT INTO org.properties (id, org_id, rental_unit_id, name, address) VALUES ($1, $2, $3, '營運資料', '某地址')`, [newUlid(), orgId, unitId]);
    } finally {
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    }
  });
const asOperatorIn = <T>(orgId: string, ticket: string, fn: (tx: OrgTx) => Promise<T>, id = operatorId) =>
  withTx({ kind: 'operator', operatorId: id, orgId, ticketId: ticket }, (tx) => fn(tx as OrgTx));
const asPlatform = <T>(fn: (tx: OrgTx) => Promise<T>, id = operatorId) => asOperatorIn(PLATFORM_ORG_ID, 'desk:test', fn, id);

// ---------------------------------------------------------------------------
// 資料準備

let building = 100;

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

/** 建好物件、鍵與送件，等營運者判定。buildingNo 不指定時每次用新的建號。 */
async function applied(orgId: string, partyId: string, buildingNo = String(++building)) {
  const p = await createProperty(orgId, partyId);
  await setKey(orgId, partyId, p.anchorId, buildingNo);
  const s = await submit(orgId, partyId, p.anchorId);
  return { ...p, ...s, buildingNo };
}

interface RosterRow {
  holder_masked: string;
  registration_seq?: string | null;
  share_num?: number | null;
  share_den?: number | null;
  is_applicant?: boolean;
}
interface RosterInput {
  printed_on?: string;
  ownership_type: string;
  rows: RosterRow[];
}

const row = (holder: string, share?: [number, number], extra: Partial<RosterRow> = {}): RosterRow => ({
  holder_masked: holder,
  ...(share ? { share_num: share[0], share_den: share[1] } : {}),
  ...extra,
});
const mine = (holder: string, share?: [number, number], extra: Partial<RosterRow> = {}): RosterRow => row(holder, share, { is_applicant: true, ...extra });
const rosterOf = (ownership_type: string, rows: RosterRow[], printed_on = '2026-11-20'): RosterInput => ({ printed_on, ownership_type, rows });

const TWO_HALVES = rosterOf('common', [mine('王○明', [1, 2], { registration_seq: '0001' }), row('王○華', [1, 2], { registration_seq: '0002' })]);

type DecideRow = { outcome: string; node_id: string | null; property_id: string | null; status: string | null };

/** 營運者判定。遮罩姓名預設取申請人那一列。roster 為 null 時不帶所有權部。 */
function decideWith(orgId: string, itemId: string, roster: RosterInput | null, over: Partial<{ keyMatch: boolean; holderMatch: boolean; masked: string }> = {}) {
  const applicant = roster?.rows.find((r) => r.is_applicant)?.holder_masked ?? '王○明';
  return asOperatorIn(orgId, `desk:decide:${itemId}`, (tx) =>
    tx.query<DecideRow>('SELECT * FROM registry.decide_ownership_check($1, $2, $3, $4, $5, $6, $7::jsonb)', [
      itemId,
      over.keyMatch ?? true,
      over.holderMatch ?? true,
      over.masked ?? applicant,
      '謄本相符',
      newUlid(),
      roster ? JSON.stringify(roster) : null,
    ]),
  );
}

function precheckWith(itemId: string, roster: RosterInput | null) {
  const applicant = roster?.rows.find((r) => r.is_applicant)?.holder_masked ?? '王○明';
  return asPlatform((tx) =>
    tx.query<{ r: string }>('SELECT registry.precheck_ownership_conflict($1, true, true, $2, $3, $4, $5::jsonb) AS r', [
      itemId,
      applicant,
      '謄本相符',
      newUlid(),
      roster ? JSON.stringify(roster) : null,
    ]),
  );
}

/** orgA 建立並核對通過一個物件，帶所有權部。 */
async function verifiedA(roster: RosterInput | null) {
  const a = await applied(orgA, partyA);
  const r = await decideWith(orgA, a.itemId, roster);
  expect(r.rows[0].outcome).toBe('verified');
  return a;
}

const readRoster = (orgId: string, partyId: string, unitId: string) =>
  asMember(orgId, partyId, async (tx) => (await tx.query<Row>('SELECT * FROM registry.get_ownership_roster($1)', [unitId])).rows);
/** 一個明確的交易。deferred 檢查在 COMMIT 時執行，失敗時回滾。PGlite 的 db.transaction 會鎖住 db，callback 內不能再用 db.query。 */
async function inTx(fn: () => Promise<unknown>): Promise<void> {
  await db.exec('BEGIN');
  try {
    await fn();
    await db.exec('COMMIT');
  } catch (error) {
    await db.exec('ROLLBACK').catch(() => undefined);
    throw error;
  }
}
const rosterRows = () => ownerRows('SELECT * FROM registry.ownership_rosters');
const rowRows = () => ownerRows('SELECT * FROM registry.ownership_roster_rows ORDER BY roster_id, row_no');
const linkRows = () => ownerRows('SELECT * FROM registry.holdings ORDER BY roster_id, row_no');
const draftRows = () => ownerRows('SELECT * FROM registry.ownership_roster_drafts');
const nodeStatus = (orgId: string, partyId: string, nodeId: string) =>
  asMember(orgId, partyId, async (tx) => (await tx.query<Row>('SELECT status FROM org.ownership_nodes WHERE id = $1', [nodeId])).rows[0].status as string);

// ---------------------------------------------------------------------------

describe('函式簽名與授權', () => {
  it('decide_ownership_check 與 precheck_ownership_conflict 各只有一個簽名（舊的六參數版已刪除）', async () => {
    const rows = await ownerRows(
      `SELECT p.proname, pg_get_function_arguments(p.oid) AS args, has_function_privilege('app_rw', p.oid, 'EXECUTE') AS rw, has_function_privilege('public', p.oid, 'EXECUTE') AS pub
         FROM pg_proc p WHERE p.pronamespace = 'registry'::regnamespace AND p.proname IN ('decide_ownership_check', 'precheck_ownership_conflict') ORDER BY 1`,
    );
    expect(rows).toHaveLength(2);
    // precheck 的尾端是 p_roster。decide 多兩個尾端參數：第二道確認與失效通知（MIL-225 資料段二）
    expect(rows.map((r) => r.proname)).toEqual(['decide_ownership_check', 'precheck_ownership_conflict']);
    expect(rows[0].args).toMatch(/p_roster jsonb DEFAULT NULL::jsonb, p_confirm_ownership_change boolean DEFAULT false, p_change_notice jsonb DEFAULT NULL::jsonb$/);
    expect(rows[1].args).toMatch(/p_roster jsonb DEFAULT NULL::jsonb$/);
    for (const r of rows) {
      expect(r.rw).toBe(true);
      expect(r.pub).toBe(false);
    }
  });

  it('內部函式 app_rw 沒有 EXECUTE，四張表 app_rw 沒有任何權限', async () => {
    const fns = await ownerRows(
      `SELECT p.proname, has_function_privilege('app_rw', p.oid, 'EXECUTE') AS rw FROM pg_proc p
        WHERE p.pronamespace = 'registry'::regnamespace
          AND p.proname IN ('sum_fractions', 'normalize_ownership_roster', 'record_ownership_roster', 'store_roster_draft', 'assert_ownership_roster_valid', 'ownership_roster_check_trigger')`,
    );
    expect(fns).toHaveLength(6);
    expect(fns.every((f) => f.rw === false)).toBe(true);
    for (const table of ['ownership_rosters', 'ownership_roster_rows', 'holdings', 'ownership_roster_drafts']) {
      await expect(asA((tx) => tx.query(`SELECT * FROM registry.${table}`))).rejects.toThrow(/permission denied/);
      await expect(asA((tx) => tx.query(`DELETE FROM registry.${table}`))).rejects.toThrow(/permission denied/);
    }
  });
});

describe('寫入：通過而且物件成立時，同一個交易記錄所有權部', () => {
  it('單獨所有：一列 1/1，不是推定，申請人那一列對應到申請人的組織與節點', async () => {
    const a = await verifiedA(rosterOf('sole', [mine('王○明')]));
    const [header] = await rosterRows();
    expect(header).toMatchObject({ anchor_id: a.anchorId, ownership_type: 'sole', row_count: 1, source_node_id: a.nodeId, source_submission_id: a.subId, recorded_by: operatorId });
    expect((await ownerRows('SELECT printed_on::text AS d FROM registry.ownership_rosters'))[0].d).toBe('2026-11-20');
    expect(await rowRows()).toEqual([expect.objectContaining({ roster_id: header.id, row_no: 1, holder_masked: '王○明', share_num: 1, share_den: 1, share_presumed: false, registration_seq: null })]);
    expect(await linkRows()).toEqual([expect.objectContaining({ roster_id: header.id, row_no: 1, org_id: orgA, node_id: a.nodeId })]);
    expect(await draftRows()).toEqual([]);
    // 登記名義人只有一個來源：節點的 holder_masked 就是申請人那一列
    const nodeMasked = await asA(async (tx) => (await tx.query<Row>('SELECT holder_masked FROM org.ownership_nodes WHERE id = $1', [a.nodeId])).rows);
    expect(nodeMasked).toEqual([{ holder_masked: '王○明' }]);
  });

  it('單獨所有：明寫 1/1 也可以', async () => {
    await verifiedA(rosterOf('sole', [mine('王○明', [1, 1])]));
    expect(await rowRows()).toEqual([expect.objectContaining({ share_num: 1, share_den: 1, share_presumed: false })]);
  });

  it('分別共有，兩人各二分之一：兩列，申請人是第一列', async () => {
    const a = await verifiedA(TWO_HALVES);
    const rows = await rowRows();
    expect(rows.map((r) => [r.row_no, r.holder_masked, r.share_num, r.share_den, r.share_presumed, r.registration_seq])).toEqual([
      [1, '王○明', 1, 2, false, '0001'],
      [2, '王○華', 1, 2, false, '0002'],
    ]);
    expect(await linkRows()).toEqual([expect.objectContaining({ row_no: 1, org_id: orgA, node_id: a.nodeId })]);
  });

  it('申請人不一定是第一列：對應跟著標記走', async () => {
    await verifiedA(rosterOf('common', [row('王○華', [1, 2]), mine('王○明', [1, 2])]));
    expect(await linkRows()).toEqual([expect.objectContaining({ row_no: 2, org_id: orgA })]);
  });

  it('分別共有，三人各三分之一', async () => {
    await verifiedA(rosterOf('common', [mine('王○明', [1, 3]), row('王○華', [1, 3]), row('王○珍', [1, 3])]));
    expect((await rowRows()).map((r) => [r.share_num, r.share_den])).toEqual([[1, 3], [1, 3], [1, 3]]);
  });

  it('分別共有，分母不同的分數用整數運算加總：1/2 + 1/3 + 1/6 等於 1', async () => {
    await verifiedA(rosterOf('common', [mine('王○明', [1, 2]), row('王○華', [1, 3]), row('王○珍', [1, 6])]));
    expect(await rowRows()).toHaveLength(3);
  });

  it('分別共有，大分母不會因為浮點誤差被誤拒：1/999999 與 999998/999999', async () => {
    await verifiedA(rosterOf('common', [mine('王○明', [1, 999999]), row('王○華', [999998, 999999])]));
    expect(await rowRows()).toHaveLength(2);
  });

  it('公同共有沒填比例：推定均等，每列 1/n 並標記推定', async () => {
    await verifiedA(rosterOf('joint', [mine('王○明'), row('王○華'), row('王○珍')]));
    expect((await rowRows()).map((r) => [r.share_num, r.share_den, r.share_presumed])).toEqual([
      [1, 3, true],
      [1, 3, true],
      [1, 3, true],
    ]);
  });

  it('公同共有填了比例：照填的記，不是推定，合計必須等於 1', async () => {
    await verifiedA(rosterOf('joint', [mine('王○明', [1, 4]), row('王○華', [3, 4])]));
    expect((await rowRows()).map((r) => [r.share_num, r.share_den, r.share_presumed])).toEqual([
      [1, 4, false],
      [3, 4, false],
    ]);
  });

  it('分別共有沒填比例：不明時推定均等', async () => {
    await verifiedA(rosterOf('common', [mine('王○明'), row('王○華')]));
    expect((await rowRows()).map((r) => [r.share_num, r.share_den, r.share_presumed])).toEqual([
      [1, 2, true],
      [1, 2, true],
    ]);
  });

  it('登記次序可以重複，也可以不填', async () => {
    await verifiedA(rosterOf('common', [mine('王○明', [1, 2], { registration_seq: '0001' }), row('王○華', [1, 2], { registration_seq: '0001' })]));
    expect((await rowRows()).map((r) => r.registration_seq)).toEqual(['0001', '0001']);
  });

  it('遮罩姓名可以重複（第二類謄本只有部分姓名）', async () => {
    await verifiedA(rosterOf('common', [mine('王○明', [1, 2]), row('王○明', [1, 2])]));
    expect(await rowRows()).toHaveLength(2);
  });

  it('不帶所有權部（NULL）：核對照常通過，不記錄', async () => {
    await verifiedA(null);
    expect(await rosterRows()).toEqual([]);
    expect(await draftRows()).toEqual([]);
  });

  it('不符合（驗證失敗）：不記錄所有權部，也不存草稿', async () => {
    const a = await applied(orgA, partyA);
    const r = await decideWith(orgA, a.itemId, TWO_HALVES, { holderMatch: false });
    expect(r.rows[0].outcome).toBe('failed');
    expect(await rosterRows()).toEqual([]);
    expect(await draftRows()).toEqual([]);
  });
});

describe('驗證：不合格的所有權部整筆被拒，什麼都不寫', () => {
  const cases: Array<[string, RosterInput | (() => RosterInput), RegExp]> = [
    ['分別共有合計小於 1', rosterOf('common', [mine('王○明', [1, 2]), row('王○華', [1, 3])]), /合計必須等於 1/],
    ['分別共有合計大於 1', rosterOf('common', [mine('王○明', [2, 3]), row('王○華', [2, 3])]), /合計必須等於 1/],
    ['公同共有填了但合計不是 1', rosterOf('joint', [mine('王○明', [1, 4]), row('王○華', [1, 4])]), /合計必須等於 1/],
    ['只有部分列填了應有部分', rosterOf('common', [mine('王○明', [1, 2]), row('王○華')]), /每一列都填，或全部不填/],
    ['分子只填了一個', rosterOf('common', [mine('王○明', [1, 2]), row('王○華', undefined, { share_num: 1 })]), /同時填分子與分母/],
    ['分子大於分母', rosterOf('common', [mine('王○明', [3, 2]), row('王○華', [1, 2])]), /分子不得大於分母/],
    ['分子是零', rosterOf('common', [mine('王○明', [0, 2]), row('王○華', [1, 2])]), /正整數/],
    ['分母超過六位數', rosterOf('common', [mine('王○明', [1, 1000000]), row('王○華', [1, 2])]), /不得超過六位數/],
    ['應有部分不是整數', rosterOf('common', [mine('王○明', [1.5, 3]), row('王○華', [1, 2])]), /正整數/],
    ['應有部分是字串', rosterOf('common', [mine('王○明', ['1', '2'] as unknown as [number, number]), row('王○華', [1, 2])]), /同時填分子與分母/],
    ['單獨所有有兩列', rosterOf('sole', [mine('王○明'), row('王○華')]), /單獨所有只能有一列/],
    ['單獨所有不是 1/1', rosterOf('sole', [mine('王○明', [1, 2])]), /必須是 1\/1/],
    ['分別共有只有一列', rosterOf('common', [mine('王○明', [1, 1])]), /兩列以上/],
    ['公同共有只有一列', rosterOf('joint', [mine('王○明')]), /兩列以上/],
    ['沒有標出申請人', rosterOf('common', [row('王○明', [1, 2]), row('王○華', [1, 2])]), /只能標一列/],
    ['標了兩個申請人', rosterOf('common', [mine('王○明', [1, 2]), mine('王○華', [1, 2])]), /只能標一列/],
    ['遮罩姓名含身分證字號', rosterOf('common', [mine('王○明', [1, 2]), row('A123456789', [1, 2])]), /不得含證號/],
    ['遮罩姓名含六位以上連續數字', rosterOf('common', [mine('王○明', [1, 2]), row('王○華123456', [1, 2])]), /不得含證號/],
    ['遮罩姓名是空的', rosterOf('common', [mine('王○明', [1, 2]), row('  ', [1, 2])]), /不得含證號，也不得為空/],
    ['遮罩姓名超過 40 字', rosterOf('common', [mine('王○明', [1, 2]), row('王'.repeat(41), [1, 2])]), /不得含證號，也不得為空或超過 40 字/],
    ['登記次序不是 4 位數字', rosterOf('common', [mine('王○明', [1, 2], { registration_seq: '12' }), row('王○華', [1, 2])]), /登記次序必須是 4 位數字/],
    ['列印日期晚於今天', rosterOf('common', [mine('王○明', [1, 2]), row('王○華', [1, 2])], '2999-01-01'), /不得晚於今天/],
    ['列印日期不是有效日期', rosterOf('common', [mine('王○明', [1, 2]), row('王○華', [1, 2])], '2026-02-30'), /有效的日期/],
    ['列印日期格式錯誤', rosterOf('common', [mine('王○明', [1, 2]), row('王○華', [1, 2])], '2026/11/20'), /YYYY-MM-DD/],
    ['沒有列印日期', { ownership_type: 'common', rows: [mine('王○明', [1, 2]), row('王○華', [1, 2])] }, /YYYY-MM-DD/],
    ['類型不明', rosterOf('tenancy_in_common', [mine('王○明', [1, 2]), row('王○華', [1, 2])]), /共有的類型/],
    ['沒有任何列', rosterOf('sole', []), /1 到 50 列/],
    ['超過 50 列', () => rosterOf('joint', [mine('王○明'), ...Array.from({ length: 50 }, () => row('王○華'))]), /1 到 50 列/],
    ['申請人那一列的遮罩姓名與判定填的不同', () => rosterOf('common', [mine('王○明', [1, 2]), row('王○華', [1, 2])]), /必須與判定填的登記名義人相同/],
  ];

  it.each(cases)('%s', async (name, input, message) => {
    const a = await applied(orgA, partyA);
    const roster = typeof input === 'function' ? input() : input;
    const masked = name.startsWith('申請人那一列') ? '王○華' : undefined;
    await expect(decideWith(orgA, a.itemId, roster, { masked })).rejects.toThrow(message);
    expect(await rosterRows()).toEqual([]);
    expect(await draftRows()).toEqual([]);
    expect(await nodeStatus(orgA, partyA, a.nodeId)).toBe('pending_verification');
    expect((await ownerRows('SELECT status FROM registry.review_items WHERE id = $1', [a.itemId]))[0].status).toBe('open');
  });

  it('偵測階段（precheck）也驗證：不合格的所有權部被拒，不論有沒有衝突', async () => {
    const a = await applied(orgA, partyA);
    await expect(precheckWith(a.itemId, rosterOf('common', [mine('王○明', [1, 2]), row('王○華', [1, 3])]))).rejects.toThrow(/合計必須等於 1/);
    expect(await ownerRows(`SELECT 1 FROM registry.ownership_decisions WHERE item_id = $1`, [a.itemId])).toEqual([]);
  });

  it('兩項比對不全相符時不看所有權部：不合格的所有權部也不擋判定失敗', async () => {
    const a = await applied(orgA, partyA);
    const r = await decideWith(orgA, a.itemId, rosterOf('common', [mine('王○明', [1, 2]), row('王○華', [1, 3])]), { keyMatch: false });
    expect(r.rows[0].outcome).toBe('failed');
  });
});

describe('被個案擋住（held）：所有權部存成草稿，不套用', () => {
  async function earlierVerified() {
    // 兩個組織申請同一個鍵：A 先通過
    const a = await applied(orgA, partyA, '777');
    expect((await decideWith(orgA, a.itemId, TWO_HALVES)).rows[0].outcome).toBe('verified');
    return a;
  }

  it('平台脈絡偵測到衝突：存草稿，沒有所有權部，節點維持待驗證', async () => {
    await earlierVerified();
    const b = await applied(orgB, partyB, '777');
    const draftRoster = rosterOf('common', [mine('王○明', [1, 2]), row('王○華', [1, 2])]);
    expect((await precheckWith(b.itemId, draftRoster)).rows[0].r).toBe('held');
    const drafts = await draftRows();
    expect(drafts).toHaveLength(1);
    expect(drafts[0]).toMatchObject({ org_id: orgB, node_id: b.nodeId });
    expect(drafts[0].roster.ownership_type).toBe('common');
    expect(drafts[0].roster.rows).toHaveLength(2);
    // 只有 A 的那一份所有權部，B 沒有
    expect(await rosterRows()).toHaveLength(1);
    expect(await nodeStatus(orgB, partyB, b.nodeId)).toBe('pending_verification');
  });

  it('草稿是正規化的內容：推定的應有部分與申請人那一列都在裡面', async () => {
    await earlierVerified();
    const b = await applied(orgB, partyB, '777');
    await precheckWith(b.itemId, rosterOf('joint', [mine('王○明'), row('王○華'), row('王○珍')]));
    const [d] = await draftRows();
    expect(d.roster.rows.map((r: Row) => [r.row_no, r.share_num, r.share_den, r.share_presumed, r.is_applicant])).toEqual([
      [1, 1, 3, true, true],
      [2, 1, 3, true, false],
      [3, 1, 3, true, false],
    ]);
  });

  it('兩個交易之間的競態：沒有先偵測，直接判定也存草稿', async () => {
    await earlierVerified();
    const b = await applied(orgB, partyB, '777');
    const r = await decideWith(orgB, b.itemId, TWO_HALVES);
    expect(r.rows[0]).toMatchObject({ outcome: 'held', status: 'pending_verification' });
    expect(await draftRows()).toHaveLength(1);
    expect(await rosterRows()).toHaveLength(1);
  });

  it('同一個項目再偵測：不再存第二份草稿', async () => {
    await earlierVerified();
    const b = await applied(orgB, partyB, '777');
    await precheckWith(b.itemId, TWO_HALVES);
    expect((await precheckWith(b.itemId, TWO_HALVES)).rows[0].r).toBe('held');
    expect((await decideWith(orgB, b.itemId, TWO_HALVES)).rows[0].outcome).toBe('held');
    expect(await draftRows()).toHaveLength(1);
  });

  it('草稿被擋住的組織自己讀不到：app_rw 沒有權限，物件也沒有所有權部可讀', async () => {
    await earlierVerified();
    const b = await applied(orgB, partyB, '777');
    await precheckWith(b.itemId, TWO_HALVES);
    await expect(asB((tx) => tx.query('SELECT * FROM registry.ownership_roster_drafts'))).rejects.toThrow(/permission denied/);
    expect(await readRoster(orgB, partyB, b.unitId)).toEqual([]);
  });

  it('草稿只增不改', async () => {
    await earlierVerified();
    const b = await applied(orgB, partyB, '777');
    await precheckWith(b.itemId, TWO_HALVES);
    await expect(owner(() => db.query('UPDATE registry.ownership_roster_drafts SET org_id = org_id'))).rejects.toThrow(/只增不改/);
    await expect(owner(() => db.query('DELETE FROM registry.ownership_roster_drafts'))).rejects.toThrow(/只增不改/);
  });
});

describe('讀取：get_ownership_roster', () => {
  it('通過核對的屋主讀得到：類型、列印日期、每一列與自己是哪一列', async () => {
    const a = await verifiedA(TWO_HALVES);
    const rows = await readRoster(orgA, partyA, a.unitId);
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => [r.ownership_type, r.recorded, r.row_count, r.row_no, r.registration_seq, r.holder_masked, r.share_num, r.share_den, r.share_presumed, r.is_mine])).toEqual([
      ['common', true, 2, 1, '0001', '王○明', 1, 2, false, true],
      ['common', true, 2, 2, '0002', '王○華', 1, 2, false, false],
    ]);
    const printed = await asMember(orgA, partyA, async (tx) => (await tx.query<Row>('SELECT printed_on::text AS d FROM registry.get_ownership_roster($1) LIMIT 1', [a.unitId])).rows[0].d);
    expect(printed).toBe('2026-11-20');
  });

  it('回應只有規定的欄位，沒有任何組織、節點、送件或營運者的 ID', async () => {
    const a = await verifiedA(TWO_HALVES);
    const rows = await readRoster(orgA, partyA, a.unitId);
    expect(Object.keys(rows[0]).sort()).toEqual(
      ['cause_occurred_on', 'holder_masked', 'is_mine', 'ownership_type', 'printed_on', 'recorded', 'registered_on', 'registration_reason', 'registration_reason_other', 'registration_seq', 'row_count', 'row_no', 'share_den', 'share_num', 'share_presumed'].sort(),
    );
    const text = JSON.stringify(rows);
    for (const id of [orgA, orgB, partyA, operatorId, a.nodeId, a.subId, a.itemId, a.anchorId]) expect(text).not.toContain(id);
  });

  it('沒有所有權部的已核對物件：回「單獨所有，未記錄」的固定形狀', async () => {
    const a = await verifiedA(null);
    const rows = await readRoster(orgA, partyA, a.unitId);
    expect(rows).toEqual([
      { ownership_type: 'sole', printed_on: null, recorded: false, row_count: 1, row_no: 1, registration_seq: null, holder_masked: '王○明', share_num: 1, share_den: 1, share_presumed: false, is_mine: true, registered_on: null, cause_occurred_on: null, registration_reason: null, registration_reason_other: null },
    ]);
  });

  it('別的組織讀不到，結果與讀不存在的單位逐值相同', async () => {
    const a = await verifiedA(TWO_HALVES);
    const other = await createProperty(orgB, partyB);
    const real = await readRoster(orgB, partyB, a.unitId);
    const ghost = await readRoster(orgB, partyB, newUlid());
    expect(real).toEqual([]);
    expect(real).toEqual(ghost);
    // B 自己的物件（申請中）也是空的
    expect(await readRoster(orgB, partyB, other.unitId)).toEqual([]);
  });

  it('同一筆物件上只有物件列的組織（例如代管業者的營運資料）讀不到', async () => {
    const a = await verifiedA(TWO_HALVES);
    await plantOperationalRow(orgC, a.unitId);
    expect(await readRoster(orgC, partyC, a.unitId)).toEqual([]);
  });

  it('同一筆物件上節點是待驗證或驗證失敗的組織讀不到', async () => {
    const a = await verifiedA(TWO_HALVES);
    await plantOperationalRow(orgC, a.unitId);
    const s = await submit(orgC, partyC, a.anchorId);
    expect(await nodeStatus(orgC, partyC, s.nodeId)).toBe('pending_verification');
    expect(await readRoster(orgC, partyC, a.unitId)).toEqual([]);
  });

  it('別的物件的屋主讀不到：另一個已核對的物件有自己的所有權部', async () => {
    const a = await verifiedA(TWO_HALVES);
    const b = await applied(orgB, partyB);
    await decideWith(orgB, b.itemId, rosterOf('sole', [mine('李○安')]));
    expect((await readRoster(orgB, partyB, b.unitId)).map((r) => r.holder_masked)).toEqual(['李○安']);
    expect(await readRoster(orgB, partyB, a.unitId)).toEqual([]);
    expect((await readRoster(orgA, partyA, a.unitId)).map((r) => r.holder_masked)).toEqual(['王○明', '王○華']);
  });

  it('沒有組織脈絡、只有 party 脈絡、輸入 NULL：都是空的', async () => {
    const a = await verifiedA(TWO_HALVES);
    expect((await withTx({ kind: 'control' }, (tx) => tx.query('SELECT * FROM registry.get_ownership_roster($1)', [a.unitId]))).rows).toEqual([]);
    expect((await withTx({ kind: 'party', partyId: newUlid() }, (tx) => tx.query('SELECT * FROM registry.get_ownership_roster($1)', [a.unitId]))).rows).toEqual([]);
    expect(await asMember(orgA, partyA, async (tx) => (await tx.query('SELECT * FROM registry.get_ownership_roster(NULL)')).rows)).toEqual([]);
  });

  it('節點失效後讀不到', async () => {
    const a = await verifiedA(TWO_HALVES);
    await owner(async () => {
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [orgA]);
      await db.query('SELECT registry.lapse_ownership_node($1)', [a.nodeId]);
    });
    expect(await readRoster(orgA, partyA, a.unitId)).toEqual([]);
  });

  it('列印日期最新的一份為準：同一個錨點有兩份時讀較新的那一份', async () => {
    const a = await verifiedA(TWO_HALVES);
    // 用 app_owner 模擬 MIL-225 之後的第二份（較新的列印日期），申請人那一列沿用同一個組織
    const newer = newUlid();
    await owner(async () => {
      await inTx(async () => {
        await db.query(
          `INSERT INTO registry.ownership_rosters (id, anchor_id, ownership_type, printed_on, row_count, source_node_id, source_submission_id, recorded_by)
           VALUES ($1, $2, 'sole', DATE '2026-11-25', 1, $3, $4, $5)`,
          [newer, a.anchorId, a.nodeId, a.subId, operatorId],
        );
        await db.query(`INSERT INTO registry.ownership_roster_rows (roster_id, row_no, holder_masked, share_num, share_den) VALUES ($1, 1, '王○明', 1, 1)`, [newer]);
        await db.query(`SELECT registry.record_holding($1, 1, $2, $3, NULL, false)`, [newer, orgA, a.nodeId]);
      });
    });
    const rows = await readRoster(orgA, partyA, a.unitId);
    expect(rows.map((r) => [r.ownership_type, r.holder_masked])).toEqual([['sole', '王○明']]);
  });

  it('個案決定並存後，後來的一方沿合併鏈讀到存續物件的所有權部，但每一列都不是自己的', async () => {
    const a = await applied(orgA, partyA, '888');
    await decideWith(orgA, a.itemId, TWO_HALVES);
    const b = await applied(orgB, partyB, '888');
    // 營運者沒帶所有權部（no_roster）：沒有可比對的所有權部，並存照舊只寫標記，不補對應（MIL-225 資料段三的舊行為）
    expect((await precheckWith(b.itemId, null)).rows[0].r).toBe('held');
    // 後來的一方在決定前讀不到
    expect(await readRoster(orgB, partyB, b.unitId)).toEqual([]);
    await asOperatorIn(orgB, `desk:decide:${b.itemId}`, (tx) => decideConflict(tx, b.itemId, { decision: 'coexist', reason: '兩方都有權利', basis: null }, newUlid(), noticesFor('coexist', null)));
    const rows = await readRoster(orgB, partyB, b.unitId);
    expect(rows.map((r) => [r.holder_masked, r.is_mine])).toEqual([
      ['王○明', false],
      ['王○華', false],
    ]);
    // 先前的一方仍看得到自己是第一列
    expect((await readRoster(orgA, partyA, a.unitId)).map((r) => r.is_mine)).toEqual([true, false]);
  });
});

describe('延遲檢查：直接寫 SQL 也繞不過', () => {
  const anchorAndNode = async () => {
    const a = await verifiedA(TWO_HALVES);
    return a;
  };
  const header = (id: string, a: { anchorId: string; nodeId: string; subId: string }, type: string, count: number) =>
    db.query(
      `INSERT INTO registry.ownership_rosters (id, anchor_id, ownership_type, printed_on, row_count, source_node_id, source_submission_id, recorded_by)
       VALUES ($1, $2, $3, DATE '2026-11-10', $4, $5, $6, $7)`,
      [id, a.anchorId, type, count, a.nodeId, a.subId, operatorId],
    );
  const rowSql = (id: string, n: number, num: number, den: number) =>
    db.query(`INSERT INTO registry.ownership_roster_rows (roster_id, row_no, holder_masked, share_num, share_den) VALUES ($1, $2, $3, $4, $5)`, [id, n, `王○${n}`, num, den]);
  const link = (id: string, n: number, orgId: string, nodeId: string) =>
    db.query(`SELECT registry.record_holding($1, $2, $3, $4, NULL, false)`, [id, n, orgId, nodeId]);

  it('合法的整組寫入可以提交', async () => {
    const a = await anchorAndNode();
    const id = newUlid();
    await owner(() =>
      inTx(async () => {
        await header(id, a, 'common', 2);
        await rowSql(id, 1, 1, 2);
        await rowSql(id, 2, 1, 2);
        await link(id, 1, orgA, a.nodeId);
      }),
    );
    expect(await rosterRows()).toHaveLength(2);
  });

  it('合計不是 1 的分別共有，提交時被擋下', async () => {
    const a = await anchorAndNode();
    const id = newUlid();
    await expect(
      owner(() =>
        inTx(async () => {
          await header(id, a, 'common', 2);
          await rowSql(id, 1, 1, 2);
          await rowSql(id, 2, 1, 3);
          await link(id, 1, orgA, a.nodeId);
        }),
      ),
    ).rejects.toThrow(/合計必須等於 1/);
    expect(await rosterRows()).toHaveLength(1);
  });

  it('單獨所有不是 1/1、列數與標頭不符、列次序不連續、類型與列數不符，提交時被擋下', async () => {
    const a = await anchorAndNode();
    const attempts: Array<[RegExp, (id: string) => Promise<unknown>]> = [
      [/1\/1/, async (id) => { await header(id, a, 'sole', 1); await rowSql(id, 1, 1, 2); await link(id, 1, orgA, a.nodeId); }],
      [/列數與標頭不符/, async (id) => { await header(id, a, 'common', 3); await rowSql(id, 1, 1, 2); await rowSql(id, 2, 1, 2); await link(id, 1, orgA, a.nodeId); }],
      [/列數與標頭不符/, async (id) => { await header(id, a, 'common', 2); await rowSql(id, 1, 1, 2); await rowSql(id, 3, 1, 2); await link(id, 1, orgA, a.nodeId); }],
      [/兩列以上/, async (id) => { await header(id, a, 'joint', 1); await rowSql(id, 1, 1, 1); await link(id, 1, orgA, a.nodeId); }],
    ];
    for (const [message, attempt] of attempts) {
      const id = newUlid();
      await expect(owner(() => inTx(async () => { await attempt(id); }))).rejects.toThrow(message);
    }
    expect(await rosterRows()).toHaveLength(1);
  });

  it('沒有對應的新所有權部、對應兩列的新所有權部，提交時被擋下', async () => {
    const a = await anchorAndNode();
    const noLink = newUlid();
    await expect(
      owner(() => inTx(async () => { await header(noLink, a, 'common', 2); await rowSql(noLink, 1, 1, 2); await rowSql(noLink, 2, 1, 2); })),
    ).rejects.toThrow(/剛好對應一列/);
    const twoLinks = newUlid();
    await expect(
      owner(() =>
        inTx(async () => {
          await header(twoLinks, a, 'common', 2);
          await rowSql(twoLinks, 1, 1, 2);
          await rowSql(twoLinks, 2, 1, 2);
          await link(twoLinks, 1, orgA, a.nodeId);
          await link(twoLinks, 2, orgB, newUlid());
        }),
      ),
    ).rejects.toThrow(/剛好對應一列/);
  });

  it('事後在既有所有權部多插一列，被擋下', async () => {
    const a = await anchorAndNode();
    const [h] = await rosterRows();
    expect(h.anchor_id).toBe(a.anchorId);
    await expect(owner(() => rowSql(h.id, 3, 1, 2))).rejects.toThrow(/列數與標頭不符/);
  });

  it('一個組織在同一份所有權部只能對應一列，一列只能對應一個組織', async () => {
    const a = await anchorAndNode();
    const [h] = await rosterRows();
    await expect(owner(() => link(h.id, 2, orgA, a.nodeId))).rejects.toThrow(/duplicate key|unique/i);
    await expect(owner(() => link(h.id, 1, orgB, newUlid()))).rejects.toThrow(/已有活的對應/);
  });

  it('標頭、列、對應寫入後不可改、不可刪、不可清空', async () => {
    await anchorAndNode();
    for (const table of ['ownership_rosters', 'ownership_roster_rows', 'holdings']) {
      await expect(owner(() => db.query(`UPDATE registry.${table} SET roster_id = roster_id`.replace('roster_id = roster_id', table === 'ownership_rosters' ? 'id = id' : 'roster_id = roster_id')))).rejects.toThrow(/只增不改/);
      await expect(owner(() => db.query(`DELETE FROM registry.${table}`))).rejects.toThrow(/只增不改/);
      await expect(owner(() => db.query(`TRUNCATE registry.${table} CASCADE`))).rejects.toThrow(/只增不改/);
    }
  });

  it('表的 CHECK：分母超過六位數、分子大於分母、遮罩姓名含證號', async () => {
    const a = await anchorAndNode();
    const bad = async (insert: (id: string) => Promise<unknown>) => {
      const id = newUlid();
      await expect(owner(() => inTx(async () => { await header(id, a, 'common', 2); await insert(id); }))).rejects.toThrow(/violates check constraint/);
    };
    await bad((id) => rowSql(id, 1, 1, 1000000));
    await bad((id) => rowSql(id, 1, 3, 2));
    await bad((id) =>
      db.query(`INSERT INTO registry.ownership_roster_rows (roster_id, row_no, holder_masked, share_num, share_den) VALUES ($1, 1, 'A123456789', 1, 2)`, [id]),
    );
  });
});

describe('營運者讀取：ownership_roster_for_item', () => {
  const forItem = (itemId: string, orgId = PLATFORM_ORG_ID, id = operatorId) =>
    asOperatorIn(orgId, 'desk:roster', async (tx) => (await tx.query<{ r: Row | null }>('SELECT registry.ownership_roster_for_item($1) AS r', [itemId])).rows[0].r, id);

  it('已記錄的所有權部：類型、日期、每一列與申請人那一列，沒有任何 ID', async () => {
    const a = await verifiedA(TWO_HALVES);
    const r = await forItem(a.itemId);
    expect(r).toMatchObject({ status: 'recorded', ownership_type: 'common', printed_on: '2026-11-20' });
    expect(r!.rows.map((x: Row) => [x.row_no, x.holder_masked, x.share_num, x.share_den, x.is_applicant])).toEqual([
      [1, '王○明', 1, 2, true],
      [2, '王○華', 1, 2, false],
    ]);
    const text = JSON.stringify(r);
    for (const id of [orgA, a.nodeId, a.subId, a.anchorId]) expect(text).not.toContain(id);
  });

  it('被個案擋住時讀得到草稿', async () => {
    const a = await applied(orgA, partyA, '999');
    await decideWith(orgA, a.itemId, TWO_HALVES);
    const b = await applied(orgB, partyB, '999');
    await precheckWith(b.itemId, rosterOf('common', [mine('李○安', [1, 3]), row('李○華', [2, 3])]));
    const r = await forItem(b.itemId);
    expect(r).toMatchObject({ status: 'draft', ownership_type: 'common' });
    expect(r!.rows.map((x: Row) => [x.holder_masked, x.is_applicant])).toEqual([
      ['李○安', true],
      ['李○華', false],
    ]);
  });

  it('沒有所有權部、項目不存在：回 NULL', async () => {
    const a = await verifiedA(null);
    expect(await forItem(a.itemId)).toBeNull();
    expect(await forItem(newUlid())).toBeNull();
  });

  it('只有平台營運者：組織成員、非平台成員、營運者進入組織脈絡都被拒絕', async () => {
    const a = await verifiedA(TWO_HALVES);
    const call = (tx: OrgTx) => tx.query('SELECT registry.ownership_roster_for_item($1)', [a.itemId]);
    await expect(asA(call)).rejects.toThrow(/只有平台營運者/);
    await expect(asPlatform(call, outsiderId)).rejects.toThrow(/只有平台營運者/);
    await expect(asOperatorIn(orgA, 'desk:x', call)).rejects.toThrow(/只有平台營運者/);
  });
});

describe('sum_fractions', () => {
  it('整數運算：無窮小數與大分母都精確', async () => {
    const sum = async (nums: number[], dens: number[]) =>
      (await owner(async () => (await db.query<{ s: string[] }>(`SELECT registry.sum_fractions($1::numeric[], $2::numeric[]) AS s`, [nums, dens])).rows))[0].s.map(String);
    expect(await sum([1, 1, 1], [3, 3, 3])).toEqual(['1', '1']);
    expect(await sum([1, 1, 1], [2, 3, 6])).toEqual(['1', '1']);
    expect(await sum([1, 1], [2, 3])).toEqual(['5', '6']);
    expect(await sum([1, 999998], [999999, 999999])).toEqual(['1', '1']);
    expect(await sum([1, 1], [999983, 999979])).not.toEqual(['1', '1']);
    expect(await sum([], [])).toEqual(['0', '1']);
  });
});

describe('資料庫與 TypeScript 的驗證逐案相同', () => {
  // 同一份案例（src/lib/ownership/roster-cases.ts）：TypeScript 的 validateRoster 與資料庫的 normalize_ownership_roster
  // 對每個輸入都要同時接受或同時拒絕，接受時正規化的結果逐欄相同（含推定的應有部分）。
  it.each(ROSTER_CASES.map((c) => [c.name, c] as const))('%s', async (_name, c) => {
    const ts = validateRoster(c.roster, new Date());
    expect(ts.ok).toBe(c.ok);
    const masked = ts.ok ? applicantHolderMasked(ts.normalized) : '甲';
    const call = () =>
      owner(async () => (await db.query<{ r: unknown }>('SELECT registry.normalize_ownership_roster($1::jsonb, $2) AS r', [JSON.stringify(c.roster), masked])).rows[0].r);
    if (ts.ok) {
      expect(await call()).toEqual(ts.normalized);
    } else {
      await expect(call()).rejects.toThrow();
    }
  });
});
