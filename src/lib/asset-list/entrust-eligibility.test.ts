import { createHash } from 'node:crypto';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { activateCase, activateMandate, grantPropertyToPractice, seedPracticeOrg } from '../case-store/entry-test-kit';
import { businessOptions, type RequestLite } from '../case-create/businesses';
import { twoHalves } from '../ownership/outcome-cases';
import { withTx } from '../pg/database';
import { actAsContext, nextAnchorKey, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '../pg/route-test-kit';
import { newUlid } from '../pg/ulid';
import { taipeiDateOf } from '../review-period';
import { toDbContext, type RequestContext } from '../request-context';
import { loadAssetDetailIn } from '../asset-detail/load';
import { POST as postSublet } from '@/app/api/properties/[id]/sublet-units/route';
import { POST as postAccept } from '@/app/api/mandate-requests/[id]/accept/route';
import { POST as postContract } from '@/app/api/contracts/route';
import { GET as getProperty } from '@/app/api/properties/[id]/route';
import { GET as getRequests } from '@/app/api/mandate-requests/route';
import { readLiveAssetInput } from './live-load';
import { buildLiveAssetRows } from './live-rows';
import type { PropertyAssetRow } from './row';

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

// 業者的「發起流動」不列伺服端一定拒絕的案件，使用者自己能排除的在送出前寫原因與去處（#1255）。
// 每一種情況先用真實資料庫確認伺服端（POST /api/contracts，檢查未改）怎麼回，再確認兩頁的選單與對話框和它一致。
// 甲組織（kit.orgA）是業者，乙組織（kit.orgB）是屋主。

let kit: RouteDb;
const WANG = newUlid();
const BROKER = { partyId: newUlid(), email: 'broker@example.com', name: '周經紀' };
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());
beforeEach(async () => {
  await kit.reset();
  await kit.asOwner((db) => db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'wang@example.com', '王先生')`, [WANG]));
  await seedPracticeOrg(kit, { orgId: kit.orgA, licenses: { management: 'verified', master_lease: 'verified', brokerage: 'verified' }, broker: BROKER });
});

type OrgRc = Extract<RequestContext, { kind: 'org' }>;
const rc = (): OrgRc => ({ kind: 'org', orgId: kit.orgA, hasPracticeEntity: true, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role: 'admin', requestId: 'test' });
const json = async (res: Response) => (await res.json()) as { data?: any; code?: string }; // eslint-disable-line @typescript-eslint/no-explicit-any
const post = async (body: unknown) => {
  actAsContext(rc());
  const res = await postContract(new NextRequest('http://localhost/api/contracts', { method: 'POST', body: JSON.stringify(body) }));
  return { status: res.status, ...(await json(res)) };
};
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

async function addSublet(propertyId: string, as: 'practice' | 'owner' = 'practice') {
  actAsContext(as === 'practice' ? rc() : { ...rc(), orgId: kit.orgB, hasPracticeEntity: false });
  const res = await postSublet(new NextRequest('http://localhost/x', { method: 'POST', body: JSON.stringify({ label: as === 'practice' ? '301' : '302', confirmed: true }) }), ctx(propertyId));
  expect(res.status).toBe(201);
}

/** 兩頁看到的同一件資產：列表列與詳情，動作必須相同。 */
async function bothPages(propertyId: string) {
  const context = rc();
  const input = await withTx(toDbContext(context), (tx) => readLiveAssetInput(tx, context.orgId, new Date(), { cases: true, movables: true, canCreate: true }));
  const row = buildLiveAssetRows(input).find((r): r is PropertyAssetRow => r.view === 'property' && r.established && r.id === propertyId);
  const detail = await withTx(toDbContext(context), (tx) => loadAssetDetailIn(tx, context, propertyId, taipeiDateOf(new Date())));
  if (detail.kind !== 'ok') throw new Error(`詳情打不開：${detail.kind}`);
  const kinds = row!.actions.map((a) => a.kind) as string[];
  expect(detail.detail.actions.map((a) => a.kind)).toEqual(kinds);
  return kinds;
}

/** 只有詳情：列表把同一物件的單位合成一列，列的編號是代表單位。 */
async function detailKinds(propertyId: string) {
  const context = rc();
  const detail = await withTx(toDbContext(context), (tx) => loadAssetDetailIn(tx, context, propertyId, taipeiDateOf(new Date())));
  if (detail.kind !== 'ok') throw new Error(`詳情打不開：${detail.kind}`);
  return detail.detail.actions.map((a) => a.kind) as string[];
}

/** 對話框打開後看到的：`GET /api/properties/[id]` 的原因，加上業務選項的 blocked。 */
async function dialogBlock(propertyId: string, kind: 'lease' | 'management' | 'letting_mandate' | 'master_lease' | 'sublease') {
  actAsContext(rc());
  const detail = (await json(await getProperty(new NextRequest(`http://localhost/api/properties/${propertyId}`), ctx(propertyId)))).data;
  const requests = (await json(await getRequests(new NextRequest('http://localhost/api/mandate-requests')))).data as RequestLite[];
  const option = businessOptions({ requests, assetId: propertyId, unitIds: [propertyId], availableKinds: detail.available_case_kinds, hostRole: detail.host_role, caseBlocks: detail.case_blocks }).find((o) => o.kind === kind)!;
  return { reason: detail.case_blocks?.[kind] as { code: string; message: string } | undefined, blocked: option.blocked };
}

async function whole(propertyId: string) {
  const rows = await withTx(toDbContext(rc()), async (tx) => (await tx.query<{ id: string; rental_unit_id: string }>('SELECT id, rental_unit_id FROM org.properties WHERE id = $1', [propertyId])).rows);
  return rows[0]!;
}

describe('代管租賃（lease）', () => {
  it('只靠住宅包租申請持有：伺服端一定拒絕，使用者排除不了，兩頁不列', async () => {
    const g = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'master_lease', submittedByPartyId: WANG });
    expect((await post({ property_id: g.propertyId, case_kind: 'lease' })).status).toBe(409);
    expect(await bothPages(g.propertyId)).not.toContain('lease');
  });

  it('只靠委託租賃申請持有：同上', async () => {
    const g = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'letting_mandate', submittedByPartyId: WANG });
    expect((await post({ property_id: g.propertyId, case_kind: 'lease' })).status).toBe(409);
    expect(await bothPages(g.propertyId)).not.toContain('lease');
  });

  it('有委託管理申請、還沒有生效的委託管理案件：使用者先建立委託管理案件就能排除，所以列出，對話框寫原因與去處', async () => {
    const g = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'management', submittedByPartyId: WANG });
    const refused = await post({ property_id: g.propertyId, case_kind: 'lease' });
    expect([refused.status, refused.code]).toEqual([409, 'no_valid_mandate']);
    expect(await bothPages(g.propertyId)).toContain('lease');
    const { reason, blocked } = await dialogBlock(g.propertyId, 'lease');
    expect(reason?.code).toBe('no_valid_mandate');
    expect(blocked).toEqual({ message: reason!.message, next: { href: '/requests', label: '前往申請' } });
  });

  it('委託管理案件已生效（申請轉成已完成）：伺服端接受，兩頁照列，對話框沒有原因；新增分租單位後仍列、仍建得出', async () => {
    const g = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'management', submittedByPartyId: WANG });
    await activateMandate(kit, { practiceOrgId: kit.orgA, granted: g, mandatorPartyId: WANG, scopes: ['repair'] });
    expect(await bothPages(g.propertyId)).toContain('lease');
    expect((await dialogBlock(g.propertyId, 'lease')).blocked).toBeNull();
    await addSublet(g.propertyId);
    expect(await bothPages(g.propertyId)).toContain('lease');
    expect((await post({ property_id: g.propertyId, case_kind: 'lease' })).status).toBe(201);
  });
});

describe('沒有可簽章的專任管理人員或經紀人', () => {
  const lapse = (kind: 'rental_housing_manager' | 'real_estate_broker') =>
    kit.asOwner((db) => db.query(`UPDATE registry.practitioner_employments SET state = 'lapsed', ended_on = '2026-02-01' WHERE certificate_kind = $1`, [kind]));

  it.each([
    ['management', 'no_signable_manager'],
    ['master_lease', 'no_signable_manager'],
    ['letting_mandate', 'no_signable_broker'],
  ] as const)('%s：使用者補上人員就能排除，所以列出，對話框寫原因與去處（%s）', async (kind, code) => {
    const g = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind, submittedByPartyId: WANG });
    await lapse(code === 'no_signable_broker' ? 'real_estate_broker' : 'rental_housing_manager');
    const body = kind === 'master_lease' ? { property_id: g.propertyId, case_kind: kind, request_id: g.requestId } : kind === 'management' ? { case_kind: kind, request_id: g.requestId } : { case_kind: kind, request_id: g.requestId, rental_unit_id: g.unitId };
    const refused = await post(body);
    expect([refused.status, refused.code]).toEqual([409, code]);
    expect(await bothPages(g.propertyId)).toContain(kind);
    const { reason, blocked } = await dialogBlock(g.propertyId, kind);
    expect(reason?.code).toBe(code);
    expect(blocked?.next).toEqual({ href: '/practice', label: '前往執業人員頁' });
  });

  it('代管租賃（委託管理案件已生效）：同上', async () => {
    const g = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'management', submittedByPartyId: WANG });
    await activateMandate(kit, { practiceOrgId: kit.orgA, granted: g, mandatorPartyId: WANG, scopes: ['repair'] });
    await lapse('rental_housing_manager');
    const refused = await post({ property_id: g.propertyId, case_kind: 'lease' });
    expect([refused.status, refused.code]).toEqual([409, 'no_signable_manager']);
    expect(await bothPages(g.propertyId)).toContain('lease');
    expect((await dialogBlock(g.propertyId, 'lease')).reason?.code).toBe('no_signable_manager');
  });

  it('有可簽章的人員時對話框沒有原因（反例）', async () => {
    const g = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'management', submittedByPartyId: WANG });
    expect((await dialogBlock(g.propertyId, 'management')).blocked).toBeNull();
    expect((await post({ case_kind: 'management', request_id: g.requestId })).status).toBe(201);
  });
});

describe('轉租（sublease）：整戶上有生效的包租案件，業者新增分租單位之後', () => {
  async function masterLease() {
    const g = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'master_lease', submittedByPartyId: WANG });
    const created = await post({ property_id: g.propertyId, case_kind: 'master_lease', request_id: g.requestId });
    expect(created.status).toBe(201);
    return { g, caseId: created.data.case_id as string };
  }

  it('伺服端接受整戶、拒絕分租單位；兩頁照列，建得出轉租案件', async () => {
    const { g, caseId } = await masterLease();
    await activateCase(kit, kit.orgA, caseId);
    await addSublet(g.propertyId);
    const subletId = (await withTx(toDbContext(rc()), async (tx) => (await tx.query<{ id: string }>('SELECT id FROM org.properties WHERE registry.created_sublet_request(rental_unit_id) IS NOT NULL')).rows))[0]!.id;
    const refused = await post({ property_id: subletId, case_kind: 'sublease' });
    expect([refused.status, refused.code]).toEqual([409, 'no_valid_master_lease']);
    expect(await bothPages(g.propertyId)).toContain('sublease');
    expect((await dialogBlock(g.propertyId, 'sublease')).blocked).toBeNull();
    const created = await post({ property_id: g.propertyId, case_kind: 'sublease' });
    expect(created.status).toBe(201);
    // 帶入的是整戶上的那件包租案件
    const [link] = await withTx(toDbContext(rc()), async (tx) => (await tx.query<{ rental_unit_id: string }>(`SELECT rental_unit_id FROM org.cases WHERE id = $1`, [created.data.case_id])).rows);
    expect(link!.rental_unit_id).toBe((await whole(g.propertyId)).rental_unit_id);
  });

  it('包租案件的租期已屆滿：伺服端拒絕，兩頁不列（反例）', async () => {
    const { g, caseId } = await masterLease();
    await activateCase(kit, kit.orgA, caseId, { startDate: '2019-01-01', endDate: '2020-12-31' });
    await addSublet(g.propertyId);
    expect((await post({ property_id: g.propertyId, case_kind: 'sublease' })).status).toBe(409);
    expect(await bothPages(g.propertyId)).not.toContain('sublease');
  });

  it('包租案件還沒生效：伺服端拒絕，兩頁不列（反例）', async () => {
    const { g } = await masterLease();
    await addSublet(g.propertyId);
    expect((await post({ property_id: g.propertyId, case_kind: 'sublease' })).status).toBe(409);
    expect(await bothPages(g.propertyId)).not.toContain('sublease');
  });
});

describe('先後接受同一個單位的委託管理與委託租賃申請（只證實，不改資料模型）', () => {
  /** 屋主已送出、等業者接受的第二份申請（與 grantPropertyToPractice 同欄位，狀態是 pending_practice），再用真正的接受 route 接受。 */
  async function acceptSecond(kind: 'letting_mandate', unitId: string): Promise<string> {
    const requestId = newUlid();
    const employment = await kit.asOwner(async (db) => {
      const { rows: entity } = await db.query<{ id: string }>('SELECT id FROM registry.practice_entities WHERE org_id = $1', [kit.orgA]);
      const { rows: broker } = await db.query<{ id: string }>(`SELECT id FROM registry.practitioner_employments WHERE entity_id = $1 AND certificate_kind = 'real_estate_broker' LIMIT 1`, [entity[0]!.id]);
      const created = new Date(Date.now() - 3000 * 3_600_000);
      await db.query(
        `INSERT INTO registry.mandate_requests
           (id, kind, practice_org_id, entity_id, created_by_party_id, code_hash, status, created_at, link_expires_at,
            owner_org_id, claimed_at, submitted_at, submitted_by_party_id, principal_notice_version, principal_notice_at)
         VALUES ($1, $2, $3, $4, $5, $6, 'pending_practice', $7, $8, $9, $7, $10, $11, 1, $10)`,
        [requestId, kind, kit.orgA, entity[0]!.id, TEST_PARTY_ID, createHash('sha256').update(requestId).digest('hex'), created, new Date(created.getTime() + 168 * 3_600_000), kit.orgB, new Date(Date.now() - 3_600_000), WANG],
      );
      await db.query('INSERT INTO registry.mandate_request_units (request_id, rental_unit_id) VALUES ($1, $2)', [requestId, unitId]);
      return broker[0]!.id;
    });
    actAsContext(rc());
    const res = await postAccept(new NextRequest(`http://localhost/api/mandate-requests/${requestId}/accept`, { method: 'POST', body: JSON.stringify({ manager_employment_id: employment }) }), ctx(requestId));
    expect(res.status).toBe(200);
    return requestId;
  }

  it('後接受的申請封存先接受那份申請的物件列：先接受的申請之後建不出案件（source_request_invalid）', async () => {
    const first = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'management', submittedByPartyId: WANG });
    // 先接受的委託管理申請，建案件之前
    expect((await post({ case_kind: 'management', request_id: first.requestId })).status).toBe(201);
    const secondId = await acceptSecond('letting_mandate', first.unitId);
    const rows = await withTx(toDbContext(rc()), async (tx) => (await tx.query<{ source_request_id: string; archived: boolean }>('SELECT source_request_id, archived_at IS NOT NULL AS archived FROM org.properties ORDER BY created_at')).rows);
    // 真正的接受函式把同一個單位先前來源的物件列封存，新增指向後一份申請的列
    expect(rows).toEqual([
      { source_request_id: first.requestId, archived: true },
      { source_request_id: secondId, archived: false },
    ]);
    // 先接受的申請不能再建案件；後接受的可以
    const refused = await post({ case_kind: 'management', request_id: first.requestId });
    expect([refused.status, refused.code]).toEqual([409, 'source_request_invalid']);
    expect((await post({ case_kind: 'letting_mandate', request_id: secondId, rental_unit_id: first.unitId })).status).toBe(201);
  });
});

describe('屋主自己分割出的單位', () => {
  it('業者的申請單位不含屋主新增的分租單位；業者仍列出、仍建得出案件', async () => {
    const g = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'management', submittedByPartyId: WANG });
    await activateMandate(kit, { practiceOrgId: kit.orgA, granted: g, mandatorPartyId: WANG, scopes: ['repair'] });
    await addSublet(g.ownerPropertyId, 'owner');
    actAsContext(rc());
    const requests = (await json(await getRequests(new NextRequest('http://localhost/api/mandate-requests')))).data as { units: { added_by_practice: boolean }[] }[];
    expect(requests[0]!.units).toHaveLength(1);
    expect(requests[0]!.units.every((u) => u.added_by_practice === false)).toBe(true);
    expect(await bothPages(g.propertyId)).toContain('lease');
    expect((await post({ property_id: g.propertyId, case_kind: 'lease' })).status).toBe(201);
  });
});

describe('判斷不受申請清單筆數上限影響（#1255）', () => {
  it('申請超過 200 筆之後，較舊資產的委託管理案件仍生效、伺服端仍接受，兩頁照列代管租賃', async () => {
    const g = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'management', submittedByPartyId: WANG });
    await activateMandate(kit, { practiceOrgId: kit.orgA, granted: g, mandatorPartyId: WANG, scopes: ['repair'] });
    // 之後又接受 201 份別的申請（申請清單只回最新 200 筆）
    await kit.asOwner((db) =>
      db.query(
        `INSERT INTO registry.mandate_requests
           (id, kind, practice_org_id, entity_id, created_by_party_id, code_hash, status, created_at, link_expires_at,
            owner_org_id, claimed_at, submitted_at, accepted_at, manager_employment_id, submitted_by_party_id, principal_notice_version, principal_notice_at)
         SELECT registry.new_ulid(), kind, practice_org_id, entity_id, created_by_party_id, encode(sha256(convert_to(g::text, 'UTF8')), 'hex'), status,
                created_at + interval '1 day', link_expires_at + interval '1 day', owner_org_id, claimed_at, submitted_at, accepted_at, manager_employment_id, submitted_by_party_id,
                principal_notice_version, principal_notice_at
           FROM registry.mandate_requests, generate_series(1, 201) g WHERE id = $1`,
        [g.requestId],
      ),
    );
    actAsContext(rc());
    const list = (await json(await getRequests(new NextRequest('http://localhost/api/mandate-requests')))).data as { id: string }[];
    expect(list).toHaveLength(200);
    expect(list.map((r) => r.id)).not.toContain(g.requestId);
    expect((await post({ property_id: g.propertyId, case_kind: 'lease' })).status).toBe(201);
    expect(await bothPages(g.propertyId)).toContain('lease');
  });
});

describe('同一物件的兩個單位來源不同（#1255）', () => {
  it('A 單位只有包租申請、B 單位有生效的委託管理：B 的詳情列出代管租賃，A 不列，兩頁各自一致', async () => {
    const a = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'master_lease', submittedByPartyId: WANG });
    // 屋主在同一棟新增分租單位，業者因為委託管理申請持有它
    await addSublet(a.ownerPropertyId, 'owner');
    const ownerSublet = await withTx({ kind: 'org', orgId: kit.orgB, partyId: TEST_PARTY_ID }, async (tx) => (await tx.query<{ id: string }>(`SELECT id FROM org.properties WHERE id <> $1`, [a.ownerPropertyId])).rows[0]!.id);
    const b = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'management', submittedByPartyId: WANG, ownerPropertyId: ownerSublet });
    await activateMandate(kit, { practiceOrgId: kit.orgA, granted: b, mandatorPartyId: WANG, scopes: ['repair'] });
    // 對話框送出的是打開的那一列：B 建得出、A 建不出
    expect((await post({ property_id: b.propertyId, case_kind: 'lease' })).status).toBe(201);
    expect((await post({ property_id: a.propertyId, case_kind: 'lease' })).status).toBe(409);
    expect(await detailKinds(b.propertyId)).toContain('lease');
    expect(await bothPages(a.propertyId)).not.toContain('lease');
  });
});

describe('先後接受兩種申請：先接受那份的物件列已封存（根因由 #1221 處理）', () => {
  it('選單不把它當成委託管理的來源，也不在申請詳情列出；代管租賃仍保留封存列的來源', async () => {
    const first = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'management', submittedByPartyId: WANG });
    await activateMandate(kit, { practiceOrgId: kit.orgA, granted: first, mandatorPartyId: WANG, scopes: ['repair'] });
    const second = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'letting_mandate', submittedByPartyId: WANG, ownerPropertyId: first.ownerPropertyId });
    // 先接受的委託管理申請：伺服端建不出新的委託管理案件
    expect((await post({ case_kind: 'management', request_id: first.requestId })).status).toBe(409);
    const kinds = await bothPages(second.propertyId);
    expect(kinds).not.toContain('management');
    expect(kinds).toContain('letting_mandate');
    actAsContext(rc());
    const requests = (await json(await getRequests(new NextRequest('http://localhost/api/mandate-requests')))).data as { id: string; units: unknown[] }[];
    expect(requests.find((r) => r.id === first.requestId)!.units).toEqual([]);
    // 代管租賃：委託管理案件仍生效，伺服端接受，選單照列
    expect((await post({ property_id: second.propertyId, case_kind: 'lease' })).status).toBe(201);
    expect(kinds).toContain('lease');
  });
});

describe('兩位共有人各送申請給同一家業者', () => {
  it('列表合併成一列；詳情從列的編號與從另一份申請的物件列打開，動作都相同', async () => {
    const orgC = newUlid();
    await kit.asOwner((db) => db.query(`INSERT INTO control.orgs (id, name) VALUES ($1, '弟弟')`, [orgC]));
    const key = nextAnchorKey();
    const first = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'management', submittedByPartyId: WANG, roster: twoHalves(1), anchorKey: key });
    const second = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, ownerOrgId: orgC, kind: 'management', submittedByPartyId: WANG, roster: twoHalves(2), anchorKey: key });
    const context = rc();
    const input = await withTx(toDbContext(context), (tx) => readLiveAssetInput(tx, context.orgId, new Date(), { cases: true, movables: true, canCreate: true }));
    const rows = buildLiveAssetRows(input).filter((r): r is PropertyAssetRow => r.view === 'property' && r.established);
    expect(rows).toHaveLength(1);
    const listKinds = rows[0]!.actions.map((a) => a.kind);
    expect(listKinds).toContain('management');
    for (const id of [rows[0]!.id, first.propertyId, second.propertyId]) {
      const detail = await withTx(toDbContext(context), (tx) => loadAssetDetailIn(tx, context, id, taipeiDateOf(new Date())));
      // 封存的列詳情打不開（not_found）是同一件事：列表不會列它
      if (detail.kind === 'ok') expect(detail.detail.actions.map((a) => a.kind)).toEqual(listKinds);
      else expect(id).not.toBe(rows[0]!.id);
    }
  });
});

