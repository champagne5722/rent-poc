import type { PGliteInterface } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import seedJson from '../registry/section-code/seed.json';
import type { SectionCodeSeed } from '../registry/section-code/types';
import { PLATFORM_ORG_ID } from '../auth/config';
import { ATTACH_CONTRACT_SQL } from '../case-store/link-sql';
import { LAPSED_NOTIFICATION } from '../ownership/messages';
import { HALF, row, roster as makeRoster, twoHalves } from '../ownership/outcome-cases';
import type { RosterInput } from '../ownership/roster';
import { pgliteDriver } from './drivers';
import { asRole, createTestDb, type TestDb } from './test-harness';
import { newUlid } from './ulid';
import { createWithTx, type OrgTx, type WithTx } from './with-tx';

// MIL-227 資料段二甲：營運者核對、退回、計入門檻、撤回同意與屋主端的人數合計（migration 0100_co_owner_consents）。
// 一律以 app_rw 從外部觀察，營運者函式用 operator 脈絡呼叫，看 registry 的列或呼叫內部函式時才用 asRole 換成 app_owner。
// 資料準備沿用 co-owner-consents.test.ts 的做法（王先生與弟弟各 1/2）。真實 PostgreSQL 的權限在 co-owner-consent-review.pg.test.ts。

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
const eventsOf = (orgId: string) =>
  asMember(orgId, async (tx) => (await tx.query<Row>('SELECT seq, actor_type, action, object_type, object_id, payload FROM audit.events ORDER BY seq')).rows);

const ID = /[0-9A-HJKMNP-TV-Z]{26}/g;
const normalized = (value: unknown) => JSON.stringify(value).replace(ID, '<ID>');

// ---------------------------------------------------------------------------


// ---------------------------------------------------------------------------
// 營運者核對用的呼叫與資料

interface DecideArgs {
  verdict?: 'verify' | 'reject';
  reject?: string | null;
  template?: boolean | null;
  lease?: boolean | null;
  pii?: boolean | null;
  noId?: boolean | null;
  grants?: boolean | null;
  version?: string | null;
  start?: string | null;
  end?: string | null;
  note?: string | null;
}

/** consent_letter 全部核對項目都通過。 */
const VERIFY_OK: DecideArgs = { verdict: 'verify', reject: null, template: true, lease: true, pii: true, noId: true, grants: null, version: 'v1', start: null, end: null, note: null };
const REJECT = (reason: string): DecideArgs => ({ verdict: 'reject', reject: reason, template: null, lease: null, pii: null, noId: null, grants: null, version: null, start: null, end: null, note: null });

const decideSql = 'SELECT * FROM registry.decide_co_owner_consent($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::date, $11::date, $12)';
const decideParams = (consentId: string, a: DecideArgs) => [
  consentId,
  a.verdict ?? 'verify',
  a.reject ?? null,
  a.template ?? null,
  a.lease ?? null,
  a.pii ?? null,
  a.noId ?? null,
  a.grants ?? null,
  a.version ?? null,
  a.start ?? null,
  a.end ?? null,
  a.note ?? null,
];
const decide = (orgId: string, consentId: string, a: DecideArgs = VERIFY_OK, operator = operatorId) =>
  asOperatorIn(orgId, `desk:decide:${consentId}`, async (tx) => (await tx.query<Row>(decideSql, decideParams(consentId, a))).rows[0], operator);

const preview = (orgId: string, consentId: string) =>
  asOperatorIn(orgId, `desk:preview:${consentId}`, async (tx) => (await tx.query<{ p: Row }>('SELECT registry.preview_co_owner_consent($1) AS p', [consentId])).rows[0].p);

const TODAY = new Date().toISOString().slice(0, 10);
const endConsent = (orgId: string, consentId: string, reason = 'lease_consent_withdrawn', requestedOn = TODAY, operator = operatorId) =>
  asOperatorIn(orgId, `desk:end:${consentId}`, async (tx) => (await tx.query<Row>('SELECT * FROM registry.end_co_owner_consent($1, $2, $3::date)', [consentId, reason, requestedOn])).rows[0], operator);

const headerOf = (itemId: string) =>
  asOperatorIn(PLATFORM_ORG_ID, `desk:header:${itemId}`, async (tx) => (await tx.query<{ h: Row | null }>('SELECT registry.co_owner_consent_review_item($1) AS h', [itemId])).rows[0].h);

const forContract = (orgId: string, contractId: string) =>
  asMember(orgId, async (tx) => (await tx.query<{ r: Row }>('SELECT registry.check_co_owner_consent_for_contract($1) AS r', [contractId])).rows[0].r);
const summaryOf = (orgId: string, contractId: string, partyId = PARTY_OF[orgId]) =>
  asMember(orgId, async (tx) => (await tx.query<{ r: Row }>('SELECT registry.co_owner_consent_summary($1) AS r', [contractId])).rows[0].r, partyId);

/** 在 app.org_id 設好的情況下以擁有者執行（FORCE RLS 之下讀寫 org 表）。 */
const ownerIn = <T>(orgId: string, fn: () => Promise<T>) =>
  owner(async () => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [orgId]);
    try {
      return await fn();
    } finally {
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    }
  });

const itemRows = (consentId: string) => ownerRows('SELECT type, subject_type, subject_id, status, resolution, payload FROM registry.review_items WHERE id = $1', [consentId]);

const FIVE = makeRoster('common', [
  row('王○明', '0001', [1, 5], true),
  row('王○華', '0002', [1, 5]),
  row('王○珍', '0003', [1, 5]),
  row('王○英', '0004', [1, 5]),
  row('王○芳', '0005', [1, 5]),
]);
const BY = (no: number, name: string) => ({ row_no: no, holder_masked: name });
const R2 = BY(2, '王○華');
const R3 = BY(3, '王○珍');
const R4 = BY(4, '王○英');

/** 上傳一份同意書並由營運者通過。回同意書 ID。 */
async function uploadAndVerify(orgId: string, contractId: string, covered: unknown = BROTHER, options: UploadOptions = {}, args: DecideArgs = VERIFY_OK) {
  const u = await upload(orgId, contractId, covered, options);
  expect(u.outcome).toBe('registered');
  const r = await decide(orgId, u.id, args);
  expect(r).toMatchObject({ outcome: 'verified' });
  return u.id;
}

/** 以擁有者直接寫入一份同意書列、項目與事件（模擬 app_rw 繞過上傳函式或更舊的資料），測試門檻函式自己的防護。 */
async function plant(orgId: string, contractId: string, opts: { holders: string[]; seqs: string[]; nos: number[]; kind?: string; event?: Record<string, unknown> | null; item?: boolean }) {
  const id = newUlid();
  await ownerIn(orgId, async () => {
    await db.query(
      `INSERT INTO org.co_owner_consents
         (id, org_id, contract_id, seq, kind, roster_id, covered_row_nos, covered_holders, covered_seqs, object_key, sha256, byte_size, content_type, file_name, uploaded_by)
       VALUES ($1, $2, $3, 1, $4, $5, $6, $7, $8, $9, repeat('c', 64), 10, 'application/pdf', 'planted.pdf', $10)`,
      [id, orgId, contractId, opts.kind ?? 'consent_letter', newUlid(), opts.nos, opts.holders, opts.seqs, `org/${orgId}/co-owner-consents/${id}.pdf`, partyA],
    );
  });
  if (opts.item !== false) {
    await owner(async () => {
      await db.query(
        `INSERT INTO registry.review_items (id, type, subject_type, subject_id, payload) VALUES ($1, 'co_owner_consent', 'co_owner_consent', $1, $2::jsonb)`,
        [id, JSON.stringify({ claimant_org_id: orgId, contract_id: contractId })],
      );
    });
  }
  if (opts.event) {
    const e = { outcome: 'verified', resolver_kind: 'operator', check_template: true, check_sign_lease: true, check_sign_pii: true, check_no_id_number: true, grants_lease: true, template_version: 'v1', period_start: null, period_end: null, ...opts.event };
    await owner(async () => {
      await db.query(
        `INSERT INTO registry.co_owner_consent_resolutions
           (org_id, consent_id, contract_id, seq, outcome, resolver_kind, resolved_by, template_version, check_template, check_sign_lease, check_sign_pii, check_no_id_number, grants_lease, period_start, period_end)
         VALUES ($1, $2, $3, 1, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::date, $14::date)`,
        [orgId, id, contractId, e.outcome, e.resolver_kind, operatorId, e.template_version, e.check_template, e.check_sign_lease, e.check_sign_pii, e.check_no_id_number, e.grants_lease, e.period_start, e.period_end],
      );
    });
  }
  return id;
}

// ---------------------------------------------------------------------------

describe('函式的授權與屬性', () => {
  const GRANTED = [
    'check_co_owner_consent_for_contract',
    'co_owner_consent_summary',
    'co_owner_consent_review_item',
    'preview_co_owner_consent',
    'decide_co_owner_consent',
    'end_co_owner_consent',
  ];
  const INTERNAL = ['co_owner_consent_live_rows', 'co_owner_counted_rows', 'co_owner_consent_for_contract_basis', 'co_owner_consent_recheck'];

  it('六個 registry 函式 app_rw 能執行、PUBLIC 不能，是定義者函式、固定 search_path、pg_temp 排最後', async () => {
    const rows = await ownerRows(
      `SELECT p.proname, p.prosecdef, p.proconfig, has_function_privilege('app_rw', p.oid, 'EXECUTE') AS rw, has_function_privilege('public', p.oid, 'EXECUTE') AS pub
         FROM pg_proc p WHERE p.pronamespace = 'registry'::regnamespace AND p.proname = ANY($1) ORDER BY 1`,
      [GRANTED],
    );
    expect(rows.map((r) => r.proname).sort()).toEqual([...GRANTED].sort());
    for (const r of rows) {
      expect(r.prosecdef, r.proname).toBe(true);
      expect(r.rw, r.proname).toBe(true);
      expect(r.pub, r.proname).toBe(false);
      expect(String(r.proconfig), r.proname).toMatch(/search_path=pg_catalog, pg_temp/);
    }
  });

  it('四個內部函式 app_rw 與 PUBLIC 都不能執行，固定 search_path', async () => {
    const rows = await ownerRows(
      `SELECT p.proname, p.proconfig, has_function_privilege('app_rw', p.oid, 'EXECUTE') AS rw, has_function_privilege('public', p.oid, 'EXECUTE') AS pub
         FROM pg_proc p WHERE p.pronamespace = 'registry'::regnamespace AND p.proname = ANY($1)`,
      [INTERNAL],
    );
    expect(rows).toHaveLength(4);
    for (const r of rows) {
      expect(r.rw, r.proname).toBe(false);
      expect(r.pub, r.proname).toBe(false);
      expect(String(r.proconfig), r.proname).toMatch(/search_path=pg_catalog, pg_temp/);
    }
  });

  it('app_rw 直接呼叫內部函式被拒：permission denied', async () => {
    const { contractId } = await wangReady();
    for (const sql of [
      `SELECT registry.co_owner_consent_live_rows('x', ARRAY[]::text[], ARRAY[]::text[])`,
      `SELECT registry.co_owner_counted_rows('x', 'y', 'z', 1)`,
      `SELECT registry.co_owner_consent_for_contract_basis('x', $1, 'z')`,
      `SELECT registry.co_owner_consent_recheck('x', $1)`,
    ]) {
      await expect(asMember(orgA, (tx) => tx.query(sql, sql.includes('$1') ? [contractId] : []))).rejects.toThrow(/permission denied/);
    }
  });

  it('事件表加欄位後仍然只增不改，app_rw 對兩張事件表沒有任何權限', async () => {
    for (const table of ['registry.co_owner_consent_resolutions', 'registry.co_owner_consent_endings']) {
      const [t] = await ownerRows(
        `SELECT has_table_privilege('app_rw', $1, 'SELECT') AS sel, has_table_privilege('app_rw', $1, 'INSERT') AS ins, has_table_privilege('app_rw', $1, 'UPDATE') AS upd,
                has_table_privilege('app_rw', $1, 'DELETE') AS del, has_any_column_privilege('app_rw', $1, 'SELECT') AS colsel, has_any_column_privilege('app_rw', $1, 'INSERT') AS colins`,
        [table],
      );
      expect(t, table).toEqual({ sel: false, ins: false, upd: false, del: false, colsel: false, colins: false });
      const triggers = await ownerRows(`SELECT tgname FROM pg_trigger WHERE tgrelid = $1::regclass AND NOT tgisinternal ORDER BY 1`, [table]);
      expect(triggers.map((r) => r.tgname).length, table).toBe(2);
    }
  });
});

describe('營運者函式：只有平台營運者能呼叫', () => {
  it('組織成員（含屋主自己）、別的組織成員與沒有營運者身分的脈絡都被拒：decide、preview、end', async () => {
    const { contractId } = await wangReady();
    const u = await upload(orgA, contractId);
    const memberCalls: Array<[string, string, unknown[]]> = [
      ['decide', decideSql, decideParams(u.id, VERIFY_OK)],
      ['preview', 'SELECT registry.preview_co_owner_consent($1)', [u.id]],
      ['end', 'SELECT * FROM registry.end_co_owner_consent($1, $2, $3::date)', [u.id, 'lease_consent_withdrawn', TODAY]],
    ];
    for (const [name, sql, params] of memberCalls) {
      // 屋主自己（admin）、別的組織的成員：app.operator_id 是空的
      await expect(asMember(orgA, (tx) => tx.query(sql, params)), `${name} 屋主`).rejects.toThrow(/只有平台營運者能執行這個動作/);
      await expect(asMember(orgB, (tx) => tx.query(sql, params)), `${name} 別的組織`).rejects.toThrow(/只有平台營運者能執行這個動作/);
      // 營運者身分但不是平台組織的成員
      await expect(asOperatorIn(orgA, `desk:x:${name}`, (tx) => tx.query(sql, params), outsiderId), `${name} 外人`).rejects.toThrow(/只有平台營運者能執行這個動作/);
    }
    // 承租人（party）脈絡
    await expect(withTx({ kind: 'party', partyId: newUlid() }, (tx) => tx.query(decideSql, decideParams(u.id, VERIFY_OK)))).rejects.toThrow(/只有平台營運者能執行這個動作/);
    // 被拒之後什麼都沒有改
    expect((await list(orgA, contractId))[0].status).toBe('pending_review');
    expect((await itemRows(u.id))[0]).toMatchObject({ status: 'open', resolution: null });
  });

  it('審核項目標頭只有平台脈絡的營運者讀得到：組織成員與組織脈絡的營運者都被拒', async () => {
    const { contractId } = await wangReady();
    const u = await upload(orgA, contractId);
    await expect(asMember(orgA, (tx) => tx.query('SELECT registry.co_owner_consent_review_item($1)', [u.id]))).rejects.toThrow(/assert_operator|只有平台營運者|營運者/);
    await expect(asOperatorIn(orgA, 'desk:h', (tx) => tx.query('SELECT registry.co_owner_consent_review_item($1)', [u.id]))).rejects.toThrow();
    expect(await headerOf(u.id)).toMatchObject({ id: u.id, status: 'open', consent_id: u.id, claimant_org_id: orgA, claimant_org_name: '甲方', resolution: null });
    expect(await headerOf(newUlid())).toBeNull();
  });

  it('營運者在平台組織自己的脈絡呼叫 decide 與 end 被拒：目標必須是登錄方組織', async () => {
    const { contractId } = await wangReady();
    const u = await upload(orgA, contractId);
    await expect(decide(PLATFORM_ORG_ID, u.id)).rejects.toThrow(/必須在登錄方組織的脈絡內呼叫/);
    await expect(endConsent(PLATFORM_ORG_ID, u.id)).rejects.toThrow(/必須在登錄方組織的脈絡內呼叫/);
  });

  it('別的組織脈絡裡的營運者看不到這份同意書：not_found，與不存在相同', async () => {
    const { contractId } = await wangReady();
    const u = await upload(orgA, contractId);
    const other = await decide(orgB, u.id);
    const missing = await decide(orgB, newUlid());
    expect(other).toEqual({ outcome: 'not_found', detail: null });
    expect(missing).toEqual(other);
    expect(await preview(orgB, u.id)).toEqual({ status: 'not_found' });
    expect((await list(orgA, contractId))[0].status).toBe('pending_review');
  });
});

describe('核對通過：王先生與弟弟各 1/2', () => {
  it('上傳在審核台建項目，通過前不計入門檻，通過後達標', async () => {
    const { a, contractId } = await wangReady();
    const u = await upload(orgA, contractId);
    expect(await itemRows(u.id)).toEqual([{ type: 'co_owner_consent', subject_type: 'co_owner_consent', subject_id: u.id, status: 'open', resolution: null, payload: { claimant_org_id: orgA, contract_id: contractId } }]);
    const before = await forContract(orgA, contractId);
    expect(before).toMatchObject({ status: 'evaluated', met: false, agreed_count: 1 });
    expect(await summaryOf(orgA, contractId)).toMatchObject({ status: 'evaluated', verified_count: 0, agreed_count: 1, total: 2, required_count: 2, met: false });

    const r = await decide(orgA, u.id, { ...VERIFY_OK, start: '2026-11-01', end: '2027-10-31', note: '文件另寫：同意出租至屋主指定的承租人，期間得續約一次' });
    expect(r).toEqual({ outcome: 'verified', detail: null });

    const after = await forContract(orgA, contractId);
    expect(after).toMatchObject({ status: 'evaluated', met: true, agreed_count: 2 });
    expect(await summaryOf(orgA, contractId)).toMatchObject({ status: 'evaluated', verified_count: 1, agreed_count: 2, total: 2, required_count: 2, met: true });
    // 舊函式留給算權利範圍：不計入同意書
    const old = (await asMember(orgA, (tx) => tx.query<{ r: Row }>('SELECT registry.check_co_owner_consent($1) AS r', [a.unitId]))).rows[0].r;
    expect(old).toMatchObject({ met: false, agreed_count: 1 });

    expect(await itemRows(u.id)).toMatchObject([{ status: 'resolved', resolution: 'match' }]);
    const rows = await list(orgA, contractId);
    expect(rows[0]).toMatchObject({ status: 'verified', reject_reason: null, ended_reason: null, period_start: expect.anything(), period_end: expect.anything() });
    expect(rows[0].resolved_at).not.toBeNull();
  });

  it('事件記範本版本、四項核對、期間與範圍備註，核對人是營運者', async () => {
    const { contractId } = await wangReady();
    const u = await upload(orgA, contractId);
    await decide(orgA, u.id, { ...VERIFY_OK, start: '2026-11-01', end: '2027-10-31', note: '文件另寫：期間得續約' });
    const [e] = await ownerRows('SELECT * FROM registry.co_owner_consent_resolutions WHERE consent_id = $1', [u.id]);
    expect(e).toMatchObject({
      outcome: 'verified', resolver_kind: 'operator', resolved_by: operatorId, template_version: 'v1',
      check_template: true, check_sign_lease: true, check_sign_pii: true, check_no_id_number: true, grants_lease: true, reject_reason: null, scope_note: '文件另寫：期間得續約',
    });
    expect(String(e.period_start)).toContain('2026');
  });

  it('稽核事件寫在上傳者組織的鏈，行為者是營運者，payload 沒有範圍備註、檔名與姓名', async () => {
    const { contractId } = await wangReady();
    const u = await upload(orgA, contractId);
    await decide(orgA, u.id, { ...VERIFY_OK, note: '備註不進稽核' });
    const events = (await eventsOf(orgA)).filter((e) => e.action === 'co_owner_consent.verify');
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ actor_type: 'operator', object_type: 'co_owner_consent', object_id: u.id });
    expect(events[0].payload).toEqual({ contract_id: contractId, kind: 'consent_letter', covered_count: 1, template_version: 'v1' });
    const text = JSON.stringify(events);
    for (const secret of ['備註不進稽核', '王○華', '同意書.pdf']) expect(text).not.toContain(secret);
  });

  it('已通過的同意書：再核對 already_resolved、上傳者不能撤下', async () => {
    const { contractId } = await wangReady();
    const id = await uploadAndVerify(orgA, contractId);
    expect(await decide(orgA, id)).toEqual({ outcome: 'already_resolved', detail: null });
    expect(await decide(orgA, id, REJECT('unreadable'))).toEqual({ outcome: 'already_resolved', detail: null });
    expect(await withdraw(orgA, id)).toEqual({ outcome: 'not_pending', object_key: null });
  });

  it('撤下之後項目結案（withdrawn），營運者不能再核對', async () => {
    const { contractId } = await wangReady();
    const u = await upload(orgA, contractId);
    await withdraw(orgA, u.id);
    expect(await itemRows(u.id)).toMatchObject([{ status: 'resolved', resolution: 'withdrawn' }]);
    expect(await decide(orgA, u.id)).toEqual({ outcome: 'already_resolved', detail: null });
  });

  it('預覽：回涵蓋的每一筆、現在的列號與應有部分、物件地址與重驗結果，唯讀，不回檔案 key', async () => {
    const { contractId } = await wangReady();
    const u = await upload(orgA, contractId);
    const p = await preview(orgA, u.id);
    expect(p).toMatchObject({
      status: 'ok', consent_id: u.id, contract_id: contractId, kind: 'consent_letter', seq: 1, resolution: null, ended: false, problem: null, address: '某地址',
      entries: [{ recorded_row_no: 2, current_row_no: 2, holder_masked: '王○華', registration_seq: '0002', share_num: 1, share_den: 2 }],
    });
    expect(JSON.stringify(p)).not.toContain('b'.repeat(64));
    expect(JSON.stringify(p)).not.toContain('co-owner-consents/');
    expect((await list(orgA, contractId))[0].status).toBe('pending_review');
    expect(await preview(orgA, newUlid())).toEqual({ status: 'not_found' });
  });

  it('營運者讀原檔：寫 vault.read，行為者是營運者（既有的 org.read_co_owner_consent_file）', async () => {
    const { contractId } = await wangReady();
    const u = await upload(orgA, contractId);
    const rows = await asOperatorIn(orgA, `desk:file:${u.id}`, async (tx) => (await tx.query<Row>('SELECT * FROM org.read_co_owner_consent_file($1)', [u.id])).rows);
    expect(rows).toHaveLength(1);
    const reads = (await eventsOf(orgA)).filter((e) => e.action === 'vault.read');
    expect(reads).toHaveLength(1);
    expect(reads[0]).toMatchObject({ actor_type: 'operator', payload: { contract_id: contractId, reader: 'operator' } });
  });

  it('審核台佇列列出項目與登錄方名稱，結案後移到已結案', async () => {
    const { contractId } = await wangReady();
    const u = await upload(orgA, contractId);
    const queue = (status: string) =>
      asOperatorIn(PLATFORM_ORG_ID, 'desk:queue', async (tx) => (await tx.query<Row>('SELECT * FROM registry.review_queue($1, 200)', [status])).rows.filter((r) => r.type === 'co_owner_consent'));
    expect(await queue('open')).toMatchObject([{ id: u.id, subject_id: u.id, status: 'open', summary: { claimant_org_name: '甲方' } }]);
    await decide(orgA, u.id);
    expect(await queue('open')).toEqual([]);
    expect(await queue('resolved')).toMatchObject([{ id: u.id, resolution: 'match' }]);
  });
});

describe('退回：固定原因碼', () => {
  const REASONS = [
    'not_platform_template',
    'missing_lease_signature',
    'missing_pii_signature',
    'contains_id_number_or_copy',
    'address_mismatch',
    'covered_rows_mismatch',
    'unreadable',
    'management_no_lease_grant',
  ];

  it.each(REASONS)('原因 %s：記下原因碼，項目結案 mismatch，不計入門檻，屋主能再上傳', async (reason) => {
    const { contractId } = await wangReady();
    const u = await upload(orgA, contractId);
    expect(await decide(orgA, u.id, REJECT(reason))).toEqual({ outcome: 'rejected', detail: null });
    expect(await itemRows(u.id)).toMatchObject([{ status: 'resolved', resolution: 'mismatch' }]);
    expect((await list(orgA, contractId))[0]).toMatchObject({ status: 'rejected', reject_reason: reason });
    expect(await forContract(orgA, contractId)).toMatchObject({ met: false, agreed_count: 1 });
    expect(await summaryOf(orgA, contractId)).toMatchObject({ verified_count: 0 });
    expect((await upload(orgA, contractId)).outcome).toBe('registered');
  });

  it('稽核事件只放合約 ID、種類與原因碼', async () => {
    const { contractId } = await wangReady();
    const u = await upload(orgA, contractId);
    await decide(orgA, u.id, REJECT('contains_id_number_or_copy'));
    const events = (await eventsOf(orgA)).filter((e) => e.action === 'co_owner_consent.reject');
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ actor_type: 'operator', payload: { contract_id: contractId, kind: 'consent_letter', reason_code: 'contains_id_number_or_copy' } });
  });

  it('不收自由文字：不在清單的原因碼、沒有原因碼、退回夾帶核對欄位都被拒，而且什麼都沒寫', async () => {
    const { contractId } = await wangReady();
    const u = await upload(orgA, contractId);
    await expect(decide(orgA, u.id, REJECT('王先生說不行'))).rejects.toThrow(/固定的原因碼/);
    await expect(decide(orgA, u.id, { ...REJECT('unreadable'), reject: null })).rejects.toThrow(/固定的原因碼/);
    await expect(decide(orgA, u.id, { ...REJECT('unreadable'), note: '寫了姓名' })).rejects.toThrow(/退回不收/);
    await expect(decide(orgA, u.id, { ...VERIFY_OK, reject: 'unreadable' })).rejects.toThrow(/通過不帶退回原因/);
    await expect(decide(orgA, u.id, { verdict: 'maybe' as 'verify' })).rejects.toThrow(/verify 或 reject/);
    expect(await ownerRows('SELECT * FROM registry.co_owner_consent_resolutions')).toEqual([]);
  });

  it('資料庫的 CHECK 也擋下不在清單的原因碼（擁有者也寫不進去）', async () => {
    const { contractId } = await wangReady();
    const u = await upload(orgA, contractId);
    await owner(async () => {
      await expect(
        db.query(
          `INSERT INTO registry.co_owner_consent_resolutions (org_id, consent_id, contract_id, seq, outcome, resolver_kind, resolved_by, reject_reason) VALUES ($1, $2, $3, 1, 'rejected', 'operator', $4, '自由文字')`,
          [orgA, u.id, contractId, operatorId],
        ),
      ).rejects.toThrow(/co_owner_consent_resolutions_reject_reason/);
    });
  });
});

describe('通過的條件', () => {
  it.each([
    ['不是平台範本', { ...VERIFY_OK, template: false }, 'not_template'],
    ['沒填範本版本', { ...VERIFY_OK, version: null }, 'template_version'],
    ['範本版本含空白', { ...VERIFY_OK, version: 'v 1' }, 'template_version'],
    ['同意出租處沒有簽名', { ...VERIFY_OK, lease: false }, 'sign_lease'],
    ['同意出租處沒勾', { ...VERIFY_OK, lease: null }, 'sign_lease'],
    ['同意平台處理個資處沒有簽名', { ...VERIFY_OK, pii: false }, 'sign_pii'],
    ['含身分證字號或影本', { ...VERIFY_OK, noId: false }, 'id_number'],
    ['沒確認字號與影本', { ...VERIFY_OK, noId: null }, 'id_number'],
    ['結束日早於開始日', { ...VERIFY_OK, start: '2027-01-01', end: '2026-01-01' }, 'period'],
    ['範圍備註含身分證字號的格式', { ...VERIFY_OK, note: '備註 A123456789' }, 'note'],
    ['範圍備註超過 200 字', { ...VERIFY_OK, note: '字'.repeat(201) }, 'note'],
  ] as const)('同意書：%s，不能通過，什麼都沒寫', async (_name, args, detail) => {
    const { contractId } = await wangReady();
    const u = await upload(orgA, contractId);
    expect(await decide(orgA, u.id, args)).toEqual({ outcome: 'checks_failed', detail });
    expect(await ownerRows('SELECT * FROM registry.co_owner_consent_resolutions')).toEqual([]);
    expect((await list(orgA, contractId))[0].status).toBe('pending_review');
    expect(await forContract(orgA, contractId)).toMatchObject({ met: false });
  });

  it('管理約定沒有明文授權簽約人出租：不能通過；確認授權之後通過，不要求平台範本與兩處簽名', async () => {
    const { contractId } = await wangReady();
    const u = await upload(orgA, contractId, BROTHER, { kind: 'management_agreement' });
    const mgmt = { verdict: 'verify', template: null, lease: null, pii: null, noId: true, version: null } as const;
    expect(await decide(orgA, u.id, { ...mgmt, grants: false })).toEqual({ outcome: 'checks_failed', detail: 'no_lease_grant' });
    expect(await decide(orgA, u.id, { ...mgmt, grants: null })).toEqual({ outcome: 'checks_failed', detail: 'no_lease_grant' });
    expect(await decide(orgA, u.id, { ...mgmt, grants: true, noId: false })).toEqual({ outcome: 'checks_failed', detail: 'id_number' });
    expect(await forContract(orgA, contractId)).toMatchObject({ met: false });
    expect(await decide(orgA, u.id, { ...mgmt, grants: true })).toEqual({ outcome: 'verified', detail: null });
    expect(await forContract(orgA, contractId)).toMatchObject({ met: true, agreed_count: 2 });
  });

  it('管理約定的事件 grants_lease 是 false（資料不一致或舊資料）：不計入門檻', async () => {
    const { contractId } = await wangReady();
    await plant(orgA, contractId, { holders: ['王○華'], seqs: ['0002'], nos: [2], kind: 'management_agreement', event: { grants_lease: false, check_template: null, check_sign_lease: null, check_sign_pii: null } });
    expect(await forContract(orgA, contractId)).toMatchObject({ met: false, agreed_count: 1 });
    expect(await summaryOf(orgA, contractId)).toMatchObject({ verified_count: 0 });
  });

  it('同意書的核對項目不齊（簽名項目是空的）：即使有營運者的通過事件也不計入', async () => {
    const { contractId } = await wangReady();
    await plant(orgA, contractId, { holders: ['王○華'], seqs: ['0002'], nos: [2], event: { check_sign_pii: false } });
    expect(await forContract(orgA, contractId)).toMatchObject({ met: false });
  });
});

describe('核對時自己重驗，不信任同意書列的欄位', () => {
  it('所有權部已換新：涵蓋的列對不上，不能通過（rows_unmapped），只能退回', async () => {
    const { buildingNo, contractId } = await wangReady();
    const b = await joins(orgB, buildingNo, twoHalves(2));
    const u = await upload(orgA, contractId, BROTHER);
    const c = await applied(orgC, buildingNo);
    const CHEN_BOUGHT_HALF = makeRoster('common', [row('王○明', '0001', HALF), row('陳○生', '0003', HALF, true)], '2026-11-26');
    expect((await decideWith(orgC, c.itemId, CHEN_BOUGHT_HALF)).outcome).toBe('verified');
    expect(b.nodeId).toBeTruthy();
    expect(await preview(orgA, u.id)).toMatchObject({ problem: 'rows_unmapped', entries: [{ recorded_row_no: 2, current_row_no: null, holder_masked: '王○華', share_num: null }] });
    expect(await decide(orgA, u.id)).toEqual({ outcome: 'rows_unmapped', detail: null });
    expect((await list(orgA, contractId))[0].status).toBe('pending_review');
    expect(await decide(orgA, u.id, REJECT('covered_rows_mismatch'))).toMatchObject({ outcome: 'rejected' });
  });

  it('涵蓋簽約人自己那一列（直接寫入的同意書）：signer_row，不能通過', async () => {
    const { contractId } = await wangReady();
    const id = await plant(orgA, contractId, { holders: ['王○明'], seqs: ['0001'], nos: [1] });
    expect(await decide(orgA, id)).toEqual({ outcome: 'signer_row', detail: null });
    expect(await preview(orgA, id)).toMatchObject({ problem: 'signer_row' });
  });

  it('合約已送簽：contract_not_draft，不能通過；退回仍可', async () => {
    const { contractId } = await wangReady();
    const u = await upload(orgA, contractId);
    await ownerIn(orgA, () => db.query(`UPDATE org.contracts SET status = 'awaiting_tenant' WHERE id = $1`, [contractId]));
    expect(await decide(orgA, u.id)).toEqual({ outcome: 'contract_not_draft', detail: null });
    expect(await decide(orgA, u.id, REJECT('unreadable'))).toMatchObject({ outcome: 'rejected' });
  });

  it('簽約的組織不再是已核對的所有權人：not_owner（預覽也回同一個問題碼）', async () => {
    const { a, contractId } = await wangReady();
    const u = await upload(orgA, contractId);
    await owner(async () => {
      await db.query('DELETE FROM registry.verified_ownership_keys WHERE node_id = $1', [a.nodeId]);
    });
    expect(await preview(orgA, u.id)).toMatchObject({ problem: 'not_owner' });
    expect(await decide(orgA, u.id)).toEqual({ outcome: 'not_owner', detail: null });
  });

  it('沒有審核項目的同意書（app_rw 直接 INSERT）：not_found，不能核對，也不計入門檻', async () => {
    const { contractId } = await wangReady();
    const id = newUlid();
    await asMember(orgA, (tx) =>
      tx.query(
        `INSERT INTO org.co_owner_consents (id, org_id, contract_id, seq, kind, roster_id, covered_row_nos, covered_holders, covered_seqs, object_key, sha256, byte_size, content_type, file_name, uploaded_by)
         VALUES ($1, $2, $3, 1, 'consent_letter', $4, ARRAY[2], ARRAY['王○華'], ARRAY['0002'], $5, repeat('d', 64), 1, 'application/pdf', 'fake.pdf', $6)`,
        [id, orgA, contractId, newUlid(), `org/${orgA}/co-owner-consents/${id}.pdf`, partyA],
      ),
    );
    expect(await decide(orgA, id)).toEqual({ outcome: 'not_found', detail: null });
    expect(await decide(orgA, id, REJECT('unreadable'))).toEqual({ outcome: 'not_found', detail: null });
    expect(await forContract(orgA, contractId)).toMatchObject({ met: false });
  });

  it('同名同次序的列有兩列（無法分辨）：對不上，不能通過', async () => {
    const dup = makeRoster('common', [row('王○明', '0001', [1, 3], true), row('王○華', '0002', [1, 3]), row('王○華', '0002', [1, 3])]);
    const { contractId } = await wangReady(dup);
    const u = await upload(orgA, contractId, [BY(2, '王○華')]);
    expect(u.outcome).toBe('registered');
    expect(await decide(orgA, u.id)).toEqual({ outcome: 'rows_unmapped', detail: null });
  });
});

describe('計入門檻', () => {
  it('app_rw 直接 INSERT 假的通過事件被擋：事件表沒有權限；偽造的列不改變門檻', async () => {
    const { contractId } = await wangReady();
    const u = await upload(orgA, contractId);
    await expect(
      asMember(orgA, (tx) =>
        tx.query(
          `INSERT INTO registry.co_owner_consent_resolutions (org_id, consent_id, contract_id, seq, outcome, resolver_kind, resolved_by, check_no_id_number, grants_lease)
           VALUES ($1, $2, $3, 1, 'verified', 'operator', $4, true, true)`,
          [orgA, u.id, contractId, operatorId],
        ),
      ),
    ).rejects.toThrow(/permission denied/);
    expect(await forContract(orgA, contractId)).toMatchObject({ met: false, agreed_count: 1 });
  });

  it('資料庫自己擋「非營運者寫通過或退回」與「營運者寫撤下」（CHECK，擁有者也一樣）', async () => {
    const { contractId } = await wangReady();
    const u = await upload(orgA, contractId);
    const insert = (outcome: string, kind: string, extra = '', values = '') =>
      owner(() =>
        db.query(
          `INSERT INTO registry.co_owner_consent_resolutions (org_id, consent_id, contract_id, seq, outcome, resolver_kind, resolved_by${extra})
           VALUES ($1, $2, $3, 1, '${outcome}', '${kind}', $4${values})`,
          [orgA, u.id, contractId, partyA],
        ),
      );
    await expect(insert('verified', 'member', ', check_no_id_number, grants_lease', ', true, true')).rejects.toThrow(/co_owner_consent_resolutions_actor/);
    await expect(insert('rejected', 'member', ", reject_reason", ", 'unreadable'")).rejects.toThrow(/co_owner_consent_resolutions_actor/);
    await expect(insert('withdrawn', 'operator')).rejects.toThrow(/co_owner_consent_resolutions_actor/);
    // 通過必須確認過沒有字號與影本，也必須記下是否授權
    await expect(insert('verified', 'operator')).rejects.toThrow(/co_owner_consent_resolutions_verified_fields/);
    await expect(insert('verified', 'operator', ', check_no_id_number', ', false')).rejects.toThrow(/co_owner_consent_resolutions_verified_fields/);
    // 退回與撤下不帶核對欄位
    await expect(insert('withdrawn', 'member', ', check_no_id_number', ', true')).rejects.toThrow(/co_owner_consent_resolutions_verified_fields/);
    expect(await ownerRows('SELECT * FROM registry.co_owner_consent_resolutions')).toEqual([]);
  });

  it('涵蓋的列已不在最新所有權部：不計入（陳先生買下弟弟的一半，第 2 列換人）', async () => {
    const { buildingNo, contractId } = await wangReady();
    await joins(orgB, buildingNo, twoHalves(2));
    await uploadAndVerify(orgA, contractId, BROTHER);
    expect(await forContract(orgA, contractId)).toMatchObject({ met: true });
    const c = await applied(orgC, buildingNo);
    const CHEN_BOUGHT_HALF = makeRoster('common', [row('王○明', '0001', HALF), row('陳○生', '0003', HALF, true)], '2026-11-26');
    expect((await decideWith(orgC, c.itemId, CHEN_BOUGHT_HALF)).outcome).toBe('verified');
    // 新所有權部的第 2 列是陳○生：通過的同意書涵蓋的是王○華，不能算到陳○生身上
    const after = await forContract(orgA, contractId);
    expect(after).toMatchObject({ status: 'evaluated', met: false, agreed_count: 1 });
    expect(await summaryOf(orgA, contractId)).toMatchObject({ verified_count: 0, met: false, agreed_count: 1 });
    // 事件沒有被改寫：狀態仍是 verified（惰性對應，不改 decide_ownership_check）
    expect((await list(orgA, contractId))[0].status).toBe('verified');
  });

  it('簽約人自己那一列（直接寫入的通過事件涵蓋第 1 列）不計入', async () => {
    const { contractId } = await wangReady();
    await plant(orgA, contractId, { holders: ['王○明'], seqs: ['0001'], nos: [1], event: {} });
    expect(await forContract(orgA, contractId)).toMatchObject({ met: false, agreed_count: 1 });
    expect(await summaryOf(orgA, contractId)).toMatchObject({ verified_count: 0 });
  });

  it('兩份同意書只有最新一份計入：舊的涵蓋第 2、3 列，新的只涵蓋第 4 列', async () => {
    const { contractId } = await wangReady(FIVE);
    await uploadAndVerify(orgA, contractId, [R2, R3]);
    expect(await summaryOf(orgA, contractId)).toMatchObject({ verified_count: 2, agreed_count: 3, total: 5, required_count: 3, met: true });
    await uploadAndVerify(orgA, contractId, [R4]);
    expect(await summaryOf(orgA, contractId)).toMatchObject({ verified_count: 1, agreed_count: 2, required_count: 3, met: false });
    expect(await forContract(orgA, contractId)).toMatchObject({ met: false, agreed_count: 2 });
    const rows = await list(orgA, contractId);
    expect(rows.map((r) => [r.seq, r.status])).toEqual([[2, 'verified'], [1, 'verified']]);
  });

  it('最新一份被退回時，舊的已通過同意書仍計入；最新一份通過前不被取代', async () => {
    const { contractId } = await wangReady(FIVE);
    await uploadAndVerify(orgA, contractId, [R2, R3]);
    const second = await upload(orgA, contractId, [R4]);
    expect(await summaryOf(orgA, contractId)).toMatchObject({ verified_count: 2, met: true });
    await decide(orgA, second.id, REJECT('unreadable'));
    expect(await summaryOf(orgA, contractId)).toMatchObject({ verified_count: 2, met: true });
  });

  it('失效（ended）之後不計入，也不退回去用較舊的同意書', async () => {
    const { contractId } = await wangReady(FIVE);
    await uploadAndVerify(orgA, contractId, [R2, R3]);
    const second = await uploadAndVerify(orgA, contractId, [R2, R3, R4]);
    expect(await summaryOf(orgA, contractId)).toMatchObject({ verified_count: 3, met: true });
    expect(await endConsent(orgA, second)).toEqual({ outcome: 'ended', after_signing: false });
    expect(await summaryOf(orgA, contractId)).toMatchObject({ verified_count: 0, agreed_count: 1, met: false });
    expect(await forContract(orgA, contractId)).toMatchObject({ met: false, agreed_count: 1 });
  });

  it('期間：結束日已過、開始日未到都不計入；期間內計入；沒寫期間計入', async () => {
    const run = async (start: string | null, end: string | null) => {
      const { contractId } = await wangReady();
      await uploadAndVerify(orgA, contractId, BROTHER, {}, { ...VERIFY_OK, start, end });
      return (await summaryOf(orgA, contractId)) as Row;
    };
    expect(await run(null, '2020-01-01')).toMatchObject({ verified_count: 0, met: false });
    expect(await run('2099-01-01', null)).toMatchObject({ verified_count: 0, met: false });
    expect(await run('2020-01-01', '2099-12-31')).toMatchObject({ verified_count: 1, met: true });
    expect(await run(null, null)).toMatchObject({ verified_count: 1, met: true });
  });

  it('門檻函式不收涵蓋的列：呼叫者傳什麼都不能讓自己達標（函式只有合約 ID 一個參數）', async () => {
    const { a, contractId } = await wangReady();
    await upload(orgA, contractId);
    const [fn] = await ownerRows(`SELECT pg_get_function_arguments(p.oid) AS args FROM pg_proc p WHERE p.proname = 'check_co_owner_consent_for_contract'`);
    expect(fn.args).toBe('p_contract_id text');
    const old = (await asMember(orgA, (tx) => tx.query<{ r: Row }>('SELECT registry.check_co_owner_consent($1) AS r', [a.unitId]))).rows[0].r;
    expect(old).toMatchObject({ met: false });
  });

  it('不是自己組織的合約、不存在的合約、沒有組織脈絡：not_applicable，三者相同', async () => {
    const { contractId } = await wangReady();
    await uploadAndVerify(orgA, contractId);
    const mine = await forContract(orgC, contractId);
    const missing = await forContract(orgC, newUlid());
    const noOrg = (await withTx({ kind: 'party', partyId: newUlid() }, (tx) => tx.query<{ r: Row }>('SELECT registry.check_co_owner_consent_for_contract($1) AS r', [contractId]))).rows[0].r;
    expect(mine).toEqual({ status: 'not_applicable' });
    expect(normalized(mine)).toBe(normalized(missing));
    expect(normalized(noOrg)).toBe(normalized(missing));
  });

  it('沒有計入任何同意書時，回傳與 check_co_owner_consent 逐位元相同', async () => {
    const { a, contractId } = await wangReady();
    await upload(orgA, contractId);
    const old = (await asMember(orgA, (tx) => tx.query<{ r: Row }>('SELECT registry.check_co_owner_consent($1) AS r', [a.unitId]))).rows[0].r;
    expect(normalized(await forContract(orgA, contractId))).toBe(normalized(old));
  });

  it('屋主自己的送簽事實用新函式：TypeScript 的 loadCoOwnerConsentFacts 以合約 ID 查，通過後達標', async () => {
    const { loadCoOwnerConsentFacts } = await import('../ownership/consent-facts');
    const { a, contractId } = await wangReady();
    const contract = { id: contractId, contract_type: 'lease' as const, property_id: a.propertyId };
    const before = await asMember(orgA, (tx) => loadCoOwnerConsentFacts(tx, contract as never));
    expect(before).toMatchObject({ status: 'evaluated', evaluation: { met: false } });
    await uploadAndVerify(orgA, contractId);
    const after = await asMember(orgA, (tx) => loadCoOwnerConsentFacts(tx, contract as never));
    expect(after).toMatchObject({ status: 'evaluated', evaluation: { met: true, agreedCount: 2 } });
  });
});

describe('撤回同意（ended）', () => {
  it('營運者記錄：同意失效，列表狀態 ended 與原因碼，稽核事件只放 ID、原因碼與合約狀態', async () => {
    const { contractId } = await wangReady();
    const id = await uploadAndVerify(orgA, contractId);
    expect(await endConsent(orgA, id, 'lease_consent_withdrawn')).toEqual({ outcome: 'ended', after_signing: false });
    const rows = await list(orgA, contractId);
    expect(rows[0]).toMatchObject({ status: 'ended', ended_reason: 'lease_consent_withdrawn', reject_reason: null });
    expect(await forContract(orgA, contractId)).toMatchObject({ met: false, agreed_count: 1 });
    const [e] = await ownerRows('SELECT * FROM registry.co_owner_consent_endings WHERE consent_id = $1', [id]);
    expect(e).toMatchObject({ reason_code: 'lease_consent_withdrawn', contract_status: 'draft', ended_by: operatorId, outcome: 'verified' });
    const events = (await eventsOf(orgA)).filter((x) => x.action === 'co_owner_consent.end');
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ actor_type: 'operator', payload: { contract_id: contractId, reason_code: 'lease_consent_withdrawn', contract_status: 'draft' } });
  });

  it('個資同意撤回也是固定原因碼', async () => {
    const { contractId } = await wangReady();
    const id = await uploadAndVerify(orgA, contractId);
    expect(await endConsent(orgA, id, 'pii_consent_withdrawn')).toMatchObject({ outcome: 'ended' });
    expect((await list(orgA, contractId))[0]).toMatchObject({ status: 'ended', ended_reason: 'pii_consent_withdrawn' });
  });

  it('簽約後撤回：已簽的合約不受影響，只記錄（after_signing 為 true）', async () => {
    const { contractId } = await wangReady();
    const id = await uploadAndVerify(orgA, contractId);
    await ownerIn(orgA, () => db.query(`UPDATE org.contracts SET status = 'completed' WHERE id = $1`, [contractId]));
    expect(await endConsent(orgA, id)).toEqual({ outcome: 'ended', after_signing: true });
    const [c] = await ownerRowsIn(orgA, 'SELECT status FROM org.contracts WHERE id = $1', [contractId]);
    expect(c.status).toBe('completed');
    const [e] = await ownerRows('SELECT contract_status FROM registry.co_owner_consent_endings WHERE consent_id = $1', [id]);
    expect(e.contract_status).toBe('completed');
  });

  it('只有已通過的同意書能記錄：待核對、已撤下、已退回都是 not_verified；不存在是 not_found；第二次是 already_ended', async () => {
    const { contractId } = await wangReady(FIVE);
    const pending = await upload(orgA, contractId, [R2]);
    expect(await endConsent(orgA, pending.id)).toEqual({ outcome: 'not_verified', after_signing: null });
    await decide(orgA, pending.id, REJECT('unreadable'));
    expect(await endConsent(orgA, pending.id)).toEqual({ outcome: 'not_verified', after_signing: null });
    const withdrawn = await upload(orgA, contractId, [R3]);
    await withdraw(orgA, withdrawn.id);
    expect(await endConsent(orgA, withdrawn.id)).toEqual({ outcome: 'not_verified', after_signing: null });
    expect(await endConsent(orgA, newUlid())).toEqual({ outcome: 'not_found', after_signing: null });
    const ok = await uploadAndVerify(orgA, contractId, [R4]);
    expect((await endConsent(orgA, ok)).outcome).toBe('ended');
    expect(await endConsent(orgA, ok)).toEqual({ outcome: 'already_ended', after_signing: null });
  });

  it('原因碼不在清單、請求日期在未來或太早、沒有請求日期：被拒', async () => {
    const { contractId } = await wangReady();
    const id = await uploadAndVerify(orgA, contractId);
    await expect(endConsent(orgA, id, '共有人不高興')).rejects.toThrow(/固定的原因碼/);
    await expect(endConsent(orgA, id, 'lease_consent_withdrawn', '2999-01-01')).rejects.toThrow(/今天（臺北時間）或更早/);
    await expect(endConsent(orgA, id, 'lease_consent_withdrawn', '1999-01-01')).rejects.toThrow(/今天（臺北時間）或更早/);
    await expect(asOperatorIn(orgA, 'desk:end', (tx) => tx.query('SELECT * FROM registry.end_co_owner_consent($1, $2, NULL)', [id, 'lease_consent_withdrawn']))).rejects.toThrow(/今天（臺北時間）或更早/);
    expect(await ownerRows('SELECT * FROM registry.co_owner_consent_endings')).toEqual([]);
  });

  it('失效事件只能指向通過事件（外鍵）：撤下或退回的同意書擁有者也寫不進去', async () => {
    const { contractId } = await wangReady();
    const u = await upload(orgA, contractId);
    await decide(orgA, u.id, REJECT('unreadable'));
    await owner(async () => {
      await expect(
        db.query(
          `INSERT INTO registry.co_owner_consent_endings (org_id, consent_id, contract_id, reason_code, requested_on, contract_status, ended_by) VALUES ($1, $2, $3, 'lease_consent_withdrawn', now()::date, 'draft', $4)`,
          [orgA, u.id, contractId, operatorId],
        ),
      ).rejects.toThrow(/foreign key|外鍵|violates/);
    });
  });

  it('失效事件只增不改、不能刪', async () => {
    const { contractId } = await wangReady();
    const id = await uploadAndVerify(orgA, contractId);
    await endConsent(orgA, id);
    await owner(async () => {
      await expect(db.query(`UPDATE registry.co_owner_consent_endings SET reason_code = 'pii_consent_withdrawn'`)).rejects.toThrow(/只增不改/);
      await expect(db.query('DELETE FROM registry.co_owner_consent_endings')).rejects.toThrow(/只增不改/);
      await expect(db.query('TRUNCATE registry.co_owner_consent_endings')).rejects.toThrow(/只增不改/);
    });
  });
});

describe('屋主端的人數與應有部分合計', () => {
  it('只回人數與分數：沒有姓名、列號、候選的列與任何 ID', async () => {
    const { contractId } = await wangReady(FIVE);
    await uploadAndVerify(orgA, contractId, [R2]);
    const s = await summaryOf(orgA, contractId);
    expect(Object.keys(s).sort()).toEqual(['agreed_count', 'agreed_share', 'met', 'required_count', 'share_over_half', 'share_over_two_thirds', 'status', 'total', 'verified_count']);
    expect(s).toMatchObject({ status: 'evaluated', verified_count: 1, agreed_count: 2, total: 5, required_count: 3, agreed_share: { num: '2', den: '5' }, met: false });
    const text = JSON.stringify(s);
    for (const secret of ['王○', 'row_no', 'candidates', 'holder', orgA, contractId]) expect(text).not.toContain(secret);
    expect(text).not.toMatch(ID);
  });

  it('唯讀成員被拒，營運者在 operator 脈絡讀得到，承租人與沒有組織脈絡的被拒', async () => {
    const { contractId } = await wangReady();
    await expect(summaryOf(orgA, contractId, partyAViewer)).rejects.toThrow(/必須由組織的管理員、業務人員或平台營運者呼叫/);
    const viaOperator = await asOperatorIn(orgA, 'desk:s', async (tx) => (await tx.query<{ r: Row }>('SELECT registry.co_owner_consent_summary($1) AS r', [contractId])).rows[0].r);
    expect(viaOperator).toMatchObject({ status: 'evaluated' });
    await expect(withTx({ kind: 'party', partyId: newUlid() }, (tx) => tx.query('SELECT registry.co_owner_consent_summary($1)', [contractId]))).rejects.toThrow(/必須在組織脈絡內呼叫/);
  });

  it('別的組織的合約與不存在的合約：not_applicable，兩者相同', async () => {
    const { contractId } = await wangReady();
    const other = await summaryOf(orgC, contractId);
    expect(other).toEqual({ status: 'not_applicable' });
    expect(normalized(other)).toBe(normalized(await summaryOf(orgC, newUlid())));
  });

  it('單獨所有或舊物件沒有所有權部：沒有同意書可算，回對應的狀態', async () => {
    const { contractId } = await wangReady(null);
    expect(await summaryOf(orgA, contractId)).toEqual({ status: 'no_roster' });
  });
});

describe('不洩漏：弟弟在王先生上傳、核對、撤回前後得到逐位元相同的回應', () => {
  it('弟弟（已在平台上）：所有權部、送簽前檢查、同意書列表、人數合計、他自己的合約都不變', async () => {
    const { a, buildingNo, contractId } = await wangReady();
    const b = await joins(orgB, buildingNo, twoHalves(2));
    const brothersContract = await newContract(orgB, b.propertyId);
    const seen = async () => ({
      roster: normalized((await asMember(orgB, (tx) => tx.query('SELECT * FROM registry.get_ownership_roster($1)', [b.unitId]))).rows),
      check: normalized((await asMember(orgB, (tx) => tx.query('SELECT registry.check_co_owner_consent($1) AS r', [b.unitId]))).rows),
      forWang: normalized(await forContract(orgB, contractId)),
      forOwn: normalized(await forContract(orgB, brothersContract)),
      listWang: normalized(await list(orgB, contractId)),
      summaryWang: normalized(await summaryOf(orgB, contractId)),
      summaryOwn: normalized(await summaryOf(orgB, brothersContract)),
      fileWang: normalized(await asMember(orgB, async (tx) => (await tx.query('SELECT * FROM org.read_co_owner_consent_file($1)', [newUlid()])).rows)),
    });
    const before = await seen();
    const u = await upload(orgA, contractId);
    expect(await seen()).toEqual(before);
    await decide(orgA, u.id);
    expect(await seen()).toEqual(before);
    await endConsent(orgA, u.id);
    expect(await seen()).toEqual(before);
    expect(a.nodeId).toBeTruthy();
  });

  it('弟弟不在平台上與在平台上，王先生的回應逐位元相同（上傳、核對、人數合計）', async () => {
    const stable = (rows: Row[]) => rows.map((r) => Object.fromEntries(Object.entries(r).filter(([key]) => key !== 'uploaded_at' && key !== 'resolved_at')));
    const shape = async (brotherOnPlatform: boolean) => {
      const { buildingNo, contractId } = await wangReady();
      if (brotherOnPlatform) await joins(orgB, buildingNo, twoHalves(2));
      const u = await upload(orgA, contractId);
      const before = { check: await forContract(orgA, contractId), summary: await summaryOf(orgA, contractId), list: stable(await list(orgA, contractId)) };
      const verified = await decide(orgA, u.id);
      const after = { check: await forContract(orgA, contractId), summary: await summaryOf(orgA, contractId), list: stable(await list(orgA, contractId)), verified };
      return normalized({ before, after });
    };
    expect(await shape(true)).toBe(await shape(false));
  });

  it('承租人與業者只得到布林：practice_co_owner_consent_met 回 boolean，探測用的申請 ID 一律是 false', async () => {
    const [fn] = await ownerRows(`SELECT pg_get_function_result(p.oid) AS result FROM pg_proc p WHERE p.proname = 'practice_co_owner_consent_met'`);
    expect(fn.result).toBe('boolean');
    const { a } = await wangReady();
    const r = await asMember(orgC, async (tx) => (await tx.query<{ ok: boolean }>('SELECT registry.practice_co_owner_consent_met($1, $2) AS ok', [newUlid(), a.unitId])).rows[0].ok);
    expect(r).toBe(false);
    // 這個 migration 沒有新增任何給承租人或業者的函式：新函式要嘛要求組織成員或營運者，要嘛對沒有關係的呼叫者回 not_applicable
    const { contractId } = await wangReady();
    expect(await forContract(orgC, contractId)).toEqual({ status: 'not_applicable' });
    await expect(summaryOf(orgC, contractId)).resolves.toEqual({ status: 'not_applicable' });
  });
});

// ---------------------------------------------------------------------------
// #484：同意只來自三種來源，數位信託受託人必須全體同意

const TRUST = { registration_reason: '信託' } as const;

describe('同意只來自申請人列、核對通過的同意書與管理約定（#484）', () => {
  it('陳家：父親 1/2 有同意書，大兒子 1/4 是申請人列，二兒子 1/4 沒有表示。同意的應有部分是 3/4，通過', async () => {
    const chen = makeRoster('common', [row('陳○父', '0001', HALF), row('陳○大', '0002', [1, 4], true), row('陳○二', '0003', [1, 4])]);
    const { contractId } = await wangReady(chen);
    expect(await forContract(orgA, contractId)).toMatchObject({ signer_row_no: 2, met: false, agreed_count: 1, agreed_share: { num: '1', den: '4' } });
    await uploadAndVerify(orgA, contractId, [BY(1, '陳○父')]);
    expect(await forContract(orgA, contractId)).toMatchObject({ met: true, agreed_count: 2, total: 3, agreed_share: { num: '3', den: '4' }, share_over_two_thirds: true });
  });

  it('同一個組織認領的其他所有權人沒有同意書時不算同意：認領前後回應逐位元相同', async () => {
    const { contractId } = await wangReady();
    const before = JSON.stringify(await forContract(orgA, contractId));
    // 弟弟也由甲方認領（家族的另一位所有權人）
    await owner(async () => {
      const id = newUlid();
      await db.exec('BEGIN'); // 所有權人與第一版在同一個交易（延遲檢查）
      await db.query(`INSERT INTO registry.titleholders (id, source) VALUES ($1, 'transcript')`, [id]);
      await db.query(`SELECT registry.append_titleholder_version($1, 'transcript', 'natural_person', '王○華', NULL, NULL, NULL)`, [id]);
      await db.query('INSERT INTO registry.titleholder_claims (titleholder_id, org_id, claimed_by) VALUES ($1, $2, NULL)', [id, orgA]);
      await db.exec('COMMIT');
    });
    expect(JSON.stringify(await forContract(orgA, contractId))).toBe(before);
    expect(JSON.parse(before)).toMatchObject({ met: false, agreed_count: 1 });
  });

  // 只驗證營運者把簽名項判為不成立時不能通過。系統還不能記錄由誰出具，也沒有核對過的代理關係（#483），
  // 所以「是不是法定代理人或輔助人代簽」靠營運者看文件判斷，這裡沒有也不能驗證那個判斷。
  it('簽名項判為不成立（含營運者判定為法定代理人或輔助人代簽）：不能通過，直接寫入的通過事件也不計入', async () => {
    const { contractId } = await wangReady();
    const u = await upload(orgA, contractId);
    expect(await decide(orgA, u.id, { ...VERIFY_OK, lease: false })).toMatchObject({ outcome: 'checks_failed', detail: 'sign_lease' });
    expect((await forContract(orgA, contractId)).met).toBe(false);
    const other = await wangReady();
    await plant(orgA, other.contractId, { nos: [2], holders: ['王○華'], seqs: ['0002'], event: { check_sign_lease: false } });
    expect((await forContract(orgA, other.contractId)).met).toBe(false);
  });

  it('公同共有沒有填應有部分：推定均等的潛在應有部分，全體同意才通過', async () => {
    const { contractId } = await wangReady(makeRoster('joint', [row('王○明', '0001', null, true), row('王○華', '0002', null), row('王○珍', '0003', null)]));
    await uploadAndVerify(orgA, contractId, [R2]);
    expect(await forContract(orgA, contractId)).toMatchObject({ met: false, agreed_share: { num: '2', den: '3' }, minimal_rows: [{ row_no: 3 }] });
    await uploadAndVerify(orgA, contractId, [R2, R3]);
    expect(await forContract(orgA, contractId)).toMatchObject({ met: true, by_rule: 'all' });
  });
});

describe('有數位信託受託人：必須全體同意（信託法第 28 條的保守作法，#484）', () => {
  it('兩位信託受託人各 3/4 與 1/4：一位出面已逾三分之二，仍然不通過；另一位同意之後通過', async () => {
    const { contractId } = await wangReady(makeRoster('common', [{ ...row('王○明', '0001', [3, 4], true), ...TRUST }, { ...row('王○華', '0002', [1, 4]), ...TRUST }]));
    expect(await forContract(orgA, contractId)).toMatchObject({
      status: 'evaluated', met: false, by_rule: null, share_over_two_thirds: true, minimal_more: 1, candidates: [{ row_no: 2 }], minimal_rows: [{ row_no: 2 }],
    });
    await uploadAndVerify(orgA, contractId);
    expect(await forContract(orgA, contractId)).toMatchObject({ met: true, candidates: [], minimal_rows: [] });
  });

  it('不是信託受託人的共有人出面：信託受託人還沒到齊時不通過，差的人是信託受託人加上達到門檻需要的人', async () => {
    const input = makeRoster('common', [
      row('王○明', '0001', [1, 10], true),
      { ...row('王○華', '0002', [1, 10]), ...TRUST },
      { ...row('王○珍', '0003', [1, 10]), ...TRUST },
      row('王○英', '0004', [6, 10]),
      row('王○芳', '0005', [1, 10]),
    ]);
    const { contractId } = await wangReady(input);
    // 兩位信託受託人加王○明是 3 人、3/10：還要第 4 列（6/10）才過半
    const r = await forContract(orgA, contractId);
    expect(r).toMatchObject({ met: false, minimal_more: 3 });
    expect(r.minimal_rows.map((x: Row) => x.row_no)).toEqual([2, 3, 4]);
    // 7/10 已逾三分之二，但是信託受託人沒有同意
    await uploadAndVerify(orgA, contractId, [R4]);
    expect(await forContract(orgA, contractId)).toMatchObject({ met: false, minimal_more: 2, share_over_two_thirds: true });
    await uploadAndVerify(orgA, contractId, [R2, R4]);
    expect((await forContract(orgA, contractId)).minimal_rows.map((x: Row) => x.row_no)).toEqual([3]);
    await uploadAndVerify(orgA, contractId, [R2, R3, R4]);
    expect(await forContract(orgA, contractId)).toMatchObject({ met: true });
  });

  it('只有一位信託受託人：照原本的門檻，不多要同意。欄位與沒有信託時相同', async () => {
    const shares = (reason: object) => makeRoster('common', [{ ...row('王○明', '0001', [3, 4], true), ...reason }, row('王○華', '0002', [1, 4])]);
    const trust = await wangReady(shares(TRUST));
    const plainOne = await wangReady(shares({}));
    expect(await forContract(orgA, trust.contractId)).toMatchObject({ met: true, by_rule: 'two_thirds' });
    expect(JSON.stringify(await forContract(orgA, trust.contractId))).toBe(JSON.stringify(await forContract(orgA, plainOne.contractId)));
    const two = await wangReady(makeRoster('common', [{ ...row('王○明', '0001', [3, 4], true), ...TRUST }, { ...row('王○華', '0002', [1, 4]), ...TRUST }]));
    expect(Object.keys(await forContract(orgA, two.contractId)).sort()).toEqual(Object.keys(await forContract(orgA, plainOne.contractId)).sort());
  });
});

// ---------------------------------------------------------------------------
// #484：以案件讀共有人同意有沒有完成（主辦組織是出面的屋主）

describe('registry.case_co_owner_consent_met：屋主主辦的租賃案件', () => {
  const caseMet = (orgId: string, caseId: string, partyId = PARTY_OF[orgId]) =>
    asMember(orgId, async (tx) => (await tx.query<{ r: unknown }>('SELECT registry.case_co_owner_consent_met($1) AS r', [caseId])).rows[0].r, partyId);

  /** 王先生主辦的租賃案件，連到他的草稿合約。承租人是丙方成員。 */
  async function wangCase(input: RosterInput | null = twoHalves(1)) {
    const ready = await wangReady(input);
    const caseId = newUlid();
    await asMember(orgA, async (tx) => {
      await tx.query(
        `INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title, rental_unit_id) VALUES ($1, $2, 'lease', 'draft', 'self_managed', '案件', $3)`,
        [caseId, orgA, ready.a.unitId],
      );
      await tx.query('UPDATE org.contracts SET case_id = $1 WHERE id = $2', [caseId, ready.contractId]);
      await tx.query(ATTACH_CONTRACT_SQL, [caseId, ready.contractId]);
      await tx.query(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation) VALUES ($1, $2, $3, $4, 'lessee')`, [newUlid(), orgA, caseId, partyC]);
    });
    return { ...ready, caseId };
  }

  it('上傳與待核對時是 false，核對通過是 true，共有人撤回之後是 false', async () => {
    const { caseId, contractId } = await wangCase();
    expect(await caseMet(orgA, caseId)).toBe(false);
    const u = await upload(orgA, contractId);
    expect(await caseMet(orgA, caseId)).toBe(false);
    await decide(orgA, u.id);
    expect(await caseMet(orgA, caseId)).toBe(true);
    await endConsent(orgA, u.id);
    expect(await caseMet(orgA, caseId)).toBe(false);
  });

  it('契約簽完之後是 true：之後的撤回不影響已簽的契約', async () => {
    const { caseId, contractId } = await wangCase();
    const id = await uploadAndVerify(orgA, contractId);
    await asMember(orgA, (tx) => tx.query(`UPDATE org.contracts SET status = 'completed' WHERE id = $1`, [contractId]));
    expect(await endConsent(orgA, id)).toMatchObject({ outcome: 'ended', after_signing: true });
    expect(await caseMet(orgA, caseId)).toBe(true);
  });

  it('單獨所有與沒有所有權部的舊物件：true，不需要別人同意', async () => {
    expect(await caseMet(orgA, (await wangCase(makeRoster('sole', [row('王○明', '0001', [1, 1], true)]))).caseId)).toBe(true);
    expect(await caseMet(orgA, (await wangCase(null)).caseId)).toBe(true);
  });

  it('承租人只得到布林，讀不到同意書、人數與名單', async () => {
    const { caseId, contractId } = await wangCase();
    expect(await caseMet(orgC, caseId)).toBe(false);
    await uploadAndVerify(orgA, contractId);
    expect(await caseMet(orgC, caseId)).toBe(true);
    await asMember(orgC, async (tx) => {
      expect((await tx.query('SELECT id FROM org.co_owner_consents')).rows).toEqual([]);
      expect((await tx.query<{ r: Row }>('SELECT registry.check_co_owner_consent_for_contract($1) AS r', [contractId])).rows[0].r).toEqual({ status: 'not_applicable' });
    });
    expect(await summaryOf(orgC, contractId)).toEqual({ status: 'not_applicable' });
  });

  it('弟弟（同物件的共有人，不是案件成員）與不存在的案件相同：上傳、核對前後都是空值', async () => {
    const { caseId, contractId, buildingNo } = await wangCase();
    await joins(orgB, buildingNo, twoHalves(2));
    expect(await caseMet(orgB, caseId)).toBeNull();
    await uploadAndVerify(orgA, contractId);
    expect(await caseMet(orgB, caseId)).toBeNull();
    expect(await caseMet(orgB, newUlid())).toBeNull();
  });

  it('呼叫前後 app.org_id 相同：主辦組織、承租人與看不到案件的組織', async () => {
    const { caseId } = await wangCase();
    for (const org of [orgA, orgB, orgC]) {
      const after = await asMember(org, async (tx) => {
        await tx.query('SELECT registry.case_co_owner_consent_met($1)', [caseId]);
        return (await tx.query<{ o: string }>(`SELECT current_setting('app.org_id', true) AS o`)).rows[0].o;
      });
      expect(after).toBe(org);
    }
  });

  it('只回布林，app_rw 能執行、PUBLIC 不能，固定 search_path。排序用的內部函式 app_rw 不能執行', async () => {
    const rows = await ownerRows(
      `SELECT p.proname, p.prosecdef, pg_get_function_result(p.oid) AS result, p.proconfig::text AS config,
              has_function_privilege('app_rw', p.oid, 'EXECUTE') AS rw, has_function_privilege('public', p.oid, 'EXECUTE') AS pub
         FROM pg_proc p WHERE p.pronamespace = 'registry'::regnamespace AND p.proname IN ('case_co_owner_consent_met', 'sort_consent_rows') ORDER BY 1`,
    );
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ prosecdef: true, result: 'boolean', rw: true, pub: false });
    expect(rows[1]).toMatchObject({ rw: false, pub: false });
    for (const r of rows) expect(r.config).toMatch(/search_path=.*pg_temp/);
  });
});
