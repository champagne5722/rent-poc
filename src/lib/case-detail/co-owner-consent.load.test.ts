import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as createContract } from '@/app/api/contracts/route';
import { grantPropertyToPractice, seedPracticeOrg } from '@/lib/case-store/entry-test-kit';
import { loadCaseListRows } from '@/lib/case-list/db-rows';
import { twoHalves } from '@/lib/ownership/outcome-cases';
import { createPropertyAt } from '@/lib/ownership/test-kit';
import { withTx } from '@/lib/pg/database';
import { actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import type { OrgTx } from '@/lib/pg/with-tx';
import { CO_OWNER_GAP_TEXT } from './co-owner-consent';
import { readCaseDetail } from './load';

// #1052：案件詳情的共有人同意區，和案件列表讀同一個完成狀態（case-store/gate-facts）。
// 甲組織（kit.orgA）：屋主主辦，或業者主辦。乙組織（kit.orgB）：屋主。真實的 migration 與 RLS（app_rw）。

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));
// 送簽的出租權源與欄位檢查不是這裡要測的
vi.mock('../contract-types', async (original) => ({ ...(await original<typeof import('../contract-types')>()), missingFieldsForSendOf: () => [] }));

let kit: RouteDb;
const NOW = new Date();
let allowRead = true;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());
beforeEach(async () => {
  allowRead = true;
  await kit.reset();
  await seedPracticeOrg(kit, { orgId: kit.orgA });
});

const asOrg = <T>(orgId: string, fn: (tx: OrgTx) => Promise<T>): Promise<T> => withTx({ kind: 'org', orgId, partyId: TEST_PARTY_ID }, fn);
const detailOf = (orgId: string, caseId: string) => asOrg(orgId, (tx) => readCaseDetail(tx, { caseId, now: NOW, can: { coOwnerConsentRead: async () => allowRead, contractActions: async () => ({ canWrite: true, canVoid: true, canSign: true, canRefetch: true }) } }));
const listRowOf = async (orgId: string, caseId: string) => (await asOrg(orgId, (tx) => loadCaseListRows(tx, NOW))).find((r) => r.id === caseId);
const post = (body: Record<string, unknown>) => createContract(new NextRequest('http://localhost/api/contracts', { method: 'POST', body: JSON.stringify(body) }));
const actAs = (orgId: string, practice: boolean) => actAsContext({ kind: 'org', orgId, hasPracticeEntity: practice, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role: 'admin', requestId: 'test' });
const caseOf = async (orgId: string, contractId: string) => (await asOrg(orgId, async (tx) => (await tx.query<{ case_id: string }>('SELECT case_id FROM org.contracts WHERE id = $1', [contractId])).rows[0])).case_id;

/** 屋主主辦：甲組織是第 1 列，兩位各 1/2（或單獨所有），建一件租賃草稿案件。 */
async function ownerLease(roster?: ReturnType<typeof twoHalves>) {
  actAs(kit.orgA, false);
  const propertyId = await createPropertyAt(kit, 'verified', { orgId: kit.orgA, ...(roster ? { roster } : {}) });
  const created = await post({ property_id: propertyId, case_kind: 'lease' });
  expect(created.status).toBe(201);
  const contractId = ((await created.json()) as { data: { id: string } }).data.id;
  return { propertyId, contractId, caseId: await caseOf(kit.orgA, contractId) };
}

/** 業者主辦：甲組織是業者，乙組織是屋主（第 1 列，兩位各 1/2）。包租案件，屋主是出租人。 */
async function practiceCase() {
  const granted = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'master_lease', submittedByPartyId: TEST_PARTY_ID, roster: twoHalves(1) });
  actAs(kit.orgA, true);
  const created = await post({ property_id: granted.propertyId, case_kind: 'master_lease', request_id: granted.requestId });
  expect(created.status).toBe(201);
  const contractId = ((await created.json()) as { data: { id: string } }).data.id;
  return { ...granted, contractId, caseId: await caseOf(kit.orgA, contractId) };
}

describe('屋主主辦的案件：標的有多位所有權人', () => {
  it('屋主處理：帶合約與物件編號，還缺共有人同意；共有人同意書那一項寫出原因', async () => {
    const { caseId, contractId, propertyId } = await ownerLease(twoHalves(1));
    const view = await detailOf(kit.orgA, caseId);
    expect(view!.coOwnerConsent).toEqual({ mode: 'manage', met: false, gap: 'consent_missing', contractId, propertyId, draft: true });
    const item = [...view!.signingItems, ...view!.otherItems].find((i) => i.requirementKey === 'lease.co_owner_consent');
    expect(item).toMatchObject({ title: '共有人同意書', status: 'todo', next: CO_OWNER_GAP_TEXT.consent_missing });
  });

  it('步驟、進度、前提與案件列表相同（同一個讀取）', async () => {
    const { caseId } = await ownerLease(twoHalves(1));
    const view = await detailOf(kit.orgA, caseId);
    const row = await listRowOf(kit.orgA, caseId);
    expect(row).toBeDefined();
    expect(view!.step).toBe(row!.step);
    expect(view!.progress).toEqual(row!.progress);
    expect(view!.prerequisites.filter((p) => !p.effective).map((p) => p.caseName)).toEqual(row!.blockedBy);
  });

  it('單獨所有（沒有所有權部）：不顯示這一區，也沒有共有人同意書那一項', async () => {
    const { caseId } = await ownerLease();
    const view = await detailOf(kit.orgA, caseId);
    expect(view!.coOwnerConsent).toBeUndefined();
    expect([...view!.signingItems, ...view!.otherItems].some((i) => i.requirementKey === 'lease.co_owner_consent')).toBe(false);
  });

  it('合約送簽後：仍顯示，但不是草稿（畫面沒有上傳與撤下）', async () => {
    const { caseId, contractId } = await ownerLease(twoHalves(1));
    await kit.asOwner(async (db) => {
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
      await db.query(`UPDATE org.contracts SET status = 'awaiting_tenant' WHERE id = $1`, [contractId]);
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    });
    const view = await detailOf(kit.orgA, caseId);
    expect(view!.coOwnerConsent).toMatchObject({ mode: 'manage', draft: false });
    // 送簽之後共有人撤回同意：那一項回到還沒完成，而且排在契約書前面。簽署中的契約書仍然要看得到撤回（#1677）
    expect(view!.signingItems.map((i) => [i.requirementKey, i.status])).toEqual([['lease.co_owner_consent', 'todo'], ['lease.contract', 'signing']]);
    expect(view!.mainAction).toMatchObject({ contractId, keys: ['void'], primary: null });
  });
});

describe('來源申請無效，標的不是多位所有權人（單獨所有、業者主辦）', () => {
  async function soleRequestCase(state: string) {
    const granted = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'master_lease', submittedByPartyId: TEST_PARTY_ID });
    actAs(kit.orgA, true);
    const created = await post({ property_id: granted.propertyId, case_kind: 'master_lease', request_id: granted.requestId });
    expect(created.status).toBe(201);
    const contractId = ((await created.json()) as { data: { id: string } }).data.id;
    const caseId = await caseOf(kit.orgA, contractId);
    await kit.asOwner(async (db) => {
      await db.query(`UPDATE registry.mandate_requests SET status = 'ended', closed_at = now(), closed_by = 'owner' WHERE id = $1`, [granted.requestId]);
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
      await db.query(`ALTER TABLE org.cases DISABLE TRIGGER USER`);
      await db.query(`UPDATE org.cases SET state = $2 WHERE id = $1`, [caseId, state]);
      await db.query(`ALTER TABLE org.cases ENABLE TRIGGER USER`);
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    });
    return caseId;
  }

  it('草稿：寫出來源申請已經無效', async () => {
    const view = await detailOf(kit.orgA, await soleRequestCase('draft'));
    expect(view!.coOwnerConsent).toEqual({ mode: 'status', met: null, gap: 'source_invalid' });
  });

  it.each(['aborted', 'closed', 'active'])('%s：申請本來就會無效，不顯示這一區', async (state) => {
    const view = await detailOf(kit.orgA, await soleRequestCase(state));
    expect(view!.coOwnerConsent).toBeUndefined();
  });
});

describe('唯讀成員', () => {
  it('不能讀同意書摘要的身分：不丟錯，這一區只顯示完成了沒有與原因，沒有票數', async () => {
    const { caseId } = await ownerLease(twoHalves(1));
    allowRead = false;
    const view = await detailOf(kit.orgA, caseId);
    expect(view!.coOwnerConsent).toEqual({ mode: 'status', met: false, gap: 'unclear' });
  });
});

describe('同意完成之後', () => {
  it('契約已簽完算完成：沒有原因，共有人同意書那一項是已完成，步驟與案件列表相同', async () => {
    const { caseId, contractId } = await ownerLease(twoHalves(1));
    await kit.asOwner(async (db) => {
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
      await db.query(`UPDATE org.contracts SET status = 'completed' WHERE id = $1`, [contractId]);
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    });
    const view = await detailOf(kit.orgA, caseId);
    expect(view!.coOwnerConsent).toMatchObject({ mode: 'manage', met: true, gap: null, draft: false });
    expect([...view!.signingItems, ...view!.otherItems].find((i) => i.requirementKey === 'lease.co_owner_consent')).toMatchObject({ status: 'done' });
    expect(view!.step).toBe((await listRowOf(kit.orgA, caseId))!.step);
  });
});

describe('業者主辦的案件：只有完成了沒有與原因', () => {
  it('業者：狀態與原因，序列化後沒有票數、共有人姓名與列號', async () => {
    const { caseId } = await practiceCase();
    const view = await detailOf(kit.orgA, caseId);
    expect(view!.coOwnerConsent).toEqual({ mode: 'status', met: false, gap: 'unclear' });
    expect(view!.scope).toBe('host');
    const json = JSON.stringify(view);
    // 共有人的姓名來自所有權部（王○明、王○華）。出租人那一列顯示的「王大明」是業者自己在合約填的甲方姓名（#1783），不是名冊上的
    expect(json).not.toMatch(/王○|holder|row_no|rowNo|agreed_count|verified_count|required_count|agreed_share|share_num/);
    expect((view!.members ?? []).filter((m) => m.relationLabel === '出租人').map((m) => m.name)).toEqual(['王大明']);
  });

  it('業者的步驟與案件列表相同，來源申請結束後寫出原因，不當成還缺同意', async () => {
    const { caseId, requestId } = await practiceCase();
    const before = await detailOf(kit.orgA, caseId);
    const row = await listRowOf(kit.orgA, caseId);
    expect(before!.step).toBe(row!.step);
    await kit.asOwner((db) => db.query(`UPDATE registry.mandate_requests SET status = 'ended', closed_at = now(), closed_by = 'owner' WHERE id = $1`, [requestId]));
    const after = await detailOf(kit.orgA, caseId);
    expect(after!.coOwnerConsent).toEqual({ mode: 'status', met: null, gap: 'source_invalid' });
  });

  it('屋主在這種案件：看到狀態與原因，加到申請詳情的編號；沒有票數與姓名', async () => {
    const { caseId, requestId } = await practiceCase();
    const view = await detailOf(kit.orgB, caseId);
    expect(view!.scope).toBe('member');
    expect(view!.coOwnerConsent).toEqual({ mode: 'owner_member', met: false, gap: 'unclear', requestId });
    expect(JSON.stringify(view)).not.toMatch(/王|holder|row_no|rowNo|agreed_count|verified_count|required_count|agreed_share|share_num/);
  });
});
