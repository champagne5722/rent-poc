import { ATTACH_CONTRACT_SQL } from '@/lib/case-store/link-sql';
import { NextRequest } from 'next/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { findOrCreateParty, insertCaseMember } from '@/lib/case-store';
import { annexRowOf } from '@/lib/equipment';
import { setMailer } from '@/lib/mailer';
import { createMockMailer } from '@/lib/mailer/mock-mailer';
import { placeMovable } from '@/lib/movables/test-kit';
import { createVerifiedProperty } from '@/lib/ownership/test-kit';
import { withTx } from '@/lib/pg/database';
import { actAs, actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import type { OrgRole } from '@/lib/request-context';
import type { EquipmentAnnexRow } from '@/lib/types';
import { POST as postStart } from './[id]/move-out/route';
import { POST as postCancel } from './[id]/move-out/cancel/route';
import { POST as postReevaluate } from './[id]/move-out/reevaluate/route';
import { POST as postCreate } from './[id]/inspections/route';
import { PATCH as patchDraft } from './[id]/inspections/[inspectionId]/route';
import { POST as postSubmit } from './[id]/inspections/[inspectionId]/submit/route';
import { POST as postNotice } from './[id]/inspections/[inspectionId]/demand-notices/route';
import { POST as postDeem } from './[id]/inspections/[inspectionId]/deem-complete/route';
import { POST as postSettlement } from './[id]/settlement/route';
import { GET as getCaseHistory } from '../properties/[id]/case-history/route';
import { POST as tenantSupplement } from '../tenant/cases/[id]/inspections/[inspectionId]/supplements/route';
import { GET as tenantList } from '../tenant/cases/[id]/inspections/route';
import { POST as tenantConfirm } from '../tenant/cases/[id]/inspections/[inspectionId]/confirm/route';

// 退租的 route（MIL-136 資料段）：發起與取消退租、退租點交、逐列對照、催告、視為完成、案件進 settling。
// 接縫是 route handler 的 response body。連線是 PGlite 的 app_rw，RLS、觸發器與 authorize() 都生效。
// 資料庫的「今天」用 app_owner 覆寫 org.inspection_today()，不依賴真實日期，也不碰系統時鐘。

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

vi.mock('@/lib/file-store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/file-store')>()),
  getFileStore: () => ({
    write: async (_key: string, bytes: Uint8Array) => ({ sha256: '', byteSize: bytes.byteLength }),
    read: async () => null,
    exists: async () => false,
    delete: async () => {},
  }),
}));

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());
beforeEach(async () => {
  await kit.reset();
  actAs(kit.orgA);
  setMailer(createMockMailer());
});
afterEach(() => setMailer(undefined));

const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const PAST = new Date('2026-01-01T00:00:00.000Z');
const NOT_FOUND = { status: 404, body: JSON.stringify({ error: '案件不存在' }) };
const snap = async (res: Response) => ({ status: res.status, body: await res.text() });
const ids = (id: string) => ({ params: Promise.resolve({ id }) });
const rec = (id: string, inspectionId: string) => ({ params: Promise.resolve({ id, inspectionId }) });
const jsonReq = (method: string, payload?: unknown) =>
  new NextRequest('http://localhost/api/x', { method, headers: { 'content-type': 'application/json' }, body: payload === undefined ? undefined : JSON.stringify(payload) });

const ANNEX = [
  { movableId: '01MVB0000000000000BHVEJFKE', provider: 'host', name: '冷氣', quantity: 1, repair: 'landlord', note: '' },
  { movableId: '01MVB00000000000008SVA5X92', provider: 'host', name: '冰箱', quantity: 1, repair: 'tenant', note: '二手' },
];

type Variant = 'self' | 'sublease' | 'master_lease';

/** 在 orgA 建一個案件、合約與成員。出租人是 actAs 的帳號。回傳案件與承租人的 party ID。 */
async function seedCase(opts: { state?: string; variant?: Variant | 'management'; lessees?: string[]; annex?: EquipmentAnnexRow[]; rentalUnitId?: string } = {}): Promise<{ caseId: string; lessees: string[] }> {
  const caseId = newUlid();
  const orgId = kit.orgA;
  const lessees: string[] = [];
  const variant = opts.variant ?? 'self';
  await withTx({ kind: 'org', orgId }, async (tx) => {
    if (variant === 'management') {
      await tx.query(`INSERT INTO org.cases (id, org_id, case_kind, state, title) VALUES ($1, $2, 'management', $3, '委託管理案件')`, [caseId, orgId, opts.state ?? 'active']);
    } else if (variant === 'sublease') {
      await tx.query(`INSERT INTO org.cases (id, org_id, state, case_kind, title) VALUES ($1, $2, $3, 'sublease', '轉租案件')`, [caseId, orgId, opts.state ?? 'active']);
    } else if (variant === 'master_lease') {
      await tx.query(`INSERT INTO org.cases (id, org_id, state, case_kind, title) VALUES ($1, $2, $3, 'master_lease', '包租案件')`, [caseId, orgId, opts.state ?? 'active']);
    } else {
      await tx.query(`INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title, rental_unit_id) VALUES ($1, $2, 'lease', $3, 'self_managed', '某某路 3 樓', $4)`, [caseId, orgId, opts.state ?? 'active', opts.rentalUnitId ?? null]);
    }
    const contractId = newUlid();
    await tx.query(`INSERT INTO org.contracts (id, org_id, case_id, status, fields) VALUES ($1, $2, $3, 'completed', $4::jsonb)`, [
      contractId,
      orgId,
      caseId,
      JSON.stringify({ equipmentAnnex: opts.annex ?? ANNEX }),
    ]);
    await tx.query(ATTACH_CONTRACT_SQL, [caseId, contractId]);
    await tx.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'route-test@example.com', '路由測試帳號') ON CONFLICT DO NOTHING`, [TEST_PARTY_ID]);
    await insertCaseMember(tx, caseId, { partyId: TEST_PARTY_ID, relation: 'lessor' }, PAST);
    for (const [i, email] of (opts.lessees ?? ['lessee1@example.com']).entries()) {
      const partyId = await findOrCreateParty(tx, email, `承租人${i + 1}`);
      await insertCaseMember(tx, caseId, { partyId, relation: i === 0 ? 'lessee' : 'co_lessee' }, PAST);
      lessees.push(partyId);
    }
  });
  return { caseId, lessees };
}

const asTenant = (partyId: string) => actAsContext({ kind: 'party', userId: TEST_USER_ID, partyId, requestId: 't' });
const asOrg = (role: OrgRole = 'admin') =>
  actAsContext({ kind: 'org', orgId: kit.orgA, hasPracticeEntity: false, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role, requestId: 't' });

const inA = <T,>(fn: (tx: import('@/lib/pg/with-tx').OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: kit.orgA }, fn);
const caseState = (caseId: string) => inA(async (tx) => (await tx.query<{ state: string }>(`SELECT state FROM org.cases WHERE id = $1`, [caseId])).rows[0].state);
const caseEvents = (caseId: string) => inA(async (tx) => (await tx.query<{ type: string }>(`SELECT type FROM org.case_events WHERE case_id = $1 ORDER BY occurred_at, id`, [caseId])).rows.map((r) => r.type));
const auditActions = () => inA(async (tx) => (await tx.query<{ action: string }>(`SELECT action FROM audit.events ORDER BY seq`)).rows.map((r) => r.action));

/** 資料庫的台北日期加 days 天（取日期時不要在覆寫「今天」之後）。 */
const dbDay = (days: number) => inA(async (tx) => (await tx.query<{ d: string }>(`SELECT to_char(org.inspection_today() + $1::int, 'YYYY-MM-DD') AS d`, [days])).rows[0].d);

/** 把資料庫的「今天」往後撥 days 天。測試專用：正式環境的函式讀系統時間。 */
const advanceDbToday = (days: number) =>
  kit.asOwner((db) =>
    db.exec(
      `CREATE OR REPLACE FUNCTION org.inspection_today() RETURNS date LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$ SELECT (now() AT TIME ZONE 'Asia/Taipei')::date + ${days} $$`,
    ),
  );

const FILLED = {
  inspectedOn: '2026-11-29',
  meters: { electricity: 1234.5, gas: 56, water: null },
  rows: [
    { rowNo: 0, condition: '正常' },
    { rowNo: 1, condition: '正常' },
  ],
};
const MOVE_OUT_FILLED = {
  inspectedOn: '2027-11-29',
  meters: { electricity: 1500, gas: 70, water: null },
  rows: [
    { rowNo: 0, condition: '正常' },
    { rowNo: 1, condition: '損壞', note: '門板脫落' },
  ],
};

/** 建立、填完、送出一筆點交。回傳紀錄 ID。 */
async function submitted(caseId: string, kind: 'move_in' | 'move_out', patch = kind === 'move_in' ? FILLED : MOVE_OUT_FILLED): Promise<string> {
  const created = await postCreate(jsonReq('POST', { kind }), ids(caseId));
  expect(created.status).toBe(201);
  const id = (await json(created)).data.record.id as string;
  expect((await patchDraft(jsonReq('PATCH', patch), rec(caseId, id))).status).toBe(200);
  expect((await postSubmit(jsonReq('POST'), rec(caseId, id))).status).toBe(200);
  return id;
}

async function noticePayload(deadlineDays: number) {
  return { noticedOn: await dbDay(0), deadlineOn: await dbDay(deadlineDays), method: 'registered_letter', content: '請於期限內會同點交' };
}

describe('POST /api/cases/[id]/move-out：發起退租', () => {
  it('200：案件進 move_out，寫案件事件與稽核', async () => {
    const { caseId } = await seedCase();
    const res = await postStart(jsonReq('POST'), ids(caseId));
    expect(res.status).toBe(200);
    expect((await json(res)).data).toEqual({ state: 'move_out', subleaseNotice: null });
    expect(await caseState(caseId)).toBe('move_out');
    expect(await caseEvents(caseId)).toContain('move_out_started');
    expect(await auditActions()).toContain('move_out.start');
  });

  it('只有 active 能發起退租：已經在退租中、生效前、結算中與結案後都被動作表擋下（404）', async () => {
    for (const state of ['move_out', 'draft', 'settling', 'closed']) {
      const other = await seedCase({ state });
      expect(await snap(await postStart(jsonReq('POST'), ids(other.caseId)))).toEqual(NOT_FOUND);
    }
  });

  it('承租人、唯讀角色、別的組織、委託管理案件都被擋下', async () => {
    const { caseId, lessees } = await seedCase();
    asTenant(lessees[0]);
    expect((await postStart(jsonReq('POST'), ids(caseId))).status).toBe(403);
    asOrg('viewer');
    expect(await snap(await postStart(jsonReq('POST'), ids(caseId)))).toEqual(NOT_FOUND);
    actAs(kit.orgB);
    expect(await snap(await postStart(jsonReq('POST'), ids(caseId)))).toEqual(NOT_FOUND);
    actAs(kit.orgA);
    const management = await seedCase({ variant: 'management' });
    expect(await snap(await postStart(jsonReq('POST'), ids(management.caseId)))).toEqual(NOT_FOUND);
    expect(await caseState(caseId)).toBe('active');
  });

  it('格式錯誤的案件 ID 與不存在的案件，回應與沒有權限相同', async () => {
    expect(await snap(await postStart(jsonReq('POST'), ids('not-an-id')))).toEqual(NOT_FOUND);
    expect(await snap(await postStart(jsonReq('POST'), ids(newUlid())))).toEqual(NOT_FOUND);
  });
});

describe('POST /api/cases/[id]/move-out/cancel：取消退租', () => {
  it('沒有送出的退租點交：回 active，草稿留著，重新發起後沿用', async () => {
    const { caseId } = await seedCase();
    await postStart(jsonReq('POST'), ids(caseId));
    const draft = await postCreate(jsonReq('POST', { kind: 'move_out' }), ids(caseId));
    expect(draft.status).toBe(201);
    const res = await postCancel(jsonReq('POST'), ids(caseId));
    expect(res.status).toBe(200);
    expect((await json(res)).data).toEqual({ state: 'active' });
    expect(await caseState(caseId)).toBe('active');
    expect(await auditActions()).toContain('move_out.cancel');
    await postStart(jsonReq('POST'), ids(caseId));
    expect((await postCreate(jsonReq('POST', { kind: 'move_out' }), ids(caseId))).status).toBe(409);
  });

  it('退租點交已送出、承租人還沒全部確認：可以取消（R10），紀錄撤回，承租人不能再確認，重新發起後能建新的退租點交', async () => {
    const { caseId, lessees } = await seedCase({ lessees: ['a@example.com', 'b@example.com'] });
    await submitted(caseId, 'move_in');
    await postStart(jsonReq('POST'), ids(caseId));
    const id = await submitted(caseId, 'move_out');
    // 一位承租人已確認，另一位還沒
    asTenant(lessees[0]);
    expect((await tenantConfirm(jsonReq('POST'), rec(caseId, id))).status).toBe(200);

    asOrg();
    const res = await postCancel(jsonReq('POST'), ids(caseId));
    expect(res.status).toBe(200);
    expect((await json(res)).data).toEqual({ state: 'active' });
    expect(await caseState(caseId)).toBe('active');
    const stored = await inA(async (tx) => (await tx.query<{ state: string; withdrawn_at: string | null; withdrawn_by_party_id: string | null }>(`SELECT state, withdrawn_at, withdrawn_by_party_id FROM org.inspection_records WHERE id = $1`, [id])).rows[0]);
    expect(stored).toMatchObject({ state: 'withdrawn', withdrawn_by_party_id: TEST_PARTY_ID });
    expect(stored.withdrawn_at).not.toBeNull();
    expect(await auditActions()).toContain('inspection.withdraw');

    // 撤回的紀錄不再出現，承租人確認回 404
    asTenant(lessees[1]);
    expect((await tenantConfirm(jsonReq('POST'), rec(caseId, id))).status).toBe(404);
    expect(((await json(await tenantList(jsonReq('GET'), ids(caseId)))).data as Array<{ record: { kind: string } }>).map((v) => v.record.kind)).toEqual(['move_in']);

    asOrg();
    expect((await postStart(jsonReq('POST'), ids(caseId))).status).toBe(200);
    const again = await postCreate(jsonReq('POST', { kind: 'move_out' }), ids(caseId));
    expect(again.status).toBe(201);
    expect((await json(again)).data.record.id).not.toBe(id);
  });

  it('退租點交已確認：409 inspection_submitted，案件留在 move_out', async () => {
    const { caseId, lessees } = await seedCase({ variant: 'sublease' });
    await postStart(jsonReq('POST'), ids(caseId));
    const id = await submitted(caseId, 'move_out');
    asTenant(lessees[0]);
    expect((await tenantConfirm(jsonReq('POST'), rec(caseId, id))).status).toBe(200);
    asOrg();
    const res = await postCancel(jsonReq('POST'), ids(caseId));
    expect(res.status).toBe(409);
    expect((await json(res)).code).toBe('inspection_submitted');
    expect(await caseState(caseId)).toBe('move_out');
  });

  it('資料庫只讓待確認的退租點交在案件退租中時撤回', async () => {
    const { caseId } = await seedCase();
    const moveIn = await submitted(caseId, 'move_in');
    await expect(inA((tx) => tx.query(`UPDATE org.inspection_records SET state = 'withdrawn', withdrawn_at = now(), withdrawn_by_party_id = $2 WHERE id = $1`, [moveIn, TEST_PARTY_ID]))).rejects.toThrow(/撤回/);
  });

  it('案件在 active 時取消：被動作表擋下（404）', async () => {
    const { caseId } = await seedCase();
    expect(await snap(await postCancel(jsonReq('POST'), ids(caseId)))).toEqual(NOT_FOUND);
  });
});

describe('建立退租點交與逐列對照', () => {
  it('案件在 move_out 才能建立；沒有入住點交時對照合約的設備附件', async () => {
    const { caseId } = await seedCase();
    const early = await postCreate(jsonReq('POST', { kind: 'move_out' }), ids(caseId));
    expect(early.status).toBe(409);
    expect((await json(early)).code).toBe('not_in_move_out');

    await postStart(jsonReq('POST'), ids(caseId));
    const res = await postCreate(jsonReq('POST', { kind: 'move_out' }), ids(caseId));
    expect(res.status).toBe(201);
    const view = (await json(res)).data;
    expect(view.record).toMatchObject({ kind: 'move_out', state: 'draft', deemedCompletedAt: null, deemedNoticeId: null });
    expect(view.record.rows.map((r: { name: string }) => r.name)).toEqual(['冷氣', '冰箱']);
    expect(view.comparison).toMatchObject({ baseline: 'contract_annex', moveInRecordId: null });
    expect(view.demand).toEqual({ notices: [], latestDeadlineOn: null, deadlinePassed: false, canDeemCompleted: false });
    const again = await postCreate(jsonReq('POST', { kind: 'move_out' }), ids(caseId));
    expect(again.status).toBe(409);
    expect(await json(again)).toMatchObject({ code: 'already_exists', error: '這個案件已經有退租點交了' });
  });

  it('入住點交已送出：逐列對照入住那一列的狀態，度數看增減', async () => {
    // 動產還在這個租賃單位，兩次點交才有得對照
    const propertyId = await createVerifiedProperty(kit);
    const placed = await withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, async (tx) => [await placeMovable(tx, propertyId, '冷氣'), await placeMovable(tx, propertyId, '冰箱')]);
    const annex = placed.map((m) => annexRowOf({ movableId: m.id, provider: 'host', kindName: m.kind_name, model: null, quantity: 1, nature: 'physical' }));
    const { caseId } = await seedCase({ annex, rentalUnitId: placed[0].rental_unit_id! });
    const moveInId = await submitted(caseId, 'move_in');
    await postStart(jsonReq('POST'), ids(caseId));
    const id = await submitted(caseId, 'move_out');
    asOrg();
    const list = await json(await (await import('./[id]/inspections/route')).GET(jsonReq('GET'), ids(caseId)));
    const moveOut = list.data.find((v: { record: { id: string } }) => v.record.id === id);
    expect(moveOut.comparison.baseline).toBe('move_in_record');
    expect(moveOut.comparison.moveInRecordId).toBe(moveInId);
    expect(moveOut.comparison.comparison.rows).toEqual([
      { kind: 'unchanged', rowNo: 0, name: '冷氣', condition: '正常' },
      { kind: 'changed', rowNo: 1, name: '冰箱', from: '正常', to: '損壞' },
    ]);
    const electricity = moveOut.comparison.comparison.meters.find((m: { meter: string }) => m.meter === 'electricity');
    expect(electricity).toMatchObject({ moveIn: 1234.5, moveOut: 1500, delta: 265.5, status: 'increased' });
    expect(moveOut.comparison.comparison.counts).toEqual({ added: 0, missing: 0, changed: 1, unchanged: 1 });
  });

  it('入住點交還是草稿時不當基準', async () => {
    const { caseId } = await seedCase();
    expect((await postCreate(jsonReq('POST', { kind: 'move_in' }), ids(caseId))).status).toBe(201);
    await postStart(jsonReq('POST'), ids(caseId));
    const view = (await json(await postCreate(jsonReq('POST', { kind: 'move_out' }), ids(caseId)))).data;
    expect(view.comparison.baseline).toBe('contract_annex');
  });

  it('委託管理案件沒有承租人，不能建退租點交（404）', async () => {
    const { caseId } = await seedCase({ variant: 'management', state: 'active' });
    expect((await postCreate(jsonReq('POST', { kind: 'move_out' }), ids(caseId))).status).toBe(404);
  });

  it('送出退租點交時通知承租人：標題與本文是退租點交', async () => {
    const mailer = createMockMailer();
    setMailer(mailer);
    const { caseId } = await seedCase();
    await postStart(jsonReq('POST'), ids(caseId));
    await submitted(caseId, 'move_out');
    const mail = mailer.sent[0];
    expect(mail.subject).toBe('有一筆退租點交待你確認');
    expect(mail.text).toContain('有一筆退租點交待你確認');
  });
});

describe('承租人確認退租點交，案件進 settling', () => {
  it('租賃自管：全部承租人確認後案件進 settling', async () => {
    const { caseId, lessees } = await seedCase({ lessees: ['a@example.com', 'b@example.com'] });
    await postStart(jsonReq('POST'), ids(caseId));
    const id = await submitted(caseId, 'move_out');

    asTenant(lessees[0]);
    const first = await json(await tenantConfirm(jsonReq('POST'), rec(caseId, id)));
    expect(first.data).toMatchObject({ completed: false, caseAdvanced: false });
    expect(await caseState(caseId)).toBe('move_out');

    asTenant(lessees[1]);
    const second = await tenantConfirm(jsonReq('POST'), rec(caseId, id));
    expect(second.status).toBe(200);
    expect((await json(second)).data).toMatchObject({ completed: true, caseAdvanced: true });
    expect(await caseState(caseId)).toBe('settling');
    expect(await caseEvents(caseId)).toContain('move_out_inspection_completed');
  });

  it('轉租案件：確認完成但要等點交證明，案件仍在 move_out', async () => {
    const { caseId, lessees } = await seedCase({ variant: 'sublease' });
    await postStart(jsonReq('POST'), ids(caseId));
    const id = await submitted(caseId, 'move_out');
    asTenant(lessees[0]);
    const res = await json(await tenantConfirm(jsonReq('POST'), rec(caseId, id)));
    expect(res.data).toMatchObject({ completed: true, caseAdvanced: false });
    expect(await caseState(caseId)).toBe('move_out');
  });

  it('包租案件：確認完成但要等點交證明，案件仍在 move_out（條例第 32 條第 1 項第 4 款）', async () => {
    const { caseId, lessees } = await seedCase({ variant: 'master_lease' });
    await postStart(jsonReq('POST'), ids(caseId));
    const id = await submitted(caseId, 'move_out');
    asTenant(lessees[0]);
    const res = await json(await tenantConfirm(jsonReq('POST'), rec(caseId, id)));
    expect(res.data).toMatchObject({ completed: true, caseAdvanced: false });
    expect(await caseState(caseId)).toBe('move_out');
  });

  it('入住點交確認不推進案件', async () => {
    const { caseId, lessees } = await seedCase();
    const id = await submitted(caseId, 'move_in');
    asTenant(lessees[0]);
    expect((await json(await tenantConfirm(jsonReq('POST'), rec(caseId, id)))).data).toMatchObject({ completed: true, caseAdvanced: false });
    expect(await caseState(caseId)).toBe('active');
  });
});

describe('催告', () => {
  async function pendingMoveOut(variant: Variant = 'self', lessees?: string[]) {
    const seeded = await seedCase({ variant, lessees });
    await postStart(jsonReq('POST'), ids(seeded.caseId));
    const id = await submitted(seeded.caseId, 'move_out');
    return { ...seeded, id };
  }

  it('201：記催告日、所定期限、送達方式、內容；不推進案件，也不標為完成', async () => {
    const { caseId, id } = await pendingMoveOut();
    const body = await noticePayload(5);
    const res = await postNotice(jsonReq('POST', body), rec(caseId, id));
    expect(res.status).toBe(201);
    const data = (await json(res)).data;
    expect(data.view.demand.notices).toHaveLength(1);
    expect(data.view.demand.notices[0]).toMatchObject({ noticedOn: body.noticedOn, deadlineOn: body.deadlineOn, method: 'registered_letter', content: '請於期限內會同點交', recordedByName: '路由測試帳號' });
    expect(data.view.demand).toMatchObject({ latestDeadlineOn: body.deadlineOn, deadlinePassed: false, canDeemCompleted: false });
    expect(data.view.record.state).toBe('pending_lessee_confirmation');
    expect(await caseState(caseId)).toBe('move_out');
    expect(await auditActions()).toContain('inspection.demand_notice');
  });

  it('回應與稽核都沒有「幾天後視為完成」，稽核 payload 不放催告內容', async () => {
    const { caseId, id } = await pendingMoveOut();
    const res = await postNotice(jsonReq('POST', await noticePayload(5)), rec(caseId, id));
    expect(await res.text()).not.toMatch(/[0-9]+\s*天[^。]{0,8}視為/);
    const payloads = await inA(async (tx) => (await tx.query<{ payload: unknown }>(`SELECT payload FROM audit.events WHERE action = 'inspection.demand_notice'`)).rows);
    expect(JSON.stringify(payloads)).not.toContain('請於期限內會同點交');
  });

  it('四種送達方式都可以', async () => {
    const { caseId, id } = await pendingMoveOut();
    for (const method of ['registered_letter', 'email', 'sms', 'other']) {
      const res = await postNotice(jsonReq('POST', { ...(await noticePayload(5)), method }), rec(caseId, id));
      expect({ method, status: res.status }).toEqual({ method, status: 201 });
    }
  });

  it('欄位不合：400。期限不在今天之後：422。催告日在未來：422', async () => {
    const { caseId, id } = await pendingMoveOut();
    const ok = await noticePayload(5);
    for (const bad of [{ ...ok, method: 'phone' }, { ...ok, content: '  ' }, { ...ok, deadlineOn: '2026-13-40' }, { ...ok, extra: 1 }, { ...ok, deadlineOn: ok.noticedOn }, 'x']) {
      expect({ bad, status: (await postNotice(jsonReq('POST', bad), rec(caseId, id))).status }).toEqual({ bad, status: 400 });
    }
    const past = await postNotice(jsonReq('POST', { ...ok, noticedOn: await dbDay(-10), deadlineOn: await dbDay(-1) }), rec(caseId, id));
    expect(past.status).toBe(422);
    expect((await json(past)).code).toBe('deadline_not_in_future');
    const today = await postNotice(jsonReq('POST', { ...ok, noticedOn: await dbDay(-1), deadlineOn: ok.noticedOn }), rec(caseId, id));
    expect(today.status).toBe(422);
    const future = await postNotice(jsonReq('POST', { ...ok, noticedOn: await dbDay(1), deadlineOn: await dbDay(8) }), rec(caseId, id));
    expect(future.status).toBe(422);
    expect((await json(future)).code).toBe('noticed_in_future');
  });

  it('草稿、入住點交、已確認的點交不能記催告（409）', async () => {
    const { caseId, lessees } = await seedCase();
    const moveInId = await submitted(caseId, 'move_in');
    await postStart(jsonReq('POST'), ids(caseId));
    expect((await json(await postNotice(jsonReq('POST', await noticePayload(5)), rec(caseId, moveInId)))).code).toBe('not_move_out');
    const draft = (await json(await postCreate(jsonReq('POST', { kind: 'move_out' }), ids(caseId)))).data.record.id as string;
    expect((await json(await postNotice(jsonReq('POST', await noticePayload(5)), rec(caseId, draft)))).code).toBe('invalid_transition');
    await patchDraft(jsonReq('PATCH', MOVE_OUT_FILLED), rec(caseId, draft));
    await postSubmit(jsonReq('POST'), rec(caseId, draft));
    asTenant(lessees[0]);
    await tenantConfirm(jsonReq('POST'), rec(caseId, draft));
    asOrg();
    // 全部確認後案件進 settling，動作表擋下（404）
    expect((await postNotice(jsonReq('POST', await noticePayload(5)), rec(caseId, draft))).status).toBe(404);
  });

  it('承租人與唯讀角色不能記催告；承租人讀得到對自己的催告', async () => {
    const { caseId, id, lessees } = await pendingMoveOut();
    const body = await noticePayload(5);
    asTenant(lessees[0]);
    expect((await postNotice(jsonReq('POST', body), rec(caseId, id))).status).toBe(403);
    asOrg('viewer');
    expect((await postNotice(jsonReq('POST', body), rec(caseId, id))).status).toBe(404);
    asOrg();
    expect((await postNotice(jsonReq('POST', body), rec(caseId, id))).status).toBe(201);
    asTenant(lessees[0]);
    const list = await json(await tenantList(jsonReq('GET'), ids(caseId)));
    const moveOut = list.data.find((v: { record: { id: string } }) => v.record.id === id);
    expect(moveOut.demand.notices).toHaveLength(1);
    expect(moveOut.demand.notices[0].deadlineOn).toBe(body.deadlineOn);
  });
});

describe('標記視為完成', () => {
  async function withNotice(variant: Variant = 'self', lessees?: string[], deadlineDays = 5) {
    const seeded = await seedCase({ variant, lessees });
    await postStart(jsonReq('POST'), ids(seeded.caseId));
    const id = await submitted(seeded.caseId, 'move_out');
    const body = await noticePayload(deadlineDays);
    const res = await postNotice(jsonReq('POST', body), rec(seeded.caseId, id));
    expect(res.status).toBe(201);
    return { ...seeded, id, noticeId: (await json(res)).data.noticeId as string, deadlineOn: body.deadlineOn };
  }

  it('沒有催告：409 no_demand_notice', async () => {
    const seeded = await seedCase();
    await postStart(jsonReq('POST'), ids(seeded.caseId));
    const id = await submitted(seeded.caseId, 'move_out');
    const res = await postDeem(jsonReq('POST'), rec(seeded.caseId, id));
    expect(res.status).toBe(409);
    expect((await json(res)).code).toBe('no_demand_notice');
  });

  it('所定期限還沒屆至：409 deadline_not_passed，期限當天也不行；案件與紀錄都不變', async () => {
    const { caseId, id, deadlineOn } = await withNotice();
    const res = await postDeem(jsonReq('POST'), rec(caseId, id));
    expect(res.status).toBe(409);
    const body = await json(res);
    expect(body.code).toBe('deadline_not_passed');
    expect(body.error ?? body.message).toContain(deadlineOn);
    await advanceDbToday(5);
    expect((await json(await postDeem(jsonReq('POST'), rec(caseId, id)))).code).toBe('deadline_not_passed');
    expect(await caseState(caseId)).toBe('move_out');
    const { rows } = await inA((tx) => tx.query<{ state: string }>(`SELECT state FROM org.inspection_records WHERE id = $1`, [id]));
    expect(rows[0].state).toBe('pending_lessee_confirmation');
  });

  it('所定期限過了：視為完成，記下依據的催告與標記的人，案件進 settling', async () => {
    const { caseId, id, noticeId } = await withNotice();
    await advanceDbToday(6);
    const res = await postDeem(jsonReq('POST'), rec(caseId, id));
    expect(res.status).toBe(200);
    const data = (await json(res)).data;
    expect(data).toMatchObject({ noticeId, caseAdvanced: true });
    expect(data.view.record).toMatchObject({ state: 'deemed_completed', deemedNoticeId: noticeId, confirmedAt: null });
    expect(data.view.record.deemedCompletedAt).toEqual(expect.any(String));
    expect(await caseState(caseId)).toBe('settling');
    expect(await caseEvents(caseId)).toContain('advanced_after_notice');
    expect(await auditActions()).toContain('inspection.deem_complete');
    const { rows } = await inA((tx) => tx.query<{ deemed_by_party_id: string }>(`SELECT deemed_by_party_id FROM org.inspection_records WHERE id = $1`, [id]));
    expect(rows[0].deemed_by_party_id).toBe(TEST_PARTY_ID);
    // 案件事件的說明是固定文字，沒有天數
    const events = await inA((tx) => tx.query<{ payload: unknown }>(`SELECT payload FROM org.case_events WHERE case_id = $1 AND type = 'advanced_after_notice'`, [caseId]));
    expect(JSON.stringify(events.rows)).toContain('條例第 12 條第 1 項');
    expect(JSON.stringify(events.rows)).not.toMatch(/[0-9]+\s*天/);
  });

  it('轉租案件也能走催告路徑進 settling（不必等點交證明）', async () => {
    const { caseId, id } = await withNotice('sublease');
    await advanceDbToday(6);
    expect((await json(await postDeem(jsonReq('POST'), rec(caseId, id)))).data).toMatchObject({ caseAdvanced: true });
    expect(await caseState(caseId)).toBe('settling');
  });

  it('依據所定期限最晚的那一筆：又記了期限更晚的催告，要等那一筆屆至', async () => {
    const { caseId, id } = await withNotice('self', undefined, 3);
    expect((await postNotice(jsonReq('POST', await noticePayload(10)), rec(caseId, id))).status).toBe(201);
    await advanceDbToday(5);
    expect((await json(await postDeem(jsonReq('POST'), rec(caseId, id)))).code).toBe('deadline_not_passed');
    await advanceDbToday(11);
    expect((await postDeem(jsonReq('POST'), rec(caseId, id))).status).toBe(200);
  });

  it('只有一位承租人確認時，期限過了仍能標記；全部確認的點交已經不在待確認', async () => {
    const { caseId, id, lessees } = await withNotice('self', ['a@example.com', 'b@example.com']);
    asTenant(lessees[0]);
    expect((await json(await tenantConfirm(jsonReq('POST'), rec(caseId, id)))).data.completed).toBe(false);
    asOrg();
    await advanceDbToday(6);
    expect((await postDeem(jsonReq('POST'), rec(caseId, id))).status).toBe(200);
  });

  it('標記之後：再標記、再記催告、承租人再確認都不行；承租人仍看得到紀錄與不同意的管道被動作表關閉', async () => {
    const { caseId, id, lessees } = await withNotice();
    await advanceDbToday(6);
    expect((await postDeem(jsonReq('POST'), rec(caseId, id))).status).toBe(200);
    // 案件進 settling，退租的動作被動作表擋下
    expect((await postDeem(jsonReq('POST'), rec(caseId, id))).status).toBe(404);
    expect((await postNotice(jsonReq('POST', await noticePayload(5)), rec(caseId, id))).status).toBe(404);
    asTenant(lessees[0]);
    expect((await tenantConfirm(jsonReq('POST'), rec(caseId, id))).status).not.toBe(200);
    const list = await json(await tenantList(jsonReq('GET'), ids(caseId)));
    expect(list.data.find((v: { record: { id: string } }) => v.record.id === id).record.state).toBe('deemed_completed');
  });

  it('承租人、唯讀角色、別的組織不能標記', async () => {
    const { caseId, id, lessees } = await withNotice();
    await advanceDbToday(6);
    asTenant(lessees[0]);
    expect((await postDeem(jsonReq('POST'), rec(caseId, id))).status).toBe(403);
    asOrg('viewer');
    expect(await snap(await postDeem(jsonReq('POST'), rec(caseId, id)))).toEqual(NOT_FOUND);
    actAs(kit.orgB);
    expect(await snap(await postDeem(jsonReq('POST'), rec(caseId, id)))).toEqual(NOT_FOUND);
    expect(await caseState(caseId)).toBe('move_out');
  });

  it('入住點交不能標記視為完成：案件在 active 時被動作表擋下（404）；退租中時回 409 not_move_out', async () => {
    const { caseId } = await seedCase();
    const id = await submitted(caseId, 'move_in');
    expect((await postDeem(jsonReq('POST'), rec(caseId, id))).status).toBe(404);
    await postStart(jsonReq('POST'), ids(caseId));
    const res = await postDeem(jsonReq('POST'), rec(caseId, id));
    expect(res.status).toBe(409);
    expect((await json(res)).code).toBe('not_move_out');
  });

  it('標記之前承租人仍能用補充紀錄表示不同意；標記後這筆意見留在紀錄上', async () => {
    const { caseId, id, lessees } = await withNotice();
    asTenant(lessees[0]);
    const res = await tenantSupplement(jsonReq('POST', { body: '我不同意屋況描述', stance: 'disagree' }), rec(caseId, id));
    expect(res.status).toBe(201);
    asOrg();
    await advanceDbToday(6);
    const deemed = await json(await postDeem(jsonReq('POST'), rec(caseId, id)));
    expect(deemed.data.view.supplements).toHaveLength(1);
    expect(deemed.data.view.supplements[0]).toMatchObject({ stance: 'disagree', authorSide: 'lessee_side' });
  });
});

describe('結案時寫回資產（ADR-0094「結束：把結果寫回資產」，data-model 4.1，#1038）', () => {
  /** 物件上兩件動產、合約附件、租賃自管案件。走到退租點交送出，回傳案件、點交、動產與物件。 */
  async function moveOutSubmitted() {
    const propertyId = await createVerifiedProperty(kit);
    const placed = await withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, async (tx) => [await placeMovable(tx, propertyId, '冷氣'), await placeMovable(tx, propertyId, '冰箱')]);
    const annex = placed.map((m) => annexRowOf({ movableId: m.id, provider: 'host', kindName: m.kind_name, model: null, quantity: 1, nature: 'physical' }));
    const { caseId, lessees } = await seedCase({ annex, rentalUnitId: placed[0].rental_unit_id! });
    await inA((tx) => tx.query(`UPDATE org.cases SET term_start = '2026-01-01', term_end = '2027-12-31' WHERE id = $1`, [caseId]));
    expect((await postStart(jsonReq('POST', { endReason: 'early_termination', terminationDate: '2027-03-31', reason: '承租人工作調動' }), ids(caseId))).status).toBe(200);
    const id = await submitted(caseId, 'move_out');
    return { caseId, lessees, id, placed, propertyId };
  }
  const conditionNotes = (movableIds: string[]) =>
    inA(async (tx) => (await tx.query<{ id: string; condition_note: string | null }>(`SELECT id, condition_note FROM org.movables WHERE id = ANY($1::text[])`, [movableIds])).rows);
  const settle = (caseId: string) => postSettlement(jsonReq('POST', { settledOn: '2026-01-15', note: '已在系統外結清' }), ids(caseId));
  const history = async (propertyId: string) => (await json(await getCaseHistory(jsonReq('GET'), ids(propertyId)))).data;

  it('結案：退租點交每一列的狀況寫到對應的動產，履歷多一筆（業務、期間、結束原因）', async () => {
    const { caseId, lessees, id, placed, propertyId } = await moveOutSubmitted();
    asTenant(lessees[0]);
    expect((await tenantConfirm(jsonReq('POST'), rec(caseId, id))).status).toBe(200);
    asOrg();
    expect(await caseState(caseId)).toBe('settling');
    // 結算中還沒寫回
    expect(await history(propertyId)).toEqual([]);
    expect((await settle(caseId)).status).toBe(201);

    const notes = Object.fromEntries((await conditionNotes(placed.map((m) => m.id))).map((r) => [r.id, r.condition_note]));
    expect(notes).toEqual({ [placed[0].id]: '正常', [placed[1].id]: '損壞：門板脫落' });

    const rows = await history(propertyId);
    expect(rows).toEqual([
      {
        caseId,
        own: true,
        caseKind: 'lease',
        periodStart: '2026-01-01',
        periodEnd: '2027-03-31',
        endedOn: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
        endReason: 'early_termination',
        endReasonText: '承租人工作調動',
      },
    ]);
  });

  it('退租點交還沒完成的案件放棄或還在進行：不寫回', async () => {
    const { caseId, placed, propertyId } = await moveOutSubmitted();
    expect(await caseState(caseId)).toBe('move_out');
    expect(await history(propertyId)).toEqual([]);
    expect((await conditionNotes(placed.map((m) => m.id))).every((r) => r.condition_note === null)).toBe(true);
  });

  it('別的組織讀不到這個物件的履歷：回應與物件不存在相同', async () => {
    const { propertyId } = await moveOutSubmitted();
    asOrg();
    const own = await getCaseHistory(jsonReq('GET'), ids(propertyId));
    expect(own.status).toBe(200);
    actAs(kit.orgB);
    const other = await getCaseHistory(jsonReq('GET'), ids(propertyId));
    const missing = await getCaseHistory(jsonReq('GET'), ids(newUlid()));
    expect(await snap(other)).toEqual(await snap(missing));
  });
});

// #1720 走進死路 1：退租點交在案件生效中被確認。重現步驟照獨立稽核（dev 05cd30b）。
describe('退租點交在案件生效中不得往前走（#1720）', () => {
  /** 發起退租、建退租點交草稿並填完、取消退租。回傳草稿的 ID，案件回到生效中。 */
  async function draftLeftAfterCancel(caseId: string): Promise<string> {
    expect((await postStart(jsonReq('POST'), ids(caseId))).status).toBe(200);
    const created = await postCreate(jsonReq('POST', { kind: 'move_out' }), ids(caseId));
    expect(created.status).toBe(201);
    const id = (await json(created)).data.record.id as string;
    expect((await patchDraft(jsonReq('PATCH', MOVE_OUT_FILLED), rec(caseId, id))).status).toBe(200);
    expect((await postCancel(jsonReq('POST'), ids(caseId))).status).toBe(200);
    expect(await caseState(caseId)).toBe('active');
    return id;
  }
  const recordState = (id: string) => inA(async (tx) => (await tx.query<{ state: string }>(`SELECT state FROM org.inspection_records WHERE id = $1`, [id])).rows[0].state);

  it('取消退租後留下的草稿：案件生效中時送不出去（409 not_in_move_out），草稿不變', async () => {
    const { caseId } = await seedCase();
    const id = await draftLeftAfterCancel(caseId);
    const res = await postSubmit(jsonReq('POST'), rec(caseId, id));
    expect(res.status).toBe(409);
    expect((await json(res)).code).toBe('not_in_move_out');
    expect(await recordState(id)).toBe('draft');
  });

  it.each(['self', 'sublease', 'master_lease'] as const)('%s：重新發起退租後沿用草稿，送出並確認後案件照規則往前走，不會卡住', async (variant) => {
    const { caseId, lessees } = await seedCase({ variant });
    const id = await draftLeftAfterCancel(caseId);
    expect((await postSubmit(jsonReq('POST'), rec(caseId, id))).status).toBe(409);
    expect((await postStart(jsonReq('POST'), ids(caseId))).status).toBe(200);
    expect((await postSubmit(jsonReq('POST'), rec(caseId, id))).status).toBe(200);
    asTenant(lessees[0]);
    expect((await tenantConfirm(jsonReq('POST'), rec(caseId, id))).status).toBe(200);
    // 租賃自管：雙方確認就進結算中。轉租與包租要等點交證明，留在退租中（出口是點交證明或催告，另有測試）
    expect(await caseState(caseId)).toBe(variant === 'self' ? 'settling' : 'move_out');
  });

  // 修正之前留下的資料：退租點交在案件生效中就被確認。用資料庫直接做出這個狀態（修正後 API 走不到）
  /** 退租點交已確認，案件卻在指定的狀態。回傳紀錄 ID。 */
  async function confirmedWhile(caseId: string, lessee: string, state: 'active' | 'move_out'): Promise<string> {
    expect((await postStart(jsonReq('POST'), ids(caseId))).status).toBe(200);
    const id = await submitted(caseId, 'move_out');
    // 稽核的重現：確認的那一刻案件在生效中，所以沒有推進
    await inA((tx) => tx.query(`UPDATE org.cases SET state = 'active' WHERE id = $1`, [caseId]));
    await withTx({ kind: 'org', orgId: kit.orgA, partyId: lessee }, (tx) => tx.query(`INSERT INTO org.inspection_confirmations (id, org_id, case_id, record_id, party_id, relation, confirmed_at, method) VALUES ($1, $2, $3, $4, $5, 'lessee', now(), 'link')`, [newUlid(), kit.orgA, caseId, id, lessee]));
    await inA((tx) => tx.query(`UPDATE org.inspection_records SET state = 'confirmed', confirmed_at = now() WHERE id = $1`, [id]));
    if (state === 'move_out') await inA((tx) => tx.query(`UPDATE org.cases SET state = 'move_out' WHERE id = $1`, [caseId]));
    asOrg();
    return id;
  }

  it('舊資料：退租點交在生效中已確認的案件，再發起退租的當下照規則進結算中，不會卡在退租中', async () => {
    const { caseId, lessees } = await seedCase();
    await confirmedWhile(caseId, lessees[0], 'active');
    const res = await postStart(jsonReq('POST'), ids(caseId));
    expect(res.status).toBe(200);
    // 回應的 state 是「發起退租」這個動作造成的轉移；同一個交易裡接著推進到結算中，要讀案件才看得到（畫面按下之後會重新讀案件）
    expect((await json(res)).data.state).toBe('move_out');
    expect(await caseState(caseId)).toBe('settling');
    expect(await caseEvents(caseId)).toEqual(expect.arrayContaining(['move_out_started', 'move_out_inspection_completed']));
  });

  it('已經卡住的案件（退租中、退租點交已確認）：取消被擋，重新檢查後進結算中，寫案件事件與稽核', async () => {
    const { caseId, lessees } = await seedCase();
    await confirmedWhile(caseId, lessees[0], 'move_out');
    expect((await postCancel(jsonReq('POST'), ids(caseId))).status).toBe(409);
    const res = await postReevaluate(jsonReq('POST'), ids(caseId));
    expect(res.status).toBe(200);
    expect((await json(res)).data).toEqual({ state: 'settling', via: 'both_confirmed' });
    expect(await caseState(caseId)).toBe('settling');
    expect(await auditActions()).toContain('move_out.reevaluate');
    // 已經在結算中：動作表擋下，和案件不存在相同
    expect(await snap(await postReevaluate(jsonReq('POST'), ids(caseId)))).toEqual(NOT_FOUND);
  });

  it('重新檢查不替任何人確認：前提不成立時 409，列出缺什麼，案件、紀錄與稽核都不變', async () => {
    const { caseId } = await seedCase();
    expect((await postStart(jsonReq('POST'), ids(caseId))).status).toBe(200);
    const id = await submitted(caseId, 'move_out');
    const before = await auditActions();
    const res = await postReevaluate(jsonReq('POST'), ids(caseId));
    expect(res.status).toBe(409);
    expect(await json(res)).toMatchObject({ code: 'prerequisites_missing', missing: 'lessee_unconfirmed' });
    expect(await caseState(caseId)).toBe('move_out');
    expect(await recordState(id)).toBe('pending_lessee_confirmation');
    expect(await auditActions()).toEqual(before);
  });

  it('轉租與包租：只有雙方確認時重新檢查不放行，仍要點交證明（409 certificate_incomplete）', async () => {
    for (const variant of ['sublease', 'master_lease'] as const) {
      const { caseId, lessees } = await seedCase({ variant });
      await confirmedWhile(caseId, lessees[0], 'move_out');
      const res = await postReevaluate(jsonReq('POST'), ids(caseId));
      expect(res.status).toBe(409);
      expect((await json(res)).missing).toBe('certificate_incomplete');
      expect(await caseState(caseId)).toBe('move_out');
    }
  });

  it('重新檢查的權限：承租人、唯讀角色、別的組織都被擋下；案件在生效中被動作表擋下', async () => {
    const { caseId, lessees } = await seedCase();
    await confirmedWhile(caseId, lessees[0], 'move_out');
    asTenant(lessees[0]);
    expect((await postReevaluate(jsonReq('POST'), ids(caseId))).status).toBe(403);
    asOrg('viewer');
    expect(await snap(await postReevaluate(jsonReq('POST'), ids(caseId)))).toEqual(NOT_FOUND);
    actAs(kit.orgB);
    expect(await snap(await postReevaluate(jsonReq('POST'), ids(caseId)))).toEqual(NOT_FOUND);
    actAs(kit.orgA);
    expect(await caseState(caseId)).toBe('move_out');
    const active = await seedCase();
    expect(await snap(await postReevaluate(jsonReq('POST'), ids(active.caseId)))).toEqual(NOT_FOUND);
  });

  // #1718（#1594，委託結束後租約由屋主接著處理）還沒併入，換手的入口與測試工具（case-store/handover-test-kit.ts）都在那張 PR。
  // 重新檢查和發起退租、取消退租用同一個骨架（inHostOrgTx）與同一份動作表，換手之後跟著它們走；
  // 推進的規則事實集中在 inspection-records/case-advance.ts 的 moveOutRuleFactsOf，#1718 改 handled_as 時只改那一處。
  // 併入後要加的測試（PR #1740 盲審必改 5，寫在 PR 的「合併後要一起檢查」）：
  // 換手之後，新的經手組織能重新檢查並進結算中；前一手的業者回 404，和案件不存在相同。

  it('退租點交待確認時案件被改回生效中（舊資料）：承租人確認與現場確認都被擋下（409），不留確認列', async () => {
    const { caseId, lessees } = await seedCase();
    expect((await postStart(jsonReq('POST'), ids(caseId))).status).toBe(200);
    const id = await submitted(caseId, 'move_out');
    await inA((tx) => tx.query(`UPDATE org.cases SET state = 'active' WHERE id = $1`, [caseId]));
    asTenant(lessees[0]);
    const res = await tenantConfirm(jsonReq('POST'), rec(caseId, id));
    expect(res.status).toBe(409);
    expect((await json(res)).code).toBe('invalid_transition');
    asOrg();
    expect(await recordState(id)).toBe('pending_lessee_confirmation');
    expect(await inA(async (tx) => (await tx.query(`SELECT 1 FROM org.inspection_confirmations WHERE record_id = $1`, [id])).rows.length)).toBe(0);
  });
});
