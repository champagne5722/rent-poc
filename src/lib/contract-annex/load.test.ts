import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as createContractRoute } from '@/app/api/contracts/route';
import { grantPropertyToPractice, seedPracticeOrg } from '@/lib/case-store/entry-test-kit';
import { createVerifiedProperty } from '@/lib/ownership/test-kit';
import { withTx } from '@/lib/pg/database';
import { actAs, actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import { loadContractAnnex } from './load';

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

// 附件頁的資料載入（#862）：讀真實的資料庫（PGlite），看得到的範圍由授權與列層級安全決定。
// 別的組織的合約、範本 v3 的包租合約、非包租合約，對外同一個結果：找不到。

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());

const OWNER_PARTY = newUlid();
beforeEach(async () => {
  await kit.reset();
  await seedPracticeOrg(kit, { orgId: kit.orgA });
  await kit.asOwner(async (db) => {
    await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'owner-load@example.com', '王大明') ON CONFLICT DO NOTHING`, [OWNER_PARTY]);
  });
  actAs(kit.orgA);
});

const create = async (payload: Record<string, unknown>) => {
  const res = await createContractRoute(new NextRequest('http://localhost/api/contracts', { method: 'POST', body: JSON.stringify(payload) }));
  expect(res.status).toBe(201);
  return ((await res.json()) as { data: { id: string } }).data.id;
};

/** 業者建一份包租合約草稿（範本 v4）。 */
async function newMasterLease(): Promise<string> {
  const g = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'master_lease', submittedByPartyId: OWNER_PARTY });
  return create({ property_id: g.propertyId, case_kind: 'master_lease', request_id: g.requestId });
}

/** 種子的身分改合約欄位，把範本版本改成別的版本。 */
const setTemplateVersion = (contractId: string, version: number) =>
  kit.asSeed(() => withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, (tx) => tx.query(`UPDATE org.contracts SET fields = jsonb_set(fields, '{templateVersion}', $2::jsonb) WHERE id = $1`, [contractId, String(version)])));

describe('loadContractAnnex', () => {
  it('自己組織的 v4 包租合約草稿：附件一與附件三都讀得到，草稿可以改寫，簽署方式預設電子簽署', async () => {
    const id = await newMasterLease();
    for (const kind of ['condition', 'repair'] as const) {
      const result = await loadContractAnnex(id, kind);
      expect(result.kind).toBe('ok');
      if (result.kind !== 'ok') return;
      expect(result.view).toMatchObject({ id, kind, editable: true, statusLabel: '草稿', signingMethod: 'online', documentName: '住宅包租契約書' });
    }
  });

  it('合約改成紙本簽署之後，簽署方式是 paper', async () => {
    const id = await newMasterLease();
    await kit.asSeed(() => withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, (tx) => tx.query(`UPDATE org.contracts SET signing_method = 'paper' WHERE id = $1`, [id])));
    const result = await loadContractAnnex(id, 'condition');
    expect(result.kind === 'ok' && result.view.signingMethod).toBe('paper');
  });

  it('別的組織的合約是找不到', async () => {
    const id = await newMasterLease();
    actAs(kit.orgB);
    expect(await loadContractAnnex(id, 'condition')).toEqual({ kind: 'not_found' });
    expect(await loadContractAnnex(id, 'repair')).toEqual({ kind: 'not_found' });
  });

  it('範本 v3 的包租合約沒有附件，是找不到', async () => {
    const id = await newMasterLease();
    await setTemplateVersion(id, 3);
    expect(await loadContractAnnex(id, 'condition')).toEqual({ kind: 'not_found' });
    expect(await loadContractAnnex(id, 'repair')).toEqual({ kind: 'not_found' });
    await setTemplateVersion(id, 4);
    expect((await loadContractAnnex(id, 'condition')).kind).toBe('ok');
  });

  it('非包租合約是找不到', async () => {
    const propertyId = await createVerifiedProperty(kit);
    const id = await create({ property_id: propertyId, case_kind: 'lease' });
    expect(await loadContractAnnex(id, 'condition')).toEqual({ kind: 'not_found' });
    expect(await loadContractAnnex(id, 'repair')).toEqual({ kind: 'not_found' });
  });

  it('不存在的合約與格式錯誤的 id 是找不到；不是組織身分是 forbidden', async () => {
    const id = await newMasterLease();
    expect(await loadContractAnnex(newUlid(), 'condition')).toEqual({ kind: 'not_found' });
    expect(await loadContractAnnex('P-03', 'condition')).toEqual({ kind: 'not_found' });
    actAsContext({ kind: 'tenant', requestId: 'test', userId: TEST_USER_ID, partyId: TEST_PARTY_ID } as never);
    expect(await loadContractAnnex(id, 'condition')).toEqual({ kind: 'forbidden' });
  });

  it('草稿：有編輯權限的成員可以改寫；唯讀成員（viewer）只看內容，也帶未經法務審閱的標示（#1195）', async () => {
    const id = await newMasterLease();
    const admin = await loadContractAnnex(id, 'condition');
    expect(admin.kind === 'ok' && admin.view).toMatchObject({ editable: true, lockedReason: null, legalNotice: '住宅包租契約書範本 v4 未經法務審閱，不得用於正式簽約' });
    actAsContext({ kind: 'org', orgId: kit.orgA, hasPracticeEntity: false, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role: 'viewer', requestId: 'test' });
    for (const kind of ['condition', 'repair'] as const) {
      const viewer = await loadContractAnnex(id, kind);
      expect(viewer.kind === 'ok' && viewer.view).toMatchObject({ editable: false, statusLabel: '草稿' });
      expect(viewer.kind === 'ok' && viewer.view.lockedReason).toContain('沒有編輯草稿的權限');
    }
  });
});
