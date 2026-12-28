import { createHash } from 'node:crypto';
import type { PGliteInterface } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import seedJson from '../registry/section-code/seed.json';
import type { SectionCodeSeed } from '../registry/section-code/types';
import { PLATFORM_ORG_ID } from '../auth/config';
import { consentEvaluationOf, evaluateConsent, type RawConsentEvaluation } from '../ownership/consent-threshold';
import { CONSENT_CASES, consentRows, expectedEvaluation } from '../ownership/consent-threshold-cases';
import { LAPSED_NOTIFICATION } from '../ownership/messages';
import { HALF, row, roster as makeRoster, threeThirds, twoHalves } from '../ownership/outcome-cases';
import type { RosterInput } from '../ownership/roster';
import { pgliteDriver } from './drivers';
import { asRole, createTestDb, type TestDb } from './test-harness';
import { newUlid } from './ulid';
import { createWithTx, type OrgTx, type WithTx } from './with-tx';

// MIL-226 資料段：送簽前檢查共有人的同意門檻（migration 0100_co_owner_consents，民法第 820 條第 1 項）。
// 一律以 app_rw 從外部觀察，看 registry 的列或呼叫內部函式時才用 asRole 換成 app_owner。
// 第一部分：共用案例表（consent-threshold-cases.ts）對 registry.evaluate_consent，與 TypeScript 的 evaluateConsent 逐案相同。
// 第二部分：王先生與弟弟的真實資料流程，含不洩漏的逐位元對照。
// 真實 PostgreSQL 的權限與 RLS 在 co-owner-consent.pg.test.ts。

const seed = seedJson as SectionCodeSeed;
const plain = seed.sections.find((s) => !s.canceled && s.aliasTownCodes.length === 0)!;
const k = { city: plain.cityCode, town: plain.townCode, section: plain.code };

let testDb: TestDb;
let db: PGliteInterface;
let withTx: WithTx;
const orgA = newUlid();
const orgB = newUlid();
const orgC = newUlid();
const practiceOrg = newUlid();
const otherPracticeOrg = newUlid();
const partyA = newUlid();
const partyB = newUlid();
const partyC = newUlid();
const practiceParty = newUlid();
const otherPracticeParty = newUlid();
const operatorId = newUlid();
const entityId = newUlid();

const PARTY_OF: Record<string, string> = { [orgA]: partyA, [orgB]: partyB, [orgC]: partyC, [practiceOrg]: practiceParty, [otherPracticeOrg]: otherPracticeParty };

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
    await db.query(
      `INSERT INTO control.orgs (id, name) VALUES ($1, '甲方'), ($2, '乙方'), ($3, '丙方'), ($4, '甲業者'), ($5, '乙業者')`,
      [orgA, orgB, orgC, practiceOrg, otherPracticeOrg],
    );
    for (const [partyId, userId, name] of [
      [partyA, newUlid(), '甲方成員'],
      [partyB, newUlid(), '乙方成員'],
      [partyC, newUlid(), '丙方成員'],
      [practiceParty, newUlid(), '甲業者成員'],
      [otherPracticeParty, newUlid(), '乙業者成員'],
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
    await db.query(`INSERT INTO registry.practice_entities (id, tax_id, name, entity_type, org_id) VALUES ($1, '12345678', '甲業者有限公司', 'company', $2)`, [entityId, practiceOrg]);
  });
});

const asMember = <T>(orgId: string, fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId, partyId: PARTY_OF[orgId] }, fn);
const asOperatorIn = <T>(orgId: string, ticket: string, fn: (tx: OrgTx) => Promise<T>) =>
  withTx({ kind: 'operator', operatorId, orgId, ticketId: ticket }, (tx) => fn(tx as OrgTx));

// ---------------------------------------------------------------------------
// 第一部分：共用案例表

const snakeRows = (shares: [number, number][]) =>
  consentRows(shares).map((r) => ({ row_no: r.rowNo, holder_masked: r.holderMasked, share_num: r.shareNum, share_den: r.shareDen }));

describe('registry.evaluate_consent：與 TypeScript 的共用案例逐案相同', () => {
  it.each(CONSENT_CASES.map((c) => [c.name, c] as const))('%s', async (_name, c) => {
    const [r] = await ownerRows('SELECT registry.evaluate_consent($1::jsonb, $2, $3::integer[], $4) AS r', [JSON.stringify(snakeRows(c.shares)), c.signer, c.covered ?? [], c.allRequired ?? false]);
    const fromDb = consentEvaluationOf(r.r as RawConsentEvaluation);
    expect(fromDb).toEqual(expectedEvaluation(c));
    expect(fromDb).toEqual(evaluateConsent({ rows: consentRows(c.shares), signerRowNo: c.signer, coveredRowNos: c.covered ?? [], allRequired: c.allRequired }));
  });

  it('簽約人不在列裡，或沒有列：丟 22023', async () => {
    await expect(ownerRows('SELECT registry.evaluate_consent($1::jsonb, 3, $2::integer[])', [JSON.stringify(snakeRows([[1, 2], [1, 2]])), []])).rejects.toThrow(/不在所有權部/);
    await expect(ownerRows('SELECT registry.evaluate_consent($1::jsonb, 1, $2::integer[])', ['[]', []])).rejects.toThrow(/至少要有一列/);
    // 同意書涵蓋的列有，簽約人不在：仍然丟錯，不能靠涵蓋的列代替簽約人
    await expect(ownerRows('SELECT registry.evaluate_consent($1::jsonb, 3, $2::integer[])', [JSON.stringify(snakeRows([[1, 2], [1, 2]])), [1]])).rejects.toThrow(/不在所有權部/);
  });
});

describe('函式的授權與屬性', () => {
  const INTERNAL = ['consent_rule_met', 'consent_gap', 'evaluate_consent', 'co_owner_consent_basis'];
  const EXTERNAL = ['check_co_owner_consent', 'practice_co_owner_consent_met'];

  it('內部函式 app_rw 與 PUBLIC 都沒有 EXECUTE，給送簽用的兩個函式 app_rw 能執行、PUBLIC 不能', async () => {
    const rows = await ownerRows(
      `SELECT p.proname, has_function_privilege('app_rw', p.oid, 'EXECUTE') AS rw, has_function_privilege('public', p.oid, 'EXECUTE') AS pub
         FROM pg_proc p WHERE p.pronamespace = 'registry'::regnamespace AND p.proname = ANY($1) ORDER BY 1`,
      [[...INTERNAL, ...EXTERNAL]],
    );
    expect(rows).toHaveLength(6);
    for (const r of rows) {
      expect(r.pub, r.proname).toBe(false);
      expect(r.rw, r.proname).toBe(EXTERNAL.includes(r.proname));
    }
  });

  it('定義者函式固定 search_path，全部不寫表（不是 VOLATILE，只有 practice_co_owner_consent_met 例外），內部函式的簽名沒有重複', async () => {
    const rows = await ownerRows(
      `SELECT p.proname, p.prosecdef, p.provolatile, p.proconfig FROM pg_proc p WHERE p.pronamespace = 'registry'::regnamespace AND p.proname = ANY($1) ORDER BY 1`,
      [[...INTERNAL, ...EXTERNAL]],
    );
    expect(rows).toHaveLength(6);
    for (const r of rows) {
      // 業者的判定會暫時切換 app.org_id（set_config），所以是 VOLATILE。它不寫任何表。其他函式仍然不是 VOLATILE
      if (r.proname === 'practice_co_owner_consent_met') expect(r.provolatile, r.proname).toBe('v');
      else expect(r.provolatile, r.proname).not.toBe('v');
      expect(String(r.proconfig), r.proname).toMatch(/search_path=/);
      if (r.prosecdef) expect(String(r.proconfig), r.proname).toMatch(/pg_temp$/);
    }
  });

  it('app_rw 直接呼叫內部函式：被拒（不能自己傳同意書涵蓋的列）', async () => {
    await expect(
      asMember(orgA, (tx) => tx.query('SELECT registry.co_owner_consent_basis($1, $2, $3::integer[])', [orgA, newUlid(), [2]])),
    ).rejects.toThrow(/permission denied/);
    await expect(asMember(orgA, (tx) => tx.query('SELECT registry.evaluate_consent($1::jsonb, 1, $2::integer[])', [JSON.stringify(snakeRows([[1, 2], [1, 2]])), [2]]))).rejects.toThrow(/permission denied/);
  });
});

// ---------------------------------------------------------------------------
// 第二部分：資料準備（與 ownership-join.test.ts 相同的做法）

let building = 6000;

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

/** 建好物件、鍵與送件，等營運者判定。 */
async function applied(orgId: string, buildingNo: string) {
  const p = await createProperty(orgId);
  await asMember(orgId, (tx) => tx.query('SELECT * FROM registry.assign_anchor_key($1, $2, $3, $4, $5, NULL, $6)', [p.anchorId, k.city, k.town, k.section, buildingNo, newUlid()]));
  return { ...p, ...(await submit(orgId, p.anchorId)), buildingNo, orgId };
}

const applicantMasked = (input: RosterInput | null) => input?.rows.find((r) => r.is_applicant)?.holder_masked ?? '王○明';

type DecideRow = { outcome: string; node_id: string | null; property_id: string | null; status: string | null; lapsed_count?: number | null };

const noticeWith = () => ({ kind: LAPSED_NOTIFICATION.kind, title: LAPSED_NOTIFICATION.title, body: LAPSED_NOTIFICATION.body, ids: Array.from({ length: 50 }, () => newUlid()) });

const decideWith = (orgId: string, itemId: string, input: RosterInput | null) =>
  asOperatorIn(orgId, `desk:decide:${itemId}`, async (tx) => {
    const { rows } = await tx.query<DecideRow>('SELECT * FROM registry.decide_ownership_check($1, true, true, $2, $3, $4, $5::jsonb, true, $6::jsonb)', [
      itemId,
      applicantMasked(input),
      '謄本相符',
      newUlid(),
      input ? JSON.stringify(input) : null,
      JSON.stringify(noticeWith()),
    ]);
    return rows[0];
  });

/** 王先生（甲，第 1 列）先通過核對。roster 為 null 時不帶所有權部（舊物件）。 */
async function wangEstablished(input: RosterInput | null = twoHalves(1)) {
  const buildingNo = String(++building);
  const a = await applied(orgA, buildingNo);
  expect((await decideWith(orgA, a.itemId, input)).outcome).toBe('verified');
  return { a, buildingNo };
}

/** 第二位以後的共有人加入（規則 2）。row 是他在所有權部的列。 */
async function joins(orgId: string, buildingNo: string, input: RosterInput) {
  const b = await applied(orgId, buildingNo);
  expect((await decideWith(orgId, b.itemId, input)).outcome).toBe('verified');
  return b;
}

const check = (orgId: string, unitId: string) =>
  asMember(orgId, async (tx) => (await tx.query<{ r: Row }>('SELECT registry.check_co_owner_consent($1) AS r', [unitId])).rows[0].r);

const wangFirstOf = (r: Row) => ({ status: r.status, signer: r.signer_row_no, met: r.met, rule: r.by_rule });

// ---------------------------------------------------------------------------

describe('王先生與弟弟各 1/2：王先生一個人出租整間房子', () => {
  it('王先生出面：未達門檻，差 1 位，最小集合只有一種（弟弟那一列）', async () => {
    const { a } = await wangEstablished();
    const r = await check(orgA, a.unitId);
    expect(r).toMatchObject({
      status: 'evaluated',
      ownership_type: 'common',
      signer_row_no: 1,
      signer_row: { row_no: 1, holder_masked: '王○明', share_num: 1, share_den: 2 },
      met: false,
      by_rule: null,
      agreed_count: 1,
      total: 2,
      required_count: 2,
      agreed_share: { num: '1', den: '2' },
      share_over_half: false,
      count_gap: 1,
      share_gap_to_half: { num: '0', den: '1' },
      share_gap_to_two_thirds: { num: '1', den: '6' },
      minimal_more: 1,
      candidates: [{ row_no: 2, holder_masked: '王○華', share_num: 1, share_den: 2 }],
      minimal_rows: [{ row_no: 2, holder_masked: '王○華', share_num: 1, share_den: 2 }],
    });
  });

  it('弟弟加入之後，兩人各自出面都未達門檻：簽約人的列號不同，最小集合是對方', async () => {
    const { a, buildingNo } = await wangEstablished();
    const b = await joins(orgB, buildingNo, twoHalves(2));
    const wang = await check(orgA, a.unitId);
    const brother = await check(orgB, b.unitId);
    expect(wangFirstOf(wang)).toEqual({ status: 'evaluated', signer: 1, met: false, rule: null });
    expect(wangFirstOf(brother)).toEqual({ status: 'evaluated', signer: 2, met: false, rule: null });
    expect(wang.minimal_rows.map((x: Row) => x.holder_masked)).toEqual(['王○華']);
    expect(brother.minimal_rows.map((x: Row) => x.holder_masked)).toEqual(['王○明']);
  });

  it('兩個人都在平台上，也不算同意（P3）：同意只來自簽約人自己與同意書', async () => {
    const { a, buildingNo } = await wangEstablished();
    await joins(orgB, buildingNo, twoHalves(2));
    expect((await check(orgA, a.unitId)).met).toBe(false);
  });

  it('同意書的接點：內部函式傳入涵蓋的第 2 列，就達標。app_rw 的包裝永遠傳空陣列', async () => {
    const { a } = await wangEstablished();
    const covered = await owner(async () => (await db.query<{ r: Row }>('SELECT registry.co_owner_consent_basis($1, $2, $3::integer[]) AS r', [orgA, a.unitId, [2]])).rows[0].r);
    expect(covered).toMatchObject({ status: 'evaluated', met: true, by_rule: 'majority', agreed_count: 2 });
    expect((await check(orgA, a.unitId)).met).toBe(false);
  });
});

describe('其他共有人在不在平台上，屋主得到的回應逐位元相同（不洩漏）', () => {
  it('同一份所有權部：弟弟不在平台上（物件 Y）與已加入（物件 X），王先生的回應一字不差', async () => {
    const x = await wangEstablished();
    const y = await wangEstablished();
    const before = JSON.stringify(await check(orgA, x.a.unitId));
    expect(JSON.stringify(await check(orgA, y.a.unitId))).toBe(before);
    await joins(orgB, x.buildingNo, twoHalves(2));
    expect(JSON.stringify(await check(orgA, x.a.unitId))).toBe(before);
    // 弟弟的節點失效之後也不變
    expect(JSON.stringify(await check(orgA, y.a.unitId))).toBe(before);
  });

  it('三位共有人：第二位、第三位陸續加入，王先生的回應不變', async () => {
    const { a, buildingNo } = await wangEstablished(threeThirds(1));
    const before = JSON.stringify(await check(orgA, a.unitId));
    await joins(orgB, buildingNo, threeThirds(2));
    expect(JSON.stringify(await check(orgA, a.unitId))).toBe(before);
    await joins(orgC, buildingNo, threeThirds(3));
    expect(JSON.stringify(await check(orgA, a.unitId))).toBe(before);
  });

  it('回應不含任何組織、節點、錨點、租賃單位或送件的編號', async () => {
    const { a, buildingNo } = await wangEstablished();
    const b = await joins(orgB, buildingNo, twoHalves(2));
    const ids = [orgA, orgB, orgC, a.nodeId, b.nodeId, a.anchorId, b.anchorId, a.unitId, b.unitId, a.itemId, b.itemId, a.subId, b.subId, a.propertyId, b.propertyId];
    for (const text of [JSON.stringify(await check(orgA, a.unitId)), JSON.stringify(await check(orgB, b.unitId))]) {
      for (const id of ids) expect(text).not.toContain(id);
      expect(text).not.toMatch(/[0-9A-HJKMNP-TV-Z]{26}/);
    }
  });

  it('與這個物件無關的組織：回應與單位不存在、尚未核對通過相同', async () => {
    const { a } = await wangEstablished();
    const pending = await applied(orgC, String(++building));
    const unrelated = JSON.stringify(await check(orgC, a.unitId));
    expect(unrelated).toBe(JSON.stringify({ status: 'not_applicable' }));
    expect(JSON.stringify(await check(orgC, newUlid()))).toBe(unrelated);
    expect(JSON.stringify(await check(orgC, pending.unitId))).toBe(unrelated);
    // 沒有 app.org_id 的脈絡也一樣
    const none = await withTx({ kind: 'org', orgId: orgC, partyId: partyC }, async (tx) => {
      await tx.query(`SELECT set_config('app.org_id', '', true)`);
      return (await tx.query<{ r: Row }>('SELECT registry.check_co_owner_consent($1) AS r', [a.unitId])).rows[0].r;
    });
    expect(JSON.stringify(none)).toBe(unrelated);
  });

  it('函式只讀：呼叫前後各表的列數不變', async () => {
    const { a, buildingNo } = await wangEstablished();
    await joins(orgB, buildingNo, twoHalves(2));
    const counts = () =>
      ownerRows(
        `SELECT (SELECT count(*) FROM registry.ownership_rosters) AS rosters, (SELECT count(*) FROM registry.holdings) AS links,
                (SELECT count(*) FROM registry.verified_ownership_keys) AS keys, (SELECT count(*) FROM registry.ownership_decisions) AS decisions,
                (SELECT count(*) FROM org.notifications) AS notes`,
      );
    const before = await counts();
    await check(orgA, a.unitId);
    await check(orgB, a.unitId);
    expect(await counts()).toEqual(before);
  });
});

describe('其他所有權部', () => {
  it('一人 3/4，另兩人各 1/8：王先生出面就達標（逾三分之二，人數不計）', async () => {
    const input = makeRoster('common', [row('王○明', '0001', [3, 4], true), row('王○華', '0002', [1, 8]), row('王○珍', '0003', [1, 8])]);
    const { a } = await wangEstablished(input);
    expect(wangFirstOf(await check(orgA, a.unitId))).toEqual({ status: 'evaluated', signer: 1, met: true, rule: 'two_thirds' });
  });

  it('三人各 1/3：王先生出面不過，候選有兩位，最小集合有多種（minimal_rows 是 null）', async () => {
    const { a } = await wangEstablished(threeThirds(1));
    const r = await check(orgA, a.unitId);
    expect(r).toMatchObject({ met: false, minimal_more: 1, minimal_rows: null });
    expect(r.candidates.map((x: Row) => x.row_no)).toEqual([2, 3]);
  });

  it('單獨所有：一列 1/1，永遠達標，沒有差距', async () => {
    const input = makeRoster('sole', [row('王○明', '0001', [1, 1], true)]);
    const { a } = await wangEstablished(input);
    expect(await check(orgA, a.unitId)).toMatchObject({
      status: 'evaluated',
      ownership_type: 'sole',
      met: true,
      total: 1,
      count_gap: 0,
      candidates: [],
      minimal_rows: [],
    });
  });

  it('沒有所有權部的舊物件：回 no_roster，呼叫端不擋', async () => {
    const { a } = await wangEstablished(null);
    expect(await check(orgA, a.unitId)).toEqual({ status: 'no_roster' });
  });

  it('公同共有各列沒填應有部分（推定 1/n）：必須全體同意（民法第 828 條第 3 項），不用第 820 條第 1 項的過半數', async () => {
    const input = makeRoster('joint', [row('王○明', '0001', null, true), row('王○華', '0002', null), row('王○珍', '0003', null)]);
    const { a } = await wangEstablished(input);
    expect(await check(orgA, a.unitId)).toMatchObject({
      ownership_type: 'joint', met: false, agreed_share: { num: '1', den: '3' }, total: 3, required_count: 3, count_gap: 2, minimal_more: 2,
    });
  });
});

describe('出面簽約人不在最新所有權部的列上（P5）', () => {
  it('新的所有權部只對應弟弟：王先生得到 signer_not_on_roster，弟弟照常計算', async () => {
    const { a, buildingNo } = await wangEstablished();
    const b = await joins(orgB, buildingNo, twoHalves(2));
    const newRoster = newUlid();
    await owner(async () => {
      await db.exec('BEGIN');
      try {
        await db.query(
          `INSERT INTO registry.ownership_rosters (id, anchor_id, ownership_type, printed_on, row_count, source_node_id, source_submission_id, recorded_by)
           VALUES ($1, $2, 'common', DATE '2026-11-28', 2, $3, $4, $5)`,
          [newRoster, a.anchorId, b.nodeId, b.subId, newUlid()],
        );
        await db.query(`INSERT INTO registry.ownership_roster_rows (roster_id, row_no, holder_masked, share_num, share_den) VALUES ($1, 1, '王○明', 1, 2), ($1, 2, '王○華', 1, 2)`, [newRoster]);
        await db.query(`SELECT registry.record_holding($1, 2, $2, $3, NULL, false)`, [newRoster, orgB, b.nodeId]);
        await db.exec('COMMIT');
      } catch (error) {
        await db.exec('ROLLBACK').catch(() => undefined);
        throw error;
      }
    });
    expect(await check(orgA, a.unitId)).toEqual({ status: 'signer_not_on_roster' });
    expect(wangFirstOf(await check(orgB, b.unitId))).toEqual({ status: 'evaluated', signer: 2, met: false, rule: null });
  });
});

describe('所有權部換新之後以新的所有權部計算（規則 3）', () => {
  it('陳先生買下弟弟的 1/2：王先生的對應帶到新的所有權部，陳先生是第 2 列，弟弟的節點失效', async () => {
    const { a, buildingNo } = await wangEstablished();
    const b = await joins(orgB, buildingNo, twoHalves(2, '2026-11-25'));
    const before = await check(orgA, a.unitId);
    const chen = await applied(orgC, buildingNo);
    const bought = makeRoster('common', [row('王○明', '0001', HALF), row('陳○生', '0003', HALF, true)], '2026-11-26');
    const decided = await asOperatorIn(orgC, `desk:decide:${chen.itemId}`, async (tx) => {
      const { rows } = await tx.query<DecideRow>('SELECT * FROM registry.decide_ownership_check($1, true, true, $2, $3, $4, $5::jsonb, true, $6::jsonb)', [
        chen.itemId,
        '陳○生',
        '謄本相符',
        newUlid(),
        JSON.stringify(bought),
        JSON.stringify(noticeWith()),
      ]);
      return rows[0];
    });
    expect(decided).toMatchObject({ outcome: 'verified', lapsed_count: 1 });

    const wang = await check(orgA, a.unitId);
    expect(wang).toMatchObject({ status: 'evaluated', signer_row_no: 1, met: false });
    expect(wang.candidates.map((x: Row) => x.holder_masked)).toEqual(['陳○生']);
    // 帶過來的對應與原本的對應算出同樣的結果，其餘欄位也相同
    expect({ ...wang, candidates: undefined, minimal_rows: undefined }).toEqual({ ...before, candidates: undefined, minimal_rows: undefined });
    expect(wangFirstOf(await check(orgC, chen.unitId))).toEqual({ status: 'evaluated', signer: 2, met: false, rule: null });
    // 弟弟的節點已失效：沒有活的已核對節點，回 not_applicable（與沒有關係的組織相同）
    expect(await check(orgB, b.unitId)).toEqual({ status: 'not_applicable' });
  });

  it('陳先生買下全部：新的所有權部是單獨所有，王先生失效，陳先生達標', async () => {
    const { a, buildingNo } = await wangEstablished();
    await joins(orgB, buildingNo, twoHalves(2, '2026-11-25'));
    const chen = await applied(orgC, buildingNo);
    const all = makeRoster('sole', [row('陳○生', '0001', [1, 1], true)], '2026-11-26');
    const decided = await asOperatorIn(orgC, `desk:decide:${chen.itemId}`, async (tx) =>
      (await tx.query<DecideRow>('SELECT * FROM registry.decide_ownership_check($1, true, true, $2, $3, $4, $5::jsonb, true, $6::jsonb)', [chen.itemId, '陳○生', '謄本相符', newUlid(), JSON.stringify(all), JSON.stringify(noticeWith())])).rows[0],
    );
    expect(decided.outcome).toBe('verified');
    expect(await check(orgA, a.unitId)).toEqual({ status: 'not_applicable' });
    expect(await check(orgC, chen.unitId)).toMatchObject({ status: 'evaluated', ownership_type: 'sole', met: true, signer_row_no: 1 });
  });
});

// ---------------------------------------------------------------------------
// 業者主辦：只回布林

describe('registry.practice_co_owner_consent_met：業者只得到布林', () => {
  let employmentSeq = 0;
  /** 在業者的執業主體下備一位已驗證的管理人員任職（直接寫）。 */
  async function seedManager(): Promise<string> {
    employmentSeq += 1;
    const party = newUlid();
    const practitioner = newUlid();
    const employment = newUlid();
    const serial = String(100000 + employmentSeq);
    const key = `rental_housing_manager:112:內授營:${serial}`;
    await owner(async () => {
      await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, $3)`, [party, `manager-${employmentSeq}@example.com`, `管理人員${employmentSeq}`]);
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
    });
    return employment;
  }

  /** 直接寫一份申請。status 是 accepted 時帶管理人員。 */
  async function request(status: 'accepted' | 'pending_practice', ownerOrg: string, unitIds: string[], practice = practiceOrg) {
    const id = newUlid();
    const now = Date.now();
    const manager = status === 'accepted' ? await seedManager() : null;
    await owner(async () => {
      await db.query(
        `INSERT INTO registry.mandate_requests
           (id, kind, practice_org_id, entity_id, created_by_party_id, code_hash, status, created_at, link_expires_at, owner_org_id, claimed_at, submitted_at, accepted_at, manager_employment_id)
         VALUES ($1, 'master_lease', $2, $3, $4, $5, $6, $7, $8, $9, $7, $7, $10, $11)`,
        [id, practice, entityId, PARTY_OF[practice], createHash('sha256').update(id).digest('hex'), status, new Date(now - 3_600_000), new Date(now + 168 * 3_600_000), ownerOrg, status === 'accepted' ? new Date(now - 1_800_000) : null, manager],
      );
      for (const u of unitIds) await db.query('INSERT INTO registry.mandate_request_units (request_id, rental_unit_id) VALUES ($1, $2)', [id, u]);
    });
    return id;
  }

  const met = (orgId: string, requestId: string, unitId: string) =>
    asMember(orgId, async (tx) => (await tx.query<{ r: unknown }>('SELECT registry.practice_co_owner_consent_met($1, $2) AS r', [requestId, unitId])).rows[0].r);

  it('屋主是共有人之一、未達門檻：false。達標：true。回的只有布林', async () => {
    const low = await wangEstablished();
    const lowRequest = await request('accepted', orgA, [low.a.unitId]);
    expect(await met(practiceOrg, lowRequest, low.a.unitId)).toBe(false);
    const high = await wangEstablished(makeRoster('common', [row('王○明', '0001', [3, 4], true), row('王○華', '0002', [1, 8]), row('王○珍', '0003', [1, 8])]));
    const highRequest = await request('accepted', orgA, [high.a.unitId]);
    expect(await met(practiceOrg, highRequest, high.a.unitId)).toBe(true);
  });

  it('舊物件沒有所有權部：true（與屋主端相同，不擋）', async () => {
    const legacy = await wangEstablished(null);
    expect(await met(practiceOrg, await request('accepted', orgA, [legacy.a.unitId]), legacy.a.unitId)).toBe(true);
  });

  it('其他共有人在不在平台上，結果相同', async () => {
    const x = await wangEstablished();
    const y = await wangEstablished();
    await joins(orgB, x.buildingNo, twoHalves(2));
    const rx = await request('accepted', orgA, [x.a.unitId]);
    const ry = await request('accepted', orgA, [y.a.unitId]);
    expect(await met(practiceOrg, rx, x.a.unitId)).toBe(await met(practiceOrg, ry, y.a.unitId));
  });

  it('呼叫不合格一律 false：別的業者、沒接受的申請、申請沒含這個單位、不存在的申請、屋主不是這個物件的所有權人', async () => {
    const high = await wangEstablished(makeRoster('common', [row('王○明', '0001', [3, 4], true), row('王○華', '0002', [1, 8]), row('王○珍', '0003', [1, 8])]));
    const ok = await request('accepted', orgA, [high.a.unitId]);
    expect(await met(practiceOrg, ok, high.a.unitId)).toBe(true);
    expect(await met(otherPracticeOrg, ok, high.a.unitId)).toBe(false);
    expect(await met(orgA, ok, high.a.unitId)).toBe(false);
    expect(await met(practiceOrg, await request('pending_practice', orgA, [high.a.unitId]), high.a.unitId)).toBe(false);
    const other = await createProperty(orgC);
    expect(await met(practiceOrg, ok, other.unitId)).toBe(false);
    expect(await met(practiceOrg, newUlid(), high.a.unitId)).toBe(false);
    // 屋主組織在這個物件上沒有已核對的節點
    const notOwner = await request('accepted', orgC, [high.a.unitId]);
    expect(await met(practiceOrg, notOwner, high.a.unitId)).toBe(false);
  });
});
