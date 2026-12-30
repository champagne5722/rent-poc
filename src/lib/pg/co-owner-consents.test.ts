import type { PGliteInterface } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import seedJson from '../registry/section-code/seed.json';
import type { SectionCodeSeed } from '../registry/section-code/types';
import { PLATFORM_ORG_ID } from '../auth/config';
import { COVERED_ROWS_CASES, ROSTER_ROWS } from '../co-owner-consent/cases';
import { LAPSED_NOTIFICATION } from '../ownership/messages';
import { HALF, row, roster as makeRoster, threeThirds, twoHalves } from '../ownership/outcome-cases';
import type { RosterInput } from '../ownership/roster';
import { pgliteDriver } from './drivers';
import { asRole, createTestDb, PAST_MEMBERSHIP_CHECK, type TestDb } from './test-harness';
import { newUlid } from './ulid';
import { createWithTx, type OrgTx, type WithTx } from './with-tx';

// MIL-227 資料段一：共有人同意書的表、政策、觸發器與四個函式（migration 0100_co_owner_consents）。
// 一律以 app_rw 從外部觀察，看 registry 的列或呼叫內部函式時才用 asRole 換成 app_owner。
// 第一部分：涵蓋的列的共用案例表。第二部分：函式的授權與屬性。第三部分：王先生與弟弟的真實資料流程與不洩漏的逐位元對照。
// 真實 PostgreSQL 的權限與 RLS 在 co-owner-consents.pg.test.ts。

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
const partyAViewer = newUlid();
const partyB = newUlid();
const partyC = newUlid();
const operatorId = newUlid();
const outsiderId = newUlid();

const PARTY_OF: Record<string, string> = { [orgA]: partyA, [orgB]: partyB, [orgC]: partyC };

beforeAll(async () => {
  testDb = await createTestDb();
});
afterAll(() => testDb.close());

const owner = <T>(fn: () => Promise<T>) => asRole(db, 'app_owner', fn);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;
interface UploadResult {
  outcome: string;
  out_consent_id: string | null;
  detail: string | null;
}
const ownerRows = (sql: string, params: unknown[] = []) => owner(async () => (await db.query<Row>(sql, params)).rows);

/** 擁有者讀 org 表：FORCE RLS 之下要先設 app.org_id。 */
const ownerRowsIn = (orgId: string, sql: string, params: unknown[] = []) =>
  owner(async () => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [orgId]);
    try {
      return (await db.query<Row>(sql, params)).rows;
    } finally {
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    }
  });

beforeEach(async () => {
  db = await testDb.fresh();
  withTx = createWithTx(pgliteDriver(db));
  await owner(async () => {
    await db.query(`INSERT INTO control.orgs (id, name) VALUES ($1, '甲方'), ($2, '乙方'), ($3, '丙方')`, [orgA, orgB, orgC]);
    const people: Array<[string, string, string]> = [
      [partyA, newUlid(), '甲方成員'],
      [partyAViewer, newUlid(), '甲方唯讀'],
      [partyB, newUlid(), '乙方成員'],
      [partyC, newUlid(), '丙方成員'],
      [newUlid(), operatorId, '營運者'],
      [newUlid(), outsiderId, '外人'],
    ];
    const userOf: Record<string, string> = {};
    for (const [partyId, userId, name] of people) {
      await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, $3)`, [partyId, `${partyId.toLowerCase()}@example.com`, name]);
      await db.query(`INSERT INTO control.users (id, party_id) VALUES ($1, $2)`, [userId, partyId]);
      userOf[partyId] = userId;
    }
    const member = (org: string, partyId: string, role: string) =>
      db.query(`INSERT INTO control.org_memberships (id, org_id, user_id, role) VALUES ($1, $2, $3, $4)`, [newUlid(), org, userOf[partyId], role]);
    await member(orgA, partyA, 'admin');
    await member(orgA, partyAViewer, 'viewer');
    await member(orgB, partyB, 'admin');
    await member(orgC, partyC, 'staff');
    await db.query(`INSERT INTO control.org_memberships (id, org_id, user_id, role) VALUES ($1, $2, $3, 'admin')`, [newUlid(), PLATFORM_ORG_ID, operatorId]);
  });
});

const asMember = <T>(orgId: string, fn: (tx: OrgTx) => Promise<T>, partyId = PARTY_OF[orgId]) => withTx({ kind: 'org', orgId, partyId }, fn);
const asOperatorIn = <T>(orgId: string, ticket: string, fn: (tx: OrgTx) => Promise<T>, operator = operatorId) =>
  withTx({ kind: 'operator', operatorId: operator, orgId, ticketId: ticket }, (tx) => fn(tx as OrgTx));

// ---------------------------------------------------------------------------
// 第一部分：共用案例表

describe('registry.co_owner_covered_rows_problem：與 TypeScript 的共用案例逐案相同', () => {
  it.each(COVERED_ROWS_CASES.map((c) => [c.name, c] as const))('%s', async (_name, c) => {
    const [r] = await ownerRows('SELECT registry.co_owner_covered_rows_problem($1::jsonb, $2, $3::jsonb) AS p', [JSON.stringify(ROSTER_ROWS), c.signer, JSON.stringify(c.selected)]);
    expect(r.p).toBe(c.expected);
  });
});

// ---------------------------------------------------------------------------
// 第二部分：函式的授權與屬性

describe('函式的授權與屬性', () => {
  const EXTERNAL = ['register_co_owner_consent', 'withdraw_co_owner_consent', 'read_co_owner_consent_file', 'list_co_owner_consents'];

  it('四個函式 app_rw 能執行、PUBLIC 不能，而且是定義者函式、固定 search_path、pg_temp 排最後', async () => {
    const rows = await ownerRows(
      `SELECT p.proname, p.prosecdef, p.proconfig, has_function_privilege('app_rw', p.oid, 'EXECUTE') AS rw, has_function_privilege('public', p.oid, 'EXECUTE') AS pub
         FROM pg_proc p WHERE p.pronamespace = 'org'::regnamespace AND p.proname = ANY($1) ORDER BY 1`,
      [EXTERNAL],
    );
    expect(rows).toHaveLength(4);
    for (const r of rows) {
      expect(r.prosecdef, r.proname).toBe(true);
      expect(r.rw, r.proname).toBe(true);
      expect(r.pub, r.proname).toBe(false);
      expect(String(r.proconfig), r.proname).toMatch(/search_path=pg_catalog, pg_temp/);
    }
  });

  it('純函式與觸發器函式：PUBLIC 都不能執行。app_rw 只有表的 CHECK 要用的 co_owner_row_nos_wellformed（純函式，不是定義者函式）', async () => {
    const rows = await ownerRows(
      `SELECT n.nspname || '.' || p.proname AS name, p.prosecdef, has_function_privilege('app_rw', p.oid, 'EXECUTE') AS rw, has_function_privilege('public', p.oid, 'EXECUTE') AS pub
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE p.proname IN ('co_owner_covered_rows_problem', 'co_owner_row_nos_wellformed', 'forbid_co_owner_consent_change', 'forbid_co_owner_consent_resolution_change')`,
    );
    expect(rows).toHaveLength(4);
    for (const r of rows) {
      expect(r.pub, r.name).toBe(false);
      expect(r.prosecdef, r.name).toBe(false);
      expect(r.rw, r.name).toBe(r.name === 'org.co_owner_row_nos_wellformed');
    }
  });

  it('app_rw 對 org.co_owner_consents 只有 INSERT 與欄位級 SELECT，object_key、sha256 與內部欄位讀不到', async () => {
    const [t] = await ownerRows(
      `SELECT has_table_privilege('app_rw', 'org.co_owner_consents', 'INSERT') AS ins, has_table_privilege('app_rw', 'org.co_owner_consents', 'SELECT') AS sel,
              has_table_privilege('app_rw', 'org.co_owner_consents', 'UPDATE') AS upd, has_table_privilege('app_rw', 'org.co_owner_consents', 'DELETE') AS del,
              has_table_privilege('app_rw', 'org.co_owner_consents', 'TRUNCATE') AS trunc`,
    );
    expect(t).toEqual({ ins: true, sel: false, upd: false, del: false, trunc: false });
    const cols = await ownerRows(
      `SELECT a.attname, has_column_privilege('app_rw', 'org.co_owner_consents', a.attname, 'SELECT') AS sel
         FROM pg_attribute a WHERE a.attrelid = 'org.co_owner_consents'::regclass AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum`,
    );
    const readable = cols.filter((c) => c.sel).map((c) => c.attname);
    expect(readable).toEqual(['id', 'org_id', 'contract_id', 'seq', 'kind', 'covered_row_nos', 'byte_size', 'content_type', 'file_name', 'uploaded_at']);
    for (const hidden of ['object_key', 'sha256', 'roster_id', 'covered_holders', 'covered_seqs', 'uploaded_by', 'prev_seq']) {
      expect(readable, hidden).not.toContain(hidden);
    }
  });

  it('registry.co_owner_consent_resolutions：app_rw 沒有任何權限', async () => {
    const [t] = await ownerRows(
      `SELECT has_table_privilege('app_rw', 'registry.co_owner_consent_resolutions', 'SELECT') AS sel, has_table_privilege('app_rw', 'registry.co_owner_consent_resolutions', 'INSERT') AS ins,
              has_table_privilege('app_rw', 'registry.co_owner_consent_resolutions', 'UPDATE') AS upd, has_table_privilege('app_rw', 'registry.co_owner_consent_resolutions', 'DELETE') AS del`,
    );
    expect(t).toEqual({ sel: false, ins: false, upd: false, del: false });
  });

  it('沒有 email 與電話欄位（P2：不蒐集其他共有人的聯絡方式）', async () => {
    const cols = await ownerRows(`SELECT a.attname FROM pg_attribute a WHERE a.attrelid = 'org.co_owner_consents'::regclass AND a.attnum > 0 AND NOT a.attisdropped`);
    for (const c of cols) expect(c.attname).not.toMatch(/mail|phone|tel|mobile|contact/i);
  });
});

// ---------------------------------------------------------------------------
// 第三部分：資料準備（與 co-owner-consent.test.ts 相同的做法）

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

async function applied(orgId: string, buildingNo: string) {
  const p = await createProperty(orgId);
  await asMember(orgId, (tx) => tx.query('SELECT * FROM registry.assign_anchor_key($1, $2, $3, $4, $5, NULL, $6)', [p.anchorId, k.city, k.town, k.section, buildingNo, newUlid()]));
  return { ...p, ...(await submit(orgId, p.anchorId)), buildingNo, orgId };
}

const applicantMasked = (input: RosterInput | null) => input?.rows.find((r) => r.is_applicant)?.holder_masked ?? '王○明';

const noticeWith = () => ({ kind: LAPSED_NOTIFICATION.kind, title: LAPSED_NOTIFICATION.title, body: LAPSED_NOTIFICATION.body, ids: Array.from({ length: 50 }, () => newUlid()) });

const decideWith = (orgId: string, itemId: string, input: RosterInput | null) =>
  asOperatorIn(orgId, `desk:decide:${itemId}`, async (tx) => {
    const { rows } = await tx.query<Row>('SELECT * FROM registry.decide_ownership_check($1, true, true, $2, $3, $4, $5::jsonb, true, $6::jsonb)', [
      itemId,
      applicantMasked(input),
      '謄本相符',
      newUlid(),
      input ? JSON.stringify(input) : null,
      JSON.stringify(noticeWith()),
    ]);
    return rows[0];
  });

async function wangEstablished(input: RosterInput | null = twoHalves(1)) {
  const buildingNo = String(++building);
  const a = await applied(orgA, buildingNo);
  expect((await decideWith(orgA, a.itemId, input)).outcome).toBe('verified');
  return { a, buildingNo };
}

async function joins(orgId: string, buildingNo: string, input: RosterInput) {
  const b = await applied(orgId, buildingNo);
  expect((await decideWith(orgId, b.itemId, input)).outcome).toBe('verified');
  return b;
}

/** 在組織自己的物件上建一份草稿租賃合約。 */
async function newContract(orgId: string, propertyId: string): Promise<string> {
  const id = newUlid();
  await asMember(orgId, (tx) => tx.query('INSERT INTO org.contracts (id, org_id, property_id) VALUES ($1, $2, $3)', [id, orgId, propertyId]));
  return id;
}

/** 王先生已核對（第 1 列）、有一份草稿合約。 */
async function wangReady(input: RosterInput | null = twoHalves(1)) {
  const { a, buildingNo } = await wangEstablished(input);
  const contractId = await newContract(orgA, a.propertyId);
  return { a, buildingNo, contractId };
}

const BROTHER = [{ row_no: 2, holder_masked: '王○華' }];

interface UploadOptions {
  id?: string;
  kind?: string;
  contentType?: string;
  asParty?: string;
}

async function upload(orgId: string, contractId: string, covered: unknown = BROTHER, options: UploadOptions = {}) {
  const id = options.id ?? newUlid();
  const { rows } = await asMember(
    orgId,
    (tx) =>
      tx.query<Row>('SELECT * FROM org.register_co_owner_consent($1, $2, $3, $4::jsonb, $5, $6, $7, $8, $9)', [
        id,
        contractId,
        options.kind ?? 'consent_letter',
        JSON.stringify(covered),
        `org/${orgId}/co-owner-consents/${id}.pdf`,
        'b'.repeat(64),
        4321,
        options.contentType ?? 'application/pdf',
        '同意書.pdf',
      ]),
    options.asParty ?? PARTY_OF[orgId],
  );
  return { id, ...(rows[0] as UploadResult) };
}

const list = (orgId: string, contractId: string, partyId = PARTY_OF[orgId]) =>
  asMember(orgId, async (tx) => (await tx.query<Row>('SELECT * FROM org.list_co_owner_consents($1)', [contractId])).rows, partyId);
const withdraw = (orgId: string, consentId: string) =>
  asMember(orgId, async (tx) => (await tx.query<Row>('SELECT * FROM org.withdraw_co_owner_consent($1)', [consentId])).rows[0]);
const readFile = (orgId: string, consentId: string) =>
  asMember(orgId, async (tx) => (await tx.query<Row>('SELECT * FROM org.read_co_owner_consent_file($1)', [consentId])).rows);
const eventsOf = (orgId: string) =>
  asMember(orgId, async (tx) => (await tx.query<Row>('SELECT seq, actor_type, action, object_type, object_id, payload FROM audit.events ORDER BY seq')).rows);

const ID = /[0-9A-HJKMNP-TV-Z]{26}/g;
const normalized = (value: unknown) => JSON.stringify(value).replace(ID, '<ID>');

// ---------------------------------------------------------------------------

describe('上傳：王先生與弟弟各 1/2', () => {
  it('王先生選弟弟那一列：成功，狀態待核對，列表看得到', async () => {
    const { contractId } = await wangReady();
    const r = await upload(orgA, contractId);
    expect(r).toMatchObject({ outcome: 'registered', out_consent_id: r.id, detail: null });
    const rows = await list(orgA, contractId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: r.id, seq: 1, kind: 'consent_letter', status: 'pending_review', covered_row_nos: [2], content_type: 'application/pdf', file_name: '同意書.pdf' });
    expect(Number(rows[0].byte_size)).toBe(4321);
  });

  it('資料庫記下上傳當下的所有權部、列號、遮罩姓名與登記次序（T5），來源是所有權部不是呼叫端', async () => {
    const { contractId } = await wangReady();
    const r = await upload(orgA, contractId, [{ row_no: 2, holder_masked: '王○華' }]);
    const [c] = await ownerRowsIn(orgA, 'SELECT roster_id, covered_row_nos, covered_holders, covered_seqs, prev_seq, uploaded_by FROM org.co_owner_consents WHERE id = $1', [r.id]);
    const [latest] = await ownerRows('SELECT id FROM registry.ownership_rosters');
    expect(c).toMatchObject({ roster_id: latest.id, covered_row_nos: [2], covered_holders: ['王○華'], covered_seqs: ['0002'], prev_seq: null, uploaded_by: partyA });
  });

  it('三位共有人：選兩位，列號由小到大存', async () => {
    const { contractId } = await wangReady(threeThirds(1));
    const r = await upload(orgA, contractId, [{ row_no: 3, holder_masked: '王○珍' }, { row_no: 2, holder_masked: '王○華' }]);
    expect(r.outcome).toBe('registered');
    const [c] = await ownerRowsIn(orgA, 'SELECT covered_row_nos, covered_holders FROM org.co_owner_consents WHERE id = $1', [r.id]);
    expect(c).toMatchObject({ covered_row_nos: [2, 3], covered_holders: ['王○華', '王○珍'] });
  });

  it('管理約定也能上傳，種類另外記', async () => {
    const { contractId } = await wangReady();
    const r = await upload(orgA, contractId, BROTHER, { kind: 'management_agreement' });
    expect(r.outcome).toBe('registered');
    expect((await list(orgA, contractId))[0].kind).toBe('management_agreement');
  });

  it('再傳一份：被擋（pending_exists），要先撤下', async () => {
    const { contractId } = await wangReady();
    await upload(orgA, contractId);
    const second = await upload(orgA, contractId);
    expect(second).toMatchObject({ outcome: 'pending_exists', out_consent_id: null });
    expect(await list(orgA, contractId)).toHaveLength(1);
  });

  it('撤下後再傳：成功，序號接 2，前一份的狀態是 withdrawn', async () => {
    const { contractId } = await wangReady();
    const first = await upload(orgA, contractId);
    expect(await withdraw(orgA, first.id)).toEqual({ outcome: 'withdrawn', object_key: `org/${orgA}/co-owner-consents/${first.id}.pdf` });
    const second = await upload(orgA, contractId);
    expect(second.outcome).toBe('registered');
    const rows = await list(orgA, contractId);
    expect(rows.map((r) => [r.seq, r.status])).toEqual([[2, 'pending_review'], [1, 'withdrawn']]);
    const [c] = await ownerRowsIn(orgA, 'SELECT prev_seq FROM org.co_owner_consents WHERE id = $1', [second.id]);
    expect(c.prev_seq).toBe(1);
  });

  it('不同合約各自有一份待核對', async () => {
    const { a, contractId } = await wangReady();
    const other = await newContract(orgA, a.propertyId);
    expect((await upload(orgA, contractId)).outcome).toBe('registered');
    expect((await upload(orgA, other)).outcome).toBe('registered');
  });

  it.each([
    ['選自己的列', [{ row_no: 1, holder_masked: '王○明' }], 'signer_row'],
    ['選不存在的列', [{ row_no: 9, holder_masked: '王○華' }], 'row_not_on_roster'],
    ['姓名與那一列不同', [{ row_no: 2, holder_masked: '王○明' }], 'name_mismatch'],
    ['沒有選', [], 'none_selected'],
    ['同一列選兩次', [BROTHER[0], BROTHER[0]], 'duplicate_row'],
    ['格式不對', 'x', 'malformed'],
  ])('涵蓋的列有問題：%s', async (_name, covered, detail) => {
    const { contractId } = await wangReady();
    const r = await upload(orgA, contractId, covered);
    expect(r).toMatchObject({ outcome: 'rows_invalid', detail, out_consent_id: null });
    expect(await list(orgA, contractId)).toEqual([]);
  });

  it('所有權部不是最新的一份：陳先生買下弟弟的一半，所有權部換新，舊的姓名被擋下', async () => {
    const { a, buildingNo, contractId } = await wangReady();
    const b = await joins(orgB, buildingNo, twoHalves(2));
    const c = await applied(orgC, buildingNo);
    const CHEN_BOUGHT_HALF = makeRoster('common', [row('王○明', '0001', HALF), row('陳○生', '0003', HALF, true)], '2026-11-26');
    expect((await decideWith(orgC, c.itemId, CHEN_BOUGHT_HALF)).outcome).toBe('verified');
    expect(b.nodeId).toBeTruthy();
    expect(a.nodeId).toBeTruthy();
    // 舊所有權部的第 2 列是王○華，新的最新一份第 2 列是陳○生
    expect(await upload(orgA, contractId, BROTHER)).toMatchObject({ outcome: 'rows_invalid', detail: 'name_mismatch' });
    const ok = await upload(orgA, contractId, [{ row_no: 2, holder_masked: '陳○生' }]);
    expect(ok.outcome).toBe('registered');
    const [rec] = await ownerRowsIn(orgA, 'SELECT r.printed_on::text AS printed_on FROM org.co_owner_consents c JOIN registry.ownership_rosters r ON r.id = c.roster_id WHERE c.id = $1', [ok.id]);
    expect(rec.printed_on).toBe('2026-11-26');
  });

  it('弟弟加入之後，弟弟自己也能為自己的合約上傳，選王先生那一列', async () => {
    const { buildingNo } = await wangReady();
    const b = await joins(orgB, buildingNo, twoHalves(2));
    const contractId = await newContract(orgB, b.propertyId);
    expect(await upload(orgB, contractId, [{ row_no: 1, holder_masked: '王○明' }])).toMatchObject({ outcome: 'registered' });
    expect(await upload(orgB, await newContract(orgB, b.propertyId), [{ row_no: 2, holder_masked: '王○華' }])).toMatchObject({ outcome: 'rows_invalid', detail: 'signer_row' });
  });
});

describe('上傳被擋的前提', () => {
  it('合約已送簽：not_draft', async () => {
    const { contractId } = await wangReady();
    await owner(async () => {
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [orgA]);
      try {
        await db.query(`UPDATE org.contracts SET status = 'awaiting_tenant' WHERE id = $1`, [contractId]);
      } finally {
        await db.query(`SELECT set_config('app.org_id', '', false)`);
      }
    });
    expect(await upload(orgA, contractId)).toMatchObject({ outcome: 'not_draft' });
  });

  it('別的組織的合約、不存在的合約：not_found，兩者逐位元相同', async () => {
    const { contractId } = await wangReady();
    const mine = await upload(orgC, contractId);
    const missing = await upload(orgC, newUlid());
    expect(mine).toMatchObject({ outcome: 'not_found', out_consent_id: null, detail: null });
    expect(normalized({ ...mine, id: 0 })).toBe(normalized({ ...missing, id: 0 }));
  });

  it('不是租賃合約，或合約沒有物件：not_found', async () => {
    const { a } = await wangReady();
    const noProperty = newUlid();
    const mgmt = newUlid();
    await asMember(orgA, async (tx) => {
      await tx.query('INSERT INTO org.contracts (id, org_id) VALUES ($1, $2)', [noProperty, orgA]);
      await tx.query(`INSERT INTO org.contracts (id, org_id, property_id, contract_type) VALUES ($1, $2, $3, 'management')`, [mgmt, orgA, a.propertyId]);
    });
    expect(await upload(orgA, noProperty)).toMatchObject({ outcome: 'not_found' });
    expect(await upload(orgA, mgmt)).toMatchObject({ outcome: 'not_found' });
  });

  it('物件還在核對中、組織不是已核對的所有權人：not_owner', async () => {
    const p = await createProperty(orgC);
    await asMember(orgC, (tx) => tx.query('SELECT * FROM registry.assign_anchor_key($1, $2, $3, $4, $5, NULL, $6)', [p.anchorId, k.city, k.town, k.section, String(++building), newUlid()]));
    await submit(orgC, p.anchorId);
    const contractId = await newContract(orgC, p.propertyId);
    expect(await upload(orgC, contractId)).toMatchObject({ outcome: 'not_owner' });
  });

  it('舊物件沒有所有權部：no_roster', async () => {
    const { contractId } = await wangReady(null);
    expect(await upload(orgA, contractId)).toMatchObject({ outcome: 'no_roster' });
  });

  it('簽約人不在最新所有權部上：signer_not_on_roster（P5，fail closed）', async () => {
    const { a, buildingNo, contractId } = await wangReady();
    // 陳先生買下兩人的全部：王先生的節點失效，所以改成 not_owner。這裡改測「所有權部沒有簽約人對應」：弟弟加入後，把對應拿掉
    await joins(orgB, buildingNo, twoHalves(2));
    await owner(async () => {
      await db.query('ALTER TABLE registry.holdings DISABLE TRIGGER holdings_no_update_delete');
      try {
        await db.query('DELETE FROM registry.holdings WHERE org_id = $1', [orgA]);
      } finally {
        await db.query('ALTER TABLE registry.holdings ENABLE TRIGGER holdings_no_update_delete');
      }
    });
    expect(a.nodeId).toBeTruthy();
    expect(await upload(orgA, contractId)).toMatchObject({ outcome: 'signer_not_on_roster' });
  });

  it('唯讀成員、營運者、沒有組織成員身分的人：被拒（42501），不寫任何列', async () => {
    const { contractId } = await wangReady();
    await expect(upload(orgA, contractId, BROTHER, { asParty: partyAViewer })).rejects.toThrow(/只有組織的管理員與業務人員/);
    await expect(
      asOperatorIn(orgA, 'desk:x', (tx) =>
        tx.query('SELECT * FROM org.register_co_owner_consent($1, $2, $3, $4::jsonb, $5, $6, $7, $8, $9)', [newUlid(), contractId, 'consent_letter', JSON.stringify(BROTHER), `org/${orgA}/co-owner-consents/x.pdf`, 'b'.repeat(64), 1, 'application/pdf', 'x.pdf']),
      ),
    ).rejects.toThrow(/必須由組織成員呼叫/);
    await expect(withTx({ kind: 'org', orgId: orgA }, (tx) => tx.query('SELECT * FROM org.register_co_owner_consent($1, $2, $3, $4::jsonb, $5, $6, $7, $8, $9)', [newUlid(), contractId, 'consent_letter', '[]', 'k', 'b'.repeat(64), 1, 'application/pdf', 'x']))).rejects.toThrow(/必須由組織成員呼叫/);
    expect(await ownerRowsIn(orgA, 'SELECT 1 FROM org.co_owner_consents')).toEqual([]);
  });

  it('檔案欄位不合法：資料庫的 CHECK 擋下（類型、大小、key 前綴）', async () => {
    const { contractId } = await wangReady();
    await expect(upload(orgA, contractId, BROTHER, { contentType: 'text/plain' })).rejects.toThrow(/content_type/);
    const id = newUlid();
    await expect(
      asMember(orgA, (tx) => tx.query('SELECT * FROM org.register_co_owner_consent($1, $2, $3, $4::jsonb, $5, $6, $7, $8, $9)', [id, contractId, 'consent_letter', JSON.stringify(BROTHER), `org/${orgB}/co-owner-consents/${id}.pdf`, 'b'.repeat(64), 1, 'application/pdf', 'x.pdf'])),
    ).rejects.toThrow(/key_has_org/);
    await expect(
      asMember(orgA, (tx) => tx.query('SELECT * FROM org.register_co_owner_consent($1, $2, $3, $4::jsonb, $5, $6, $7, $8, $9)', [id, contractId, 'consent_letter', JSON.stringify(BROTHER), `org/${orgA}/co-owner-consents/${id}.pdf`, 'b'.repeat(64), 10485761, 'application/pdf', 'x.pdf'])),
    ).rejects.toThrow(/byte_size/);
    await expect(upload(orgA, contractId, BROTHER, { kind: 'other' })).rejects.toThrow(/kind/);
  });
});

describe('撤下', () => {
  it('撤下後再撤下、通過後撤下：not_pending；別的組織與不存在：not_found，兩者相同', async () => {
    const { contractId } = await wangReady();
    const r = await upload(orgA, contractId);
    expect(await withdraw(orgC, r.id)).toEqual({ outcome: 'not_found', object_key: null });
    expect(await withdraw(orgA, newUlid())).toEqual({ outcome: 'not_found', object_key: null });
    expect((await withdraw(orgA, r.id)).outcome).toBe('withdrawn');
    expect(await withdraw(orgA, r.id)).toEqual({ outcome: 'not_pending', object_key: null });
    // 通過後不能撤下：用資料段二的方式（營運者寫的事件）模擬已通過
    const second = await upload(orgA, contractId);
    await owner(async () => {
      await db.query(
        `INSERT INTO registry.co_owner_consent_resolutions (org_id, consent_id, contract_id, seq, outcome, resolver_kind, resolved_by, check_no_id_number, grants_lease) VALUES ($1, $2, $3, 2, 'verified', 'operator', $4, true, true)`,
        [orgA, second.id, contractId, operatorId],
      );
    });
    expect(await withdraw(orgA, second.id)).toEqual({ outcome: 'not_pending', object_key: null });
    expect((await list(orgA, contractId))[0].status).toBe('verified');
  });

  it('唯讀成員與營運者不能撤下', async () => {
    const { contractId } = await wangReady();
    const r = await upload(orgA, contractId);
    await expect(asMember(orgA, (tx) => tx.query('SELECT * FROM org.withdraw_co_owner_consent($1)', [r.id]), partyAViewer)).rejects.toThrow(/只有組織的管理員與業務人員/);
    await expect(asOperatorIn(orgA, 'desk:w', (tx) => tx.query('SELECT * FROM org.withdraw_co_owner_consent($1)', [r.id]))).rejects.toThrow(/必須由組織成員呼叫/);
  });

  it('一份合約通過一份之後還能再傳一份（涵蓋不同的共有人），不被舊的擋住', async () => {
    const { contractId } = await wangReady(threeThirds(1));
    const first = await upload(orgA, contractId, [{ row_no: 2, holder_masked: '王○華' }]);
    await owner(async () => {
      await db.query(
        `INSERT INTO registry.co_owner_consent_resolutions (org_id, consent_id, contract_id, seq, outcome, resolver_kind, resolved_by, reject_reason) VALUES ($1, $2, $3, 1, 'rejected', 'operator', $4, 'unreadable')`,
        [orgA, first.id, contractId, operatorId],
      );
    });
    expect((await upload(orgA, contractId, [{ row_no: 3, holder_masked: '王○珍' }])).outcome).toBe('registered');
    expect((await list(orgA, contractId)).map((r) => r.status)).toEqual(['pending_review', 'rejected']);
  });
});

describe('讀原檔', () => {
  it('上傳者組織的成員：拿得到 key 與雜湊，同交易寫 vault.read，payload 只放 ID 與讀取者種類', async () => {
    const { contractId } = await wangReady();
    const r = await upload(orgA, contractId);
    const before = (await eventsOf(orgA)).length;
    const rows = await readFile(orgA, r.id);
    expect(rows).toEqual([{ consent_id: r.id, object_key: `org/${orgA}/co-owner-consents/${r.id}.pdf`, sha256: 'b'.repeat(64), content_type: 'application/pdf', file_name: '同意書.pdf' }]);
    const events = await eventsOf(orgA);
    expect(events).toHaveLength(before + 1);
    expect(events[events.length - 1]).toMatchObject({ action: 'vault.read', object_type: 'co_owner_consent', object_id: r.id, actor_type: 'party', payload: { contract_id: contractId, reader: 'member' } });
    // 每次讀各寫一筆
    await readFile(orgA, r.id);
    expect((await eventsOf(orgA)).filter((e) => e.action === 'vault.read')).toHaveLength(2);
  });

  it('平台營運者在目標組織的 operator 脈絡讀得到，事件的行為者是營運者', async () => {
    const { contractId } = await wangReady();
    const r = await upload(orgA, contractId);
    const rows = await asOperatorIn(orgA, `desk:file:${r.id}`, async (tx) => (await tx.query<Row>('SELECT * FROM org.read_co_owner_consent_file($1)', [r.id])).rows);
    expect(rows).toHaveLength(1);
    const reads = (await eventsOf(orgA)).filter((e) => e.action === 'vault.read');
    expect(reads[0]).toMatchObject({ actor_type: 'operator', payload: { reader: 'operator' } });
  });

  it('別的組織（含弟弟的組織）與不存在的同意書：0 列，沒有稽核事件，三者相同', async () => {
    const { buildingNo, contractId } = await wangReady();
    await joins(orgB, buildingNo, twoHalves(2));
    const r = await upload(orgA, contractId);
    const eventsB = (await eventsOf(orgB)).length;
    expect(await readFile(orgB, r.id)).toEqual([]);
    expect(await readFile(orgC, r.id)).toEqual([]);
    expect(await readFile(orgA, newUlid())).toEqual([]);
    expect((await eventsOf(orgB)).length).toBe(eventsB);
    expect((await eventsOf(orgA)).filter((e) => e.action === 'vault.read')).toEqual([]);
  });

  it('已撤下的同意書讀不到；營運者也一樣', async () => {
    const { contractId } = await wangReady();
    const r = await upload(orgA, contractId);
    await withdraw(orgA, r.id);
    expect(await readFile(orgA, r.id)).toEqual([]);
    const rows = await asOperatorIn(orgA, 'desk:f', async (tx) => (await tx.query<Row>('SELECT * FROM org.read_co_owner_consent_file($1)', [r.id])).rows);
    expect(rows).toEqual([]);
    expect((await eventsOf(orgA)).filter((e) => e.action === 'vault.read')).toEqual([]);
  });

  it('唯讀成員、沒有成員身分的 party、不是營運者的 operator、沒有組織脈絡：被拒', async () => {
    const { contractId } = await wangReady();
    const r = await upload(orgA, contractId);
    await expect(asMember(orgA, (tx) => tx.query('SELECT * FROM org.read_co_owner_consent_file($1)', [r.id]), partyAViewer)).rejects.toThrow(/必須由組織的管理員、業務人員或平台營運者呼叫/);
    // 不是成員的人：走過 withTx 的確認，測資料庫函式自己也會擋
    await expect(withTx({ kind: 'org', orgId: orgA, partyId: partyB, ...PAST_MEMBERSHIP_CHECK }, (tx) => tx.query('SELECT * FROM org.read_co_owner_consent_file($1)', [r.id]))).rejects.toThrow(/必須由組織的管理員、業務人員或平台營運者呼叫/);
    await expect(asOperatorIn(orgA, 'desk:f', (tx) => tx.query('SELECT * FROM org.read_co_owner_consent_file($1)', [r.id]), outsiderId)).rejects.toThrow(/只有平台營運者/);
    await expect(withTx({ kind: 'control' }, (tx) => tx.query('SELECT * FROM org.read_co_owner_consent_file($1)', [r.id]))).rejects.toThrow(/必須在組織脈絡內呼叫/);
  });
});

describe('列出', () => {
  it('別的組織、弟弟的組織、不存在的合約：0 列，逐位元相同', async () => {
    const { buildingNo, contractId } = await wangReady();
    const b = await joins(orgB, buildingNo, twoHalves(2));
    await upload(orgA, contractId);
    const empty = normalized(await list(orgC, newUlid()));
    expect(normalized(await list(orgC, contractId))).toBe(empty);
    expect(normalized(await list(orgB, contractId))).toBe(empty);
    expect(await list(orgB, contractId)).toEqual([]);
    expect(b.nodeId).toBeTruthy();
  });

  it('回傳不含 object_key、SHA-256、遮罩姓名、登記次序與所有權部 ID', async () => {
    const { contractId } = await wangReady();
    const r = await upload(orgA, contractId);
    const rows = await list(orgA, contractId);
    expect(Object.keys(rows[0]).sort()).toEqual(
      ['byte_size', 'content_type', 'covered_row_nos', 'ended_reason', 'file_name', 'id', 'kind', 'period_end', 'period_start', 'reject_reason', 'resolved_at', 'seq', 'status', 'uploaded_at'].sort(),
    );
    const text = JSON.stringify(rows);
    expect(text).not.toContain('王○華');
    expect(text).not.toContain('b'.repeat(64));
    expect(text).not.toContain(`org/${orgA}/co-owner-consents/${r.id}`);
  });

  it('唯讀成員被拒，營運者在 operator 脈絡讀得到', async () => {
    const { contractId } = await wangReady();
    await upload(orgA, contractId);
    await expect(list(orgA, contractId, partyAViewer)).rejects.toThrow(/必須由組織的管理員、業務人員或平台營運者呼叫/);
    const rows = await asOperatorIn(orgA, 'desk:l', async (tx) => (await tx.query<Row>('SELECT * FROM org.list_co_owner_consents($1)', [contractId])).rows);
    expect(rows).toHaveLength(1);
  });
});

describe('稽核', () => {
  it('上傳與撤下各寫一筆事件，payload 只放 ID、種類與數量，不放姓名與檔名', async () => {
    const { contractId } = await wangReady();
    const r = await upload(orgA, contractId);
    await withdraw(orgA, r.id);
    const events = (await eventsOf(orgA)).filter((e) => e.action.startsWith('co_owner_consent.'));
    expect(events.map((e) => [e.action, e.object_id, e.actor_type])).toEqual([
      ['co_owner_consent.upload', r.id, 'party'],
      ['co_owner_consent.withdraw', r.id, 'party'],
    ]);
    expect(events[0].payload).toEqual({ contract_id: contractId, kind: 'consent_letter', covered_count: 1, byte_size: 4321 });
    expect(events[1].payload).toEqual({ contract_id: contractId });
    const text = JSON.stringify(events);
    expect(text).not.toContain('王○華');
    expect(text).not.toContain('同意書.pdf');
  });

  it('被擋下的上傳不寫事件', async () => {
    const { contractId } = await wangReady();
    await upload(orgA, contractId, [{ row_no: 1, holder_masked: '王○明' }]);
    expect((await eventsOf(orgA)).filter((e) => e.action.startsWith('co_owner_consent.'))).toEqual([]);
  });
});

describe('只增不改，app_rw 不能繞過', () => {
  it('app_rw 不能讀 object_key 與 sha256，不能 UPDATE、DELETE、TRUNCATE', async () => {
    const { contractId } = await wangReady();
    const r = await upload(orgA, contractId);
    await expect(asMember(orgA, (tx) => tx.query('SELECT object_key FROM org.co_owner_consents WHERE id = $1', [r.id]))).rejects.toThrow(/permission denied/);
    await expect(asMember(orgA, (tx) => tx.query('SELECT sha256 FROM org.co_owner_consents WHERE id = $1', [r.id]))).rejects.toThrow(/permission denied/);
    await expect(asMember(orgA, (tx) => tx.query('SELECT * FROM org.co_owner_consents'))).rejects.toThrow(/permission denied/);
    await expect(asMember(orgA, (tx) => tx.query('UPDATE org.co_owner_consents SET kind = kind WHERE id = $1', [r.id]))).rejects.toThrow(/permission denied/);
    await expect(asMember(orgA, (tx) => tx.query('DELETE FROM org.co_owner_consents WHERE id = $1', [r.id]))).rejects.toThrow(/permission denied/);
    await expect(asMember(orgA, (tx) => tx.query('TRUNCATE org.co_owner_consents'))).rejects.toThrow(/permission denied/);
  });

  it('擁有者也不能改：觸發器擋 UPDATE、DELETE、TRUNCATE', async () => {
    const { contractId } = await wangReady();
    const r = await upload(orgA, contractId);
    await owner(async () => {
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [orgA]);
      try {
        await expect(db.query('UPDATE org.co_owner_consents SET kind = kind WHERE id = $1', [r.id])).rejects.toThrow(/只增不改/);
        await expect(db.query('DELETE FROM org.co_owner_consents WHERE id = $1', [r.id])).rejects.toThrow(/只增不改/);
      } finally {
        await db.query(`SELECT set_config('app.org_id', '', false)`);
      }
      await expect(db.query('TRUNCATE org.co_owner_consents CASCADE')).rejects.toThrow(/只增不改/);
      await expect(db.query(`UPDATE registry.co_owner_consent_resolutions SET outcome = 'verified'`)).resolves.toBeDefined();
    });
  });

  it('事件表也是只增不改，而且 app_rw 沒有任何權限', async () => {
    const { contractId } = await wangReady();
    const r = await upload(orgA, contractId);
    await withdraw(orgA, r.id);
    await expect(asMember(orgA, (tx) => tx.query('SELECT * FROM registry.co_owner_consent_resolutions'))).rejects.toThrow(/permission denied/);
    await expect(
      asMember(orgA, (tx) =>
        tx.query(`INSERT INTO registry.co_owner_consent_resolutions (org_id, consent_id, contract_id, seq, outcome, resolver_kind, resolved_by) VALUES ($1, $2, $3, 1, 'verified', 'member', $4)`, [orgA, r.id, contractId, partyA]),
      ),
    ).rejects.toThrow(/permission denied/);
    await owner(async () => {
      await expect(db.query(`UPDATE registry.co_owner_consent_resolutions SET outcome = 'verified'`)).rejects.toThrow(/只增不改/);
      await expect(db.query('DELETE FROM registry.co_owner_consent_resolutions')).rejects.toThrow(/只增不改/);
      await expect(db.query('TRUNCATE registry.co_owner_consent_resolutions CASCADE')).rejects.toThrow(/只增不改/);
    });
  });

  it('直接 INSERT 偽造的列（app_rw 有 INSERT）：永遠停在待核對，而且不能繞過「前一份必須已有事件」', async () => {
    const { contractId } = await wangReady();
    const first = await upload(orgA, contractId);
    const forge = (seq: number, prev: number | null) =>
      asMember(orgA, (tx) => {
        const id = newUlid();
        return tx.query(
          `INSERT INTO org.co_owner_consents (id, org_id, contract_id, seq, prev_seq, kind, roster_id, covered_row_nos, covered_holders, covered_seqs, object_key, sha256, byte_size, content_type, file_name, uploaded_by)
           VALUES ($1, $2, $3, $4, $5, 'consent_letter', $6, ARRAY[2], ARRAY['x'], ARRAY[NULL], $7, repeat('c', 64), 1, 'application/pdf', 'x.pdf', $8)`,
          [id, orgA, contractId, seq, prev, newUlid(), `org/${orgA}/co-owner-consents/${id}.pdf`, partyA],
        );
      });
    // 序號重複
    await expect(forge(1, null)).rejects.toThrow(/duplicate key|unique/);
    // 第 1 份還沒有事件，第 2 份插不進去
    await expect(forge(2, 1)).rejects.toThrow(/foreign key|prev_resolved/);
    // 序號與前一份對不上
    await expect(forge(3, 1)).rejects.toThrow(/seq_chain/);
    await withdraw(orgA, first.id);
    await expect(forge(2, 1)).resolves.toBeDefined();
    // 偽造的列沒有事件，狀態是待核對
    expect((await list(orgA, contractId)).map((r) => r.status)).toEqual(['pending_review', 'withdrawn']);
    // 偽造的列也不能再疊一層
    await expect(forge(3, 2)).rejects.toThrow(/foreign key|prev_resolved/);
  });

  it('跨組織引用：用別人的合約 ID 直接 INSERT，被複合外鍵擋下', async () => {
    const { contractId } = await wangReady();
    await expect(
      asMember(orgC, (tx) => {
        const id = newUlid();
        return tx.query(
          `INSERT INTO org.co_owner_consents (id, org_id, contract_id, seq, kind, roster_id, covered_row_nos, covered_holders, covered_seqs, object_key, sha256, byte_size, content_type, file_name, uploaded_by)
           VALUES ($1, $2, $3, 1, 'consent_letter', $4, ARRAY[2], ARRAY['x'], ARRAY[NULL], $5, repeat('c', 64), 1, 'application/pdf', 'x.pdf', $6)`,
          [id, orgC, contractId, newUlid(), `org/${orgC}/co-owner-consents/${id}.pdf`, partyC],
        );
      }),
    ).rejects.toThrow(/foreign key/);
  });
});

describe('不洩漏：弟弟在不在平台上，王先生得到的回應逐位元相同；弟弟什麼都看不到', () => {
  it('同一份所有權部：物件 X 弟弟已加入，物件 Y 弟弟不在平台上，王先生的上傳、列表、撤下與稽核事件一字不差', async () => {
    const x = await wangReady();
    const y = await wangReady();
    await joins(orgB, x.buildingNo, twoHalves(2));
    const run = async (contractId: string) => {
      const first = await upload(orgA, contractId);
      const blocked = await upload(orgA, contractId);
      const listed = await list(orgA, contractId);
      const withdrawn = await withdraw(orgA, first.id);
      const again = await upload(orgA, contractId);
      const bad = await upload(orgA, contractId, [{ row_no: 1, holder_masked: '王○明' }]);
      return { first, blocked, listed, withdrawn, again, bad };
    };
    const forX = await run(x.contractId);
    const forY = await run(y.contractId);
    // uploaded_at、byte_size 以外的欄位逐位元相同。ID 換成固定字樣，時間去掉
    const strip = (v: unknown) => normalized(v).replace(/"uploaded_at":"[^"]*"/g, '"uploaded_at":"<T>"');
    expect(strip(forX)).toBe(strip(forY));
  });

  it('稽核事件的 payload 不隨涵蓋的列有沒有人在平台上而不同', async () => {
    const x = await wangReady();
    await joins(orgB, x.buildingNo, twoHalves(2));
    const y = await wangReady();
    await upload(orgA, x.contractId);
    await upload(orgA, y.contractId);
    const uploads = (await eventsOf(orgA)).filter((e) => e.action === 'co_owner_consent.upload');
    expect(uploads).toHaveLength(2);
    expect(normalized(uploads[0].payload).replace(ID, '')).toBe(normalized(uploads[1].payload).replace(ID, ''));
  });

  it('弟弟的任何讀取回應，在王先生上傳、撤下前後逐位元相同', async () => {
    const { a, buildingNo, contractId } = await wangReady();
    const b = await joins(orgB, buildingNo, twoHalves(2));
    const seenByBrother = async () => ({
      check: JSON.stringify((await asMember(orgB, (tx) => tx.query<Row>('SELECT registry.check_co_owner_consent($1) AS r', [b.unitId]))).rows),
      roster: JSON.stringify((await asMember(orgB, (tx) => tx.query<Row>('SELECT * FROM registry.get_ownership_roster($1)', [b.unitId]))).rows),
      list: JSON.stringify(await list(orgB, contractId)),
      listOwn: JSON.stringify(await list(orgB, newUlid())),
      consentRows: JSON.stringify((await asMember(orgB, (tx) => tx.query<Row>('SELECT count(*)::int AS n FROM org.co_owner_consents'))).rows),
      read: JSON.stringify(await readFile(orgB, newUlid())),
      events: JSON.stringify((await eventsOf(orgB)).map((e) => e.action)),
      notifications: JSON.stringify((await asMember(orgB, (tx) => tx.query<Row>('SELECT id FROM org.notifications'))).rows),
    });
    const before = await seenByBrother();
    const r = await upload(orgA, contractId);
    expect(await seenByBrother()).toEqual(before);
    await readFile(orgA, r.id);
    await withdraw(orgA, r.id);
    expect(await seenByBrother()).toEqual(before);
    expect(a.nodeId).toBeTruthy();
    // 弟弟猜 ID 也讀不到、撤不掉
    expect(await readFile(orgB, r.id)).toEqual([]);
    expect(await withdraw(orgB, r.id)).toEqual({ outcome: 'not_found', object_key: null });
  });

  it('王先生上傳不產生任何通知，也不改所有權部與對應', async () => {
    const { buildingNo, contractId } = await wangReady();
    await joins(orgB, buildingNo, twoHalves(2));
    const counts = () =>
      ownerRows(
        `SELECT (SELECT count(*) FROM org.notifications) AS notes, (SELECT count(*) FROM registry.ownership_rosters) AS rosters, (SELECT count(*) FROM registry.holdings) AS links,
                (SELECT count(*) FROM registry.ownership_roster_rows) AS roster_rows, (SELECT count(*) FROM registry.verified_ownership_keys) AS keys, (SELECT count(*) FROM registry.review_items) AS items`,
      );
    const before = await counts();
    const r = await upload(orgA, contractId);
    await withdraw(orgA, r.id);
    // 上傳在審核台多一個項目，撤下把它結案。其他表一列都沒有變
    expect(await counts()).toEqual([{ ...before[0], items: Number(before[0].items) + 1 }]);
  });

  it('同意書不計入門檻：上傳之後，王先生的送簽前檢查仍是未達標（資料段二才計入）', async () => {
    const { a, contractId } = await wangReady();
    await upload(orgA, contractId);
    const r = (await asMember(orgA, (tx) => tx.query<{ r: Row }>('SELECT registry.check_co_owner_consent($1) AS r', [a.unitId]))).rows[0].r;
    expect(r).toMatchObject({ status: 'evaluated', met: false, agreed_count: 1 });
  });

  it('函式沒有新增任何給承租人或業者的出口：承租人（party）脈絡與業者組織脈絡都呼叫不到有資料的結果', async () => {
    const { contractId } = await wangReady();
    const r = await upload(orgA, contractId);
    await expect(withTx({ kind: 'party', partyId: newUlid() }, (tx) => tx.query('SELECT * FROM org.list_co_owner_consents($1)', [contractId]))).rejects.toThrow(/必須在組織脈絡內呼叫/);
    await expect(withTx({ kind: 'party', partyId: newUlid() }, (tx) => tx.query('SELECT * FROM org.read_co_owner_consent_file($1)', [r.id]))).rejects.toThrow(/必須在組織脈絡內呼叫/);
    expect(await list(orgC, contractId)).toEqual([]);
  });
});
