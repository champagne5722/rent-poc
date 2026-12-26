import { NextRequest } from 'next/server';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createContract, getContract, setDraftSigningMethod, setReviewDelivery } from '@/lib/contracts';
import { withTx } from '@/lib/pg/database';
import type { OrgTx } from '@/lib/pg/with-tx';
import { actAsContext, TEST_PARTY_ID, TEST_USER_ID } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import { createLivePracticeRegistry, registerLivePracticeRegistry, requestOrgRunner } from '@/lib/practice-registry';
import { setupLiveKit, type LiveKit } from '@/lib/practice-registry/live-test-kit';
import { ensureTestCase } from '@/lib/practitioner-assignment/case-seat-test-kit';
import { getAssignments } from '@/lib/practitioner-assignment/repository';
import { NOT_OWN_ASSIGNMENT, NOT_OWN_PARTY_SIGNER, NOT_OWN_PRACTITIONER } from '@/lib/practitioner-assignment/service';
import type { ContractFields } from '@/lib/types';
import { contractAsSent } from '@/lib/contracts/send-check';
import { OPERATOR_REPRESENTATIVE_LABEL } from '@/lib/contract-types/lease-family';
import { REVIEW_NOT_DELIVERED_CODE, REVIEW_PERIOD_OPEN_CODE, taipeiDateOf } from '@/lib/review-period';
import { POST as recordDelivery } from '../review-delivery/route';
import { PUT as saveDraftRoute } from '../route';
import { GET as sendCheck } from '../send-check/route';
import { GET, PUT } from './route';

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

/** 改派時依序做了什麼。鎖的順序固定是經手紀錄（授權時取）、合約，和換手相同，相反就會互等（#1594）。 */
const steps = vi.hoisted((): string[] => []);
vi.mock('@/lib/authorize', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/authorize')>();
  return { ...actual, authorize: (...args: Parameters<typeof actual.authorize>) => (steps.push(`授權 ${args[1]}`), actual.authorize(...args)) };
});
vi.mock('@/lib/contracts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/contracts')>();
  return { ...actual, lockCaseDrafts: (...args: Parameters<typeof actual.lockCaseDrafts>) => (steps.push('鎖合約'), actual.lockCaseDrafts(...args)) };
});

// MIL-200 滲透測試（票面第 13 條）：任何組織都只能指派自己組織的人，查別的組織的人，回應與查無資料相同。
// 用真實 adapter：登錄資料是 live-test-kit 的世界（北辰、雲頂、星河各有自己的組織），經 route 的公開回應觀察。
// 世界裡的專任管理人員陳怡君是北辰的人。雲頂（經紀業）與擁有者組織都是「別人」。

let live: LiveKit;
beforeAll(async () => {
  live = await setupLiveKit();
});
afterAll(async () => {
  registerLivePracticeRegistry(null);
  await live?.close();
});
afterEach(() => undefined);

const SLOT = 'lease.master_lease.practitioner';
const MASTER_LEASE_FIELDS = {
  routing: { caseKind: 'sublease', brokerMediated: false },
  landlordName: '',
  landlordEmail: '',
  tenantName: '王租客',
  tenantEmail: 'tenant@example.com',
} as unknown as ContractFields;

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const get = (id: string) => GET(new NextRequest('http://localhost/api/contracts/x/practitioners'), ctx(id));
const put = (id: string, assignments: unknown) =>
  PUT(new NextRequest('http://localhost/api/contracts/x/practitioners', { method: 'PUT', body: JSON.stringify({ assignments }) }), ctx(id));
const snap = async (res: Response) => ({ status: res.status, body: await res.text() });

function actAsOrg(orgId: string, orgKind: 'owner' | 'practice'): void {
  // 執行器只解析一次請求脈絡，換組織就要換一個新的 adapter
  registerLivePracticeRegistry(createLivePracticeRegistry({ run: requestOrgRunner() }));
  actAsContext({ kind: 'org', orgId, hasPracticeEntity: orgKind === 'practice', userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role: 'admin', requestId: 'test' });
}

/** 在某個組織下建一份草稿合約，分流條件是轉租，掛在一個轉租案件下。 */
async function draftIn(orgId: string): Promise<string> {
  return withTx({ kind: 'org', orgId }, async (tx) => {
    const id = await createContract(tx, { property_id: null, contract_type: 'sublease', fields: MASTER_LEASE_FIELDS });
    await ensureTestCase(tx, id);
    return id;
  });
}

const beichen = () => live.world.beichen;
const assignment = (over: Record<string, unknown>) => ({
  slot: SLOT,
  entityId: beichen().entityId,
  practitionerId: live.world.chen.employmentId,
  partySignerId: beichen().people.wang.membershipId,
  ...over,
});

/** 北辰的人員資料不得出現在別的組織收到的任何回應：名稱、ID、email。 */
function beichenLeaks(text: string): string[] {
  const w = live.world;
  const needles: Array<[string, string]> = [
    ['北辰的名稱', '北辰'],
    ['北辰的執業主體 ID', w.beichen.entityId],
    ['北辰的組織 ID', w.beichen.orgId],
    ['陳怡君的任職 ID', w.chen.employmentId],
    ['陳怡君', '陳怡君'],
    ['王建國', '王建國'],
    ['陳怡君的 email', w.beichen.people.chen.email],
    ['王建國的 email', w.beichen.people.wang.email],
    ['王建國的成員 ID', w.beichen.people.wang.membershipId],
  ];
  return needles.filter(([, value]) => text.includes(value)).map(([label]) => label);
}

describe('GET：選項只列自家組織的人，不含 email', () => {
  it.each([
    ['雲頂（別的執業主體組織）', () => live.world.yunding.orgId, 'practice'],
    ['星河（別的執業主體組織）', () => live.world.xinghe.orgId, 'practice'],
    ['擁有者組織', () => live.world.unrelatedOrgId, 'owner'],
    ['有草稿合約的擁有者組織', () => live.world.selectingOrgId, 'owner'],
  ] as const)('%s 讀不到北辰的任何資料', async (_label, orgOf, kind) => {
    const orgId = orgOf();
    actAsOrg(orgId, kind);
    const id = await draftIn(orgId);
    const res = await get(id);
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(beichenLeaks(text)).toEqual([]);
    const body = JSON.parse(text) as { data: { options: { seats: Array<{ entities: Array<{ id: string }> }> } } };
    for (const seat of body.data.options.seats) expect(seat.entities.map((e) => e.id)).not.toContain(beichen().entityId);
  });

  it('自家組織：看得到自己的人，只有姓名，整個回應沒有任何 email', async () => {
    actAsOrg(beichen().orgId, 'practice');
    const id = await draftIn(beichen().orgId);
    const text = await (await get(id)).text();
    const options = (JSON.parse(text) as { data: { options: { seats: Array<{ entities: Array<{ id: string; partySigners: Array<{ name: string }>; practitioners: Array<{ id: string }> }> }> } } }).data.options;
    const entity = options.seats[0].entities.find((e) => e.id === beichen().entityId)!;
    expect(entity.partySigners.map((s) => s.name)).toContain('王建國');
    expect(entity.practitioners.map((p) => p.id)).toContain(live.world.chen.employmentId);
    expect(text).not.toMatch(/@/);
  });
});

describe('PUT：別的組織的人與不存在的人，回應逐位元相同', () => {
  async function attackAs(orgId: string, kind: 'owner' | 'practice', body: unknown): Promise<{ status: number; body: string }> {
    actAsOrg(orgId, kind);
    const id = await draftIn(orgId);
    return snap(await put(id, body));
  }

  it('用北辰的執業主體 ID：與不存在的執業主體相同', async () => {
    for (const [orgId, kind] of [
      [live.world.yunding.orgId, 'practice'],
      [live.world.unrelatedOrgId, 'owner'],
    ] as const) {
      const real = await attackAs(orgId, kind, [assignment({})]);
      const fake = await attackAs(orgId, kind, [assignment({ entityId: newUlid(), practitionerId: newUlid(), partySignerId: newUlid() })]);
      expect(real.status).toBe(400);
      expect(real).toEqual(fake);
      expect(real.body).toContain(NOT_OWN_ASSIGNMENT);
      expect(beichenLeaks(real.body)).toEqual([]);
    }
  });

  it('用北辰的任職 ID 與成員 ID，配自己組織的執業主體：與不存在的任職、成員相同', async () => {
    // 北辰自己的組織，執業主體是自家的，人員或簽署人換成雲頂的：與不存在的人員、簽署人相同
    const attackAsBeichen = async (over: Record<string, unknown>) => {
      actAsOrg(beichen().orgId, 'practice');
      const id = await draftIn(beichen().orgId);
      return snap(await put(id, [assignment(over)]));
    };
    const foreignEmployment = await attackAsBeichen({ practitionerId: live.world.zhao.employmentId });
    const missingEmployment = await attackAsBeichen({ practitionerId: newUlid() });
    expect(foreignEmployment.status).toBe(400);
    expect(foreignEmployment).toEqual(missingEmployment);
    expect(foreignEmployment.body).toContain(NOT_OWN_PRACTITIONER);

    const foreignSigner = await attackAsBeichen({ partySignerId: live.world.yunding.people.zhao.membershipId });
    const missingSigner = await attackAsBeichen({ partySignerId: newUlid() });
    expect(foreignSigner.status).toBe(400);
    expect(foreignSigner).toEqual(missingSigner);
    expect(foreignSigner.body).toContain(NOT_OWN_PARTY_SIGNER);
  });

  it('攻擊者什麼都沒存下：被拒絕之後合約的指派與欄位都沒變', async () => {
    actAsOrg(live.world.yunding.orgId, 'practice');
    const id = await draftIn(live.world.yunding.orgId);
    await put(id, [assignment({})]);
    const saved = await withTx({ kind: 'org', orgId: live.world.yunding.orgId }, async (tx) => ({
      assignments: await getAssignments(tx, id),
      contract: await getContract(tx, id),
    }));
    expect(saved.assignments).toEqual([]);
    expect(saved.contract?.fields).toMatchObject({ landlordName: '', landlordEmail: '' });
  });
});

describe('PUT：自家組織指派成功，簽署人與 email 由伺服端補進合約欄位', () => {
  // 業者的登記資料（公司名稱、統一編號）要由組織成員讀，所以讓測試的登入者成為北辰的成員（改派時帶入平台資料，#855、#1287）
  beforeAll(async () => {
    await live.owner(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'route-test@example.com', '路由測試帳號') ON CONFLICT DO NOTHING`, [TEST_PARTY_ID]);
    await live.owner(`INSERT INTO control.users (id, party_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [TEST_USER_ID, TEST_PARTY_ID]);
    await live.owner(`INSERT INTO control.org_memberships (id, org_id, user_id, role) VALUES ($1, $2, $3, 'admin') ON CONFLICT DO NOTHING`, [newUlid(), beichen().orgId, TEST_USER_ID]);
  });

  it('甲方（業者）的名稱是公司的登記名稱，簽署人姓名是所選簽署人帳號的顯示名稱，Email 是所選簽署人的，回應沒有 email', async () => {
    actAsOrg(beichen().orgId, 'practice');
    const id = await draftIn(beichen().orgId);
    const res = await put(id, [assignment({})]);
    expect(res.status).toBe(200);
    expect(await res.text()).not.toMatch(/@/);
    const contract = await withTx({ kind: 'org', orgId: beichen().orgId }, (tx) => getContract(tx, id));
    expect(contract?.fields).toMatchObject({
      landlordName: '北辰租賃住宅管理股份有限公司',
      landlordEmail: beichen().people.wang.email,
      terms: { partyA: { entityName: '北辰租賃住宅管理股份有限公司', signatoryName: '王建國' } },
    });
  });

  it('簽署人沒有證書：照樣能當當事人簽署人，送簽前評估沒有簽署人的原因（ADR-0018 決議 2）', async () => {
    actAsOrg(beichen().orgId, 'practice');
    const id = await draftIn(beichen().orgId);
    expect((await put(id, [assignment({ partySignerId: beichen().people.li.membershipId })])).status).toBe(200);
    const contract = await withTx({ kind: 'org', orgId: beichen().orgId }, (tx) => getContract(tx, id));
    const fields = contract?.fields as unknown as { landlordName: string; landlordEmail: string; terms: { partyA: { signatoryName: string } } };
    expect(fields.terms.partyA.signatoryName).toBe('李淑芬');
    expect(fields.landlordName).toBe('北辰租賃住宅管理股份有限公司');
    expect(fields.landlordEmail).toBe(beichen().people.li.email);
    const body = (await (await get(id)).json()) as { data: { evaluation: { reasons: Array<{ code: string }> } } };
    expect(body.data.evaluation.reasons.map((r) => r.code).filter((c) => c.startsWith('party_signer'))).toEqual([]);
  });

  it('印出的簽署人姓名來源：帳號的顯示名稱。持證的人也一樣，執業人員的姓名同樣取自帳號（審查的必改 1）', async () => {
    actAsOrg(beichen().orgId, 'practice');
    const chen = beichen().people.chen;
    await live.owner(`UPDATE control.parties SET display_name = '陳怡君（帳號改名）' WHERE id = $1`, [chen.partyId]);
    try {
      const id = await draftIn(beichen().orgId);
      expect((await put(id, [assignment({ partySignerId: chen.membershipId })])).status).toBe(200);
      const contract = await withTx({ kind: 'org', orgId: beichen().orgId }, (tx) => getContract(tx, id));
      const fields = contract?.fields as unknown as { terms: { partyA: { signatoryName: string }; manager: { name: string } } };
      // 陳怡君持有已驗證的管理人員證書與任職；改了帳號的顯示名稱，簽署人姓名與執業人員姓名都跟著變
      expect(fields.terms.partyA.signatoryName).toBe('陳怡君（帳號改名）');
      expect(fields.terms.manager.name).toBe('陳怡君（帳號改名）');
    } finally {
      await live.owner(`UPDATE control.parties SET display_name = $2 WHERE id = $1`, [chen.partyId, chen.name]);
    }
  });

  it('送簽前評估通過：合約欄位與所選的人一致', async () => {
    actAsOrg(beichen().orgId, 'practice');
    const id = await draftIn(beichen().orgId);
    await put(id, [assignment({})]);
    const body = (await (await get(id)).json()) as { data: { evaluation: { reasons: Array<{ code: string }> } } };
    expect(body.data.evaluation.reasons.map((r) => r.code)).not.toContain('party_signer_mismatch');
    expect(body.data.evaluation.reasons.map((r) => r.code)).not.toContain('practitioner_not_found');
  });

  // #1287 之前存的草稿：業者那一方的欄位是簽署人的名字，沒有簽署人姓名。送簽前帶入公司名稱會改變內容，觸發器清空交付日（0450）

  const inBeichen = <T,>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: beichen().orgId, partyId: TEST_PARTY_ID }, fn);
  const makeOld = async (id: string) => {
    const updated = await inBeichen((tx) =>
      tx.query(`UPDATE org.contracts SET fields = jsonb_set(fields #- '{terms,partyA,signatoryName}', '{landlordName}', '"王建國"') WHERE id = $1 RETURNING id`, [id]),
    );
    expect(updated.rows).toHaveLength(1);
    const old = (await inBeichen((tx) => getContract(tx, id)))!.fields as unknown as { landlordName: string; terms: { partyA: Record<string, unknown> } };
    expect(old.landlordName).toBe('王建國');
    expect(old.terms.partyA.signatoryName).toBeUndefined();
  };
  const deliver = (id: string, on: string) =>
    recordDelivery(new NextRequest('http://localhost/api/contracts/x/review-delivery', { method: 'POST', body: JSON.stringify({ delivered_on: on }) }), ctx(id));

  it('舊草稿記錄交付日：記錄前先帶入公司名稱與簽署人姓名，交付的就是送出的內容，送簽前不再要求重新交付（審查的必改 4）', async () => {
    actAsOrg(beichen().orgId, 'practice');
    const id = await draftIn(beichen().orgId);
    await put(id, [assignment({})]);
    await makeOld(id);
    const today = taipeiDateOf(new Date());
    expect((await deliver(id, today)).status).toBe(200);
    const contract = (await inBeichen((tx) => getContract(tx, id)))!;
    expect(contract.fields).toMatchObject({ landlordName: '北辰租賃住宅管理股份有限公司', terms: { partyA: { signatoryName: '王建國' } } });
    expect(contract.review_delivered_on).toBe(today);
    expect((await inBeichen((tx) => contractAsSent(tx, contract))).review_delivered_on).toBe(today);
  });

  it('舊草稿已記錄過交付日：送簽前的唯讀檢查先算出交付日會被清空、要重新交付，資料庫不動', async () => {
    actAsOrg(beichen().orgId, 'practice');
    const id = await draftIn(beichen().orgId);
    await put(id, [assignment({})]);
    await makeOld(id);
    const today = taipeiDateOf(new Date());
    await inBeichen((tx) => setReviewDelivery(tx, id, today));
    expect((await inBeichen((tx) => getContract(tx, id)))!.review_delivered_on).toBe(today);
    // 送簽前檢查的畫面與 API 都先經 contractAsSent：帶入之後內容有變，交付日在記憶體裡清空，檢查就列出「要重新交付」
    const stored = (await inBeichen((tx) => getContract(tx, id)))!;
    const asSent = await inBeichen((tx) => contractAsSent(tx, stored));
    expect(asSent.review_delivered_on).toBeNull();
    expect(asSent.fields).toMatchObject({ landlordName: '北辰租賃住宅管理股份有限公司', terms: { partyA: { signatoryName: '王建國' } } });
    const after = (await inBeichen((tx) => getContract(tx, id)))!;
    expect(after.review_delivered_on).toBe(today);
    expect(after.fields).toMatchObject({ landlordName: '王建國' });
  });



  it('已記錄交付日的轉租草稿補填包租業代表人姓名：內容改變，交付日清空，要重新交付並再等滿三個曆日（消保法第 11 條之 1）', async () => {
    actAsOrg(beichen().orgId, 'practice');
    const id = await draftIn(beichen().orgId);
    await put(id, [assignment({})]);
    const today = taipeiDateOf(new Date());
    expect((await deliver(id, today)).status).toBe(200);
    const before = (await inBeichen((tx) => getContract(tx, id)))!;
    expect(before.review_delivered_on).toBe(today);
    const terms = (before.fields as unknown as { terms: Record<string, Record<string, unknown>> }).terms;
    const res = await saveDraftRoute(
      new NextRequest('http://localhost/api/contracts/x', { method: 'PUT', body: JSON.stringify({ fields: { terms: { ...terms, partyA: { ...terms.partyA, representative: '王代表' } } } }) }),
      ctx(id),
    );
    expect(res.status).toBe(200);
    const after = (await inBeichen((tx) => getContract(tx, id)))!;
    expect(after.fields).toMatchObject({ terms: { partyA: { representative: '王代表' } } });
    expect(after.review_delivered_on).toBeNull();
    expect(after.changed_after_delivery_on).toBe(today);
  });

  it('已記錄交付日的包租草稿補填包租業代表人姓名：交付日清空，但包租不受審閱期管，送簽前檢查不要求重新交付', async () => {
    actAsOrg(beichen().orgId, 'practice');
    // 自管案件、承租人是包租業者：北辰是乙方（包租業）
    const id = await withTx({ kind: 'org', orgId: beichen().orgId }, async (tx) => {
      const created = await createContract(tx, {
        property_id: null,
        contract_type: 'master_lease',
        fields: { routing: { caseKind: 'master_lease', brokerMediated: false }, landlordName: '林屋主', landlordEmail: 'owner@example.com', tenantName: '', tenantEmail: '' } as unknown as ContractFields,
      });
      await ensureTestCase(tx, created);
      // 審閱期只管線上簽署，選了線上，送簽前檢查才會判斷交付日
      await setDraftSigningMethod(tx, created, 'online');
      return created;
    });
    expect((await put(id, [assignment({ slot: 'lease.self_managed_lessee_master_lessor.practitioner' })])).status).toBe(200);
    const assigned = (await inBeichen((tx) => getContract(tx, id)))!;
    expect(assigned.fields).toMatchObject({ tenantName: '北辰租賃住宅管理股份有限公司', terms: { partyB: { signatoryName: '王建國' } } });
    const codesOf = async () =>
      ((await (await sendCheck(new NextRequest('http://localhost/api/contracts/x/send-check?method=online'), ctx(id))).json()) as { data: { reasons: Array<{ code: string; field?: string }> } }).data.reasons;
    // 代表人姓名沒填：送簽前檢查列出缺漏
    expect(await codesOf()).toContainEqual(expect.objectContaining({ code: 'fields_missing', field: OPERATOR_REPRESENTATIVE_LABEL }));

    const today = taipeiDateOf(new Date());
    expect((await deliver(id, today)).status).toBe(200);
    const terms = ((await inBeichen((tx) => getContract(tx, id)))!.fields as unknown as { terms: Record<string, Record<string, unknown>> }).terms;
    const res = await saveDraftRoute(
      new NextRequest('http://localhost/api/contracts/x', { method: 'PUT', body: JSON.stringify({ fields: { terms: { ...terms, partyB: { ...terms.partyB, representative: '王代表' } } } }) }),
      ctx(id),
    );
    expect(res.status).toBe(200);
    const after = (await inBeichen((tx) => getContract(tx, id)))!;
    expect(after.fields).toMatchObject({ terms: { partyB: { representative: '王代表' } } });
    expect(after.review_delivered_on).toBeNull();
    const reasons = await codesOf();
    expect(reasons.filter((r) => r.field === OPERATOR_REPRESENTATIVE_LABEL)).toEqual([]);
    expect(reasons.map((r) => r.code).filter((c) => c === REVIEW_NOT_DELIVERED_CODE || c === REVIEW_PERIOD_OPEN_CODE)).toEqual([]);
  });
});

it('改派時先授權並鎖住經手紀錄，再鎖合約（#1594）', async () => {
  actAsOrg(beichen().orgId, 'practice');
  const id = await draftIn(beichen().orgId);
  steps.length = 0;
  expect((await put(id, [assignment({})])).status).toBe(200);
  expect(steps.slice(steps.indexOf('授權 case_member.manage'))).toEqual(['授權 case_member.manage', '鎖合約']);
  expect(steps.filter((s) => s === '鎖合約')).toHaveLength(1);
});
