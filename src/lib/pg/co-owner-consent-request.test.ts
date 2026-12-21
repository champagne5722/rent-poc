import { createHash } from 'node:crypto';
import type { PGliteInterface } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import seedJson from '../registry/section-code/seed.json';
import type { SectionCodeSeed } from '../registry/section-code/types';
import { PLATFORM_ORG_ID } from '../auth/config';
import { ATTACH_CONTRACT_SQL } from '../case-store/link-sql';
import { loadCoOwnerConsentFacts } from '../ownership/consent-facts';
import { LAPSED_NOTIFICATION } from '../ownership/messages';
import { row, roster as makeRoster, twoHalves } from '../ownership/outcome-cases';
import type { RosterInput } from '../ownership/roster';
import { pgliteDriver } from './drivers';
import { asRole, createTestDb, type TestDb } from './test-harness';
import { newUlid } from './ulid';
import { createWithTx, type OrgTx, type WithTx } from './with-tx';

// MIL-227 資料段二丙：業者主辦的合約計入共有人的同意書（migration 0100_co_owner_consents，民法第 820 條第 1 項）。
// 一律以 app_rw 從外部觀察，營運者函式用 operator 脈絡呼叫，看 registry 的列或換掉函式時才用 asRole 換成 app_owner。
// 王先生（甲，第 1 列）與弟弟（乙，第 2 列）各持二分之一，申請是業者（業者甲）對王先生的物件的已接受申請。
// 真實 PostgreSQL 的並行與權限在 co-owner-consent-request.pg.test.ts，route 在 mandate-requests.co-owner-consents.route.test.ts。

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
const partyAViewer = newUlid();
const partyB = newUlid();
const partyC = newUlid();
const practiceParty = newUlid();
const otherPracticeParty = newUlid();
const operatorId = newUlid();
const outsiderId = newUlid();
const entityId = newUlid();

const PARTY_OF: Record<string, string> = {
  [orgA]: partyA,
  [orgB]: partyB,
  [orgC]: partyC,
  [practiceOrg]: practiceParty,
  [otherPracticeOrg]: otherPracticeParty,
};

beforeAll(async () => {
  testDb = await createTestDb();
});
afterAll(() => testDb.close());

const owner = <T>(fn: () => Promise<T>) => asRole(db, 'app_owner', fn);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;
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
    await db.query(
      `INSERT INTO control.orgs (id, name) VALUES ($1, '甲方'), ($2, '乙方'), ($3, '丙方'), ($4, '甲業者'), ($5, '乙業者')`,
      [orgA, orgB, orgC, practiceOrg, otherPracticeOrg],
    );
    const people: Array<[string, string, string]> = [
      [partyA, newUlid(), '甲方成員'],
      [partyAViewer, newUlid(), '甲方唯讀'],
      [partyB, newUlid(), '乙方成員'],
      [partyC, newUlid(), '丙方成員'],
      [practiceParty, newUlid(), '甲業者成員'],
      [otherPracticeParty, newUlid(), '乙業者成員'],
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
    await member(practiceOrg, practiceParty, 'admin');
    await member(otherPracticeOrg, otherPracticeParty, 'admin');
    await db.query(`INSERT INTO control.org_memberships (id, org_id, user_id, role) VALUES ($1, $2, $3, 'admin')`, [newUlid(), PLATFORM_ORG_ID, operatorId]);
    await db.query(`INSERT INTO registry.practice_entities (id, tax_id, name, entity_type, org_id) VALUES ($1, '12345678', '甲業者有限公司', 'company', $2)`, [entityId, practiceOrg]);
  });
});

const asMember = <T>(orgId: string, fn: (tx: OrgTx) => Promise<T>, partyId = PARTY_OF[orgId]) => withTx({ kind: 'org', orgId, partyId }, fn);
const asOperatorIn = <T>(orgId: string, ticket: string, fn: (tx: OrgTx) => Promise<T>, operator = operatorId) =>
  withTx({ kind: 'operator', operatorId: operator, orgId, ticketId: ticket }, (tx) => fn(tx as OrgTx));

// ---------------------------------------------------------------------------
// 資料準備（與 co-owner-consent-review.test.ts 相同的做法）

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

const decideOwnership = (orgId: string, itemId: string, input: RosterInput | null) =>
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

/** 王先生（甲）的物件已核對、已成立，第 1 列是他。 */
async function wangEstablished(input: RosterInput | null = twoHalves(1)) {
  const buildingNo = String(++building);
  const a = await applied(orgA, buildingNo);
  expect((await decideOwnership(orgA, a.itemId, input)).outcome).toBe('verified');
  return { a, buildingNo };
}

let employmentSeq = 0;
/** 在業者的執業主體下備一位已驗證的管理人員任職（直接寫）。 */
async function seedManager(): Promise<string> {
  employmentSeq += 1;
  const party = newUlid();
  const practitioner = newUlid();
  const employment = newUlid();
  const serial = String(200000 + employmentSeq);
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

interface RequestOptions {
  kind?: 'master_lease' | 'management';
  practice?: string;
  acceptedHoursAgo?: number;
  contractSent?: boolean;
  status?: 'accepted' | 'pending_practice' | 'ended' | 'completed';
}

/** 直接寫一份業者對屋主的申請（預設已接受，半小時前）。 */
async function request(ownerOrg: string, unitIds: string[], options: RequestOptions = {}): Promise<string> {
  const id = newUlid();
  const now = Date.now();
  const status = options.status ?? 'accepted';
  const accepted = status !== 'pending_practice';
  const manager = accepted ? await seedManager() : null;
  await owner(async () => {
    await db.query(
      `INSERT INTO registry.mandate_requests
         (id, kind, practice_org_id, entity_id, created_by_party_id, code_hash, status, created_at, link_expires_at, owner_org_id, claimed_at, submitted_at,
          accepted_at, manager_employment_id, contract_sent_at, closed_at, closed_by)
       VALUES ($1, $15, $2, $3, $4, $5, $6, $7, $8, $9, $7, $7, $10, $11, $12, $13, $14)`,
      [
        id,
        options.practice ?? practiceOrg,
        entityId,
        practiceParty,
        createHash('sha256').update(id).digest('hex'),
        status,
        new Date(now - 3_600_000 * 24 * 40),
        new Date(now + 168 * 3_600_000),
        ownerOrg,
        accepted ? new Date(now - (options.acceptedHoursAgo ?? 0.5) * 3_600_000) : null,
        manager,
        options.contractSent ? new Date(now - 60_000) : null,
        status === 'ended' ? new Date(now - 60_000) : null,
        status === 'ended' ? 'practice' : null,
        options.kind ?? 'master_lease',
      ],
    );
    for (const u of unitIds) await db.query('INSERT INTO registry.mandate_request_units (request_id, rental_unit_id) VALUES ($1, $2)', [id, u]);
  });
  return id;
}

// ---------------------------------------------------------------------------
// 呼叫

const BROTHER = [{ row_no: 2, holder_masked: '王○華' }];
const R3 = { row_no: 3, holder_masked: '李○美' };

interface UploadOptions {
  id?: string;
  kind?: string;
  asParty?: string;
}

async function uploadReq(orgId: string, requestId: string, unitId: string, covered: unknown = BROTHER, options: UploadOptions = {}) {
  const id = options.id ?? newUlid();
  const { rows } = await asMember(
    orgId,
    (tx) =>
      tx.query<Row>('SELECT * FROM org.register_request_co_owner_consent($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9, $10)', [
        id,
        requestId,
        unitId,
        options.kind ?? 'consent_letter',
        JSON.stringify(covered),
        `org/${orgId}/co-owner-consents/${id}.pdf`,
        'b'.repeat(64),
        4321,
        'application/pdf',
        '同意書.pdf',
      ]),
    options.asParty ?? PARTY_OF[orgId],
  );
  return { id, ...(rows[0] as { outcome: string; out_consent_id: string | null; detail: string | null }) };
}

const listReq = (orgId: string, requestId: string, unitId: string, partyId = PARTY_OF[orgId]) =>
  asMember(orgId, async (tx) => (await tx.query<Row>('SELECT * FROM org.list_request_co_owner_consents($1, $2)', [requestId, unitId])).rows, partyId);
const summaryReq = (orgId: string, requestId: string, unitId: string, partyId = PARTY_OF[orgId]) =>
  asMember(orgId, async (tx) => (await tx.query<{ r: Row }>('SELECT registry.request_co_owner_consent_summary($1, $2) AS r', [requestId, unitId])).rows[0].r, partyId);
const withdraw = (orgId: string, consentId: string) =>
  asMember(orgId, async (tx) => (await tx.query<Row>('SELECT * FROM org.withdraw_co_owner_consent($1)', [consentId])).rows[0]);
const readFile = (orgId: string, consentId: string) =>
  asMember(orgId, async (tx) => (await tx.query<Row>('SELECT * FROM org.read_co_owner_consent_file($1)', [consentId])).rows);
const met = (orgId: string, requestId: string, unitId: string) =>
  asMember(orgId, async (tx) => (await tx.query<{ r: unknown }>('SELECT registry.practice_co_owner_consent_met($1, $2) AS r', [requestId, unitId])).rows[0].r);
const ownerCheck = (orgId: string, unitId: string) =>
  asMember(orgId, async (tx) => (await tx.query<{ r: Row }>('SELECT registry.check_co_owner_consent($1) AS r', [unitId])).rows[0].r);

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
}

const VERIFY_OK: DecideArgs = { verdict: 'verify', reject: null, template: true, lease: true, pii: true, noId: true, grants: null, version: 'v1', start: null, end: null };
const REJECT = (reason: string): DecideArgs => ({ verdict: 'reject', reject: reason });
const decideSql = 'SELECT * FROM registry.decide_co_owner_consent($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::date, $11::date, $12)';
const decide = (orgId: string, consentId: string, a: DecideArgs = VERIFY_OK) =>
  asOperatorIn(orgId, `desk:decide:${consentId}`, async (tx) => (await tx.query<Row>(decideSql, [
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
    null,
  ])).rows[0]);
const preview = (orgId: string, consentId: string) =>
  asOperatorIn(orgId, `desk:preview:${consentId}`, async (tx) => (await tx.query<{ p: Row }>('SELECT registry.preview_co_owner_consent($1) AS p', [consentId])).rows[0].p);
const TODAY = new Date().toISOString().slice(0, 10);
const endConsent = (orgId: string, consentId: string) =>
  asOperatorIn(orgId, `desk:end:${consentId}`, async (tx) => (await tx.query<Row>('SELECT * FROM registry.end_co_owner_consent($1, $2, $3::date)', [consentId, 'lease_consent_withdrawn', TODAY])).rows[0]);
const eventsOf = (orgId: string) =>
  asMember(orgId, async (tx) => (await tx.query<Row>('SELECT seq, actor_type, action, object_type, object_id, payload FROM audit.events ORDER BY seq')).rows);

const ID = /[0-9A-HJKMNP-TV-Z]{26}/g;
const normalized = (value: unknown) => JSON.stringify(value).replace(ID, '<ID>');

/** 上傳並由營運者通過。回同意書 ID。 */
async function uploadAndVerify(requestId: string, unitId: string, covered: unknown = BROTHER, args: DecideArgs = VERIFY_OK, kind = 'consent_letter') {
  const u = await uploadReq(orgA, requestId, unitId, covered, { kind });
  expect(u.outcome).toBe('registered');
  expect(await decide(orgA, u.id, args)).toMatchObject({ outcome: 'verified' });
  return u.id;
}

/** 王先生的物件與一份已接受的申請。 */
async function wangRequest(input: RosterInput | null = twoHalves(1), options: RequestOptions = {}) {
  const { a, buildingNo } = await wangEstablished(input);
  const requestId = await request(orgA, [a.unitId], options);
  return { a, buildingNo, requestId, unitId: a.unitId };
}

/** 以擁有者直接寫入一份申請版本的同意書與營運者的通過事件（模擬繞過上傳函式的資料），測試計入的防護。 */
async function plantVerified(
  requestId: string,
  unitId: string,
  opts: { nos: number[]; holders: string[]; seqs: string[]; event: Record<string, unknown> },
) {
  const id = newUlid();
  const e = { check_template: true, check_sign_lease: true, check_sign_pii: true, check_no_id_number: true, grants_lease: true, ...opts.event };
  await owner(async () => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [orgA]);
    try {
      await db.query(
        `INSERT INTO org.co_owner_consents
           (id, org_id, request_id, rental_unit_id, seq, kind, roster_id, covered_row_nos, covered_holders, covered_seqs, object_key, sha256, byte_size, content_type, file_name, uploaded_by)
         VALUES ($1, $2, $3, $4, 1, 'consent_letter', $5, $6, $7, $8, $9, repeat('c', 64), 10, 'application/pdf', 'planted.pdf', $10)`,
        [id, orgA, requestId, unitId, newUlid(), opts.nos, opts.holders, opts.seqs, `org/${orgA}/co-owner-consents/${id}.pdf`, partyA],
      );
      await db.query(
        `INSERT INTO registry.co_owner_consent_resolutions
           (org_id, consent_id, request_id, rental_unit_id, seq, outcome, resolver_kind, resolved_by, template_version, check_template, check_sign_lease, check_sign_pii, check_no_id_number, grants_lease)
         VALUES ($1, $2, $3, $4, 1, 'verified', 'operator', $5, 'v1', $6, $7, $8, $9, $10)`,
        [orgA, id, requestId, unitId, operatorId, e.check_template, e.check_sign_lease, e.check_sign_pii, e.check_no_id_number, e.grants_lease],
      );
    } finally {
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    }
  });
  return id;
}

const THREE = makeRoster('common', [row('王○明', '0001', [1, 2], true), row('王○華', '0002', [1, 4]), row('李○美', '0003', [1, 4])]);

// ---------------------------------------------------------------------------

describe('王先生與弟弟各 1/2：業者主辦的申請，屋主補同意書', () => {
  it('沒有同意書時業者得到 false。屋主上傳、營運者核對通過之後，業者得到 true（證明脈絡切對了）', async () => {
    const { requestId, unitId } = await wangRequest();
    expect(await met(practiceOrg, requestId, unitId)).toBe(false);
    const u = await uploadReq(orgA, requestId, unitId);
    expect(u).toMatchObject({ outcome: 'registered', detail: null });
    // 待核對不計入
    expect(await met(practiceOrg, requestId, unitId)).toBe(false);
    expect(await decide(orgA, u.id)).toEqual({ outcome: 'verified', detail: null });
    expect(await met(practiceOrg, requestId, unitId)).toBe(true);
  });

  it('管理約定也開（共用同一組函式）：明文授權簽約人出租才算，不要求平台範本', async () => {
    const { requestId, unitId } = await wangRequest();
    const u = await uploadReq(orgA, requestId, unitId, BROTHER, { kind: 'management_agreement' });
    expect(u.outcome).toBe('registered');
    expect(await decide(orgA, u.id, { ...VERIFY_OK, template: null, lease: null, pii: null, grants: false, version: null })).toEqual({ outcome: 'checks_failed', detail: 'no_lease_grant' });
    expect(await met(practiceOrg, requestId, unitId)).toBe(false);
    expect(await decide(orgA, u.id, { ...VERIFY_OK, template: null, lease: null, pii: null, grants: true, version: null })).toMatchObject({ outcome: 'verified' });
    expect(await met(practiceOrg, requestId, unitId)).toBe(true);
  });

  it('三人持分 1/2、1/4、1/4：沒有同意書 false（人數 1/3 未過半）。涵蓋 1/4 那位通過後 true（人數 2/3、持分 3/4）', async () => {
    const { requestId, unitId } = await wangRequest(THREE);
    expect(await met(practiceOrg, requestId, unitId)).toBe(false);
    await uploadAndVerify(requestId, unitId, [R3]);
    expect(await met(practiceOrg, requestId, unitId)).toBe(true);
  });

  it('與屋主路徑一致：同一個所有權部、同一份通過條件，業者的布林等於屋主自己合約的 met', async () => {
    for (const input of [twoHalves(1), THREE]) {
      const { a, requestId, unitId } = await wangRequest(input);
      const covered = input === THREE ? [R3] : BROTHER;
      // 屋主路徑：草稿合約上傳、核對
      const contractId = newUlid();
      await asMember(orgA, (tx) => tx.query('INSERT INTO org.contracts (id, org_id, property_id) VALUES ($1, $2, $3)', [contractId, orgA, a.propertyId]));
      const viaContract = async () =>
        (await asMember(orgA, async (tx) => (await tx.query<{ r: Row }>('SELECT registry.check_co_owner_consent_for_contract($1) AS r', [contractId])).rows[0].r)).met as boolean;
      expect(await viaContract()).toBe(await met(practiceOrg, requestId, unitId));
      const owned = await asMember(orgA, async (tx) => (await tx.query<Row>(
        'SELECT * FROM org.register_co_owner_consent($1, $2, $3, $4::jsonb, $5, $6, $7, $8, $9)',
        [newUlid(), contractId, 'consent_letter', JSON.stringify(covered), `org/${orgA}/co-owner-consents/x.pdf`, 'b'.repeat(64), 10, 'application/pdf', 'a.pdf'],
      )).rows[0]);
      expect(owned.outcome).toBe('registered');
      expect(await decide(orgA, owned.out_consent_id)).toMatchObject({ outcome: 'verified' });
      expect(await viaContract()).toBe(true);
      // 申請路徑：同一個單位，另一份同意書
      await uploadAndVerify(requestId, unitId, covered);
      expect(await met(practiceOrg, requestId, unitId)).toBe(await viaContract());
      // 兩條路徑的同意書互不計入：合約的同意書不讓另一個申請達標
      const other = await request(orgA, [unitId]);
      expect(await met(practiceOrg, other, unitId)).toBe(false);
    }
  });
});

describe('不計入的情況：業者得到 false', () => {
  it('待核對、已撤下、被退回、已失效', async () => {
    const { requestId, unitId } = await wangRequest();
    const pending = await uploadReq(orgA, requestId, unitId);
    expect(await met(practiceOrg, requestId, unitId)).toBe(false);
    expect(await withdraw(orgA, pending.id)).toMatchObject({ outcome: 'withdrawn' });
    expect(await met(practiceOrg, requestId, unitId)).toBe(false);
    const rejected = await uploadReq(orgA, requestId, unitId);
    expect(await decide(orgA, rejected.id, REJECT('unreadable'))).toEqual({ outcome: 'rejected', detail: null });
    expect(await met(practiceOrg, requestId, unitId)).toBe(false);
    const good = await uploadAndVerify(requestId, unitId);
    expect(await met(practiceOrg, requestId, unitId)).toBe(true);
    expect(await endConsent(orgA, good)).toEqual({ outcome: 'ended', after_signing: false });
    expect(await met(practiceOrg, requestId, unitId)).toBe(false);
    // 失效之後，不退回去用較舊的同意書
    expect((await listReq(orgA, requestId, unitId)).map((r) => r.status)).toEqual(['ended', 'rejected', 'withdrawn']);
  });

  it('期間：結束日已過、開始日未到都不計入，期間內計入', async () => {
    const { requestId, unitId } = await wangRequest();
    const expired = await uploadAndVerify(requestId, unitId, BROTHER, { ...VERIFY_OK, start: '2026-01-01', end: '2026-02-01' });
    expect(await met(practiceOrg, requestId, unitId)).toBe(false);
    await endConsent(orgA, expired);
    const future = await uploadAndVerify(requestId, unitId, BROTHER, { ...VERIFY_OK, start: '2099-01-01', end: '2099-12-31' });
    expect(await met(practiceOrg, requestId, unitId)).toBe(false);
    await endConsent(orgA, future);
    await uploadAndVerify(requestId, unitId, BROTHER, { ...VERIFY_OK, start: '2026-01-01', end: '2099-12-31' });
    expect(await met(practiceOrg, requestId, unitId)).toBe(true);
  });

  it('核對項目缺一項、涵蓋簽約人自己那一列（直接寫入的通過事件）：不計入', async () => {
    const { requestId, unitId } = await wangRequest();
    await plantVerified(requestId, unitId, { nos: [2], holders: ['王○華'], seqs: ['0002'], event: { check_sign_pii: null } });
    expect(await met(practiceOrg, requestId, unitId)).toBe(false);
    const second = await wangRequest();
    await plantVerified(second.requestId, second.unitId, { nos: [1], holders: ['王○明'], seqs: ['0001'], event: {} });
    expect(await met(practiceOrg, second.requestId, second.unitId)).toBe(false);
    // 對照組：事件齊全而且涵蓋弟弟那一列，直接寫入也能計入（計入只看事件與涵蓋的列，不看誰寫的列）
    const third = await wangRequest();
    await plantVerified(third.requestId, third.unitId, { nos: [2], holders: ['王○華'], seqs: ['0002'], event: {} });
    expect(await met(practiceOrg, third.requestId, third.unitId)).toBe(true);
  });

  it('所有權部換新後涵蓋的列對不上：不計入。營運者核對時重驗，只能退回', async () => {
    const { buildingNo, requestId, unitId } = await wangRequest();
    const b = await applied(orgB, buildingNo);
    expect((await decideOwnership(orgB, b.itemId, twoHalves(2))).outcome).toBe('verified');
    const u = await uploadReq(orgA, requestId, unitId);
    // 陳先生買下弟弟的一半：新的所有權部第 2 列換人
    const c = await applied(orgC, buildingNo);
    const CHEN_BOUGHT_HALF = makeRoster('common', [row('王○明', '0001', [1, 2]), row('陳○生', '0003', [1, 2], true)], '2026-11-26');
    expect((await decideOwnership(orgC, c.itemId, CHEN_BOUGHT_HALF)).outcome).toBe('verified');
    expect((await preview(orgA, u.id)).problem).toBe('rows_unmapped');
    expect(await decide(orgA, u.id)).toEqual({ outcome: 'rows_unmapped', detail: null });
    expect(await met(practiceOrg, requestId, unitId)).toBe(false);
    expect(await decide(orgA, u.id, REJECT('covered_rows_mismatch'))).toEqual({ outcome: 'rejected', detail: null });
  });
});

describe('申請的生命週期：不能上傳，業者的函式回 false', () => {
  it('申請還沒接受、已結束：上傳回 not_open，列表仍然讀得到（空）', async () => {
    const { a } = await wangEstablished();
    const pending = await request(orgA, [a.unitId], { status: 'pending_practice' });
    expect(await uploadReq(orgA, pending, a.unitId)).toMatchObject({ outcome: 'not_open' });
    const ended = await request(orgA, [a.unitId], { status: 'ended' });
    expect(await uploadReq(orgA, ended, a.unitId)).toMatchObject({ outcome: 'not_open' });
    expect(await listReq(orgA, ended, a.unitId)).toEqual([]);
  });

  it('接受後 30 天沒送出合約（失效）、合約已送出：不能上傳。已有的同意書不能再通過，業者回 false', async () => {
    const { a } = await wangEstablished();
    const fresh = await request(orgA, [a.unitId]);
    const u = await uploadReq(orgA, fresh, a.unitId);
    expect(u.outcome).toBe('registered');
    // 合約已送出：申請不再是已接受的草稿階段
    await owner(async () => {
      await db.query(`UPDATE registry.mandate_requests SET contract_sent_at = now() WHERE id = $1`, [fresh]);
    });
    expect(await decide(orgA, u.id)).toEqual({ outcome: 'request_not_open', detail: null });
    expect((await preview(orgA, u.id)).problem).toBe('request_not_open');
    await owner(async () => {
      await db.query(`UPDATE registry.mandate_requests SET contract_sent_at = NULL WHERE id = $1`, [fresh]);
    });
    // 30 天沒送出：失效
    await owner(async () => {
      await db.query(`UPDATE registry.mandate_requests SET accepted_at = now() - interval '721 hours' WHERE id = $1`, [fresh]);
    });
    expect(await uploadReq(orgA, fresh, a.unitId)).toMatchObject({ outcome: 'not_open' });
    expect(await decide(orgA, u.id)).toEqual({ outcome: 'request_not_open', detail: null });
    // 退回仍可：營運者能結案這份同意書
    expect(await decide(orgA, u.id, REJECT('unreadable'))).toEqual({ outcome: 'rejected', detail: null });
  });

  it('同意書通過後，申請結束、申請 30 天失效、屋主賣掉物件（所有權人的節點失效）：業者回 false', async () => {
    const { requestId, unitId } = await wangRequest();
    await uploadAndVerify(requestId, unitId);
    expect(await met(practiceOrg, requestId, unitId)).toBe(true);
    await owner(async () => {
      await db.query(`UPDATE registry.mandate_requests SET status = 'ended', closed_at = now(), closed_by = 'practice' WHERE id = $1`, [requestId]);
    });
    expect(await met(practiceOrg, requestId, unitId)).toBe(false);
    await owner(async () => {
      await db.query(`UPDATE registry.mandate_requests SET status = 'accepted', closed_at = NULL, closed_by = NULL WHERE id = $1`, [requestId]);
    });
    expect(await met(practiceOrg, requestId, unitId)).toBe(true);
    await owner(async () => {
      await db.query(`UPDATE registry.mandate_requests SET accepted_at = now() - interval '721 hours' WHERE id = $1`, [requestId]);
    });
    expect(await met(practiceOrg, requestId, unitId)).toBe(false);
    await owner(async () => {
      await db.query(`UPDATE registry.mandate_requests SET accepted_at = now() - interval '1 hour' WHERE id = $1`, [requestId]);
    });
    expect(await met(practiceOrg, requestId, unitId)).toBe(true);
    // 屋主不再是這個物件的所有權人：registry.owner_holds_unit 為 false
    await owner(async () => {
      await db.query(`DELETE FROM registry.verified_ownership_keys WHERE org_id = $1`, [orgA]);
    });
    expect(await met(practiceOrg, requestId, unitId)).toBe(false);
  });
});

describe('綁定的粒度：申請加租賃單位', () => {
  it('同一份申請的兩個單位：單位甲的同意書不計入單位乙', async () => {
    const x = await wangEstablished();
    const y = await wangEstablished();
    const requestId = await request(orgA, [x.a.unitId, y.a.unitId]);
    await uploadAndVerify(requestId, x.a.unitId);
    expect(await met(practiceOrg, requestId, x.a.unitId)).toBe(true);
    expect(await met(practiceOrg, requestId, y.a.unitId)).toBe(false);
    expect(await summaryReq(orgA, requestId, y.a.unitId)).toMatchObject({ status: 'evaluated', verified_count: 0 });
    expect(await summaryReq(orgA, requestId, x.a.unitId)).toMatchObject({ status: 'evaluated', verified_count: 1, agreed_count: 2, met: true });
  });

  it('一個目標同時只有一份待核對：再上傳回 pending_exists，撤下後可以重傳。申請甲的同意書不計入申請乙', async () => {
    const { a, requestId, unitId } = await wangRequest();
    expect((await uploadReq(orgA, requestId, unitId)).outcome).toBe('registered');
    expect(await uploadReq(orgA, requestId, unitId)).toMatchObject({ outcome: 'pending_exists', out_consent_id: null });
    const [pending] = await listReq(orgA, requestId, unitId);
    expect(pending).toMatchObject({ seq: 1, status: 'pending_review' });
    expect(await withdraw(orgA, pending.id)).toMatchObject({ outcome: 'withdrawn' });
    const again = await uploadReq(orgA, requestId, unitId);
    expect(again.outcome).toBe('registered');
    expect((await listReq(orgA, requestId, unitId))[0]).toMatchObject({ seq: 2, status: 'pending_review' });
    await decide(orgA, again.id);
    const second = await request(orgA, [a.unitId]);
    expect(await met(practiceOrg, requestId, unitId)).toBe(true);
    expect(await met(practiceOrg, second, unitId)).toBe(false);
    expect(await listReq(orgA, second, unitId)).toEqual([]);
  });

  it('業者因這份申請建的分租單位：用申請含的、同一個錨點的單位的同意書', async () => {
    const { a, requestId, unitId } = await wangRequest();
    const subletId = newUlid();
    await owner(async () => {
      await db.query(
        `INSERT INTO registry.rental_units (id, anchor_id, suffix, unit_type, created_by_org, created_via_request_id) VALUES ($1, $2, '0001', 'sublet', $3, $4)`,
        [subletId, a.anchorId, practiceOrg, requestId],
      );
    });
    expect(await met(practiceOrg, requestId, subletId)).toBe(false);
    await uploadAndVerify(requestId, unitId);
    expect(await met(practiceOrg, requestId, subletId)).toBe(true);
    // 別的申請的分租單位不能借用：分租單位的來源申請必須是這份申請
    const other = await request(orgA, [unitId]);
    expect(await met(practiceOrg, other, subletId)).toBe(false);
  });
});

describe('營運者的核對：依綁定分支', () => {
  it('預覽回申請與單位、地址取自錨點、涵蓋的列與現在的應有部分，不回檔案 key', async () => {
    const { requestId, unitId } = await wangRequest();
    const u = await uploadReq(orgA, requestId, unitId);
    const p = await preview(orgA, u.id);
    expect(p).toMatchObject({
      status: 'ok',
      consent_id: u.id,
      contract_id: null,
      request_id: requestId,
      rental_unit_id: unitId,
      kind: 'consent_letter',
      seq: 1,
      resolution: null,
      ended: false,
      problem: null,
      address: '某地址',
    });
    expect(p.entries).toEqual([{ recorded_row_no: 2, current_row_no: 2, holder_masked: '王○華', registration_seq: '0002', share_num: 1, share_den: 2 }]);
    expect(JSON.stringify(p)).not.toMatch(/object_key|sha256|co-owner-consents/);
  });

  it('審核項目的種類不變，payload 只放登錄方組織、申請與租賃單位的 ID', async () => {
    const { requestId, unitId } = await wangRequest();
    const u = await uploadReq(orgA, requestId, unitId);
    const [item] = await ownerRows('SELECT type, subject_type, subject_id, status, payload FROM registry.review_items WHERE id = $1', [u.id]);
    expect(item).toMatchObject({ type: 'co_owner_consent', subject_type: 'co_owner_consent', subject_id: u.id, status: 'open' });
    expect(item.payload).toEqual({ claimant_org_id: orgA, request_id: requestId, rental_unit_id: unitId });
    const header = await asOperatorIn(PLATFORM_ORG_ID, `desk:header:${u.id}`, async (tx) => (await tx.query<{ h: Row }>('SELECT registry.co_owner_consent_review_item($1) AS h', [u.id])).rows[0].h);
    expect(header).toMatchObject({ claimant_org_id: orgA, consent_id: u.id, status: 'open' });
  });

  it('退回、撤下、失效、讀原檔都以同意書為鍵；稽核事件只放 ID、種類與原因碼', async () => {
    const { requestId, unitId } = await wangRequest();
    const first = await uploadReq(orgA, requestId, unitId);
    expect(await withdraw(orgA, first.id)).toMatchObject({ outcome: 'withdrawn' });
    expect(await decide(orgA, first.id)).toEqual({ outcome: 'already_resolved', detail: null });
    const second = await uploadReq(orgA, requestId, unitId);
    expect(await readFile(orgA, second.id)).toHaveLength(1);
    expect(await decide(orgA, second.id, REJECT('address_mismatch'))).toEqual({ outcome: 'rejected', detail: null });
    const third = await uploadAndVerify(requestId, unitId);
    expect(await endConsent(orgA, third)).toEqual({ outcome: 'ended', after_signing: false });
    expect(await endConsent(orgA, third)).toEqual({ outcome: 'already_ended', after_signing: null });
    const events = (await eventsOf(orgA)).filter((e) => e.action.startsWith('co_owner_consent.') || e.action === 'vault.read');
    expect(events.map((e) => e.action)).toEqual([
      'co_owner_consent.upload',
      'co_owner_consent.withdraw',
      'co_owner_consent.upload',
      'vault.read',
      'co_owner_consent.reject',
      'co_owner_consent.upload',
      'co_owner_consent.verify',
      'co_owner_consent.end',
    ]);
    for (const e of events) {
      expect(e.payload).toMatchObject({ request_id: requestId, rental_unit_id: unitId });
      expect(e.payload).not.toHaveProperty('contract_id');
      expect(JSON.stringify(e.payload)).not.toMatch(/王|同意書\.pdf|object_key|sha256/);
    }
    const [ended] = await ownerRowsIn(orgA, `SELECT contract_id, request_id, rental_unit_id, contract_status FROM registry.co_owner_consent_endings`);
    expect(ended).toEqual({ contract_id: null, request_id: requestId, rental_unit_id: unitId, contract_status: 'request_accepted' });
  });

  it('資料庫的 CHECK：恰好一種綁定。兩種都有、兩種都沒有、只有申請沒有單位，擁有者也寫不進去', async () => {
    const { requestId, unitId } = await wangRequest();
    const insert = (contract: string | null, req: string | null, unit: string | null) =>
      owner(async () => {
        await db.query(`SELECT set_config('app.org_id', $1, false)`, [orgA]);
        try {
          const id = newUlid();
          await db.query(
            `INSERT INTO org.co_owner_consents
               (id, org_id, contract_id, request_id, rental_unit_id, seq, kind, roster_id, covered_row_nos, covered_holders, covered_seqs, object_key, sha256, byte_size, content_type, file_name, uploaded_by)
             VALUES ($1, $2, $3, $4, $5, 1, 'consent_letter', $6, ARRAY[2], ARRAY['王○華'], ARRAY['0002'], $7, repeat('c', 64), 10, 'application/pdf', 'x.pdf', $8)`,
            [id, orgA, contract, req, unit, newUlid(), `org/${orgA}/co-owner-consents/${id}.pdf`, partyA],
          );
        } finally {
          await db.query(`SELECT set_config('app.org_id', '', false)`);
        }
      });
    // 沒有綁定時 subject_id（產生欄位）是空的，NOT NULL 先擋下；有綁定但不齊時 CHECK 擋下
    await expect(insert(null, null, null)).rejects.toThrow(/co_owner_consents_one_binding|not-null/);
    await expect(insert(null, requestId, null)).rejects.toThrow(/co_owner_consents_one_binding|not-null/);
    await expect(insert(null, null, unitId)).rejects.toThrow(/co_owner_consents_one_binding|not-null/);
    await expect(insert(newUlid(), requestId, unitId)).rejects.toThrow(/co_owner_consents_one_binding|foreign key/);
    await expect(insert(null, 'not-a-ulid', unitId)).rejects.toThrow(/co_owner_consents_request_ids/);
  });

  it('序號鏈：同一個目標的第 2 份必須指向第 1 份的事件（外鍵），直接寫入跳過序號被擋', async () => {
    const { requestId, unitId } = await wangRequest();
    expect((await uploadReq(orgA, requestId, unitId)).outcome).toBe('registered');
    // 第 1 份還沒有事件：直接寫第 2 份違反外鍵
    const id = newUlid();
    await expect(
      owner(async () => {
        await db.query(`SELECT set_config('app.org_id', $1, false)`, [orgA]);
        try {
          await db.query(
            `INSERT INTO org.co_owner_consents
               (id, org_id, request_id, rental_unit_id, seq, prev_seq, kind, roster_id, covered_row_nos, covered_holders, covered_seqs, object_key, sha256, byte_size, content_type, file_name, uploaded_by)
             VALUES ($1, $2, $3, $4, 2, 1, 'consent_letter', $5, ARRAY[2], ARRAY['王○華'], ARRAY['0002'], $6, repeat('c', 64), 10, 'application/pdf', 'x.pdf', $7)`,
            [id, orgA, requestId, unitId, newUlid(), `org/${orgA}/co-owner-consents/${id}.pdf`, partyA],
          );
        } finally {
          await db.query(`SELECT set_config('app.org_id', '', false)`);
        }
      }),
    ).rejects.toThrow(/co_owner_consents_prev_resolved|foreign key/);
  });
});

describe('脈絡還原：practice_co_owner_consent_met 回傳之後 app.org_id 是呼叫前的值', () => {
  const orgOf = (tx: OrgTx) => tx.query<{ o: string | null }>(`SELECT current_setting('app.org_id', true) AS o`).then((r) => r.rows[0].o);

  it('三條回傳路徑（false、true、no_roster）與不合格呼叫，呼叫前後相同', async () => {
    const low = await wangRequest();
    const high = await wangRequest(makeRoster('common', [row('王○明', '0001', [3, 4], true), row('王○華', '0002', [1, 8]), row('王○珍', '0003', [1, 8])]));
    const legacy = await wangRequest(null);
    const viaConsent = await wangRequest();
    await uploadAndVerify(viaConsent.requestId, viaConsent.unitId);
    const expectations: Array<[string, string, boolean]> = [
      [low.requestId, low.unitId, false],
      [high.requestId, high.unitId, true],
      [legacy.requestId, legacy.unitId, true],
      [viaConsent.requestId, viaConsent.unitId, true],
      [newUlid(), low.unitId, false],
    ];
    for (const [requestId, unitId, expected] of expectations) {
      const out = await asMember(practiceOrg, async (tx) => {
        const before = await orgOf(tx);
        const result = (await tx.query<{ r: boolean }>('SELECT registry.practice_co_owner_consent_met($1, $2) AS r', [requestId, unitId])).rows[0].r;
        return { before, result, after: await orgOf(tx) };
      });
      expect(out).toEqual({ before: practiceOrg, result: expected, after: practiceOrg });
    }
  });

  it('函式中途丟錯：錯誤往外丟，交易的子交易回復之後 app.org_id 仍是業者的組織', async () => {
    const { requestId, unitId } = await wangRequest();
    await uploadAndVerify(requestId, unitId);
    // 讓計入的列的內部函式丟錯，模擬切換之後才發生的失敗
    await owner(async () => {
      await db.query(`CREATE OR REPLACE FUNCTION registry.co_owner_consent_live_rows(p_survivor text, p_holders text[], p_seqs text[]) RETURNS integer[]
                      LANGUAGE plpgsql STABLE SET search_path = pg_catalog, pg_temp AS $$ BEGIN RAISE EXCEPTION '測試用：中途丟錯' USING ERRCODE = 'X0129'; END $$`);
    });
    const out = await asMember(practiceOrg, async (tx) => {
      await tx.query('SAVEPOINT before_call');
      let message = '';
      try {
        await tx.query('SELECT registry.practice_co_owner_consent_met($1, $2) AS r', [requestId, unitId]);
      } catch (error) {
        message = String((error as Error).message);
      }
      await tx.query('ROLLBACK TO SAVEPOINT before_call');
      return { message, after: await orgOf(tx) };
    });
    expect(out.message).toContain('測試用：中途丟錯');
    expect(out.after).toBe(practiceOrg);
  });

  it('函式是 VOLATILE，回傳型別是 boolean，search_path 固定、pg_temp 排最後，PUBLIC 不能執行', async () => {
    const [fn] = await ownerRows(
      `SELECT p.provolatile, p.prosecdef, p.proconfig, pg_get_function_result(p.oid) AS result,
              has_function_privilege('public', p.oid, 'EXECUTE') AS pub, has_function_privilege('app_rw', p.oid, 'EXECUTE') AS rw
         FROM pg_proc p WHERE p.pronamespace = 'registry'::regnamespace AND p.proname = 'practice_co_owner_consent_met'`,
    );
    expect(fn).toMatchObject({ provolatile: 'v', prosecdef: true, result: 'boolean', pub: false, rw: true });
    expect(String(fn.proconfig)).toMatch(/search_path=pg_catalog, registry, pg_temp/);
  });
});

describe('不洩漏', () => {
  it('業者直接 SELECT org.co_owner_consents：沒有權限的欄位被拒，有權限的欄位讀到 0 列；新欄位 app_rw 讀不到', async () => {
    const { requestId, unitId } = await wangRequest();
    await uploadAndVerify(requestId, unitId);
    const rows = await asMember(practiceOrg, async (tx) => (await tx.query<Row>('SELECT id, org_id, file_name FROM org.co_owner_consents')).rows);
    expect(rows).toEqual([]);
    for (const column of ['request_id', 'rental_unit_id', 'subject_id', 'object_key', 'sha256']) {
      await expect(asMember(orgA, (tx) => tx.query(`SELECT ${column} FROM org.co_owner_consents`))).rejects.toThrow(/permission denied/);
    }
    // 屋主組織自己讀得到有權限的欄位，而且看不到申請的 ID
    const own = await asMember(orgA, async (tx) => (await tx.query<Row>('SELECT * FROM org.list_request_co_owner_consents($1, $2)', [requestId, unitId])).rows);
    expect(Object.keys(own[0]).sort()).toEqual(
      ['byte_size', 'content_type', 'covered_row_nos', 'ended_reason', 'file_name', 'id', 'kind', 'period_end', 'period_start', 'reject_reason', 'resolved_at', 'seq', 'status', 'uploaded_at'].sort(),
    );
    // 事件表與失效表 app_rw 沒有任何權限
    for (const table of ['registry.co_owner_consent_resolutions', 'registry.co_owner_consent_endings']) {
      await expect(asMember(practiceOrg, (tx) => tx.query(`SELECT * FROM ${table}`))).rejects.toThrow(/permission denied/);
    }
  });

  it('別的業者、弟弟（同物件的另一個屋主組織）、無關的屋主組織呼叫各函式：與不存在的申請逐位元相同', async () => {
    const { requestId, unitId } = await wangRequest();
    const u = await uploadAndVerify(requestId, unitId);
    const ghost = newUlid();
    const call = async (orgId: string, req: string, consent: string) => ({
      met: await met(orgId, req, unitId),
      list: await listReq(orgId, req, unitId),
      summary: await summaryReq(orgId, req, unitId),
      upload: await uploadReq(orgId, req, unitId, BROTHER, { id: newUlid() }).then((r) => ({ outcome: r.outcome, out: r.out_consent_id, detail: r.detail })),
      withdraw: await withdraw(orgId, consent),
      file: await readFile(orgId, consent),
    });
    const baseline = normalized(await call(orgB, ghost, ghost));
    for (const orgId of [otherPracticeOrg, orgB, orgC]) {
      expect(normalized(await call(orgId, requestId, u)), String(orgId)).toBe(baseline);
    }
    // 申請的業者自己：除了 met（布林，達標是 true）之外，屋主端的函式與不存在相同，什麼都讀不到
    const practice = await call(practiceOrg, requestId, u);
    expect(practice.met).toBe(true);
    expect(normalized({ ...practice, met: false })).toBe(baseline);
    expect(JSON.parse(baseline)).toMatchObject({ met: false, list: [], summary: { status: 'not_applicable' }, upload: { outcome: 'not_found' }, withdraw: { outcome: 'not_found' }, file: [] });
    // 對方什麼都沒寫：屋主的同意書仍是一份通過的
    expect((await listReq(orgA, requestId, unitId)).map((r) => r.status)).toEqual(['verified']);
  });

  it('弟弟的回應在王先生上傳、核對、撤回前後逐位元相同', async () => {
    const { a, buildingNo, requestId, unitId } = await wangRequest();
    const b = await applied(orgB, buildingNo);
    expect((await decideOwnership(orgB, b.itemId, twoHalves(2))).outcome).toBe('verified');
    const observe = async () =>
      normalized({
        check: await ownerCheck(orgB, b.unitId),
        list: await listReq(orgB, requestId, unitId),
        summary: await summaryReq(orgB, requestId, unitId),
        events: (await eventsOf(orgB)).map((e) => [e.action, e.object_type]),
        practice: await met(otherPracticeOrg, requestId, unitId),
      });
    const before = await observe();
    const u = await uploadReq(orgA, requestId, unitId);
    expect(await observe()).toBe(before);
    expect(await decide(orgA, u.id)).toMatchObject({ outcome: 'verified' });
    expect(await observe()).toBe(before);
    expect(await endConsent(orgA, u.id)).toMatchObject({ outcome: 'ended' });
    expect(await observe()).toBe(before);
    expect(a.unitId).toBe(unitId);
  });

  it('業者的回應只有布林：屋主上傳、核對、撤下前後，除了 true 與 false 沒有別的差別', async () => {
    const { requestId, unitId } = await wangRequest();
    const seen: unknown[] = [];
    seen.push(await met(practiceOrg, requestId, unitId));
    const u = await uploadReq(orgA, requestId, unitId);
    seen.push(await met(practiceOrg, requestId, unitId));
    await withdraw(orgA, u.id);
    seen.push(await met(practiceOrg, requestId, unitId));
    await uploadAndVerify(requestId, unitId);
    seen.push(await met(practiceOrg, requestId, unitId));
    expect(seen).toEqual([false, false, false, true]);
    expect(seen.every((v) => typeof v === 'boolean')).toBe(true);
  });

  it('唯讀成員、業者與沒有組織脈絡的呼叫被拒；屋主函式不收營運者；營運者函式不收組織成員', async () => {
    const { requestId, unitId } = await wangRequest();
    const u = await uploadReq(orgA, requestId, unitId);
    await expect(uploadReq(orgA, requestId, unitId, BROTHER, { asParty: partyAViewer })).rejects.toThrow(/只有組織的管理員與業務人員/);
    await expect(listReq(orgA, requestId, unitId, partyAViewer)).rejects.toThrow(/管理員、業務人員或平台營運者/);
    await expect(summaryReq(orgA, requestId, unitId, partyAViewer)).rejects.toThrow(/管理員、業務人員或平台營運者/);
    await expect(asOperatorIn(orgA, 'desk:x', (tx) => tx.query('SELECT * FROM org.register_request_co_owner_consent($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9, $10)', [newUlid(), requestId, unitId, 'consent_letter', '[]', 'k', 'b'.repeat(64), 1, 'application/pdf', 'x']))).rejects.toThrow(/必須由組織成員呼叫/);
    for (const run of [
      () => asMember(orgA, (tx) => tx.query(decideSql, [u.id, 'verify', null, true, true, true, true, null, 'v1', null, null, null])),
      () => asMember(practiceOrg, (tx) => tx.query(decideSql, [u.id, 'verify', null, true, true, true, true, null, 'v1', null, null, null])),
      () => asMember(orgA, (tx) => tx.query('SELECT registry.preview_co_owner_consent($1)', [u.id])),
      () => asMember(orgA, (tx) => tx.query('SELECT * FROM registry.end_co_owner_consent($1, $2, $3::date)', [u.id, 'lease_consent_withdrawn', TODAY])),
      () => asOperatorIn(orgA, 'desk:out', (tx) => tx.query('SELECT registry.preview_co_owner_consent($1)', [u.id]), outsiderId),
    ]) {
      await expect(run()).rejects.toThrow(/營運者/);
    }
    expect((await listReq(orgA, requestId, unitId))[0].status).toBe('pending_review');
  });

  it('營運者在別的組織的脈絡看不到這份同意書：preview 回 not_found，與不存在相同', async () => {
    const { requestId, unitId } = await wangRequest();
    const u = await uploadReq(orgA, requestId, unitId);
    expect(normalized(await preview(orgB, u.id))).toBe(normalized(await preview(orgB, newUlid())));
    expect(await preview(orgB, u.id)).toEqual({ status: 'not_found' });
  });

  it('上傳的前置：申請不含這個單位與別人的申請都是 not_found，與申請不存在相同', async () => {
    const x = await wangEstablished();
    const y = await wangEstablished();
    const requestId = await request(orgA, [x.a.unitId]);
    const outcomes = [
      await uploadReq(orgA, requestId, y.a.unitId),
      await uploadReq(orgA, newUlid(), x.a.unitId),
      await uploadReq(orgB, requestId, x.a.unitId),
    ].map((r) => ({ outcome: r.outcome, out: r.out_consent_id, detail: r.detail }));
    expect(new Set(outcomes.map((o) => JSON.stringify(o)))).toEqual(new Set([JSON.stringify({ outcome: 'not_found', out: null, detail: null })]));
  });

  it('上傳的涵蓋的列檢查沿用：沒選、簽約人自己的列、列不在所有權部、姓名不同', async () => {
    const { requestId, unitId } = await wangRequest();
    expect(await uploadReq(orgA, requestId, unitId, [])).toMatchObject({ outcome: 'rows_invalid', detail: 'none_selected' });
    expect(await uploadReq(orgA, requestId, unitId, [{ row_no: 1, holder_masked: '王○明' }])).toMatchObject({ outcome: 'rows_invalid', detail: 'signer_row' });
    expect(await uploadReq(orgA, requestId, unitId, [{ row_no: 9, holder_masked: '王○華' }])).toMatchObject({ outcome: 'rows_invalid', detail: 'row_not_on_roster' });
    expect(await uploadReq(orgA, requestId, unitId, [{ row_no: 2, holder_masked: '錯' }])).toMatchObject({ outcome: 'rows_invalid', detail: 'name_mismatch' });
    expect(await listReq(orgA, requestId, unitId)).toEqual([]);
  });

  it('屋主在這個物件上沒有已核對的節點、物件沒有所有權部：not_owner、no_roster', async () => {
    const mine = await createProperty(orgC);
    const notOwner = await request(orgC, [mine.unitId]);
    expect(await uploadReq(orgC, notOwner, mine.unitId)).toMatchObject({ outcome: 'not_owner' });
    const legacy = await wangEstablished(null);
    const noRoster = await request(orgA, [legacy.a.unitId]);
    expect(await uploadReq(orgA, noRoster, legacy.a.unitId)).toMatchObject({ outcome: 'no_roster' });
  });
});

describe('合約路徑不受影響', () => {
  it('合約版本的列表與上傳仍然只看合約：申請版本的同意書不出現在合約列表，合約的同意書也不出現在申請列表', async () => {
    const { a, requestId, unitId } = await wangRequest();
    const contractId = newUlid();
    await asMember(orgA, (tx) => tx.query('INSERT INTO org.contracts (id, org_id, property_id) VALUES ($1, $2, $3)', [contractId, orgA, a.propertyId]));
    await uploadReq(orgA, requestId, unitId);
    const viaContract = await asMember(orgA, async (tx) => (await tx.query<Row>(
      'SELECT * FROM org.register_co_owner_consent($1, $2, $3, $4::jsonb, $5, $6, $7, $8, $9)',
      [newUlid(), contractId, 'consent_letter', JSON.stringify(BROTHER), `org/${orgA}/co-owner-consents/y.pdf`, 'b'.repeat(64), 10, 'application/pdf', 'a.pdf'],
    )).rows[0]);
    expect(viaContract.outcome).toBe('registered');
    const contractList = await asMember(orgA, async (tx) => (await tx.query<Row>('SELECT * FROM org.list_co_owner_consents($1)', [contractId])).rows);
    expect(contractList.map((r) => r.id)).toEqual([viaContract.out_consent_id]);
    expect((await listReq(orgA, requestId, unitId)).map((r) => r.id)).not.toContain(viaContract.out_consent_id);
    // 兩個目標各自有自己的序號與待核對
    expect(contractList[0].seq).toBe(1);
    expect((await listReq(orgA, requestId, unitId))[0].seq).toBe(1);
  });

  it('擋刪合約：草稿合約有同意書時，(org_id, contract_id) 外鍵仍然擋下刪除', async () => {
    const { a } = await wangRequest();
    const contractId = newUlid();
    await asMember(orgA, (tx) => tx.query('INSERT INTO org.contracts (id, org_id, property_id) VALUES ($1, $2, $3)', [contractId, orgA, a.propertyId]));
    const u = await asMember(orgA, async (tx) => (await tx.query<Row>(
      'SELECT * FROM org.register_co_owner_consent($1, $2, $3, $4::jsonb, $5, $6, $7, $8, $9)',
      [newUlid(), contractId, 'consent_letter', JSON.stringify(BROTHER), `org/${orgA}/co-owner-consents/z.pdf`, 'b'.repeat(64), 10, 'application/pdf', 'a.pdf'],
    )).rows[0]);
    expect(u.outcome).toBe('registered');
    await expect(asMember(orgA, (tx) => tx.query('DELETE FROM org.contracts WHERE id = $1', [contractId]))).rejects.toThrow(/foreign key|外鍵/);
  });

  it('舊的以 contract_id 為鍵的限制已換成 subject_id：兩張表的唯一鍵與外鍵都含 subject_id', async () => {
    const rows = await ownerRows(
      `SELECT c.conrelid::regclass::text AS tbl, c.conname, c.contype, pg_get_constraintdef(c.oid) AS def
         FROM pg_constraint c
        WHERE c.conrelid IN ('org.co_owner_consents'::regclass, 'registry.co_owner_consent_resolutions'::regclass) AND c.contype IN ('u', 'f') ORDER BY 1, 2`,
    );
    const defs = rows.map((r) => `${r.tbl}: ${r.def}`);
    expect(defs).toContain('org.co_owner_consents: UNIQUE (org_id, subject_id, seq)');
    expect(defs).toContain('registry.co_owner_consent_resolutions: UNIQUE (org_id, subject_id, seq)');
    expect(defs.filter((d) => d.includes('contract_id') && !/REFERENCES (org\.)?contracts\(/.test(d))).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// #484：以案件讀共有人同意有沒有完成（主辦組織是業者）

describe('registry.case_co_owner_consent_met：業者主辦的案件', () => {
  const caseMet = (orgId: string, caseId: string, partyId = PARTY_OF[orgId]) =>
    asMember(orgId, async (tx) => (await tx.query<{ r: unknown }>('SELECT registry.case_co_owner_consent_met($1) AS r', [caseId])).rows[0].r, partyId);

  /** 業者主辦的案件。屋主是出租人。 */
  async function practiceCase(requestId: string, unitId: string, kind = 'master_lease') {
    const caseId = newUlid();
    await asMember(practiceOrg, async (tx) => {
      await tx.query(
        `INSERT INTO org.cases (id, org_id, case_kind, state, title, rental_unit_id, source_request_id) VALUES ($1, $2, $3, 'draft', '案件', $4, $5)`,
        [caseId, practiceOrg, kind, unitId, kind === 'sublease' ? null : requestId],
      );
      await tx.query(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation) VALUES ($1, $2, $3, $4, 'lessor')`, [newUlid(), practiceOrg, caseId, partyA]);
    });
    return caseId;
  }

  it('業者與屋主得到同一個布林，等於送簽用的判定；共有人撤回之後回到 false', async () => {
    const { requestId, unitId } = await wangRequest();
    const caseId = await practiceCase(requestId, unitId);
    expect(await caseMet(practiceOrg, caseId)).toBe(false);
    expect(await caseMet(orgA, caseId)).toBe(false);
    const consentId = await uploadAndVerify(requestId, unitId);
    expect(await caseMet(practiceOrg, caseId)).toBe(true);
    expect(await caseMet(practiceOrg, caseId)).toBe(await met(practiceOrg, requestId, unitId));
    expect(await caseMet(orgA, caseId)).toBe(true);
    await endConsent(orgA, consentId);
    expect(await caseMet(practiceOrg, caseId)).toBe(false);
  });

  it('委託管理的多個標的：任何一個單位沒達到就是 false；來源申請結束之後沒有答案，不當成還缺同意', async () => {
    const one = await wangEstablished();
    const two = await wangEstablished();
    const requestId = await request(orgA, [one.a.unitId, two.a.unitId], { kind: 'management' });
    const caseId = await practiceCase(requestId, one.a.unitId, 'management');
    await asMember(practiceOrg, (tx) =>
      tx.query(`INSERT INTO org.case_targets (id, org_id, case_id, asset_type, asset_id, rental_unit_id) VALUES ($1, $2, $3, 'property', $4, $5)`, [newUlid(), practiceOrg, caseId, two.a.anchorId, two.a.unitId]));
    await uploadAndVerify(requestId, one.a.unitId);
    expect(await caseMet(practiceOrg, caseId)).toBe(false);
    await uploadAndVerify(requestId, two.a.unitId);
    expect(await caseMet(practiceOrg, caseId)).toBe(true);
    await owner(() => db.query(`UPDATE registry.mandate_requests SET status = 'ended', closed_at = now(), closed_by = 'practice' WHERE id = $1`, [requestId]));
    expect(await caseMet(practiceOrg, caseId)).toBeNull();
  });

  it('別的業者、弟弟的組織、同一個屋主組織裡不是案件成員的人：空值，和不存在的案件相同', async () => {
    const { requestId, unitId } = await wangRequest();
    const caseId = await practiceCase(requestId, unitId);
    await uploadAndVerify(requestId, unitId);
    expect(await caseMet(otherPracticeOrg, caseId)).toBeNull();
    expect(await caseMet(orgB, caseId)).toBeNull();
    expect(await caseMet(orgA, caseId, partyAViewer)).toBeNull();
    expect(await caseMet(practiceOrg, newUlid())).toBeNull();
  });

  it.each(['master_lease', 'letting_mandate', 'lease'])('%s：和送簽的判定相同，核對前後都一致', async (kind) => {
    const { requestId, unitId } = await wangRequest();
    const caseId = newUlid();
    const propertyId = newUlid();
    const contractId = newUlid();
    await owner(async () => {
      await db.exec('ALTER TABLE org.cases DISABLE TRIGGER cases_source_guard');
      await db.exec('ALTER TABLE org.properties DISABLE TRIGGER USER');
    });
    await asMember(practiceOrg, async (tx) => {
      await tx.query(`INSERT INTO org.properties (id, org_id, rental_unit_id, name, address) VALUES ($1, $2, $3, '物件', '某地址')`, [propertyId, practiceOrg, unitId]);
      await tx.query(`INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title, rental_unit_id) VALUES ($1, $2, $3, 'draft', $4, '案件', $5)`, [caseId, practiceOrg, kind, kind === 'lease' ? 'managed' : null, unitId]);
      await tx.query(`INSERT INTO org.contracts (id, org_id, contract_type, property_id, case_id) VALUES ($1, $2, $3, $4, $5)`, [contractId, practiceOrg, kind, propertyId, caseId]);
      await tx.query(ATTACH_CONTRACT_SQL, [caseId, contractId]);
    });
    await owner(async () => {
      await db.exec('ALTER TABLE org.cases ENABLE TRIGGER cases_source_guard');
      await db.exec('ALTER TABLE org.properties ENABLE TRIGGER USER');
    });
    const send = () => asMember(practiceOrg, (tx) => loadCoOwnerConsentFacts(tx, { id: contractId, contract_type: kind as 'lease', property_id: propertyId }));
    expect(await send()).toEqual({ status: 'practice', met: false });
    expect(await caseMet(practiceOrg, caseId)).toBe(false);
    await uploadAndVerify(requestId, unitId);
    expect(await send()).toEqual({ status: 'practice', met: true });
    expect(await caseMet(practiceOrg, caseId)).toBe(true);
  });

  it('業者自己也是共有人：包租仍然只看申請的屋主，不拿業者自己的應有部分算', async () => {
    const shares = (applicant: number) => makeRoster('common', [row('王○明', '0001', [1, 4], applicant === 1), row('王○華', '0002', [3, 4], applicant === 2)]);
    const { a, buildingNo } = await wangEstablished(shares(1));
    const b = await applied(practiceOrg, buildingNo);
    expect((await decideOwnership(practiceOrg, b.itemId, shares(2))).outcome).toBe('verified');
    expect(await ownerCheck(practiceOrg, a.unitId)).toMatchObject({ status: 'evaluated', met: true });
    const requestId = await request(orgA, [a.unitId]);
    expect(await met(practiceOrg, requestId, a.unitId)).toBe(false);
    expect(await caseMet(practiceOrg, await practiceCase(requestId, a.unitId))).toBe(false);
  });

  it('轉租案件不檢查共有人同意：空值', async () => {
    const { requestId, unitId } = await wangRequest();
    expect(await caseMet(practiceOrg, await practiceCase(requestId, unitId, 'sublease'))).toBeNull();
  });
});
