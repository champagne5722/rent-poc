import { readFileSync } from 'node:fs';
import type { PGliteInterface } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import seedJson from '../registry/section-code/seed.json';
import type { SectionCodeSeed } from '../registry/section-code/types';
import { PLATFORM_ORG_ID } from '../auth/config';
import { LAPSED_NOTIFICATION } from '../ownership/messages';
import { row as baseRow, roster as makeRoster, HALF, twoHalves } from '../ownership/outcome-cases';
import { REASON_OTHER_CASES, REGISTRATION_REASON_CASES } from '../ownership/roster-cases';
import type { RosterInput, RosterRowInput } from '../ownership/roster';
import { REGISTRATION_REASONS } from '../ownership/roster';
import { pgliteDriver } from './drivers';
import { asRole, createTestDb, type TestDb } from './test-harness';
import { newUlid } from './ulid';
import { createWithTx, type OrgTx, type WithTx } from './with-tx';

// MIL-237 資料段：核對時記錄謄本的登記日期、原因發生日期與登記原因（migration 0097）。
// 一律以 app_rw 從外部觀察；看 registry 的列或直接寫資料時才用 asRole 換成 app_owner。
// 資料庫與 TypeScript 的逐案對照在 ownership-roster.test.ts（ROSTER_CASES）與本檔最前面的兩個案例表。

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
const orgX = newUlid();
const partyA = newUlid();
const partyB = newUlid();
const partyD = newUlid();
const partyC = newUlid();
const partyX = newUlid();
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
    await db.query(`INSERT INTO control.orgs (id, name, kind) VALUES ($1, '甲方', 'owner'), ($2, '乙方', 'owner'), ($3, '丁方', 'owner'), ($4, '丙方', 'owner'), ($5, '戊方', 'owner')`, [orgA, orgB, orgD, orgC, orgX]);
    for (const [partyId, userId, name] of [
      [partyA, newUlid(), '甲方成員'],
      [partyB, newUlid(), '乙方成員'],
      [partyD, newUlid(), '丁方成員'],
      [partyC, newUlid(), '丙方成員'],
      [partyX, newUlid(), '戊方成員'],
      [newUlid(), operatorId, '營運者'],
    ] as const) {
      await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, $3)`, [partyId, `${partyId.toLowerCase()}@example.com`, name]);
      await db.query(`INSERT INTO control.users (id, party_id) VALUES ($1, $2)`, [userId, partyId]);
    }
    await db.query(`INSERT INTO control.org_memberships (id, org_id, user_id, role) VALUES ($1, $2, $3, 'admin')`, [newUlid(), PLATFORM_ORG_ID, operatorId]);
  });
});

const PARTY_OF: Record<string, string> = { [orgA]: partyA, [orgB]: partyB, [orgD]: partyD, [orgC]: partyC, [orgX]: partyX };
const asMember = <T>(orgId: string, fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId, partyId: PARTY_OF[orgId] }, fn);
const asOperatorIn = <T>(orgId: string, ticket: string, fn: (tx: OrgTx) => Promise<T>) =>
  withTx({ kind: 'operator', operatorId, orgId, ticketId: ticket }, (tx) => fn(tx as OrgTx));
const asPlatform = <T>(fn: (tx: OrgTx) => Promise<T>) => asOperatorIn(PLATFORM_ORG_ID, 'desk:test', fn);

// ---------------------------------------------------------------------------
// 資料準備

let building = 8000;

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

async function setKey(orgId: string, anchorId: string, buildingNo: string) {
  await asMember(orgId, (tx) => tx.query('SELECT * FROM registry.assign_anchor_key($1, $2, $3, $4, $5, NULL, $6)', [anchorId, k.city, k.town, k.section, buildingNo, newUlid()]));
}

async function submit(orgId: string, anchorId: string) {
  const itemId = newUlid();
  const subId = newUlid();
  const { rows } = await asMember(orgId, (tx) =>
    tx.query<{ node_id: string }>(
      'SELECT * FROM registry.submit_ownership_transcript($1, $2, $3, $4, $5, $6, false, NULL, NULL, NULL, NULL, $7, $8, 1234, $9, $10)',
      [anchorId, newUlid(), subId, itemId, '王大明', new Date('2026-11-09T00:00:00Z'), `org/${orgId}/transcripts/${subId}.pdf`, 'a'.repeat(64), 'application/pdf', '謄本.pdf'],
    ),
  );
  return { itemId, subId, nodeId: rows[0].node_id };
}

async function applied(orgId: string, buildingNo = String(++building)) {
  const p = await createProperty(orgId);
  await setKey(orgId, p.anchorId, buildingNo);
  const s = await submit(orgId, p.anchorId);
  return { ...p, ...s, buildingNo, orgId };
}

// 一列的三項（MIL-237）。extra 蓋過預設值
type Extra = Pick<RosterRowInput, 'registered_on' | 'cause_occurred_on' | 'registration_reason' | 'registration_reason_other'>;
const withExtra = (r: RosterRowInput, extra: Extra): RosterRowInput => ({ ...r, ...extra });

const A_ROW1: Extra = { registered_on: '2026-11-10', cause_occurred_on: '2026-10-20', registration_reason: '買賣', registration_reason_other: null };
const A_ROW2: Extra = { registered_on: '2025-03-04', cause_occurred_on: '2025-03-01', registration_reason: '其他', registration_reason_other: '法院和解' };
/** 王先生（第 1 列）與弟弟（第 2 列）各二分之一，兩列都帶三項。 */
const ROSTER_A = makeRoster('common', [withExtra(baseRow('王○明', '0001', HALF, true), A_ROW1), withExtra(baseRow('王○華', '0002', HALF), A_ROW2)], '2026-11-20');
const NULL_EXTRA: Extra = { registered_on: null, cause_occurred_on: null, registration_reason: null, registration_reason_other: null };

const NEW_COLUMNS = ['registered_on', 'cause_occurred_on', 'registration_reason', 'registration_reason_other'] as const;
const newColumnsOf = (r: Row) => NEW_COLUMNS.map((c) => (r[c] instanceof Date ? r[c].toISOString().slice(0, 10) : r[c]));
const ALL_NULL = [null, null, null, null];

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

const noticeWith = () => ({
  kind: LAPSED_NOTIFICATION.kind,
  title: LAPSED_NOTIFICATION.title,
  body: LAPSED_NOTIFICATION.body,
  ids: Array.from({ length: 50 }, () => newUlid()),
});

/** 規則 3 的判定（帶第二道確認與失效通知）。 */
function decideChange(orgId: string, itemId: string, input: RosterInput, confirm = true) {
  return asOperatorIn(orgId, `desk:decide:${itemId}`, async (tx) => {
    const { rows } = await tx.query<DecideRow>('SELECT * FROM registry.decide_ownership_check($1, true, true, $2, $3, $4, $5::jsonb, $6, $7::jsonb)', [
      itemId,
      applicantMasked(input),
      '謄本相符',
      newUlid(),
      JSON.stringify(input),
      confirm,
      JSON.stringify(noticeWith()),
    ]);
    return rows[0];
  });
}

const previewOutcome = (itemId: string, input: RosterInput) =>
  asPlatform(async (tx) => (await tx.query<{ r: { outcome: string } | null }>('SELECT registry.preview_ownership_outcome($1, true, true, $2, $3::jsonb) AS r', [itemId, applicantMasked(input), JSON.stringify(input)])).rows[0].r);

const readRosterAs = (orgId: string, unitId: string) => asMember(orgId, async (tx) => (await tx.query<Row>('SELECT * FROM registry.get_ownership_roster($1)', [unitId])).rows);
const forItem = (itemId: string) => asPlatform(async (tx) => (await tx.query<{ r: Row | null }>('SELECT registry.ownership_roster_for_item($1) AS r', [itemId])).rows[0].r);
const storedRows = () => ownerRows('SELECT * FROM registry.ownership_roster_rows ORDER BY roster_id, row_no');

/** 王先生（甲，第 1 列）先通過，弟弟（乙，第 2 列）加入。丙是陳先生，登錄同一個建號，等營運者判定。 */
async function brotherSold() {
  const buildingNo = String(++building);
  const a = await applied(orgA, buildingNo);
  expect((await decideWith(orgA, a.itemId, ROSTER_A)).outcome).toBe('verified');
  const b = await applied(orgB, buildingNo);
  expect((await decideWith(orgB, b.itemId, twoHalves(2, '2026-11-25'))).outcome).toBe('verified');
  const c = await applied(orgC, buildingNo);
  return { a, b, c };
}

/** 陳先生買下弟弟的二分之一。陳先生的謄本在每一列都帶了不同的三項。 */
const CHEN_VALUES_ON_WANG: Extra = { registered_on: '2026-11-26', cause_occurred_on: '2026-11-20', registration_reason: '贈與', registration_reason_other: null };
const CHEN_VALUES_ON_CHEN: Extra = { registered_on: '2026-11-25', cause_occurred_on: '2026-11-24', registration_reason: '信託', registration_reason_other: null };
const CHEN_BOUGHT_HALF = makeRoster(
  'common',
  [withExtra(baseRow('王○明', '0001', HALF), CHEN_VALUES_ON_WANG), withExtra(baseRow('陳○生', '0003', HALF, true), CHEN_VALUES_ON_CHEN)],
  '2026-11-26',
);

// ---------------------------------------------------------------------------

describe('登記原因的選單與「其他」的文字：資料庫與 TypeScript 逐案相同', () => {
  const call = (fn: string, value: string) => owner(async () => (await db.query<{ ok: boolean }>(`SELECT registry.${fn}($1) AS ok`, [value])).rows[0].ok);

  it('registration_reason_allowed 對每個案例的答案與 registrationReasonAllowed 相同', async () => {
    for (const c of REGISTRATION_REASON_CASES) expect(await call('registration_reason_allowed', c.value), JSON.stringify(c.value)).toBe(c.ok);
    expect(await owner(async () => (await db.query<{ ok: boolean | null }>('SELECT registry.registration_reason_allowed(NULL) AS ok')).rows[0].ok)).toBeNull();
  });

  it('資料庫的選單恰好是 REGISTRATION_REASONS：每一項都收', async () => {
    for (const reason of REGISTRATION_REASONS) expect(await call('registration_reason_allowed', reason), reason).toBe(true);
  });

  it('reason_other_acceptable 對每個案例的答案與 reasonOtherAcceptable 相同', async () => {
    for (const c of REASON_OTHER_CASES) expect(await call('reason_other_acceptable', c.value), c.name).toBe(c.ok);
    expect(await owner(async () => (await db.query<{ ok: boolean }>('SELECT registry.reason_other_acceptable(NULL) AS ok')).rows[0].ok)).toBe(false);
  });
});

describe('函式簽名與授權', () => {
  it('兩個純函式與兩個內部函式：app_rw 與 PUBLIC 沒有 EXECUTE', async () => {
    const rows = await ownerRows(
      `SELECT p.proname, has_function_privilege('app_rw', p.oid, 'EXECUTE') AS rw, has_function_privilege('public', p.oid, 'EXECUTE') AS pub
         FROM pg_proc p WHERE p.pronamespace = 'registry'::regnamespace
          AND p.proname IN ('registration_reason_allowed', 'reason_other_acceptable', 'normalize_ownership_roster', 'record_ownership_roster') ORDER BY 1`,
    );
    expect(rows.map((r) => r.proname)).toEqual(['normalize_ownership_roster', 'reason_other_acceptable', 'record_ownership_roster', 'registration_reason_allowed']);
    for (const r of rows) {
      expect(r.rw, r.proname).toBe(false);
      expect(r.pub, r.proname).toBe(false);
    }
  });

  it('兩個讀取函式各只有一個簽名：app_rw 有 EXECUTE，PUBLIC 沒有，是定義者函式而且固定 search_path', async () => {
    const rows = await ownerRows(
      `SELECT p.proname, has_function_privilege('app_rw', p.oid, 'EXECUTE') AS rw, has_function_privilege('public', p.oid, 'EXECUTE') AS pub, p.prosecdef AS definer, p.proconfig
         FROM pg_proc p WHERE p.pronamespace = 'registry'::regnamespace AND p.proname IN ('get_ownership_roster', 'ownership_roster_for_item', 'record_ownership_roster') ORDER BY 1`,
    );
    expect(rows.map((r) => r.proname)).toEqual(['get_ownership_roster', 'ownership_roster_for_item', 'record_ownership_roster']);
    for (const r of rows) {
      expect(r.pub, r.proname).toBe(false);
      expect(r.definer, r.proname).toBe(true);
      expect((r.proconfig as string[]).find((c) => c.startsWith('search_path=')), r.proname).toMatch(/pg_temp$/);
    }
    expect(rows.find((r) => r.proname === 'get_ownership_roster')!.rw).toBe(true);
    expect(rows.find((r) => r.proname === 'ownership_roster_for_item')!.rw).toBe(true);
    expect(rows.find((r) => r.proname === 'record_ownership_roster')!.rw).toBe(false);
  });

  it('migration 不改既有資料：沒有 UPDATE、DELETE、TRUNCATE、INSERT 語句', () => {
    const sql = readFileSync(new URL('../../../db/migrations/0097_ownership_roster_registration.sql', import.meta.url), 'utf-8');
    // 函式本體內的 INSERT 是 record_ownership_roster 的寫入，不是 migration 直接改資料。只看不在 $$ 內的語句
    const outside = sql.split('$$').filter((_, i) => i % 2 === 0).join('\n').split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
    expect(outside).not.toMatch(/\b(UPDATE|DELETE|TRUNCATE|INSERT)\b/i);
  });
});

describe('寫入與營運者讀取', () => {
  it('帶三項的所有權部：每一列的四個欄位照填的值寫入，日期是 date，原因文字去掉前後空白', async () => {
    const a = await applied(orgA);
    const input = makeRoster('common', [
      withExtra(baseRow('王○明', '0001', HALF, true), { ...A_ROW1 }),
      withExtra(baseRow('王○華', '0002', HALF), { ...A_ROW2, registration_reason_other: '  法院和解 ' }),
    ]);
    expect((await decideWith(orgA, a.itemId, input)).outcome).toBe('verified');
    const rows = await storedRows();
    expect(rows.map((r) => [r.row_no, r.registered_on instanceof Date ? r.registered_on.toISOString().slice(0, 10) : r.registered_on, r.cause_occurred_on instanceof Date ? r.cause_occurred_on.toISOString().slice(0, 10) : r.cause_occurred_on, r.registration_reason, r.registration_reason_other])).toEqual([
      [1, '2026-11-10', '2026-10-20', '買賣', null],
      [2, '2025-03-04', '2025-03-01', '其他', '法院和解'],
    ]);
  });

  it('平台營運者讀得到每一列的四項，日期是 YYYY-MM-DD，沒有任何 ID', async () => {
    const a = await applied(orgA);
    await decideWith(orgA, a.itemId, ROSTER_A);
    const r = await forItem(a.itemId);
    expect(r).toMatchObject({ status: 'recorded', ownership_type: 'common', printed_on: '2026-11-20' });
    expect(r!.rows.map((x: Row) => [x.row_no, ...NEW_COLUMNS.map((c) => x[c])])).toEqual([
      [1, '2026-11-10', '2026-10-20', '買賣', null],
      [2, '2025-03-04', '2025-03-01', '其他', '法院和解'],
    ]);
    const text = JSON.stringify(r);
    for (const id of [orgA, a.nodeId, a.subId, a.anchorId]) expect(text).not.toContain(id);
  });

  it('舊的輸入形狀（沒有這四個鍵）照舊通過：四欄是 NULL，營運者讀到四個 null', async () => {
    const a = await applied(orgA);
    const legacy = { printed_on: '2026-11-20', ownership_type: 'common', rows: [{ registration_seq: '0001', holder_masked: '王○明', share_num: 1, share_den: 2, is_applicant: true }, { holder_masked: '王○華', share_num: 1, share_den: 2 }] };
    const { rows } = await asOperatorIn(orgA, 'desk:legacy', (tx) =>
      tx.query<DecideRow>('SELECT * FROM registry.decide_ownership_check($1, true, true, $2, $3, $4, $5::jsonb)', [a.itemId, '王○明', '謄本相符', newUlid(), JSON.stringify(legacy)]),
    );
    expect(rows[0].outcome).toBe('verified');
    expect((await storedRows()).map(newColumnsOf)).toEqual([ALL_NULL, ALL_NULL]);
    const r = await forItem(a.itemId);
    expect(r!.rows.map((x: Row) => NEW_COLUMNS.map((c) => x[c]))).toEqual([ALL_NULL, ALL_NULL]);
    expect(r!.rows.every((x: Row) => NEW_COLUMNS.every((c) => c in x))).toBe(true);
    // 屋主讀到四欄 NULL，欄位照樣在
    const mine = await readRosterAs(orgA, a.unitId);
    expect(mine.map(newColumnsOf)).toEqual([ALL_NULL, ALL_NULL]);
  });

  it('被個案擋住（規則 4）的草稿：營運者讀得到草稿的四項；舊草稿沒有新鍵，補成 null', async () => {
    const a = await applied(orgA, '8999');
    await decideWith(orgA, a.itemId, twoHalves(1));
    const b = await applied(orgB, '8999');
    const draftRoster = makeRoster('common', [withExtra(baseRow('李○安', null, [1, 3], true), A_ROW1), baseRow('李○華', null, [2, 3])]);
    expect((await asPlatform(async (tx) => (await tx.query<{ r: string }>('SELECT registry.precheck_ownership_conflict($1, true, true, $2, $3, $4, $5::jsonb) AS r', [b.itemId, '李○安', '謄本相符', newUlid(), JSON.stringify(draftRoster)])).rows[0].r))).toBe('held');
    const draft = await forItem(b.itemId);
    expect(draft).toMatchObject({ status: 'draft', ownership_type: 'common' });
    expect(draft!.rows.map((x: Row) => [x.holder_masked, ...NEW_COLUMNS.map((c) => x[c])])).toEqual([
      ['李○安', '2026-11-10', '2026-10-20', '買賣', null],
      ['李○華', null, null, null, null],
    ]);
    // 這個 migration 之前存的草稿沒有新鍵。用 owner 把鍵拿掉，模擬舊草稿
    await owner(async () => {
      await db.exec('ALTER TABLE registry.ownership_roster_drafts DISABLE TRIGGER USER');
      await db.exec(`UPDATE registry.ownership_roster_drafts SET roster = jsonb_set(roster, '{rows}', (
        SELECT jsonb_agg(e.value - 'registered_on' - 'cause_occurred_on' - 'registration_reason' - 'registration_reason_other' ORDER BY e.ord)
          FROM jsonb_array_elements(roster -> 'rows') WITH ORDINALITY AS e(value, ord)))`);
      await db.exec('ALTER TABLE registry.ownership_roster_drafts ENABLE TRIGGER USER');
    });
    const stored = (await ownerRows('SELECT roster FROM registry.ownership_roster_drafts'))[0].roster;
    expect(stored.rows.every((x: Row) => !('registered_on' in x))).toBe(true);
    const old = await forItem(b.itemId);
    expect(old!.rows.map((x: Row) => NEW_COLUMNS.map((c) => x[c]))).toEqual([ALL_NULL, ALL_NULL]);
    expect(old!.rows.every((x: Row) => NEW_COLUMNS.every((c) => c in x))).toBe(true);
  });

  it('record_ownership_roster 容忍沒有新鍵的舊草稿（寫入 NULL），登記日期晚於列印日期時直接被拒', async () => {
    const a = await applied(orgA);
    expect((await decideWith(orgA, a.itemId, twoHalves(1))).outcome).toBe('verified');
    const normalized = (extra: Record<string, unknown>) => ({
      printed_on: '2026-11-20',
      ownership_type: 'sole',
      rows: [{ row_no: 1, registration_seq: null, holder_masked: '王○明', share_num: 1, share_den: 1, share_presumed: false, is_applicant: true, ...extra }],
    });
    // 組織表有 RLS，函式讀節點要有組織脈絡。與正式路徑相同，由判定函式設定 app.org_id
    const record = (id: string, roster: unknown) =>
      owner(async () => {
        await db.query(`SELECT set_config('app.org_id', $1, false)`, [orgA]);
        try {
          return await db.query('SELECT registry.record_ownership_roster($1, $2, $3, $4, $5, $6::jsonb, $7)', [id, a.anchorId, a.nodeId, orgA, a.subId, JSON.stringify(roster), operatorId]);
        } finally {
          await db.query(`SELECT set_config('app.org_id', '', false)`);
        }
      });
    const legacyId = newUlid();
    await record(legacyId, normalized({}));
    expect((await storedRows()).filter((r) => r.roster_id === legacyId).map(newColumnsOf)).toEqual([ALL_NULL]);
    await expect(record(newUlid(), normalized({ registered_on: '2026-11-21' }))).rejects.toThrow(/不得晚於列印日期/);
    await expect(record(newUlid(), normalized({ cause_occurred_on: '2026-11-21' }))).rejects.toThrow(/不得晚於列印日期/);
  });
});

describe('表的 CHECK：直接寫 SQL 也繞不過', () => {
  /** 在既有的所有權部多插一列。延遲檢查在 COMMIT 才會因為列數不符失敗，所以 rollback 為真時不提交，只看 CHECK 是否通過。 */
  async function insertRow(extra: Record<string, unknown>, rollback = false) {
    const a = await applied(orgA);
    await decideWith(orgA, a.itemId, twoHalves(1));
    const rosterId = (await ownerRows('SELECT id FROM registry.ownership_rosters'))[0].id as string;
    const cols = { registered_on: null, cause_occurred_on: null, registration_reason: null, registration_reason_other: null, ...extra };
    return owner(async () => {
      if (rollback) await db.exec('BEGIN');
      try {
        return await db.query(
          `INSERT INTO registry.ownership_roster_rows (roster_id, row_no, holder_masked, share_num, share_den, registered_on, cause_occurred_on, registration_reason, registration_reason_other)
           VALUES ($1, 99, '甲', 1, 2, $2, $3, $4, $5)`,
          [rosterId, cols.registered_on, cols.cause_occurred_on, cols.registration_reason, cols.registration_reason_other],
        );
      } finally {
        if (rollback) await db.exec('ROLLBACK');
      }
    });
  }

  it.each([
    ['登記日期早於 1900', { registered_on: '1899-12-31' }, /registered_on_min/],
    ['原因發生日期早於 1900', { cause_occurred_on: '1899-12-31' }, /cause_on_min/],
    ['原因發生日期晚於登記日期', { registered_on: '2026-01-01', cause_occurred_on: '2026-01-02' }, /cause_not_after_registered/],
    ['登記原因不在選單', { registration_reason: '買賣移轉' }, /reason_allowed/],
    ['登記原因不是其他卻填了文字', { registration_reason: '買賣', registration_reason_other: '法院和解' }, /reason_other/],
    ['沒有登記原因卻填了文字', { registration_reason_other: '法院和解' }, /reason_other/],
    ['其他的文字含證號', { registration_reason: '其他', registration_reason_other: 'A123456789' }, /reason_other/],
    ['其他的文字前後有空白', { registration_reason: '其他', registration_reason_other: ' 和解 ' }, /reason_other/],
    ['其他的文字是空字串', { registration_reason: '其他', registration_reason_other: '' }, /reason_other/],
  ])('%s：被拒', async (_name, extra, pattern) => {
    await expect(insertRow(extra, true)).rejects.toThrow(pattern);
  });

  it('四欄都可空：只要列合法就能寫', async () => {
    await expect(insertRow({}, true)).resolves.toBeDefined();
    await expect(insertRow({ registered_on: '2026-11-10', cause_occurred_on: '2026-11-10', registration_reason: '其他', registration_reason_other: '法院和解' }, true)).resolves.toBeDefined();
  });
});

describe('屋主只讀得到自己那一列的三項', () => {
  it('王先生讀自己的物件：自己那一列有三項，弟弟那一列是 NULL', async () => {
    const a = await applied(orgA);
    expect((await decideWith(orgA, a.itemId, ROSTER_A)).outcome).toBe('verified');
    const rows = await readRosterAs(orgA, a.unitId);
    expect(rows.map((r) => [r.row_no, r.is_mine, ...newColumnsOf(r)])).toEqual([
      [1, true, '2026-11-10', '2026-10-20', '買賣', null],
      [2, false, null, null, null, null],
    ]);
    // 弟弟那一列的值不在回應裡，任何形式都沒有
    const text = JSON.stringify(rows);
    for (const s of ['2025-03-04', '2025-03-01', '法院和解', '其他']) expect(text).not.toContain(s);
  });

  it('單獨所有、原因是其他：自己那一列帶文字', async () => {
    const a = await applied(orgA);
    const input = makeRoster('sole', [withExtra(baseRow('王○明', null, null, true), { registered_on: '2026-11-10', cause_occurred_on: null, registration_reason: '其他', registration_reason_other: '法院和解' })]);
    await decideWith(orgA, a.itemId, input);
    expect((await readRosterAs(orgA, a.unitId)).map(newColumnsOf)).toEqual([['2026-11-10', null, '其他', '法院和解']]);
  });

  it('沒有所有權部的已核對物件：四欄 NULL，形狀固定', async () => {
    const a = await applied(orgA);
    expect((await decideWith(orgA, a.itemId, null)).outcome).toBe('verified');
    const rows = await readRosterAs(orgA, a.unitId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ recorded: false, registered_on: null, cause_occurred_on: null, registration_reason: null, registration_reason_other: null });
  });

  it('別的組織讀不到：與讀不存在的單位逐值相同', async () => {
    const a = await applied(orgA);
    await decideWith(orgA, a.itemId, ROSTER_A);
    const other = await createProperty(orgX);
    expect(await readRosterAs(orgX, a.unitId)).toEqual([]);
    expect(await readRosterAs(orgX, newUlid())).toEqual([]);
    expect(await readRosterAs(orgX, other.unitId)).toEqual([]);
    // 沒有組織脈絡也一樣
    const none = await withTx({ kind: 'party', partyId: partyX }, async (tx) => (await tx.query<Row>('SELECT * FROM registry.get_ownership_roster($1)', [a.unitId])).rows).catch(() => []);
    expect(none).toEqual([]);
  });

  it('有申請中的組織（節點待驗證）讀不到', async () => {
    const buildingNo = String(++building);
    const a = await applied(orgA, buildingNo);
    await decideWith(orgA, a.itemId, ROSTER_A);
    const pending = await applied(orgB, buildingNo);
    expect(await readRosterAs(orgB, pending.unitId)).toEqual([]);
  });

  it('弟弟以規則 2 加入：讀到的是先成立者那一份，自己那一列的值是先成立者抄的，不是弟弟送的；王先生的回應在弟弟加入前後逐位元相同', async () => {
    const buildingNo = String(++building);
    const a = await applied(orgA, buildingNo);
    await decideWith(orgA, a.itemId, ROSTER_A);
    const before = await readRosterAs(orgA, a.unitId);
    const b = await applied(orgB, buildingNo);
    // 弟弟自己的謄本寫了不同的三項
    const brother = makeRoster(
      'common',
      [withExtra(baseRow('王○明', '0001', HALF), { registered_on: '2024-01-01', cause_occurred_on: null, registration_reason: '拍賣', registration_reason_other: null }),
       withExtra(baseRow('王○華', '0002', HALF, true), { registered_on: '2024-02-02', cause_occurred_on: null, registration_reason: '贈與', registration_reason_other: null })],
      '2026-11-25',
    );
    expect((await decideWith(orgB, b.itemId, brother)).outcome).toBe('verified');
    // 加入不寫新的所有權部，弟弟送的三項沒有存下
    expect((await ownerRows('SELECT count(*)::int AS n FROM registry.ownership_rosters'))[0].n).toBe(1);
    expect((await storedRows()).map(newColumnsOf)).toEqual([['2026-11-10', '2026-10-20', '買賣', null], ['2025-03-04', '2025-03-01', '其他', '法院和解']]);
    // 王先生的回應逐位元相同
    const afterA = await readRosterAs(orgA, a.unitId);
    expect(afterA).toEqual(before);
    expect(JSON.stringify(afterA)).toBe(JSON.stringify(before));
    // 弟弟讀到自己那一列（第 2 列）的值，第 1 列是 NULL。值是先成立者抄的
    const rowsB = await readRosterAs(orgB, b.unitId);
    expect(rowsB.map((r) => [r.row_no, r.is_mine, ...newColumnsOf(r)])).toEqual([
      [1, false, null, null, null, null],
      [2, true, '2025-03-04', '2025-03-01', '其他', '法院和解'],
    ]);
    expect(JSON.stringify(rowsB)).not.toContain('拍賣');
    expect(JSON.stringify(rowsB)).not.toContain('2024-01-01');
  });
});

describe('規則 3：弟弟把二分之一賣給陳先生', () => {
  it('留下來的王先生（帶過來的對應）四欄都是 NULL，連自己那一列也是；陳先生帶的值不會出現在他的回應', async () => {
    const { a, c } = await brotherSold();
    const before = await readRosterAs(orgA, a.unitId);
    expect(before.map((r) => [r.row_no, ...newColumnsOf(r)])).toEqual([
      [1, '2026-11-10', '2026-10-20', '買賣', null],
      [2, null, null, null, null],
    ]);
    // 登錄、預覽、沒有第二道確認：王先生的回應逐位元相同
    await previewOutcome(c.itemId, CHEN_BOUGHT_HALF);
    expect(await readRosterAs(orgA, a.unitId)).toEqual(before);
    expect((await decideChange(orgC, c.itemId, CHEN_BOUGHT_HALF, false)).outcome).toBe('needs_confirmation');
    expect(JSON.stringify(await readRosterAs(orgA, a.unitId))).toBe(JSON.stringify(before));

    expect((await decideChange(orgC, c.itemId, CHEN_BOUGHT_HALF)).outcome).toBe('verified');
    const after = await readRosterAs(orgA, a.unitId);
    expect(after.map((r) => [r.row_no, r.holder_masked, r.is_mine, ...newColumnsOf(r)])).toEqual([
      [1, '王○明', true, null, null, null, null],
      [2, '陳○生', false, null, null, null, null],
    ]);
    // 欄位仍在（形狀固定），而且陳先生填的任何值都不在回應裡
    expect(after.every((r) => NEW_COLUMNS.every((col) => col in r))).toBe(true);
    const text = JSON.stringify(after);
    for (const s of ['2026-11-26', '2026-11-20', '2026-11-25', '2026-11-24', '贈與', '信託']) expect(text).not.toContain(s);
  });

  it('陳先生讀到自己那一列（第 2 列）的值，王先生那一列是 NULL；弟弟失效後讀不到', async () => {
    const { b, c } = await brotherSold();
    expect((await decideChange(orgC, c.itemId, CHEN_BOUGHT_HALF)).outcome).toBe('verified');
    const rows = await readRosterAs(orgC, c.unitId);
    expect(rows.map((r) => [r.row_no, r.holder_masked, r.is_mine, ...newColumnsOf(r)])).toEqual([
      [1, '王○明', false, null, null, null, null],
      [2, '陳○生', true, '2026-11-25', '2026-11-24', '信託', null],
    ]);
    expect(JSON.stringify(rows)).not.toContain('王○華');
    expect(await readRosterAs(orgB, b.unitId)).toEqual([]);
  });

  it('營運者在平台脈絡讀得到新所有權部每一列的四項', async () => {
    const { c } = await brotherSold();
    await decideChange(orgC, c.itemId, CHEN_BOUGHT_HALF);
    const r = await forItem(c.itemId);
    expect(r!.rows.map((x: Row) => [x.holder_masked, x.is_applicant, ...NEW_COLUMNS.map((col) => x[col])])).toEqual([
      ['王○明', false, '2026-11-26', '2026-11-20', '贈與', null],
      ['陳○生', true, '2026-11-25', '2026-11-24', '信託', null],
    ]);
  });
});

describe('判定不比這三項（T2）', () => {
  it('同一份所有權部只差三項：王先生的新送件仍是 join，不是所有權變更也不是衝突', async () => {
    const buildingNo = String(++building);
    const a = await applied(orgA, buildingNo);
    await decideWith(orgA, a.itemId, ROSTER_A);
    const b = await applied(orgB, buildingNo);
    const sameRowsOtherValues = makeRoster(
      'common',
      [withExtra(baseRow('王○明', '0001', HALF), { registered_on: '2020-01-01', cause_occurred_on: '2019-12-01', registration_reason: '拍賣', registration_reason_other: null }),
       withExtra(baseRow('王○華', '0002', HALF, true), { registered_on: null, cause_occurred_on: null, registration_reason: '其他', registration_reason_other: '別的說法' })],
      '2026-11-25',
    );
    expect(await previewOutcome(b.itemId, sameRowsOtherValues)).toEqual({ outcome: 'join' });
    expect(await previewOutcome(b.itemId, twoHalves(2, '2026-11-25'))).toEqual({ outcome: 'join' });
    // 比較新也一樣：內容相同就是 join，不論日期較新與三項不同
    const newer = { ...sameRowsOtherValues, printed_on: '2026-11-26' };
    expect(await previewOutcome(b.itemId, newer)).toEqual({ outcome: 'join' });
  });

  it('舊的所有權部（四欄 NULL）與有值的新送件：仍是 join', async () => {
    const buildingNo = String(++building);
    const a = await applied(orgA, buildingNo);
    await decideWith(orgA, a.itemId, twoHalves(1));
    const b = await applied(orgB, buildingNo);
    const withValues = makeRoster(
      'common',
      [withExtra(baseRow('王○明', '0001', HALF), A_ROW1), withExtra(baseRow('王○華', '0002', HALF, true), A_ROW2)],
      '2026-11-26',
    );
    expect(await previewOutcome(b.itemId, withValues)).toEqual({ outcome: 'join' });
    expect((await decideWith(orgB, b.itemId, withValues)).outcome).toBe('verified');
    // 規則 2 照舊：沒有寫新的所有權部
    expect((await ownerRows('SELECT count(*)::int AS n FROM registry.ownership_rosters'))[0].n).toBe(1);
  });

  it('內容真的不同才算不同：持分賣給別人是所有權變更，與三項無關', async () => {
    const { c } = await brotherSold();
    const noValues = makeRoster('common', [baseRow('王○明', '0001', HALF), baseRow('陳○生', '0003', HALF, true)], '2026-11-26');
    expect((await previewOutcome(c.itemId, noValues))!.outcome).toBe('ownership_change');
    expect((await previewOutcome(c.itemId, CHEN_BOUGHT_HALF))!.outcome).toBe('ownership_change');
  });
});

describe('輸入檢查：不合格的整筆被拒，什麼都不寫，錯誤訊息不含填的文字', () => {
  const snapshot = () =>
    ownerRows(
      `SELECT (SELECT count(*) FROM registry.ownership_rosters) AS rosters, (SELECT count(*) FROM registry.ownership_roster_rows) AS rows,
              (SELECT count(*) FROM registry.ownership_roster_links) AS links, (SELECT count(*) FROM registry.ownership_roster_drafts) AS drafts,
              (SELECT string_agg(status, ',' ORDER BY id) FROM registry.review_items) AS items`,
    ).then((r) => r[0]);

  const bad = (extra: Extra) => makeRoster('sole', [withExtra(baseRow('王○明', null, null, true), extra)]);

  it.each([
    ['登記原因不在清單', { ...NULL_EXTRA, registration_reason: '買賣移轉' as never }, /登記原因必須是選單內的一項/],
    ['原因不是其他卻填了文字', { ...NULL_EXTRA, registration_reason: '買賣' as const, registration_reason_other: '法院和解' }, /不能填原因文字/],
    ['其他的文字含證號', { ...NULL_EXTRA, registration_reason: '其他' as const, registration_reason_other: 'A123456789' }, /原因文字不得含證號/],
    ['登記日期晚於列印日期', { ...NULL_EXTRA, registered_on: '2026-11-21' }, /登記日期不得晚於列印日期/],
    ['原因發生日期晚於登記日期', { ...NULL_EXTRA, registered_on: '2026-11-10', cause_occurred_on: '2026-11-11' }, /原因發生日期不得晚於登記日期/],
    ['登記日期不是有效日期', { ...NULL_EXTRA, registered_on: '2026-02-30' }, /登記日期必須是/],
  ])('%s：22023，什麼都沒寫', async (_name, extra, pattern) => {
    const a = await applied(orgA);
    const before = await snapshot();
    await expect(decideWith(orgA, a.itemId, bad(extra))).rejects.toThrow(pattern);
    expect(await snapshot()).toEqual(before);
  });

  it('同樣的錯誤輸入，錯誤訊息不因別人的資料而不同，也不含填的文字', async () => {
    const input = bad({ ...NULL_EXTRA, registration_reason: '其他', registration_reason_other: 'A123456789' });
    // 空的資料庫狀態
    const lonely = await applied(orgA);
    const m1 = await decideWith(orgA, lonely.itemId, input).then(() => '', (e: Error) => e.message);
    // 同一個鍵上已有別人的所有權部
    const buildingNo = String(++building);
    const first = await applied(orgB, buildingNo);
    await decideWith(orgB, first.itemId, ROSTER_A);
    const second = await applied(orgC, buildingNo);
    const m2 = await decideWith(orgC, second.itemId, input).then(() => '', (e: Error) => e.message);
    expect(m1).not.toBe('');
    expect(m2).toBe(m1);
    expect(m1).not.toContain('A123456789');
  });

  it('兩項比對不全相符時不看所有權部：不合格的三項也不擋判定失敗', async () => {
    const a = await applied(orgA);
    const { rows } = await asOperatorIn(orgA, 'desk:fail', (tx) =>
      tx.query<DecideRow>('SELECT * FROM registry.decide_ownership_check($1, false, true, $2, $3, $4, $5::jsonb)', [
        a.itemId,
        '王○明',
        '建號不符',
        newUlid(),
        JSON.stringify(bad({ ...NULL_EXTRA, registration_reason: '亂填' as never })),
      ]),
    );
    expect(rows[0].outcome).toBe('failed');
    expect(Number((await snapshot()).rosters)).toBe(0);
  });
});
