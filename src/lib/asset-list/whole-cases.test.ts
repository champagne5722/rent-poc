import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { activateCase, activateMandate, grantPropertyToPractice, seedPracticeOrg } from '../case-store/entry-test-kit';
import { withTx } from '../pg/database';
import { actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '../pg/route-test-kit';
import { newUlid } from '../pg/ulid';
import { taipeiDateOf } from '../review-period';
import { toDbContext, type RequestContext } from '../request-context';
import { loadAssetDetailIn } from '../asset-detail/load';
import { POST as postSublet } from '@/app/api/properties/[id]/sublet-units/route';
import { POST as postContract } from '@/app/api/contracts/route';
import { readLiveAssetInput } from './live-load';
import { buildLiveAssetRows } from './live-rows';
import { NO_OPEN_CASE, type PropertyAssetRow } from './row';

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

// 整戶上已有案件，之後把整戶分成幾間出租（#1258）：用真實資料庫確認資產列表與資產詳情各看得到什麼。
// 甲組織（kit.orgA）是業者，乙組織（kit.orgB）是屋主。三種案件（包租、委託管理、委託租賃）都從整戶上的已接受申請建立。
// 「現況」一組的斷言是這張票動工前就成立的事實（兩頁本來就看得到的部分），「整戶上的案件」一組是這張票新增的。

let kit: RouteDb;
const WANG = newUlid();
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());
beforeEach(async () => {
  await kit.reset();
  await kit.asOwner((db) => db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'wang@example.com', '王先生')`, [WANG]));
  await seedPracticeOrg(kit, {
    orgId: kit.orgA,
    licenses: { management: 'verified', master_lease: 'verified', brokerage: 'verified' },
    broker: { partyId: newUlid(), email: 'broker@example.com', name: '周經紀' },
  });
});

type OrgRc = Extract<RequestContext, { kind: 'org' }>;
const rc = (orgId = kit.orgA): OrgRc => ({ kind: 'org', orgId, hasPracticeEntity: true, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role: 'admin', requestId: 'test' });
const postBody = (body: unknown) => postContract(new NextRequest('http://localhost/api/contracts', { method: 'POST', body: JSON.stringify(body) }));

const KINDS = ['master_lease', 'management', 'letting_mandate'] as const;
type Kind = (typeof KINDS)[number];
const CASE_NAME: Record<Kind, string> = { master_lease: '包租案件', management: '委託管理案件', letting_mandate: '委託租賃案件' };

/** 業者持有申請涵蓋的整戶，在整戶上建好案件，再新增分租單位。回傳案件編號與物件編號。 */
async function wholeWithCaseThenSublet(kind: Kind, { sublet = true, active = false }: { sublet?: boolean; active?: boolean } = {}) {
  const granted = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind, submittedByPartyId: WANG });
  actAsContext(rc());
  const body = kind === 'master_lease' ? { property_id: granted.propertyId, case_kind: kind, request_id: granted.requestId } : kind === 'management' ? { case_kind: kind, request_id: granted.requestId } : { case_kind: kind, request_id: granted.requestId, rental_unit_id: granted.unitId };
  const created = await postBody(body);
  expect(created.status).toBe(201);
  const id = await withTx(toDbContext(rc()), async (tx) => (await tx.query<{ id: string }>(`SELECT id FROM org.cases WHERE case_kind = $1`, [kind])).rows[0]!.id);
  if (active) await activateCase(kit, kit.orgA, id);
  if (sublet) {
    const res = await postSublet(new NextRequest('http://localhost/x', { method: 'POST', body: JSON.stringify({ label: '301', confirmed: true }) }), { params: Promise.resolve({ id: granted.propertyId }) });
    expect(res.status).toBe(201);
  }
  actAsContext(rc());
  return { caseId: id, propertyId: granted.propertyId };
}

async function pages(propertyId: string, orgId = kit.orgA, access = { cases: true, movables: true, canCreate: true }) {
  const context = rc(orgId);
  const input = await withTx(toDbContext(context), (tx) => readLiveAssetInput(tx, context.orgId, new Date(), access));
  const row = buildLiveAssetRows(input).find((r): r is PropertyAssetRow => r.view === 'property' && r.established && r.id === propertyId);
  const detail = await withTx(toDbContext(context), (tx) => loadAssetDetailIn(tx, context, propertyId, taipeiDateOf(new Date())));
  return { row, detail: detail.kind === 'ok' ? detail.detail : null };
}

describe.each(KINDS)('整戶上有%s案件，新增分租單位之後', (kind) => {
  it('現況（動工前就成立）：詳情的案件分頁本來就有這件案件，列表的租賃單位只列分租單位', async () => {
    const { caseId, propertyId } = await wholeWithCaseThenSublet(kind);
    const { row, detail } = await pages(propertyId);
    expect(detail!.timeline.flatMap((g) => g.entries.map((e) => e.id))).toContain(caseId);
    expect(row!.units.map((u) => u.label)).toEqual(['301']);
    expect(row!.units.every((u) => u.cases.length === 0)).toBe(true);
  });

  it('資產列表看得到整戶上的案件，寫明涵蓋整戶，帶案件編號；「目前的流動」欄也寫出來', async () => {
    const { caseId, propertyId } = await wholeWithCaseThenSublet(kind);
    const { row } = await pages(propertyId);
    expect(row!.wholeCases).toMatchObject([{ id: caseId, kind, caseName: CASE_NAME[kind], host: expect.any(String) }]);
    expect(row!.currentFlow).toContain(CASE_NAME[kind]);
    expect(row!.currentFlow).not.toBe(NO_OPEN_CASE);
  });

  it('資產詳情看得到同一件案件，與列表的說法一致', async () => {
    const { caseId, propertyId } = await wholeWithCaseThenSublet(kind);
    const { row, detail } = await pages(propertyId);
    expect(detail!.wholeCases!.map((c) => c.id)).toEqual([caseId]);
    expect(detail!.wholeCases).toEqual(row!.wholeCases);
    expect(detail!.timeline.flatMap((g) => g.entries.map((e) => e.id))).toContain(caseId);
  });

  it('列表不把整戶算進租賃單位：數量與流動狀況只算分租單位', async () => {
    const { propertyId } = await wholeWithCaseThenSublet(kind);
    const { row } = await pages(propertyId);
    expect(row!.units.map((u) => u.label)).toEqual(['301']);
    expect(row!.content).toContain('1 個租賃單位');
    expect(row!.flowCounts.idle).toBe(1);
    expect(Object.values(row!.flowCounts).reduce((a, b) => a + b, 0)).toBe(1);
  });

  it('可見範圍沒有放寬：沒有查看案件的權限時不列；屋主自己的物件不受影響', async () => {
    const { propertyId } = await wholeWithCaseThenSublet(kind);
    const noCases = await pages(propertyId, kit.orgA, { cases: false, movables: true, canCreate: true });
    expect(noCases.row!.wholeCases ?? []).toEqual([]);
    // 屋主的列表讀不到業者那一列的物件編號（業者的物件列屬於業者組織）
    const owner = await pages(propertyId, kit.orgB);
    expect(owner.row).toBeUndefined();
  });
});

describe('整戶沒有被分租單位取代', () => {
  it('不新增分租單位時：沒有整戶上的案件，案件照舊列在整戶這個租賃單位底下', async () => {
    const { caseId, propertyId } = await wholeWithCaseThenSublet('master_lease', { sublet: false });
    const { row, detail } = await pages(propertyId);
    expect(row!.wholeCases ?? []).toEqual([]);
    expect(row!.units.map((u) => u.label)).toEqual(['整戶']);
    expect(row!.units[0]!.cases).toHaveLength(1);
    expect(detail!.wholeCases ?? []).toEqual([]);
    expect(detail!.timeline.flatMap((g) => g.entries.map((e) => e.id))).toEqual([caseId]);
  });
});

describe.each(KINDS)('整戶上的案件已生效，新增分租單位之後：%s', (kind) => {
  it('兩頁都列出，狀態是生效中，且不算進租賃單位', async () => {
    const { caseId, propertyId } = await wholeWithCaseThenSublet(kind, { active: true });
    const { row, detail } = await pages(propertyId);
    for (const whole of [row!.wholeCases, detail!.wholeCases]) expect(whole).toMatchObject([{ id: caseId, kind, state: 'active', stateLabel: '生效中' }]);
    expect(row!.currentFlow).toContain('生效中');
    expect(row!.units.map((u) => u.label)).toEqual(['301']);
    expect(detail!.units.map((u) => u.label)).toEqual(['301']);
    expect(detail!.units).toHaveLength(row!.units.length);
    // 詳情的「出租方式」先寫整戶的安排，再寫各租賃單位的；列表沒有物件層級的出租方式，整戶的案件寫在「整戶上的案件」
    expect(detail!.facts.find((f) => f.label === '出租方式')!.value).toMatch(/^整戶：.+；各租賃單位：還沒有出租安排$/);
  });
});

describe('屋主自己分租之後', () => {
  it('屋主（案件的委託人）的兩頁看得到業者主辦的整戶案件：自己的物件列出讀得到的全部；租賃單位只有分租單位', async () => {
    const granted = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'management', submittedByPartyId: WANG });
    const mandate = await activateMandate(kit, { practiceOrgId: kit.orgA, granted, mandatorPartyId: TEST_PARTY_ID, scopes: ['repair'] });
    actAsContext(rc(kit.orgB));
    const res = await postSublet(new NextRequest('http://localhost/x', { method: 'POST', body: JSON.stringify({ label: '301', confirmed: true }) }), { params: Promise.resolve({ id: granted.ownerPropertyId }) });
    expect(res.status).toBe(201);
    const { row, detail } = await pages(granted.ownerPropertyId, kit.orgB);
    expect(row!.wholeCases).toMatchObject([{ id: mandate.caseId, kind: 'management', state: 'active', stateLabel: '生效中' }]);
    expect(detail!.wholeCases).toEqual(row!.wholeCases);
    expect(row!.units.map((u) => u.label)).toEqual(['301']);
    expect(detail!.units.map((u) => u.label)).toEqual(['301']);
  });
});
