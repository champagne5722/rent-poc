import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { grantPropertyToPractice, seedPracticeOrg } from '../case-store/entry-test-kit';
import { twoHalves } from '../ownership/outcome-cases';
import { withTx } from '../pg/database';
import { actAsContext, nextAnchorKey, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '../pg/route-test-kit';
import { newUlid } from '../pg/ulid';
import { taipeiDateOf } from '../review-period';
import { toDbContext, type RequestContext } from '../request-context';
import { loadAssetDetailIn } from '../asset-detail/load';
import { POST as postSublet } from '@/app/api/properties/[id]/sublet-units/route';
import { readLiveAssetInput } from './live-load';
import { buildLiveAssetRows } from './live-rows';
import type { PropertyAssetRow } from './row';

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

// 業者的「發起流動」在真實申請資料上的兩頁一致（#1249）：整戶上的申請、兩位共有人各送申請給同一家業者。
// 甲組織（kit.orgA）是業者，乙組織（kit.orgB）是屋主。

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());
beforeEach(async () => {
  await kit.reset();
  await seedPracticeOrg(kit, { orgId: kit.orgA, licenses: { management: 'verified', master_lease: 'verified', brokerage: 'verified' } });
});

type OrgRc = Extract<RequestContext, { kind: 'org' }>;
const rc = (): OrgRc => ({ kind: 'org', orgId: kit.orgA, hasPracticeEntity: true, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role: 'admin', requestId: 'test' });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

/** 兩頁看到的同一件資產：列表列的動作與詳情的動作。 */
async function bothPages(propertyId: string) {
  const context = rc();
  const input = await withTx(toDbContext(context), (tx) => readLiveAssetInput(tx, context.orgId, new Date(), { cases: true, movables: true, canCreate: true }));
  const rows = buildLiveAssetRows(input).filter((r): r is PropertyAssetRow => r.view === 'property' && r.established);
  const detail = await withTx(toDbContext(context), (tx) => loadAssetDetailIn(tx, context, propertyId, taipeiDateOf(new Date())));
  if (detail.kind !== 'ok') throw new Error(`詳情打不開：${detail.kind}`);
  return { rows, row: rows.find((r) => r.id === propertyId), listed: rows.map((r) => r.id), detail: detail.detail };
}

async function addSublet(propertyId: string) {
  actAsContext(rc());
  const res = await postSublet(new NextRequest('http://localhost/x', { method: 'POST', body: JSON.stringify({ label: '301', confirmed: true }) }), ctx(propertyId));
  expect(res.status).toBe(201);
}

describe('整戶上的已接受申請，業者之後新增分租單位：分租單位的列也帶著申請，兩頁照列（必改 2 的情境查證）', () => {
  it('包租：申請涵蓋整戶、整戶被分租單位取代後，兩頁仍列出包租', async () => {
    const granted = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'master_lease' });
    await addSublet(granted.propertyId);
    const { row, detail } = await bothPages(granted.propertyId);
    expect(row?.actions.map((a) => a.kind)).toContain('master_lease');
    expect(detail.actions.map((a) => a.kind)).toEqual(row!.actions.map((a) => a.kind));
  });

  it('委託管理：同上，且列表顯示的租賃單位不變（整戶不列）', async () => {
    const granted = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'management' });
    await addSublet(granted.propertyId);
    const { row, detail } = await bothPages(granted.propertyId);
    expect(row?.units.map((u) => u.label)).not.toContain('整戶');
    expect(row?.actions.map((a) => a.kind)).toContain('management');
    expect(detail.actions.map((a) => a.kind)).toEqual(row!.actions.map((a) => a.kind));
  });
});

describe('兩位共有人各送申請給同一家業者（小項查證）', () => {
  it('列表與詳情的動作相同', async () => {
    const orgC = newUlid();
    await kit.asOwner((db) => db.query(`INSERT INTO control.orgs (id, name) VALUES ($1, '弟弟')`, [orgC]));
    const key = nextAnchorKey();
    const first = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'management', roster: twoHalves(1), anchorKey: key });
    await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, ownerOrgId: orgC, kind: 'management', roster: twoHalves(2), anchorKey: key });
    const { rows, row, detail } = await bothPages(first.propertyId);
    expect(rows).toHaveLength(1);
    expect(detail.actions.map((a) => a.kind)).toEqual(row!.actions.map((a) => a.kind));
    expect(detail.units.length).toBe(row!.units.length);
  });
});
