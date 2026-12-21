import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { grantPropertyToPractice, seedPracticeOrg } from '../case-store/entry-test-kit';
import { chooseSource, mandateSources, masterLeaseSources, sourceKeyOf, type MandateSource, type RequestLite } from '../case-create/businesses';
import { assetChoices, type PropertyGroupLite } from '../case-create/submit';
import { withTx } from '../pg/database';
import { actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '../pg/route-test-kit';
import { newUlid } from '../pg/ulid';
import { newCaseBody, type NewCaseKind } from '../property-case-entry';
import { taipeiDateOf } from '../review-period';
import { toDbContext, type RequestContext } from '../request-context';
import { loadAssetDetailIn } from '../asset-detail/load';
import { POST as postSublet } from '@/app/api/properties/[id]/sublet-units/route';
import { POST as postContract } from '@/app/api/contracts/route';
import { GET as getRequests } from '@/app/api/mandate-requests/route';
import { GET as getProperties } from '@/app/api/properties/route';
import { readLiveAssetInput } from './live-load';
import { buildLiveAssetRows } from './live-rows';
import type { PropertyAssetRow } from './row';

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

// 業者在已接受申請涵蓋的整戶底下新增分租單位之後（#1255）：三種案件（包租、委託管理、委託租賃）用真實資料庫確認
// 伺服端接受什麼，再確認兩頁的選單與對話框帶入的來源和它一致。
// 甲組織（kit.orgA）是業者，乙組織（kit.orgB）是屋主。
// 伺服端的事實（建立案件的檢查不放寬）：申請原本涵蓋的整戶建得出案件；業者自己新增的分租單位不是申請涵蓋的單位，
// 包租與委託租賃帶分租單位會回 409 source_request_invalid；委託管理只送申請，案件落在申請涵蓋的單位。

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
const rc = (): OrgRc => ({ kind: 'org', orgId: kit.orgA, hasPracticeEntity: true, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role: 'admin', requestId: 'test' });
const json = async (res: Response) => (await res.json()) as { data?: any; code?: string }; // eslint-disable-line @typescript-eslint/no-explicit-any
const postBody = (body: unknown) => postContract(new NextRequest('http://localhost/api/contracts', { method: 'POST', body: JSON.stringify(body) }));

const KINDS = ['master_lease', 'management', 'letting_mandate'] as const;
type Kind = (typeof KINDS)[number];

async function setup(kind: Kind) {
  const granted = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind, submittedByPartyId: WANG });
  actAsContext(rc());
  const res = await postSublet(new NextRequest('http://localhost/x', { method: 'POST', body: JSON.stringify({ label: '301', confirmed: true }) }), { params: Promise.resolve({ id: granted.propertyId }) });
  expect(res.status).toBe(201);
  const rows = await withTx(toDbContext(rc()), async (tx) => (await tx.query<{ id: string; rental_unit_id: string; sublet: boolean }>('SELECT id, rental_unit_id, registry.created_sublet_request(rental_unit_id) IS NOT NULL AS sublet FROM org.properties')).rows);
  const whole = rows.find((r) => !r.sublet)!;
  const sublet = rows.find((r) => r.sublet)!;
  return { granted, whole, sublet };
}

/** 兩頁看到的同一件資產：列表列與詳情。 */
async function bothPages(propertyId: string) {
  const context = rc();
  const input = await withTx(toDbContext(context), (tx) => readLiveAssetInput(tx, context.orgId, new Date(), { cases: true, movables: true, canCreate: true }));
  const row = buildLiveAssetRows(input).find((r): r is PropertyAssetRow => r.view === 'property' && r.established && r.id === propertyId);
  const detail = await withTx(toDbContext(context), (tx) => loadAssetDetailIn(tx, context, propertyId, taipeiDateOf(new Date())));
  if (detail.kind !== 'ok') throw new Error(`詳情打不開：${detail.kind}`);
  expect(detail.detail.actions.map((a) => a.kind)).toEqual(row!.actions.map((a) => a.kind));
  return { row: row!, detail: detail.detail, kinds: row!.actions.map((a) => a.kind) as string[] };
}

/** 對話框打開後的帶入：與 CreateCaseDialog 同一串函式（申請清單、資產的租賃單位、來源、送出的內容）。 */
async function dialogSources(propertyId: string, kind: Kind, occupied: readonly string[] = []) {
  const requests = (await json(await getRequests(new NextRequest('http://localhost/api/mandate-requests')))).data as RequestLite[];
  const groups = (await json(await getProperties(new NextRequest('http://localhost/api/properties?group=object')))).data as PropertyGroupLite[];
  const unitIds = assetChoices(groups).find((c) => c.id === propertyId)!.unitIds;
  const sources: MandateSource[] = kind === 'master_lease' ? masterLeaseSources(requests, unitIds) : mandateSources(kind, requests, unitIds);
  const source = chooseSource(sources, '', undefined, new Set(occupied));
  const body = source
    ? newCaseBody(kind === 'master_lease' ? { propertyId: source.propertyId, kind: kind as NewCaseKind, requestId: source.requestId } : { kind: kind as NewCaseKind, requestId: source.requestId, rentalUnitId: source.rentalUnitId })
    : null;
  return { sources, source, body };
}

describe.each(KINDS)('整戶上的已接受申請，業者新增分租單位之後：%s', (kind) => {
  it('伺服端：申請原本涵蓋的整戶建得出案件', async () => {
    const { granted, whole } = await setup(kind);
    const body = kind === 'master_lease' ? { property_id: whole.id, case_kind: kind, request_id: granted.requestId } : kind === 'management' ? { case_kind: kind, request_id: granted.requestId } : { case_kind: kind, request_id: granted.requestId, rental_unit_id: whole.rental_unit_id };
    const res = await postBody(body);
    expect(res.status).toBe(201);
    const [created] = await withTx(toDbContext(rc()), async (tx) => (await tx.query<{ rental_unit_id: string }>(`SELECT rental_unit_id FROM org.cases WHERE case_kind = $1`, [kind])).rows);
    expect(created!.rental_unit_id).toBe(whole.rental_unit_id);
  });

  it('伺服端：業者自己新增的分租單位不是申請涵蓋的單位（委託管理只送申請，不會落在分租單位）', async () => {
    if (kind === 'management') return;
    const { granted, sublet } = await setup(kind);
    const body = kind === 'master_lease' ? { property_id: sublet.id, case_kind: kind, request_id: granted.requestId } : { case_kind: kind, request_id: granted.requestId, rental_unit_id: sublet.rental_unit_id };
    const res = await postBody(body);
    expect(res.status).toBe(409);
    expect((await json(res)).code).toBe('source_request_invalid');
  });

  it('申請原本涵蓋的整戶可用時：兩頁都列，對話框帶入整戶，送出建得出案件', async () => {
    const { whole, sublet } = await setup(kind);
    const { kinds } = await bothPages(whole.id);
    expect(kinds).toContain(kind);
    const { sources, source, body } = await dialogSources(whole.id, kind);
    expect(sources.map((s) => s.propertyId)).not.toContain(sublet.id);
    expect(sources.flatMap((s) => s.rentalUnitIds ?? [])).not.toContain(sublet.rental_unit_id);
    expect(source).not.toBeNull();
    // 申請在這件資產涵蓋的單位數只算原本的整戶，不把業者新增的分租單位算進去
    // 委託管理：伺服端把申請在這件資產的每個單位都帶進案件，含分租單位（見「涵蓋單位數」）
    expect(sources.every((s) => s.unitCount === (kind === 'management' ? 2 : 1))).toBe(true);
    if (kind !== 'management') expect(source!.propertyId).toBe(whole.id);
    // 使用者在對話框的選單裡找不到分租單位，所以不會改選它
    expect(sources.map(sourceKeyOf).join()).not.toContain(sublet.rental_unit_id);
    const res = await postBody(body);
    expect(res.status).toBe(201);
  });

  it('整戶已有進行中的同種案件時：兩頁都不列（分租單位不是替代的來源）', async () => {
    const { whole } = await setup(kind);
    const first = await dialogSources(whole.id, kind);
    expect((await postBody(first.body)).status).toBe(201);
    const { row, kinds } = await bothPages(whole.id);
    expect(kinds).not.toContain(kind);
    if (kind !== 'master_lease') expect(row.occupiedUnitIds?.[kind]).toContain(first.source!.rentalUnitIds?.[0] ?? first.source!.rentalUnitId ?? '');
  });
});

describe.each(KINDS)('對話框寫的涵蓋單位數等於伺服端實際帶入的數量：%s', (kind) => {
  it('新增分租單位之後，畫面的數量 = 案件標的數；帶入的物件仍是申請原本涵蓋的單位', async () => {
    const { whole, sublet } = await setup(kind);
    const { source, body } = await dialogSources(whole.id, kind);
    expect((await postBody(body)).status).toBe(201);
    const targets = await withTx(toDbContext(rc()), async (tx) => (await tx.query<{ rental_unit_id: string }>('SELECT t.rental_unit_id FROM org.case_targets t JOIN org.cases k ON k.org_id = t.org_id AND k.id = t.case_id WHERE k.case_kind = $1', [kind])).rows);
    const items = await withTx(toDbContext(rc()), async (tx) => (await tx.query<{ rental_unit_id: string }>('SELECT rental_unit_id FROM org.contract_mandate_items')).rows);
    const serverUnits = kind === 'management' ? items.map((r) => r.rental_unit_id) : targets.map((r) => r.rental_unit_id);
    expect(source!.unitCount).toBe(serverUnits.length);
    expect(source!.unitCount).toBe(kind === 'management' && serverUnits.includes(sublet.rental_unit_id) ? 2 : 1);
    expect(serverUnits).toContain(whole.rental_unit_id);
  });
});
