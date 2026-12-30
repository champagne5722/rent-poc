import { NextRequest } from 'next/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { seedCertificateCase, type CertificateCaseVariant } from '@/lib/inspection-certificates/test-kit';
import { setMailer } from '@/lib/mailer';
import { createMockMailer } from '@/lib/mailer/mock-mailer';
import { withTx } from '@/lib/pg/test-tx';
import { actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb, joinOrg } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import type { OrgTx } from '@/lib/pg/with-tx';
import type { OrgRole } from '@/lib/request-context';
import { POST as postOnSite } from './[id]/inspections/[inspectionId]/on-site-confirm/route';
import { GET as getList } from './[id]/inspections/route';
import { POST as tenantConfirm } from '../tenant/cases/[id]/inspections/[inspectionId]/confirm/route';
import { GET as tenantList } from '../tenant/cases/[id]/inspections/route';

// R6（#1035，ADR-0100 決議 5）：承租人在現場確認時，出租方或主辦組織記錄「現場確認」，不限自管，不經點交確認連結。
// 連線是 PGlite 的 app_rw，RLS、觸發器與 authorize() 都生效。
// 完成之後案件是否推進照 R11：自管是雙方確認，代管、包租與轉租要等點交證明。

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());
beforeEach(async () => {
  await kit.reset();
  // actAs 的固定帳號真的是 A 組織的成員：他被記成自管租賃與轉租的出租人，要是組織成員才算數（migration 0610）
  await joinOrg(kit, kit.orgA, TEST_PARTY_ID, 'admin');
  setMailer(createMockMailer());
  asOrg();
});
afterEach(() => setMailer(undefined));

const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const snap = async (res: Response) => ({ status: res.status, body: await res.text() });
const NOT_FOUND = { status: 404, body: JSON.stringify({ error: '案件不存在' }) };
const rec = (id: string, inspectionId: string) => ({ params: Promise.resolve({ id, inspectionId }) });
const listCtx = (id: string) => ({ params: Promise.resolve({ id }) });
const jsonReq = (method: string, payload?: unknown) =>
  new NextRequest('http://localhost/api/x', { method, headers: { 'content-type': 'application/json' }, body: payload === undefined ? undefined : JSON.stringify(payload) });

const inA = <T,>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: kit.orgA }, fn);
const asOrg = (role: OrgRole = 'admin', orgId = kit.orgA, partyId = TEST_PARTY_ID) =>
  actAsContext({ kind: 'org', orgId, hasPracticeEntity: false, userId: TEST_USER_ID, partyId, role, requestId: 't' });
const asTenant = (partyId: string) => actAsContext({ kind: 'party', userId: TEST_USER_ID, partyId, requestId: 't' });

const caseState = (caseId: string) => inA(async (tx) => (await tx.query<{ state: string }>(`SELECT state FROM org.cases WHERE id = $1`, [caseId])).rows[0].state);
const recordState = (id: string) => inA(async (tx) => (await tx.query<{ state: string }>(`SELECT state FROM org.inspection_records WHERE id = $1`, [id])).rows[0].state);
const confirmationRows = (recordId: string) =>
  inA(async (tx) =>
    (await tx.query<{ party_id: string; method: string; recorded_by_party_id: string | null }>(
      `SELECT party_id, method, recorded_by_party_id FROM org.inspection_confirmations WHERE record_id = $1 ORDER BY id`,
      [recordId],
    )).rows,
  );
const auditActions = () => inA(async (tx) => (await tx.query<{ action: string }>(`SELECT action FROM audit.events ORDER BY seq`)).rows.map((r) => r.action));

const LESSEES = [
  { email: 'lessee1@example.com', name: '王大同' },
  { email: 'lessee2@example.com', name: '林共同' },
];

async function seedPending(variant: CertificateCaseVariant, opts: { kind?: 'move_in' | 'move_out'; lessees?: typeof LESSEES } = {}) {
  const kind = opts.kind ?? 'move_in';
  const seed = await seedCertificateCase(kit, {
    variant,
    record: 'pending',
    recordKind: kind,
    state: kind === 'move_out' ? 'move_out' : 'active',
    lessees: opts.lessees ?? LESSEES.slice(0, 1),
    ...(variant === 'sublease' ? { landlord: { name: '王建國', email: 'wang.jianguo@beichen.example.com' } } : {}),
  });
  return seed;
}

describe('POST .../inspections/[inspectionId]/on-site-confirm：記錄現場確認（R6）', () => {
  it('租賃自管入住點交：出租方記錄後紀錄進入已確認，確認列記方式與記錄的人，不經承租人的連結', async () => {
    const seed = await seedPending('self_managed');
    const res = await postOnSite(jsonReq('POST'), rec(seed.caseId, seed.recordId));
    expect(res.status).toBe(200);
    const { data } = await json(res);
    expect(data).toMatchObject({ alreadyConfirmed: false, completed: true, caseAdvanced: false });
    expect(data.view.record.state).toBe('confirmed');
    expect(data.view.confirmations).toEqual([
      expect.objectContaining({ partyName: '王大同', relation: 'lessee', method: 'on_site', recordedByName: '路由測試帳號' }),
    ]);
    expect(await recordState(seed.recordId)).toBe('confirmed');
    expect(await confirmationRows(seed.recordId)).toEqual([{ party_id: Object.values(seed.lessees)[0], method: 'on_site', recorded_by_party_id: TEST_PARTY_ID }]);
    expect(await auditActions()).toEqual(expect.arrayContaining(['inspection.confirm_on_site', 'inspection.complete']));
    expect(await caseState(seed.caseId)).toBe('active');
  });

  it('不限自管：轉租與包租案件的入住點交也能記錄現場確認', async () => {
    for (const variant of ['sublease', 'master_lease'] as const) {
      const seed = await seedPending(variant);
      const res = await postOnSite(jsonReq('POST'), rec(seed.caseId, seed.recordId));
      expect(res.status).toBe(200);
      expect((await json(res)).data).toMatchObject({ completed: true });
      expect(await recordState(seed.recordId)).toBe('confirmed');
    }
  });

  it('承租人自己從連結確認：確認列的方式是 link，沒有記錄的人', async () => {
    const seed = await seedPending('self_managed');
    asTenant(Object.values(seed.lessees)[0]);
    expect((await tenantConfirm(jsonReq('POST'), rec(seed.caseId, seed.recordId))).status).toBe(200);
    expect(await confirmationRows(seed.recordId)).toEqual([{ party_id: Object.values(seed.lessees)[0], method: 'link', recorded_by_party_id: null }]);
  });

  it('多位承租人：沒指定是哪一位回 400 party_required；逐位記錄，最後一位記完才完成', async () => {
    const seed = await seedPending('self_managed', { lessees: LESSEES });
    const [first, second] = Object.values(seed.lessees);
    const missing = await postOnSite(jsonReq('POST'), rec(seed.caseId, seed.recordId));
    expect(missing.status).toBe(400);
    expect((await json(missing)).code).toBe('party_required');

    const one = await json(await postOnSite(jsonReq('POST', { partyId: first }), rec(seed.caseId, seed.recordId)));
    expect(one.data).toMatchObject({ completed: false, alreadyConfirmed: false });
    expect(one.data.view.progress).toEqual({ requiredCount: 2, confirmedCount: 1 });
    expect(await recordState(seed.recordId)).toBe('pending_lessee_confirmation');

    const two = await json(await postOnSite(jsonReq('POST', { partyId: second }), rec(seed.caseId, seed.recordId)));
    expect(two.data).toMatchObject({ completed: true });
    expect(await recordState(seed.recordId)).toBe('confirmed');
  });

  it('同一位承租人再記一次不報錯：alreadyConfirmed 為真，不新增確認列', async () => {
    const seed = await seedPending('self_managed', { lessees: LESSEES });
    const [first] = Object.values(seed.lessees);
    await postOnSite(jsonReq('POST', { partyId: first }), rec(seed.caseId, seed.recordId));
    const again = await json(await postOnSite(jsonReq('POST', { partyId: first }), rec(seed.caseId, seed.recordId)));
    expect(again.data).toMatchObject({ alreadyConfirmed: true, completed: false });
    expect(await confirmationRows(seed.recordId)).toHaveLength(1);
  });

  it('指定的人不是案件的承租人：400 not_a_lessee，不寫任何列', async () => {
    const seed = await seedPending('self_managed');
    const res = await postOnSite(jsonReq('POST', { partyId: newUlid() }), rec(seed.caseId, seed.recordId));
    expect(res.status).toBe(400);
    expect((await json(res)).code).toBe('not_a_lessee');
    expect(await confirmationRows(seed.recordId)).toEqual([]);
    const bad = await postOnSite(jsonReq('POST', { partyId: 42 }), rec(seed.caseId, seed.recordId));
    expect(bad.status).toBe(400);
  });

  it('草稿與已確認的紀錄不能記錄：409 invalid_transition', async () => {
    const draft = await seedCertificateCase(kit, { variant: 'self_managed', record: 'draft' });
    const draftRes = await postOnSite(jsonReq('POST'), rec(draft.caseId, draft.recordId));
    expect(draftRes.status).toBe(409);
    expect((await json(draftRes)).code).toBe('invalid_transition');
    const done = await seedCertificateCase(kit, { variant: 'self_managed', record: 'confirmed' });
    expect((await postOnSite(jsonReq('POST'), rec(done.caseId, done.recordId))).status).toBe(409);
  });

  it('紀錄不存在：404', async () => {
    const seed = await seedPending('self_managed');
    expect((await postOnSite(jsonReq('POST'), rec(seed.caseId, newUlid()))).status).toBe(404);
  });

  it('權限：唯讀角色與別的組織的回應與案件不存在逐位元相同，承租人 403，格式錯誤的 ID 404，案件與紀錄都不變', async () => {
    const seed = await seedPending('self_managed');
    asOrg('viewer');
    expect(await snap(await postOnSite(jsonReq('POST'), rec(seed.caseId, seed.recordId)))).toEqual(NOT_FOUND);
    asOrg('admin', kit.orgB, newUlid());
    expect(await snap(await postOnSite(jsonReq('POST'), rec(seed.caseId, seed.recordId)))).toEqual(NOT_FOUND);
    asTenant(Object.values(seed.lessees)[0]);
    expect((await postOnSite(jsonReq('POST'), rec(seed.caseId, seed.recordId))).status).toBe(403);
    asOrg();
    expect(await snap(await postOnSite(jsonReq('POST'), rec('not-a-ulid', seed.recordId)))).toEqual(NOT_FOUND);
    expect(await confirmationRows(seed.recordId)).toEqual([]);
    expect(await recordState(seed.recordId)).toBe('pending_lessee_confirmation');
  });

  it('GET 列表的確認列帶方式：畫面能顯示「現場確認」', async () => {
    const seed = await seedPending('self_managed');
    await postOnSite(jsonReq('POST'), rec(seed.caseId, seed.recordId));
    const list = await json(await getList(jsonReq('GET'), listCtx(seed.caseId)));
    expect(list.data[0].confirmations[0]).toMatchObject({ method: 'on_site' });
  });
});

describe('現場確認的稽核與承租人端視圖', () => {
  it('稽核：inspection.confirm_on_site 的行為者是記錄的人，payload 有確認的承租人 party ID', async () => {
    const seed = await seedPending('self_managed');
    expect((await postOnSite(jsonReq('POST'), rec(seed.caseId, seed.recordId))).status).toBe(200);
    const rows = await inA(
      async (tx) =>
        (await tx.query<{ actor_type: string; actor_id: string | null; payload: Record<string, unknown> }>(`SELECT actor_type, actor_id, payload FROM audit.events WHERE action = 'inspection.confirm_on_site'`)).rows,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actor_type: 'party', actor_id: TEST_PARTY_ID });
    expect(rows[0].payload).toMatchObject({ caseId: seed.caseId, lesseePartyId: Object.values(seed.lessees)[0], confirmed: 1, required: 1 });
  });

  it('承租人端讀到一筆現場確認：回應不含記錄人姓名與確認方式', async () => {
    const seed = await seedPending('self_managed');
    await postOnSite(jsonReq('POST'), rec(seed.caseId, seed.recordId));
    asTenant(Object.values(seed.lessees)[0]);
    const res = await tenantList(jsonReq('GET'), listCtx(seed.caseId));
    expect(res.status).toBe(200);
    const text = JSON.stringify(await json(res));
    // 承租人看自己那一筆確認：顯示自己的帳號名稱（#1783 的定案：看自己那一列，顯示自己的帳號名稱）
    expect(text).toContain('"partyName":"lessee1"');
    expect(text).not.toContain('on_site');
    expect(text).not.toContain('recordedBy');
    expect(text).not.toContain('路由測試帳號');
  });

  it('本文不是合法的 JSON：400，紀錄不變', async () => {
    const seed = await seedPending('self_managed');
    const bad = new NextRequest('http://localhost/api/x', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{not json' });
    expect((await postOnSite(bad, rec(seed.caseId, seed.recordId))).status).toBe(400);
    expect(await confirmationRows(seed.recordId)).toEqual([]);
  });
});

describe('現場確認與退租點交完成的定義（R6 加 R11）', () => {
  it('租賃自管退租點交：現場確認全部完成後案件進 settling', async () => {
    const seed = await seedPending('self_managed', { kind: 'move_out' });
    const res = await json(await postOnSite(jsonReq('POST'), rec(seed.caseId, seed.recordId)));
    expect(res.data).toMatchObject({ completed: true, caseAdvanced: true });
    expect(await caseState(seed.caseId)).toBe('settling');
  });

  it('轉租與包租的退租點交：現場確認完成但案件仍在 move_out，要等點交證明', async () => {
    for (const variant of ['sublease', 'master_lease'] as const) {
      const seed = await seedPending(variant, { kind: 'move_out' });
      const res = await json(await postOnSite(jsonReq('POST'), rec(seed.caseId, seed.recordId)));
      expect(res.data).toMatchObject({ completed: true, caseAdvanced: false });
      expect(await caseState(seed.caseId)).toBe('move_out');
    }
  });
});
