import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as postClaim } from '@/app/api/mandate-requests/link/[code]/claim/route';
import { POST as postAccept } from '@/app/api/mandate-requests/[id]/accept/route';
import { POST as postSubmit } from '@/app/api/mandate-requests/[id]/submit/route';
import { POST as postCreate } from '@/app/api/mandate-requests/route';
import { GET as getPropertiesRoute, POST as postProperty } from '@/app/api/properties/route';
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
  createPgOverviewSource,
  overviewRequestStatus,
  practiceEntityOf,
  readOwnerOverviewFacts,
} from '@/lib/owner-overview-pg-source';
import { casePropertyOf } from '@/lib/ownership/test-kit';
import { withTx } from '@/lib/pg/database';
import type { OrgTx } from '@/lib/pg/with-tx';
import { newUlid } from '@/lib/pg/ulid';
import { NO_OWN_CASE_LABEL } from '@/lib/owner-overview-messages';
import { statusPresentation } from '@/lib/status-presentation';

// MIL-99 資料段：屋主資產總覽的真實資料來源。用真的 migration 與 PGlite 的 app_rw 連線，RLS 生效。
// 安全核心：總覽只讀屋主自己組織的物件、自己組織主辦或自己是成員的案件、自己送出的申請。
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

const NOW = new Date('2026-11-29T04:00:00Z');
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
async function register(o: OwnerAccount, name: string): Promise<Registered> {
  asOwner(o);
  const res = await postProperty(jsonRequest('/api/properties', 'POST', sampleDraft({ name, note: `${name}的內部備註` })));
  expect(res.status).toBe(201);
  const propertyId = (await json(res)).data.id as string;
  await establishProperty(pk, o, propertyId);
  asOwner(o);
  const list = (await json(await getPropertiesRoute(new NextRequest('http://localhost/api/properties')))).data as Array<{ id: string; rental_unit_id: string }>;
  return { propertyId, unitId: list.find((p) => p.id === propertyId)!.rental_unit_id };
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
    createLeaseCase(tx, { orgId: o.orgId, orgKind: 'owner', businessType: 'self_managed', lessorPartyId: o.partyId, property }),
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
      `INSERT INTO org.cases (id, org_id, kind, case_kind, state, business_type, title, rental_unit_id, lease_end)
       VALUES ($1, $2, 'lease', $3, $4, $5, '別組織的案件', $6, $7)`,
      [id, hostOrgId, caseKind, o.state ?? 'active', businessType, unitId, o.leaseEnd === undefined ? '2027-06-30' : o.leaseEnd],
    );
    for (const m of o.members ?? []) {
      await db.query(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation) VALUES ($1, $2, $3, $4, $5)`, [newUlid(), hostOrgId, id, m.partyId, m.relation]);
    }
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
    expect(facts.units.every((u) => u.authority === 'verified' && u.mergedInto === null && u.openRepairs === null)).toBe(true);
    expect(facts.ownerOrgUnitIds).toEqual([a.unitId, b.unitId]);
    expect(facts.leaseCases).toHaveLength(1);
    expect(facts.leaseCases[0]).toMatchObject({ caseId, orgId: wang.orgId, unitId: a.unitId, caseKind: 'lease', businessType: 'self_managed', managerId: null });
    expect(facts.requests).toHaveLength(1);
    expect(facts.requests[0]).toMatchObject({ requestId, kind: 'management', status: 'pending_practice', practiceName: '甲山租賃管理股份有限公司', unitIds: [b.unitId] });
    expect(facts.practiceEntities).toHaveLength(1);
    expect(facts.practiceEntities[0]).toMatchObject({ legalTitle: '租賃住宅代管業者', name: '甲山租賃管理股份有限公司', status: 'verified' });
    expect(facts.mandateCases).toEqual([]);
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
    expect(summary.openRepairs).toBeNull();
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

  it.each(['lessor', 'mandator', 'mandatary'])('%s 關係讀得到', async (relation) => {
    const b = await register(wang, '文化路');
    const caseId = await foreignCase(practiceA.orgId, b.unitId, { members: [{ partyId: wang.partyId, relation }] });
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
    await foreignCase(brother.orgId, a.unitId, { members: [{ partyId: brother.partyId, relation: 'lessor' }] });
    await foreignCase(practiceB.orgId, b.unitId, { members: [{ partyId: brother.partyId, relation: 'lessor' }] });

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
    expect(facts).toMatchObject({ units: [], ownerOrgUnitIds: [], leaseCases: [], requests: [], practiceEntities: [], mandateCases: [] });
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
    // 物件列表 4 次、存續單位分組 1 次、申請 1 次、案件 1 次
    expect(many).toBe(7);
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
