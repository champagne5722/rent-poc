import { ATTACH_CONTRACT_SQL } from '@/lib/case-store/link-sql';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as postClaim } from '@/app/api/mandate-requests/link/[code]/claim/route';
import { POST as postAccept } from '@/app/api/mandate-requests/[id]/accept/route';
import { POST as postEnd } from '@/app/api/mandate-requests/[id]/end/route';
import { postSubmit } from '@/app/api/mandate-requests/submit-test-kit';
import { POST as postCreate } from '@/app/api/mandate-requests/route';
import { POST as postProperty } from '@/app/api/properties/route';
import { SESSION_COOKIE } from '@/lib/auth/config';
import { createLeaseCase } from '@/lib/case-store';
import {
  actAsAccount,
  establishProperty,
  json,
  jsonRequest,
  ownerAccount,
  sampleDraft,
  setupPracticeKit,
  verifiedPractice,
  type Account,
  type OwnerAccount,
  type PracticeKit,
} from '@/lib/mandate-requests/test-kit';
import { deriveAttention, deriveOverview, type OverviewFacts } from '@/lib/owner-overview';
import {
  authorityOfProperty,
  awaitingSignerTitle,
  createPgOverviewSource,
  overviewRequestStatus,
  practiceEntityOf,
  readOwnerOverviewFacts,
  withOwnOrgSigningProgress,
} from '@/lib/owner-overview-pg-source';
import { twoHalves } from '@/lib/ownership/outcome-cases';
import { casePropertyOf, createPropertyAt, lapseOwnership } from '@/lib/ownership/test-kit';
import { joinOrg, markCaseSourced, nextAnchorKey } from '@/lib/pg/route-test-kit';
import { withTx } from '@/lib/pg/database';
import type { OrgTx } from '@/lib/pg/with-tx';
import { newUlid } from '@/lib/pg/ulid';
import { NO_OWN_CASE_LABEL } from '@/lib/owner-overview-messages';
import { statusPresentation } from '@/lib/status-presentation';

// MIL-99 資料段：屋主資產總覽的真實資料來源。用真的 migration 與 PGlite 的 app_rw 連線，RLS 生效。
// 安全核心：總覽只讀屋主自己組織的物件、自己組織主辦或自己是成員的案件、自己送出的申請。
// MIL-102 資料段：未完成修繕數、簽署進度、共有標示、案件對到哪一家業者。帳務欄位仍是 unavailable。
// 業者與屋主用真實的 email 驗證碼登入。別的組織的案件用 app_owner 直接寫入，成員列也直接建立。

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));
const holder = vi.hoisted(() => ({ store: undefined as unknown }));
vi.mock('@/lib/file-store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/file-store')>()),
  getFileStore: () => holder.store as never,
}));

let pk: PracticeKit;
beforeAll(async () => {
  pk = await setupPracticeKit();
  holder.store = pk.store;
}, 60_000);
afterAll(() => pk.close());

// 資料庫只收前後 5 分鐘內的時間（#856），所以用目前的時間
const NOW = new Date();
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const linkCtx = (code: string) => ({ params: Promise.resolve({ code }) });
const asPractice = (a: Account) => actAsAccount(a, 'practice');
const asOwner = (o: OwnerAccount) => actAsAccount(o, 'owner');

let wang: OwnerAccount;
let brother: OwnerAccount;
let strangerOwner: OwnerAccount;
let practiceA: Account;
let practiceB: Account;
let managerA: string;
let seq = 0;

/** 業者的管理人員，接受申請時要指派。 */
async function seedManager(account: Account): Promise<string> {
  seq += 1;
  const party = newUlid();
  const practitioner = newUlid();
  const employment = newUlid();
  const serial = String(500000 + seq);
  const key = `rental_housing_manager:112:內授營:${serial}`;
  await pk.kit.asOwner(async (db) => {
    await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, $3)`, [party, `ov-mgr-${seq}@example.com`, `林小姐${seq}`]);
    await db.query(
      `INSERT INTO registry.practitioners (id, party_id, certificate_kind, cert_year, cert_word, cert_serial, certificate_key, issued_on, valid_until, state)
       VALUES ($1, $2, 'rental_housing_manager', '112', '內授營', $3, $4, '2024-03-01', '2036-03-01', 'verified')`,
      [practitioner, party, serial, key],
    );
    await db.query(
      `INSERT INTO registry.practitioner_employments (id, practitioner_id, certificate_key, certificate_kind, entity_id, state, started_on)
       VALUES ($1, $2, $3, 'rental_housing_manager', (SELECT id FROM registry.practice_entities WHERE org_id = $4), 'verified', '2026-01-01')`,
      [employment, practitioner, key, account.orgId],
    );
  });
  return employment;
}

beforeEach(async () => {
  await pk.reset();
  practiceA = await verifiedPractice(pk, 'ov-practice-a@example.com', { name: '甲山租賃管理股份有限公司' });
  practiceB = await verifiedPractice(pk, 'ov-practice-b@example.com', { name: '乙禾物業管理股份有限公司' });
  wang = await ownerAccount(pk, 'ov-wang@example.com', '王先生');
  brother = await ownerAccount(pk, 'ov-brother@example.com', '王弟弟');
  strangerOwner = await ownerAccount(pk, 'ov-stranger@example.com', '陌生屋主');
  managerA = await seedManager(practiceA);
});

interface Registered {
  propertyId: string;
  unitId: string;
}

/** 屋主登錄一個物件並讓它成立。回傳物件 ID 與租賃單位 ID。 */
async function register(o: OwnerAccount, name: string, stage: 'verified' | 'pending_verification' | 'failed' = 'verified'): Promise<Registered> {
  asOwner(o);
  const res = await postProperty(jsonRequest('/api/properties', 'POST', sampleDraft({ name, note: `${name}的內部備註` })));
  expect(res.status).toBe(201);
  const propertyId = (await json(res)).data.id as string;
  await establishProperty(pk, o, propertyId, stage);
  // 核對中與失敗的物件不在預設的列表裡，直接讀物件列
  const rows = await withTx({ kind: 'org', orgId: o.orgId, partyId: o.partyId }, async (tx) =>
    (await tx.query<{ rental_unit_id: string }>('SELECT rental_unit_id FROM org.properties WHERE id = $1', [propertyId])).rows,
  );
  return { propertyId, unitId: rows[0].rental_unit_id };
}

/** 業者產生連結、屋主綁定並送出申請。回傳申請 ID。 */
async function sendRequest(o: OwnerAccount, practice: Account, unitIds: string[], kind: 'management' | 'master_lease' = 'management'): Promise<string> {
  asPractice(practice);
  const created = await postCreate(jsonRequest('/api/mandate-requests', 'POST', { kind }));
  expect(created.status).toBe(201);
  const data = (await json(created)).data;
  const code = (data.link_path as string).replace('/request/', '');
  const claim = await postClaim(jsonRequest('/x', 'POST', {}, { cookie: `${SESSION_COOKIE}=${o.token}` }), linkCtx(code));
  expect(claim.status).toBe(200);
  asOwner(o);
  expect((await postSubmit(jsonRequest('/x', 'POST', { unit_ids: unitIds }), ctx(data.id))).status).toBe(200);
  return data.id as string;
}

async function acceptRequest(practice: Account, id: string, manager: string): Promise<void> {
  asPractice(practice);
  expect((await postAccept(jsonRequest('/x', 'POST', { manager_employment_id: manager }), ctx(id))).status).toBe(200);
}

/** 屋主組織自己的自管租賃案件。 */
async function ownCase(o: OwnerAccount, r: Registered): Promise<string> {
  asOwner(o);
  const property = await casePropertyOf(pk.kit, r.propertyId, { orgId: o.orgId, partyId: o.partyId });
  return withTx({ kind: 'org', orgId: o.orgId, partyId: o.partyId }, (tx) =>
    createLeaseCase(tx, { orgId: o.orgId, hostRole: 'owner', businessType: 'self_managed', lessorPartyId: o.partyId, property }),
  );
}

interface ForeignCase {
  caseKind?: 'lease' | 'master_lease' | 'sublease';
  businessType?: 'managed' | 'self_managed' | null;
  state?: string;
  leaseEnd?: string | null;
  members?: Array<{ partyId: string; relation: string }>;
}

/** 別的組織主辦的案件，直接寫入，成員列也直接建立。 */
async function foreignCase(hostOrgId: string, unitId: string, o: ForeignCase = {}): Promise<string> {
  const id = newUlid();
  const caseKind = o.caseKind ?? 'lease';
  const businessType = o.businessType === undefined ? (caseKind === 'lease' ? 'managed' : null) : o.businessType;
  await pk.kit.asOwner(async (db) => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [hostOrgId]);
    await db.query(
      `INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title, rental_unit_id, term_end)
       VALUES ($1, $2, $3, $4, $5, '別組織的案件', $6, $7)`,
      [id, hostOrgId, caseKind, o.state ?? 'active', businessType, unitId, o.leaseEnd === undefined ? '2027-06-30' : o.leaseEnd],
    );
    for (const m of o.members ?? []) {
      await db.query(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation) VALUES ($1, $2, $3, $4, $5)`, [newUlid(), hostOrgId, id, m.partyId, m.relation]);
    }
    await db.query(`SELECT set_config('app.org_id', '', false)`);
  });
  // 包租案件來自已接受的申請：出租人才是屋主本人（migration 0610）
  if (caseKind === 'master_lease') await markCaseSourced(pk.kit, id);
  return id;
}

type SignerSeat = { role: 'party_a' | 'party_b' | 'practitioner'; status: 'pending' | 'signed' };

/**
 * 把案件改成簽約中，附上合約與簽署任務（直接寫入）。簽署人的姓名與 email 刻意寫成可辨認的字串，
 * 用來確認總覽事實不帶它們。回傳合約 ID。
 */
async function attachSigning(hostOrgId: string, caseId: string, signers: SignerSeat[], taskStatus: 'in_progress' | 'completed' = 'in_progress'): Promise<string> {
  const contractId = newUlid();
  const taskId = newUlid();
  await pk.kit.asOwner(async (db) => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [hostOrgId]);
    await db.query(`INSERT INTO org.contracts (id, org_id, case_id) VALUES ($1, $2, $3)`, [contractId, hostOrgId, caseId]);
    await db.query(
      `INSERT INTO org.sign_tasks (id, org_id, provider, provider_task_ref, subject_type, subject_id, status) VALUES ($1, $2, 'mock', $3, 'contract', $4, $5)`,
      [taskId, hostOrgId, `ref-${contractId}`, contractId, taskStatus],
    );
    for (const [position, seat] of signers.entries()) {
      await db.query(
        `INSERT INTO org.signers (id, org_id, sign_task_id, position, role, name, email, status, signed_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [newUlid(), hostOrgId, taskId, position, seat.role, `簽署人${position}姓名`, `signer-${position}@secret.example`, seat.status, seat.status === 'signed' ? new Date(Date.now() + 1000) : null],
      );
    }
    await db.query(ATTACH_CONTRACT_SQL, [caseId, contractId]);
    await db.query(`UPDATE org.cases SET state = 'signing' WHERE id = $1`, [caseId]);
    await db.query(`SELECT set_config('app.org_id', '', false)`);
  });
  return contractId;
}

/** 業者甲主辦、簽約中的案件，屋主是出租人。 */
async function foreignSigning(o: OwnerAccount, unitId: string, signers: SignerSeat[], caseKind: 'lease' | 'master_lease' = 'lease'): Promise<string> {
  const caseId = await foreignCase(practiceA.orgId, unitId, { caseKind, state: 'draft', members: [{ partyId: o.partyId, relation: 'lessor' }] });
  await attachSigning(practiceA.orgId, caseId, signers);
  return caseId;
}

/** 修繕紀錄，直接寫入主辦組織。reported 以外的狀態先寫 reported 再更新，符合觸發器的轉移規則。 */
async function addRepair(
  hostOrgId: string,
  caseId: string,
  unitId: string,
  o: { kind?: 'repair' | 'forwarded_to_owner'; state?: 'reported' | 'in_progress' | 'completed' | 'cancelled' } = {},
): Promise<string> {
  const id = newUlid();
  const kind = o.kind ?? 'repair';
  const state = o.state ?? 'reported';
  await pk.kit.asOwner(async (db) => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [hostOrgId]);
    await db.query(
      `INSERT INTO org.repair_records (id, org_id, case_id, record_kind, rental_unit_id, reporter_party_id, reporter_relation, description, lessor_notified_on, created_by_party_id)
       VALUES ($1, $2, $3, $4, $5, $6, 'host', $7, $8, $6)`,
      [id, hostOrgId, caseId, kind, unitId, wang.partyId, '水龍頭漏水（測試用，不得出現在總覽）', kind === 'forwarded_to_owner' ? '2026-11-01' : null],
    );
    if (state === 'in_progress') await db.query(`UPDATE org.repair_records SET state = 'in_progress', started_at = now() WHERE id = $1`, [id]);
    if (state === 'completed') {
      await db.query(`UPDATE org.repair_records SET state = 'completed', completed_on = reported_on, completed_at = now(), cost = 0, payer = 'lessor' WHERE id = $1`, [id]);
    }
    if (state === 'cancelled') await db.query(`UPDATE org.repair_records SET state = 'cancelled', cancelled_at = now() WHERE id = $1`, [id]);
    await db.query(`SELECT set_config('app.org_id', '', false)`);
  });
  return id;
}

/** 業者主辦、帶來源申請的租賃案件：先以 draft 寫入（觸發器只許 draft），再改成進行中。 */
async function sourcedCase(hostOrgId: string, unitId: string, requestId: string, lessorPartyId: string): Promise<string> {
  const id = newUlid();
  await pk.kit.asOwner(async (db) => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [hostOrgId]);
    await db.query(
      `INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title, rental_unit_id, term_end, source_request_id)
       VALUES ($1, $2, 'lease', 'draft', 'managed', '來源申請的案件', $3, '2027-06-30', $4)`,
      [id, hostOrgId, unitId, requestId],
    );
    await db.query(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation) VALUES ($1, $2, $3, $4, 'lessor')`, [newUlid(), hostOrgId, id, lessorPartyId]);
    await db.query(`UPDATE org.cases SET state = 'active' WHERE id = $1`, [id]);
    await db.query(`SELECT set_config('app.org_id', '', false)`);
  });
  return id;
}

const readFacts = (o: OwnerAccount, run: (tx: OrgTx) => Promise<OverviewFacts> = (tx) => readOwnerOverviewFacts(tx, o.orgId, NOW)) =>
  withTx({ kind: 'org', orgId: o.orgId, partyId: o.partyId }, run);

describe('屋主有兩個物件、一個自管租賃案件、一份送給甲公司的申請', () => {
  it('總覽的單位、案件與申請對得上', async () => {
    const a = await register(wang, '和平東路');
    const b = await register(wang, '文化路');
    const caseId = await ownCase(wang, a);
    const requestId = await sendRequest(wang, practiceA, [b.unitId]);

    const facts = await readFacts(wang);
    expect(facts.ownerOrgId).toBe(wang.orgId);
    expect(facts.units.map((u) => u.unitId)).toEqual([a.unitId, b.unitId]);
    expect(facts.units.every((u) => u.authority === 'verified' && u.mergedInto === null && u.coOwned === false)).toBe(true);
    // 有自己的案件而沒有未完成修繕是 0，沒有案件的單位是 null
    expect(facts.units.map((u) => u.openRepairs)).toEqual([0, null]);
    expect(facts.ownerOrgUnitIds).toEqual([a.unitId, b.unitId]);
    expect(facts.leaseCases).toHaveLength(1);
    expect(facts.leaseCases[0]).toMatchObject({ caseId, orgId: wang.orgId, unitId: a.unitId, caseKind: 'lease', businessType: 'self_managed', managerId: null });
    expect(facts.requests).toHaveLength(1);
    expect(facts.requests[0]).toMatchObject({ requestId, kind: 'management', status: 'pending_practice', practiceName: '甲山租賃管理股份有限公司', unitIds: [b.unitId] });
    expect(facts.practiceEntities).toHaveLength(1);
    expect(facts.practiceEntities[0]).toMatchObject({ legalTitle: '租賃住宅代管業者', name: '甲山租賃管理股份有限公司', status: 'verified' });
    expect(facts.mandateCases).toEqual([]);
    expect(facts.mandatorCases).toEqual([]);
    expect(facts.finance).toBe('unavailable');

    const { rows, summary } = deriveOverview(facts, '2026-11-29');
    expect(rows.map((r) => r.unitId)).toEqual([a.unitId, b.unitId]);
    const rowA = rows.find((r) => r.unitId === a.unitId)!;
    const rowB = rows.find((r) => r.unitId === b.unitId)!;
    expect(rowA.cases.map((c) => c.caseId)).toEqual([caseId]);
    expect(rowA.request).toBeNull();
    expect(rowB.leaseState).toBe('vacant');
    expect(statusPresentation('leaseState', rowB.leaseState).label).toBe(NO_OWN_CASE_LABEL);
    expect(rowB.request).toMatchObject({ requestId, status: 'pending_practice' });
    expect(summary.openRepairs).toBe(0);
    expect(summary.finance).toBe('unavailable');
    expect(deriveAttention(rows, '2026-11-29').filter((i) => ['overdue', 'collected_funds_overdue', 'deposit_settlement'].includes(i.kind))).toEqual([]);
  });

  it('業者接受之後申請的狀態是已接受', async () => {
    const b = await register(wang, '文化路');
    const requestId = await sendRequest(wang, practiceA, [b.unitId]);
    await acceptRequest(practiceA, requestId, managerA);
    const facts = await readFacts(wang);
    expect(facts.requests.map((r) => r.status)).toEqual(['accepted']);
  });

  it('待屋主確認與已收回的申請不上列', async () => {
    const b = await register(wang, '文化路');
    asPractice(practiceA);
    const created = await postCreate(jsonRequest('/api/mandate-requests', 'POST', { kind: 'management' }));
    expect(created.status).toBe(201);
    const facts = await readFacts(wang);
    expect(facts.requests).toEqual([]);
    expect(facts.units.map((u) => u.unitId)).toEqual([b.unitId]);
  });
});

describe('屋主是別的組織主辦的案件的成員', () => {
  it('lessor 讀得到案件的基本資料，業者取自已接受的申請', async () => {
    const b = await register(wang, '文化路');
    const requestId = await sendRequest(wang, practiceA, [b.unitId]);
    await acceptRequest(practiceA, requestId, managerA);
    const caseId = await foreignCase(practiceA.orgId, b.unitId, { members: [{ partyId: wang.partyId, relation: 'lessor' }] });

    const facts = await readFacts(wang);
    expect(facts.leaseCases).toHaveLength(1);
    expect(facts.leaseCases[0]).toMatchObject({ caseId, orgId: practiceA.orgId, unitId: b.unitId, caseKind: 'lease', businessType: 'managed', state: 'active', leaseEnd: '2027-06-30' });
    expect(facts.leaseCases[0].managerId).toBe(facts.practiceEntities[0].id);

    const row = deriveOverview(facts, '2026-11-29').rows[0];
    expect(row.leaseState).toBe('active');
    expect(row.manager?.name).toBe('甲山租賃管理股份有限公司');
    expect(row.href).toBe(`/owner/cases/${caseId}`);
  });

  it.each(['lessor', 'mandator'])('%s 關係讀得到', async (relation) => {
    const b = await register(wang, '文化路');
    const caseId = await foreignCase(practiceA.orgId, b.unitId, { members: [{ partyId: wang.partyId, relation }] });
    expect((await readFacts(wang)).leaseCases.map((c) => c.caseId)).toEqual([caseId]);
  });

  it('mandatary 關係：受託人是主辦組織自己的人，還是那個組織的成員才讀得到（migration 0610）', async () => {
    const b = await register(wang, '文化路');
    const caseId = await foreignCase(practiceA.orgId, b.unitId, { members: [{ partyId: wang.partyId, relation: 'mandatary' }] });
    expect((await readFacts(wang)).leaseCases).toEqual([]);
    await joinOrg(pk.kit, practiceA.orgId, wang.partyId);
    expect((await readFacts(wang)).leaseCases.map((c) => c.caseId)).toEqual([caseId]);
  });

  it('包租案件也讀得到，業務類型是 null', async () => {
    const b = await register(wang, '文化路');
    const caseId = await foreignCase(practiceA.orgId, b.unitId, { caseKind: 'master_lease', members: [{ partyId: wang.partyId, relation: 'lessor' }] });
    const [fact] = (await readFacts(wang)).leaseCases;
    expect(fact).toMatchObject({ caseId, caseKind: 'master_lease', businessType: null });
  });

  it.each([
    { name: '屋主不是成員', o: {} },
    { name: '屋主只是承租人', o: { members: [{ partyId: 'WANG', relation: 'lessee' }] } },
    { name: '屋主只是共同承租人', o: { members: [{ partyId: 'WANG', relation: 'co_lessee' }] } },
    { name: '轉租案件（屋主是 owner 關係）', o: { caseKind: 'sublease' as const, businessType: null, members: [{ partyId: 'WANG', relation: 'owner' }] } },
    { name: '已結案', o: { state: 'closed', members: [{ partyId: 'WANG', relation: 'lessor' }] } },
    { name: '已放棄', o: { state: 'aborted', members: [{ partyId: 'WANG', relation: 'lessor' }] } },
  ])('$name：不進總覽', async ({ o }) => {
    const b = await register(wang, '文化路');
    const members = (o as ForeignCase).members?.map((m) => ({ ...m, partyId: m.partyId === 'WANG' ? wang.partyId : m.partyId }));
    await foreignCase(practiceA.orgId, b.unitId, { ...(o as ForeignCase), members });
    expect((await readFacts(wang)).leaseCases).toEqual([]);
  });

  it('案件在屋主沒有物件的單位上：事實讀得到，但總覽不列沒有單位資料的列', async () => {
    const other = await register(strangerOwner, '別人的房子');
    await foreignCase(practiceA.orgId, other.unitId, { members: [{ partyId: wang.partyId, relation: 'lessor' }] });
    const facts = await readFacts(wang);
    expect(facts.units).toEqual([]);
    expect(deriveOverview(facts, '2026-11-29').rows).toEqual([]);
  });
});

describe('MIL-102 未完成修繕數', () => {
  it('自管案件：已報修與處理中算，已完成、已取消與轉知屋主的紀錄不算', async () => {
    const a = await register(wang, '和平東路');
    const caseId = await ownCase(wang, a);
    await addRepair(wang.orgId, caseId, a.unitId, { state: 'reported' });
    await addRepair(wang.orgId, caseId, a.unitId, { state: 'in_progress' });
    await addRepair(wang.orgId, caseId, a.unitId, { state: 'completed' });
    await addRepair(wang.orgId, caseId, a.unitId, { state: 'cancelled' });
    await addRepair(wang.orgId, caseId, a.unitId, { kind: 'forwarded_to_owner' });
    const facts = await readFacts(wang);
    expect(facts.units[0].openRepairs).toBe(2);
    const { rows, summary } = deriveOverview(facts, '2026-11-29');
    expect(rows[0].openRepairs).toBe(2);
    expect(summary.openRepairs).toBe(2);
  });

  it('讀得到案件而沒有未完成修繕是 0，沒有任何案件的單位是 null', async () => {
    const a = await register(wang, '和平東路');
    const b = await register(wang, '文化路');
    await ownCase(wang, a);
    const facts = await readFacts(wang);
    expect(facts.units.map((u) => [u.unitId, u.openRepairs])).toEqual([
      [a.unitId, 0],
      [b.unitId, null],
    ]);
  });

  it('別組織主辦的案件：屋主是 lessor 才讀得到修繕', async () => {
    const a = await register(wang, '和平東路');
    const b = await register(wang, '文化路');
    const asLessor = await foreignCase(practiceA.orgId, a.unitId, { members: [{ partyId: wang.partyId, relation: 'lessor' }] });
    const asMandator = await foreignCase(practiceA.orgId, b.unitId, { members: [{ partyId: wang.partyId, relation: 'mandator' }] });
    await addRepair(practiceA.orgId, asLessor, a.unitId);
    await addRepair(practiceA.orgId, asLessor, a.unitId, { state: 'in_progress' });
    await addRepair(practiceA.orgId, asMandator, b.unitId);
    const facts = await readFacts(wang);
    // 屋主讀得到 b 的案件（mandator），但讀不到它的修繕：是 null，不是 0
    expect(facts.leaseCases.map((c) => c.caseId).sort()).toEqual([asLessor, asMandator].sort());
    expect(facts.units.map((u) => [u.unitId, u.openRepairs])).toEqual([
      [a.unitId, 2],
      [b.unitId, null],
    ]);
  });

  it('合併的單位上的案件，修繕數算在代表單位', async () => {
    const first = await register(wang, '甲號');
    const second = await register(wang, '乙號');
    await pk.kit.asOwner((db) => db.query(`UPDATE registry.rental_units SET merged_into_id = $1 WHERE id = $2`, [first.unitId, second.unitId]));
    const c1 = await ownCase(wang, first);
    const c2 = await foreignCase(practiceA.orgId, second.unitId, { members: [{ partyId: wang.partyId, relation: 'lessor' }] });
    await addRepair(wang.orgId, c1, first.unitId);
    await addRepair(practiceA.orgId, c2, second.unitId);
    await addRepair(practiceA.orgId, c2, second.unitId, { state: 'in_progress' });
    const facts = await readFacts(wang);
    expect(facts.units.map((u) => [u.unitId, u.mergedInto, u.openRepairs])).toEqual([
      [first.unitId, null, 3],
      [second.unitId, first.unitId, null],
    ]);
  });

  it('報修內容不進事實', async () => {
    const a = await register(wang, '和平東路');
    const caseId = await ownCase(wang, a);
    await addRepair(wang.orgId, caseId, a.unitId);
    expect(JSON.stringify(await readFacts(wang))).not.toContain('水龍頭');
  });
});

describe('MIL-102 簽署進度', () => {
  const sessionOf = (o: OwnerAccount) => ({ partyId: o.partyId, ownerOrgId: o.orgId, displayName: '王先生' });
  const source = createPgOverviewSource(() => NOW);
  const awaiting = async (o: OwnerAccount) => {
    asOwner(o);
    return (await source.load(sessionOf(o))).leaseCases.map((c) => c.awaitingSigner);
  };
  const signPosition = (orgId: string, contractId: string, position: number) =>
    pk.kit.asOwner(async (db) => {
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [orgId]);
      await db.query(`UPDATE org.signers SET status = 'signed', signed_at = now() WHERE position = $2 AND sign_task_id = (SELECT id FROM org.sign_tasks WHERE subject_id = $1)`, [contractId, position]);
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    });

  it('屋主自己組織的案件：三位簽署人依序輪到承租人、出租人、執業人員', async () => {
    const a = await register(wang, '和平東路');
    const caseId = await ownCase(wang, a);
    const contractId = await attachSigning(wang.orgId, caseId, [
      { role: 'party_b', status: 'pending' },
      { role: 'party_a', status: 'pending' },
      { role: 'practitioner', status: 'pending' },
    ]);
    expect(await awaiting(wang)).toEqual(['承租人']);
    await signPosition(wang.orgId, contractId, 0);
    expect(await awaiting(wang)).toEqual(['出租人']);
    await signPosition(wang.orgId, contractId, 1);
    expect(await awaiting(wang)).toEqual(['執業人員']);

    asOwner(wang);
    const { rows } = deriveOverview(await source.load(sessionOf(wang)), '2026-11-29');
    expect(rows[0].leaseState).toBe('signing');
    expect(rows[0].awaitingSigner).toBe('執業人員');
  });

  it('別組織主辦的租賃案件：屋主是 lessor 讀得到目前輪到的角色', async () => {
    const b = await register(wang, '文化路');
    await foreignSigning(wang, b.unitId, [
      { role: 'party_b', status: 'signed' },
      { role: 'party_a', status: 'pending' },
      { role: 'practitioner', status: 'pending' },
    ]);
    expect(await awaiting(wang)).toEqual(['出租人']);
  });

  it('別組織主辦的包租案件：乙方是包租業', async () => {
    const b = await register(wang, '文化路');
    await foreignSigning(
      wang,
      b.unitId,
      [
        { role: 'party_b', status: 'pending' },
        { role: 'party_a', status: 'pending' },
      ],
      'master_lease',
    );
    expect(await awaiting(wang)).toEqual(['包租業']);
  });

  it('簽署任務已完成、案件不在簽約中、沒有簽署任務：維持 null', async () => {
    const b = await register(wang, '文化路');
    const c = await register(wang, '中山路');
    const d = await register(wang, '信義路');
    const done = await foreignCase(practiceA.orgId, b.unitId, { state: 'draft', members: [{ partyId: wang.partyId, relation: 'lessor' }] });
    await attachSigning(practiceA.orgId, done, [{ role: 'party_b', status: 'signed' }], 'completed');
    await foreignCase(practiceA.orgId, c.unitId, { state: 'active', members: [{ partyId: wang.partyId, relation: 'lessor' }] });
    const own = await ownCase(wang, d);
    await pk.kit.asOwner(async (db) => {
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [wang.orgId]);
      await db.query(`UPDATE org.cases SET state = 'signing' WHERE id = $1`, [own]);
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    });
    expect(await awaiting(wang)).toEqual([null, null, null]);
  });

  it('事實不帶簽署人的姓名與 email', async () => {
    const a = await register(wang, '和平東路');
    const b = await register(wang, '文化路');
    const own = await ownCase(wang, a);
    await attachSigning(wang.orgId, own, [{ role: 'party_b', status: 'pending' }]);
    await foreignSigning(wang, b.unitId, [{ role: 'party_b', status: 'pending' }]);
    asOwner(wang);
    const text = JSON.stringify(await source.load(sessionOf(wang)));
    expect(text).not.toContain('secret.example');
    expect(text).not.toContain('簽署人0姓名');
  });

  it('屋主只是承租人的案件不進事實，它的簽署任務也讀不到', async () => {
    const b = await register(wang, '文化路');
    const caseId = await foreignCase(practiceA.orgId, b.unitId, { state: 'draft', members: [{ partyId: wang.partyId, relation: 'lessee' }] });
    await attachSigning(practiceA.orgId, caseId, [{ role: 'party_b', status: 'pending' }]);
    asOwner(wang);
    expect((await source.load(sessionOf(wang))).leaseCases).toEqual([]);
  });

  it('withOwnOrgSigningProgress：沒有簽約中的屋主案件時原樣回傳', async () => {
    const facts = await readFacts(wang);
    expect(await withOwnOrgSigningProgress(facts)).toBe(facts);
  });

  it.each([
    ['party_a', 'lease', '出租人'],
    ['party_b', 'lease', '承租人'],
    ['practitioner', 'lease', '執業人員'],
    ['party_a', 'master_lease', '出租人'],
    ['party_b', 'master_lease', '包租業'],
    ['practitioner', 'master_lease', '執業人員'],
  ] as const)('席位 %s 在 %s 案件顯示成 %s', (role, caseKind, title) => {
    expect(awaitingSignerTitle(role, caseKind)).toBe(title);
  });
});

describe('MIL-102 共有標示', () => {
  async function registerCoOwned(o: OwnerAccount, name: string, anchorKey = nextAnchorKey(), roster = twoHalves(1)) {
    asOwner(o);
    const propertyId = await createPropertyAt(pk.kit, 'verified', { name, orgId: o.orgId, partyId: o.partyId, roster, anchorKey });
    const rows = await withTx({ kind: 'org', orgId: o.orgId, partyId: o.partyId }, async (tx) =>
      (await tx.query<{ rental_unit_id: string }>('SELECT rental_unit_id FROM org.properties WHERE id = $1', [propertyId])).rows,
    );
    return { propertyId, unitId: rows[0].rental_unit_id, anchorKey };
  }

  it('所有權部有多列是共有，單獨所有與沒有記錄所有權部不是', async () => {
    const shared = await registerCoOwned(wang, '共有的房子');
    const sole = await register(wang, '單獨的房子');
    const facts = await readFacts(wang);
    expect(Object.fromEntries(facts.units.map((u) => [u.unitId, u.coOwned]))).toEqual({ [shared.unitId]: true, [sole.unitId]: false });
    const rows = deriveOverview(facts, '2026-11-29').rows;
    expect(Object.fromEntries(rows.map((r) => [r.unitId, r.coOwned]))).toEqual({ [shared.unitId]: true, [sole.unitId]: false });
  });

  it('物件還沒核對：呼叫者沒有已核對的節點，0 列，不是共有', async () => {
    const pending = await register(wang, '待核對', 'pending_verification');
    expect((await readFacts(wang)).units.map((u) => [u.unitId, u.coOwned])).toEqual([[pending.unitId, false]]);
  });

  it('弟弟加入共有的前後，王先生的回應逐位元相同', async () => {
    const shared = await registerCoOwned(wang, '共有的房子');
    const before = JSON.stringify(await readFacts(wang));
    await registerCoOwned(brother, '弟弟的物件', shared.anchorKey, twoHalves(2));
    // 所有權部的列數在王先生通過核對時就記下了，弟弟加不加入都不影響
    expect(JSON.stringify(await readFacts(wang))).toBe(before);
    expect((await readFacts(brother)).units.map((u) => u.coOwned)).toEqual([true]);
  });

  it('共有的單位，弟弟的案件不進王先生的總覽', async () => {
    const shared = await registerCoOwned(wang, '共有的房子');
    const mine = await registerCoOwned(brother, '弟弟的物件', shared.anchorKey, twoHalves(2));
    const before = JSON.stringify(await readFacts(wang));
    await foreignCase(practiceB.orgId, mine.unitId, { members: [{ partyId: brother.partyId, relation: 'lessor' }] });
    expect(JSON.stringify(await readFacts(wang))).toBe(before);
  });

  it('合併的單位：同一個存續單位有一列是共有，代表列就是共有', async () => {
    const plain = await register(wang, '甲號');
    const shared = await registerCoOwned(wang, '乙號');
    await pk.kit.asOwner((db) => db.query(`UPDATE registry.rental_units SET merged_into_id = $1 WHERE id = $2`, [plain.unitId, shared.unitId]));
    const facts = await readFacts(wang);
    expect(facts.units.find((u) => u.unitId === plain.unitId)).toMatchObject({ mergedInto: null, coOwned: true });
  });
});

describe('MIL-102 權源與執業主體', () => {
  it('物件待核對、核對失敗、已核對、所有權人已變更各是 pending、failed、verified、expired', async () => {
    const pending = await register(wang, '待核對', 'pending_verification');
    const verified = await register(wang, '已核對');
    const lapsed = await register(wang, '已變更');
    asOwner(wang);
    await lapseOwnership(pk.kit, lapsed.propertyId, { orgId: wang.orgId, partyId: wang.partyId });
    const facts = await readFacts(wang);
    expect(facts.units.map((u) => [u.unitId, u.authority])).toEqual([
      [pending.unitId, 'pending'],
      [verified.unitId, 'verified'],
      [lapsed.unitId, 'expired'],
    ]);
    const { rows } = deriveOverview(facts, '2026-11-29');
    const flagged = deriveAttention(rows, '2026-11-29').map((i) => i.unitId);
    expect(flagged).toContain(pending.unitId);
    expect(flagged).toContain(lapsed.unitId);
    expect(flagged).not.toContain(verified.unitId);
  });

  it('業者的業別驗證失效：標章 revoked，頁首列出受影響的單位數', async () => {
    const b = await register(wang, '文化路');
    const c = await register(wang, '中山路');
    const requestId = await sendRequest(wang, practiceA, [b.unitId]);
    await acceptRequest(practiceA, requestId, managerA);
    await foreignCase(practiceA.orgId, b.unitId, { members: [{ partyId: wang.partyId, relation: 'lessor' }] });
    await sendRequest(wang, practiceB, [c.unitId]);

    expect((await readFacts(wang)).practiceEntities.map((p) => p.status)).toEqual(['verified', 'verified']);

    await pk.kit.asOwner((db) =>
      db.query(
        `UPDATE registry.practice_licenses SET state = 'lapsed', updated_at = now()
          WHERE kind = 'management' AND entity_id = (SELECT id FROM registry.practice_entities WHERE org_id = $1)`,
        [practiceA.orgId],
      ),
    );
    const facts = await readFacts(wang);
    expect(facts.practiceEntities.filter((p) => p.status === 'revoked').map((p) => p.name)).toEqual(['甲山租賃管理股份有限公司']);
    const { summary, rows } = deriveOverview(facts, '2026-11-29');
    expect(summary.revokedManagers.map((r) => [r.manager.name, r.unitCount])).toEqual([['甲山租賃管理股份有限公司', 1]]);
    expect(rows.find((r) => r.unitId === b.unitId)?.manager?.status).toBe('revoked');
  });
});

describe('MIL-102 案件對到哪一家業者', () => {
  it('先後有兩家業者在同一個單位：案件帶來源申請時對到來源申請的業者，不看哪一份比較新', async () => {
    const b = await register(wang, '文化路');
    const reqA = await sendRequest(wang, practiceA, [b.unitId]);
    await acceptRequest(practiceA, reqA, managerA);
    const sourced = await sourcedCase(practiceA.orgId, b.unitId, reqA, wang.partyId);
    // 甲公司的申請結束，屋主改委託乙公司，乙公司的申請已接受
    asOwner(wang);
    expect((await postEnd(jsonRequest('/x', 'POST'), ctx(reqA))).status).toBe(200);
    const reqB = await sendRequest(wang, practiceB, [b.unitId]);
    await acceptRequest(practiceB, reqB, await seedManager(practiceB));
    // 沒有來源申請的舊案件：舊規則取最新已接受的（乙公司）
    const legacy = await foreignCase(practiceA.orgId, b.unitId, { members: [{ partyId: wang.partyId, relation: 'lessor' }] });

    const facts = await readFacts(wang);
    const entityOf = (name: string) => facts.practiceEntities.find((p) => p.name === name)!.id;
    expect(facts.requests.map((r) => r.status).sort()).toEqual(['accepted', 'ended']);
    expect(facts.leaseCases.find((c) => c.caseId === sourced)?.managerId).toBe(entityOf('甲山租賃管理股份有限公司'));
    expect(facts.leaseCases.find((c) => c.caseId === legacy)?.managerId).toBe(entityOf('乙禾物業管理股份有限公司'));
  });

  it('來源申請已結束，案件仍對到那家業者', async () => {
    const b = await register(wang, '文化路');
    const reqA = await sendRequest(wang, practiceA, [b.unitId]);
    await acceptRequest(practiceA, reqA, managerA);
    const sourced = await sourcedCase(practiceA.orgId, b.unitId, reqA, wang.partyId);
    asOwner(wang);
    expect((await postEnd(jsonRequest('/x', 'POST'), ctx(reqA))).status).toBe(200);
    const facts = await readFacts(wang);
    expect(facts.requests.map((r) => r.status)).toEqual(['ended']);
    expect(facts.leaseCases.find((c) => c.caseId === sourced)?.managerId).toBe(facts.practiceEntities[0].id);
  });

  it('來源申請不進事實', async () => {
    const b = await register(wang, '文化路');
    const reqA = await sendRequest(wang, practiceA, [b.unitId]);
    await acceptRequest(practiceA, reqA, managerA);
    await sourcedCase(practiceA.orgId, b.unitId, reqA, wang.partyId);
    expect(JSON.stringify(await readFacts(wang))).not.toMatch(/source_?request/i);
  });
});

describe('不洩漏：別的組織與別的共有人', () => {
  it('弟弟建案件與送申請的前後，王先生的總覽回應逐位元相同', async () => {
    const a = await register(wang, '和平東路');
    await ownCase(wang, a);
    const b = await register(wang, '文化路');
    await sendRequest(wang, practiceA, [b.unitId]);
    const before = JSON.stringify(await readFacts(wang));

    // 弟弟：自己的物件、自己的案件、送給乙公司的申請，另外在王先生的單位上也有一個案件（共有單位）
    const mine = await register(brother, '弟弟的房子');
    await ownCase(brother, mine);
    await sendRequest(brother, practiceB, [mine.unitId]);
    const brotherOnA = await foreignCase(brother.orgId, a.unitId, { members: [{ partyId: brother.partyId, relation: 'lessor' }] });
    const brotherOnB = await foreignCase(practiceB.orgId, b.unitId, { members: [{ partyId: brother.partyId, relation: 'lessor' }] });
    // 弟弟的案件上有修繕與簽署任務：王先生的修繕數、簽署角色與業者都不受影響
    await addRepair(brother.orgId, brotherOnA, a.unitId);
    await addRepair(practiceB.orgId, brotherOnB, b.unitId);
    await attachSigning(brother.orgId, brotherOnA, [{ role: 'party_a', status: 'pending' }]);
    await attachSigning(practiceB.orgId, brotherOnB, [{ role: 'party_b', status: 'pending' }]);

    expect(JSON.stringify(await readFacts(wang))).toBe(before);
  });

  it('弟弟的總覽也看不到王先生的案件、申請與業者', async () => {
    const a = await register(wang, '和平東路');
    await ownCase(wang, a);
    await sendRequest(wang, practiceA, [a.unitId]);
    const mine = await register(brother, '弟弟的房子');
    const facts = await readFacts(brother);
    expect(facts.units.map((u) => u.unitId)).toEqual([mine.unitId]);
    expect(facts.leaseCases).toEqual([]);
    expect(facts.requests).toEqual([]);
    expect(facts.practiceEntities).toEqual([]);
  });

  it('別的組織的案件讀不到：沒有任何物件的屋主什麼都沒有', async () => {
    const a = await register(wang, '和平東路');
    await ownCase(wang, a);
    await foreignCase(practiceA.orgId, a.unitId, { members: [{ partyId: wang.partyId, relation: 'lessor' }] });
    const facts = await readFacts(strangerOwner);
    expect(facts).toMatchObject({ units: [], ownerOrgUnitIds: [], leaseCases: [], requests: [], practiceEntities: [], mandateCases: [], mandatorCases: [] });
  });
});

describe('沒有任何物件的屋主', () => {
  it('回空的結果，不出錯', async () => {
    const facts = await readFacts(wang);
    expect(facts.units).toEqual([]);
    expect(facts.leaseCases).toEqual([]);
    const overview = deriveOverview(facts, '2026-11-29');
    expect(overview.rows).toEqual([]);
    expect(overview.summary.openRepairs).toBeNull();
  });
});

describe('查詢數', () => {
  async function countedQueries(o: OwnerAccount): Promise<number> {
    let count = 0;
    await readFacts(o, (tx) => {
      const counted = new Proxy(tx, {
        get(target, prop, receiver) {
          if (prop === 'query') {
            return (...args: Parameters<OrgTx['query']>) => {
              count += 1;
              return target.query(...args);
            };
          }
          return Reflect.get(target, prop, receiver);
        },
      });
      return readOwnerOverviewFacts(counted, o.orgId, NOW);
    });
    return count;
  }

  it('查詢數不隨單位數與案件數增加', async () => {
    await register(wang, '一號');
    const few = await countedQueries(wang);
    for (let i = 0; i < 4; i += 1) {
      const r = await register(wang, `加蓋 ${i}`);
      await ownCase(wang, r);
    }
    const many = await countedQueries(wang);
    expect(many).toBe(few);
    // 物件列表 5 次（含設備，由動產推導）、存續單位分組 1 次、所有權部列數 1 次、申請 1 次、案件 1 次（含未完成修繕數）、委託管理案件 1 次（MIL-252）
    expect(many).toBe(10);
  });

  it('別的組織主辦、簽約中的案件多 1 次（簽署席位），再多案件與單位也還是 1 次', async () => {
    const a = await register(wang, '一號');
    const base = await countedQueries(wang);
    await foreignSigning(wang, a.unitId, [{ role: 'party_b', status: 'pending' }]);
    expect(await countedQueries(wang)).toBe(base + 1);
    for (let i = 0; i < 3; i += 1) {
      const r = await register(wang, `加蓋 ${i}`);
      await foreignSigning(wang, r.unitId, [{ role: 'party_a', status: 'pending' }]);
    }
    expect(await countedQueries(wang)).toBe(base + 1);
  });
});

describe('合併的單位', () => {
  it('指向同一個存續單位的單位，後建立的列指向先建立的列', async () => {
    const first = await register(wang, '甲號');
    const second = await register(wang, '乙號');
    await pk.kit.asOwner((db) => db.query(`UPDATE registry.rental_units SET merged_into_id = $1 WHERE id = $2`, [first.unitId, second.unitId]));
    const facts = await readFacts(wang);
    expect(facts.units.map((u) => [u.unitId, u.mergedInto])).toEqual([
      [first.unitId, null],
      [second.unitId, first.unitId],
    ]);
    expect(deriveOverview(facts, '2026-11-29').rows.map((r) => r.unitId)).toEqual([first.unitId]);
  });
});

describe('createPgOverviewSource', () => {
  const sessionOf = (o: OwnerAccount) => ({ partyId: o.partyId, ownerOrgId: o.orgId, displayName: '王先生' });
  const source = createPgOverviewSource(() => NOW);

  it('身分與請求脈絡一致時讀出事實', async () => {
    const a = await register(wang, '和平東路');
    asOwner(wang);
    const facts = await source.load(sessionOf(wang));
    expect(facts.units.map((u) => u.unitId)).toEqual([a.unitId]);
    expect(facts.asOf).toBe(NOW.toISOString());
  });

  it('session 的組織與請求脈絡不同：丟錯，不讀任何資料', async () => {
    await register(wang, '和平東路');
    asOwner(brother);
    await expect(source.load(sessionOf(wang))).rejects.toThrow('不一致');
  });

  it('請求脈絡是業者：丟錯', async () => {
    asPractice(practiceA);
    await expect(source.load(sessionOf(wang))).rejects.toThrow('不一致');
  });
});

describe('純函式', () => {
  it.each([
    { stage: 'property', status: 'verified', expected: 'verified' },
    { stage: 'ownership_changed', status: 'pending_verification', expected: 'expired' },
    { stage: 'registration', status: 'pending_verification', expected: 'pending' },
    { stage: 'registration', status: 'failed', expected: 'failed' },
  ] as const)('階段 $stage 與核對 $status 是 $expected', ({ stage, status, expected }) => {
    expect(authorityOfProperty({ stage, verification_status: status })).toBe(expected);
  });

  it.each([
    ['pending_owner', null],
    ['withdrawn', null],
    ['pending_practice', 'pending_practice'],
    ['accepted', 'accepted'],
    ['completed', 'completed'],
    ['declined', 'declined'],
    ['ended', 'ended'],
    ['expired', 'expired'],
  ] as const)('申請狀態 %s 顯示成 %s', (status, expected) => {
    expect(overviewRequestStatus(status)).toBe(expected);
  });

  it('業者的業別不在已驗證清單時視為失效', () => {
    const base = { tax_id: '12345678', practice_name: '甲山', kind: 'management' as const };
    expect(practiceEntityOf({ ...base, verified_kinds: ['management'] }).status).toBe('verified');
    expect(practiceEntityOf({ ...base, verified_kinds: ['master_lease'] }).status).toBe('revoked');
    expect(practiceEntityOf({ ...base, verified_kinds: [] }).legalTitle).toBe('租賃住宅代管業者');
    expect(practiceEntityOf({ ...base, kind: 'master_lease', verified_kinds: [] }).legalTitle).toBe('租賃住宅包租業者');
  });
});
