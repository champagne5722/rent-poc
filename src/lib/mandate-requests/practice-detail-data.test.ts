import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as postContract } from '@/app/api/contracts/route';
import { grantPropertyToPractice, seedPracticeOrg } from '@/lib/case-store/entry-test-kit';
import { listCaseSummaries } from '@/lib/case-store';
import { withTx } from '@/lib/pg/database';
import { actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import type { OrgRole } from '@/lib/request-context';
import type { OrgTx } from '@/lib/pg/with-tx';
import { loadRequestDetail } from './page-load';
import { loadRequestCases, loadRequestManagerCertificate, loadRequestPrincipal, loadRequestUnitMarks, requestHasPrincipalData } from './practice-detail-data';

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

// 業者申請詳情的資料載入（MIL-210 畫面段，F3 與 F4）。連線是 PGlite 的 app_rw，RLS 生效。
// 甲組織（kit.orgA）是業者，乙組織（kit.orgB）是屋主。屋主送出申請時是王先生，同意了告知。

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());

const WANG_PARTY = newUlid();

beforeEach(async () => {
  await kit.reset();
  await kit.asOwner((db) => db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'wang@example.com', '王先生')`, [WANG_PARTY]));
  await seedPracticeOrg(kit, { orgId: kit.orgA });
  // loadRequestDetail 會先問資料庫這份申請是不是代辦申請（MIL-263 段一），那個函式要求呼叫者的組織在資料庫裡是業者
  await kit.asOwner((db) => db.query(`UPDATE control.orgs SET kind = 'practice' WHERE id = $1`, [kit.orgA]));
  actAsPractice();
});

function actAsPractice(role: OrgRole = 'admin', orgId = kit.orgA): void {
  actAsContext({ kind: 'org', orgId, orgKind: 'practice', userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role, requestId: 'test' });
}

const inPractice = <T>(fn: (tx: OrgTx) => Promise<T>, orgId = kit.orgA) => withTx({ kind: 'org', orgId, partyId: TEST_PARTY_ID }, fn);
const principalReads = () =>
  inPractice(async (tx) => (await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM audit.events WHERE action = 'request.principal_read'`)).rows[0].n);

const granted = (extra: { principalNoticeVersion?: number | null; kind?: 'management' | 'master_lease'; submittedByPartyId?: string } = {}) =>
  grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'management', submittedByPartyId: WANG_PARTY, ...extra });

const draftManagement = (requestId: string) => postContract(new NextRequest('http://localhost/api/contracts', { method: 'POST', body: JSON.stringify({ case_kind: 'management', request_id: requestId }) }));

describe('requestHasPrincipalData', () => {
  it('只有已接受與已完成的申請有委託人資料', () => {
    expect(['accepted', 'completed'].every(requestHasPrincipalData)).toBe(true);
    for (const status of ['pending_owner', 'pending_practice', 'declined', 'ended', 'expired', 'withdrawn']) expect(requestHasPrincipalData(status)).toBe(false);
  });
});

describe('委託人（F4）', () => {
  it('admin 與 staff：已接受而且屋主同意告知時讀得到姓名與 email，每次讀取寫一筆稽核', async () => {
    const g = await granted();
    for (const role of ['admin', 'staff'] as const) {
      const before = await principalReads();
      const principal = await inPractice((tx) => loadRequestPrincipal(tx, g.requestId, { role, status: 'accepted' }));
      expect(principal).toEqual({ access: 'granted', display_name: '王先生', email: 'wang@example.com' });
      expect(await principalReads()).toBe(before + 1);
    }
  });

  it('viewer：不讀，也不寫稽核', async () => {
    const g = await granted();
    const principal = await inPractice((tx) => loadRequestPrincipal(tx, g.requestId, { role: 'viewer', status: 'accepted' }));
    expect(principal).toEqual({ access: 'hidden' });
    expect(await principalReads()).toBe(0);
  });

  it('申請不是已接受或已完成：不讀，也不寫稽核', async () => {
    const g = await granted();
    for (const status of ['pending_practice', 'ended', 'declined']) {
      expect(await inPractice((tx) => loadRequestPrincipal(tx, g.requestId, { role: 'admin', status }))).toEqual({ access: 'hidden' });
    }
    expect(await principalReads()).toBe(0);
  });

  it('屋主沒有同意告知：讀不到（unavailable），不寫稽核', async () => {
    const g = await granted({ principalNoticeVersion: null });
    expect(await inPractice((tx) => loadRequestPrincipal(tx, g.requestId, { role: 'admin', status: 'accepted' }))).toEqual({ access: 'unavailable' });
    expect(await principalReads()).toBe(0);
  });

  it('舊的申請沒有送出者：讀不到，與沒有同意告知相同', async () => {
    const g = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'management' });
    expect(await inPractice((tx) => loadRequestPrincipal(tx, g.requestId, { role: 'admin', status: 'accepted' }))).toEqual({ access: 'unavailable' });
  });

  it('別的業者拿這份申請的 ID：讀不到', async () => {
    const g = await granted();
    const rival = newUlid();
    await kit.asOwner((db) => db.query(`INSERT INTO control.orgs (id, name, kind) VALUES ($1, '別的業者', 'practice')`, [rival]));
    await seedPracticeOrg(kit, { orgId: rival, managerPartyId: newUlid() });
    expect(await inPractice((tx) => loadRequestPrincipal(tx, g.requestId, { role: 'admin', status: 'accepted' }), rival)).toEqual({ access: 'unavailable' });
  });
});

describe('建號、權利範圍與管理人員證號', () => {
  it('每個租賃單位一列，只有委託人自己的建號與權利範圍', async () => {
    const g = await granted();
    const marks = await inPractice((tx) => loadRequestUnitMarks(tx, g.requestId));
    expect(marks).toHaveLength(1);
    expect(marks[0].rental_unit_id).toBe(g.unitId);
    expect(Object.keys(marks[0]).sort()).toEqual(['building_no', 'rental_unit_id', 'rights']);
  });

  it('申請結束之後：沒有任何列', async () => {
    const g = await granted();
    await kit.asOwner((db) => db.query(`UPDATE registry.mandate_requests SET status = 'ended', closed_at = now(), closed_by = 'owner' WHERE id = $1`, [g.requestId]));
    expect(await inPractice((tx) => loadRequestUnitMarks(tx, g.requestId))).toEqual([]);
    expect(await inPractice((tx) => loadRequestManagerCertificate(tx, g.requestId))).toBeNull();
  });

  it('管理人員的證書字號', async () => {
    const g = await granted();
    expect(await inPractice((tx) => loadRequestManagerCertificate(tx, g.requestId))).toMatch(/\S/);
  });
});

describe('這份申請已建立的案件（F3）', () => {
  it('建立前是空陣列，建立後列出業者自己主辦的委託管理案件，委託管理案件沒有物件', async () => {
    const g = await granted();
    expect(await inPractice((tx) => loadRequestCases(tx, g.requestId))).toEqual([]);
    const res = await draftManagement(g.requestId);
    expect(res.status).toBe(201);
    const caseId = ((await res.json()) as { data: { case_id: string } }).data.case_id;
    expect(await inPractice((tx) => loadRequestCases(tx, g.requestId))).toEqual([{ id: caseId, case_kind: 'management', state: 'draft', property_id: null }]);
  });

  it('只列來源是這份申請的案件：別份申請的案件不列', async () => {
    const first = await granted();
    const second = await granted();
    await draftManagement(first.requestId);
    expect(await inPractice((tx) => loadRequestCases(tx, second.requestId))).toEqual([]);
  });

  it('別的組織拿這份申請的 ID：沒有任何案件（不新增跨組織的讀取）', async () => {
    const g = await granted();
    await draftManagement(g.requestId);
    expect(await inPractice((tx) => listCaseSummaries(tx, { sourceRequestId: g.requestId }), kit.orgB)).toEqual([]);
  });
});

describe('loadRequestDetail 的業者分支', () => {
  it('admin：委託人、建號、證號、案件都載入', async () => {
    const g = await granted();
    await draftManagement(g.requestId);
    const result = await loadRequestDetail(g.requestId);
    if (result.kind !== 'practice') throw new Error('應該是業者分支');
    expect(result.canDraft).toBe(true);
    expect(result.principal).toMatchObject({ access: 'granted', display_name: '王先生' });
    expect(result.unitMarks).toHaveLength(1);
    expect(result.managerCertificateNo).not.toBeNull();
    expect(result.cases).toHaveLength(1);
    expect(result.request.units.map((u) => u.property_id)).toEqual([g.propertyId]);
  });

  it('viewer：不載入委託人，不寫稽核，也不能擬約', async () => {
    const g = await granted();
    actAsPractice('viewer');
    const result = await loadRequestDetail(g.requestId);
    if (result.kind !== 'practice') throw new Error('應該是業者分支');
    expect(result.canDraft).toBe(false);
    expect(result.principal).toEqual({ access: 'hidden' });
    expect(JSON.stringify(result)).not.toContain('wang@example.com');
    expect(await principalReads()).toBe(0);
  });

  it('屋主沒有同意告知：委託人是 unavailable', async () => {
    const g = await granted({ principalNoticeVersion: null });
    const result = await loadRequestDetail(g.requestId);
    if (result.kind !== 'practice') throw new Error('應該是業者分支');
    expect(result.principal).toEqual({ access: 'unavailable' });
  });

  it('申請已結束：沒有單位、建號與案件，不讀委託人', async () => {
    const g = await granted();
    await kit.asOwner((db) => db.query(`UPDATE registry.mandate_requests SET status = 'ended', closed_at = now(), closed_by = 'owner' WHERE id = $1`, [g.requestId]));
    const result = await loadRequestDetail(g.requestId);
    if (result.kind !== 'practice') throw new Error('應該是業者分支');
    expect(result.request.units).toEqual([]);
    expect(result.unitMarks).toEqual([]);
    expect(result.cases).toEqual([]);
    expect(result.principal).toEqual({ access: 'hidden' });
  });
});

describe('loadRequestDetail 的屋主分支：業者建立的案件（MIL-252）', () => {
  const actAsOwner = (partyId = WANG_PARTY) => actAsContext({ kind: 'org', orgId: kit.orgB, orgKind: 'owner', userId: newUlid(), partyId, role: 'admin', requestId: 'test' });

  it('業者建立案件前 caseId 是 null，建立後是案件 ID', async () => {
    const g = await granted();
    actAsOwner();
    const before = await loadRequestDetail(g.requestId);
    if (before.kind !== 'owner') throw new Error('應該是屋主分支');
    expect(before.caseId).toBeNull();

    actAsPractice();
    const res = await draftManagement(g.requestId);
    const caseId = ((await res.json()) as { data: { case_id: string } }).data.case_id;
    actAsOwner();
    const after = await loadRequestDetail(g.requestId);
    if (after.kind !== 'owner') throw new Error('應該是屋主分支');
    expect(after.caseId).toBe(caseId);
  });

  it('不是委託人的成員讀不到案件 ID', async () => {
    const g = await granted();
    await draftManagement(g.requestId);
    const other = newUlid();
    await kit.asOwner((db) => db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'other@example.com', '同組織的人')`, [other]));
    actAsOwner(other);
    const result = await loadRequestDetail(g.requestId);
    if (result.kind !== 'owner') throw new Error('應該是屋主分支');
    expect(result.caseId).toBeNull();
  });
});
