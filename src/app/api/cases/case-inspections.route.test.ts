import { ATTACH_CONTRACT_SQL } from '@/lib/case-store/link-sql';
import { NextRequest } from 'next/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { findOrCreateParty, insertCaseMember } from '@/lib/case-store';
import { setMailer } from '@/lib/mailer';
import { createMockMailer, type MockMailer } from '@/lib/mailer/mock-mailer';
import { withTx } from '@/lib/pg/database';
import { actAs, actAsContext, joinOrg, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import type { OrgRole } from '@/lib/request-context';
import { GET as getList, POST as postCreate } from './[id]/inspections/route';
import { GET as getOne, PATCH as patchDraft } from './[id]/inspections/[inspectionId]/route';
import { POST as postSubmit } from './[id]/inspections/[inspectionId]/submit/route';
import { POST as postPhoto } from './[id]/inspections/[inspectionId]/photos/route';
import { DELETE as deletePhoto, GET as getPhoto } from './[id]/inspections/[inspectionId]/photos/[photoId]/route';
import { POST as postSupplement } from './[id]/inspections/[inspectionId]/supplements/route';
import { GET as tenantList } from '../tenant/cases/[id]/inspections/route';
import { POST as tenantConfirm } from '../tenant/cases/[id]/inspections/[inspectionId]/confirm/route';
import { POST as tenantSupplement } from '../tenant/cases/[id]/inspections/[inspectionId]/supplements/route';
import { GET as tenantPhoto } from '../tenant/cases/[id]/inspections/[inspectionId]/photos/[photoId]/route';

// 入住點交的 route（MIL-135）。接縫是 route handler 的 response body。
// 連線是 PGlite 的 app_rw，RLS、觸發器與 authorize() 都生效。照片寫進記憶體版的 FileStore，email 寫進 Mock adapter。

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

const stored = new Map<string, Uint8Array>();
vi.mock('@/lib/file-store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/file-store')>()),
  getFileStore: () => ({
    write: async (key: string, bytes: Uint8Array) => {
      stored.set(key, bytes);
      return { sha256: '', byteSize: bytes.byteLength };
    },
    read: async (key: string) => stored.get(key) ?? null,
    exists: async (key: string) => stored.has(key),
    delete: async (key: string) => {
      stored.delete(key);
    },
  }),
}));

let kit: RouteDb;
let mailer: MockMailer;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());
beforeEach(async () => {
  await kit.reset();
  // actAs 的固定帳號真的是 A 組織的成員：他被記成自管租賃與轉租的出租人，要是組織成員才算數（migration 0610）；
  // 經手人的姓名也要有帳號才顯示（migration 0611）
  await joinOrg(kit, kit.orgA, TEST_PARTY_ID, 'admin');
  actAs(kit.orgA);
  stored.clear();
  mailer = createMockMailer();
  setMailer(mailer);
});
afterEach(() => setMailer(undefined));

const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const PAST = new Date('2026-01-01T00:00:00.000Z');
const NOT_FOUND = { status: 404, body: JSON.stringify({ error: '案件不存在' }) };
const snap = async (res: Response) => ({ status: res.status, body: await res.text() });
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2]);

const ids = (id: string) => ({ params: Promise.resolve({ id }) });
const rec = (id: string, inspectionId: string) => ({ params: Promise.resolve({ id, inspectionId }) });
const photoCtx = (id: string, inspectionId: string, photoId: string) => ({ params: Promise.resolve({ id, inspectionId, photoId }) });
const jsonReq = (method: string, payload?: unknown) =>
  new NextRequest('http://localhost/api/x', { method, headers: { 'content-type': 'application/json' }, body: payload === undefined ? undefined : JSON.stringify(payload) });
const getReq = () => new NextRequest('http://localhost/api/x', { method: 'GET' });
function formReq(fields: Record<string, string>, files: Array<{ field: string; bytes: Uint8Array; name: string; type: string }> = []) {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  for (const f of files) form.append(f.field, new File([new Uint8Array(f.bytes)], f.name, { type: f.type }));
  return new NextRequest('http://localhost/api/x', { method: 'POST', body: form });
}

interface SeedOptions {
  state?: string;
  kind?: 'lease' | 'management';
  businessType?: string | null;
  caseKind?: string;
  contractStatus?: string;
  lessees?: string[];
  annex?: unknown[];
  withContract?: boolean;
}

const ANNEX = [
  { movableId: '01MVB0000000000000BHVEJFKE', provider: 'host', name: '冷氣', quantity: 1, repair: 'landlord', note: '' },
  { movableId: '01MVB00000000000008SVA5X92', provider: 'host', name: '冰箱', quantity: 1, repair: 'tenant', note: '二手' },
];

/** 在 orgA 建一個案件、合約與成員。出租人是 actAs 的帳號（TEST_PARTY_ID）。回傳案件與承租人的 party ID。 */
async function seedCase(opts: SeedOptions = {}): Promise<{ caseId: string; lessees: Record<string, string> }> {
  const caseId = newUlid();
  const orgId = kit.orgA;
  const lessees: Record<string, string> = {};
  await withTx({ kind: 'org', orgId }, async (tx) => {
    const kind = opts.kind ?? 'lease';
    await tx.query(
      kind === 'management'
        ? `INSERT INTO org.cases (id, org_id, case_kind, state, title) VALUES ($1, $2, 'management', $3, '委託管理案件')`
        : opts.caseKind
          ? `INSERT INTO org.cases (id, org_id, state, business_type, case_kind, title) VALUES ($1, $2, $3, ${opts.businessType == null ? 'NULL' : `'${opts.businessType}'`}, '${opts.caseKind}', '某某路 3 樓')`
          : `INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title) VALUES ($1, $2, 'lease', $3, 'self_managed', '某某路 3 樓')`,
      [caseId, orgId, opts.state ?? 'active'],
    );
    if (opts.withContract !== false) {
      const contractId = newUlid();
      await tx.query(`INSERT INTO org.contracts (id, org_id, case_id, status, fields) VALUES ($1, $2, $3, $4, $5::jsonb)`, [
        contractId,
        orgId,
        caseId,
        opts.contractStatus ?? 'completed',
        JSON.stringify({ equipmentAnnex: opts.annex ?? ANNEX }),
      ]);
      await tx.query(ATTACH_CONTRACT_SQL, [caseId, contractId]);
    }
    await tx.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'route-test@example.com', '路由測試帳號') ON CONFLICT DO NOTHING`, [TEST_PARTY_ID]);
    await insertCaseMember(tx, caseId, { partyId: TEST_PARTY_ID, relation: 'lessor' }, PAST);
    for (const [i, email] of (opts.lessees ?? ['lessee1@example.com']).entries()) {
      const partyId = await findOrCreateParty(tx, email, `承租人${i + 1}`);
      await insertCaseMember(tx, caseId, { partyId, relation: i === 0 ? 'lessee' : 'co_lessee' }, PAST);
      lessees[email] = partyId;
    }
  });
  return { caseId, lessees };
}

const asTenant = (partyId: string) => actAsContext({ kind: 'party', userId: TEST_USER_ID, partyId, requestId: 't' });
const asOrg = (orgId: string, partyId: string, role: OrgRole = 'admin') =>
  actAsContext({ kind: 'org', orgId, hasPracticeEntity: false, userId: TEST_USER_ID, partyId, role, requestId: 't' });

const FULL_PATCH = {
  inspectedOn: '2026-11-29',
  meters: { electricity: 1234.5, gas: 56, water: null },
  rows: [
    { rowNo: 0, condition: '正常' },
    { rowNo: 1, condition: '有刮痕', note: '右側門板' },
  ],
  note: '整體良好',
};

async function createDraft(caseId: string): Promise<string> {
  const res = await postCreate(jsonReq('POST', { kind: 'move_in' }), ids(caseId));
  expect(res.status).toBe(201);
  return (await json(res)).data.record.id as string;
}

/** 建立、填完、送出。回傳紀錄 ID。 */
async function submitted(caseId: string): Promise<string> {
  const id = await createDraft(caseId);
  expect((await patchDraft(jsonReq('PATCH', FULL_PATCH), rec(caseId, id))).status).toBe(200);
  const res = await postSubmit(jsonReq('POST'), rec(caseId, id));
  expect(res.status).toBe(200);
  return id;
}

/** 以主辦組織的脈絡查。FORCE RLS 下擁有者沒有組織脈絡也看不到列，所以不用 kit.asOwner。 */
const inA = <T,>(fn: (tx: import('@/lib/pg/with-tx').OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: kit.orgA }, fn);

const auditActions = () =>
  inA(async (tx) => (await tx.query<{ action: string }>(`SELECT action FROM audit.events WHERE action LIKE 'inspection.%' ORDER BY seq`)).rows.map((r) => r.action));

describe('POST /api/cases/[id]/inspections：建立入住點交', () => {
  it('201：草稿，設備列從合約的設備附件快照，rowNo 是 0 起算索引', async () => {
    const { caseId } = await seedCase();
    const res = await postCreate(jsonReq('POST', { kind: 'move_in' }), ids(caseId));
    expect(res.status).toBe(201);
    const view = (await json(res)).data;
    expect(view.record).toMatchObject({ caseId, kind: 'move_in', state: 'draft', inspectedOn: null, meters: { electricity: null, gas: null, water: null }, note: '' });
    expect(view.record.rows).toEqual([
      { rowNo: 0, movableId: '01MVB0000000000000BHVEJFKE', provider: 'host', name: '冷氣', quantity: 1, repair: 'landlord', condition: '', note: '' },
      { rowNo: 1, movableId: '01MVB00000000000008SVA5X92', provider: 'host', name: '冰箱', quantity: 1, repair: 'tenant', condition: '', note: '' },
    ]);
    expect(view.progress).toEqual({ requiredCount: 1, confirmedCount: 0 });
    expect(await auditActions()).toEqual(['inspection.create']);
  });

  it('kind 省略時就是 move_in；案件還沒發起退租時建退租點交被拒（409 not_in_move_out）', async () => {
    const { caseId } = await seedCase();
    const early = await postCreate(jsonReq('POST', { kind: 'move_out' }), ids(caseId));
    expect(early.status).toBe(409);
    expect((await json(early)).code).toBe('not_in_move_out');
    expect((await postCreate(jsonReq('POST', { kind: 'nonsense' }), ids(caseId))).status).toBe(400);
    expect((await postCreate(jsonReq('POST', {}), ids(caseId))).status).toBe(201);
  });

  it('同一個案件第二筆入住點交：409 already_exists', async () => {
    const { caseId } = await seedCase();
    await createDraft(caseId);
    const res = await postCreate(jsonReq('POST', { kind: 'move_in' }), ids(caseId));
    expect(res.status).toBe(409);
    expect((await json(res)).code).toBe('already_exists');
  });

  it('案件不是 active：生效前被動作表擋下（404），退租中被擋為 409 wrong_state', async () => {
    const draftCase = await seedCase({ state: 'draft' });
    expect(await snap(await postCreate(jsonReq('POST', {}), ids(draftCase.caseId)))).toEqual(NOT_FOUND);
    const closed = await seedCase({ state: 'closed' });
    expect(await snap(await postCreate(jsonReq('POST', {}), ids(closed.caseId)))).toEqual(NOT_FOUND);
    const moveOut = await seedCase({ state: 'move_out' });
    const res = await postCreate(jsonReq('POST', {}), ids(moveOut.caseId));
    expect(res.status).toBe(409);
    expect((await json(res)).code).toBe('wrong_state');
  });

  it('合約還沒完成：409 no_completed_contract。沒有合約也是', async () => {
    const pending = await seedCase({ contractStatus: 'awaiting_tenant' });
    expect((await json(await postCreate(jsonReq('POST', {}), ids(pending.caseId)))).code).toBe('no_completed_contract');
    const none = await seedCase({ withContract: false });
    expect((await json(await postCreate(jsonReq('POST', {}), ids(none.caseId)))).code).toBe('no_completed_contract');
  });

  it('委託管理案件沒有承租人，被拒（404）', async () => {
    const mgmt = await seedCase({ kind: 'management', withContract: false, lessees: [] });
    expect(await snap(await postCreate(jsonReq('POST', {}), ids(mgmt.caseId)))).toEqual(NOT_FOUND);
  });

  it.each([
    ['包租案件', { caseKind: 'master_lease', businessType: null }],
    ['轉租案件', { caseKind: 'sublease', businessType: null }],
  ])('%s：可以建立', async (_name, opts) => {
    const { caseId } = await seedCase(opts);
    expect((await postCreate(jsonReq('POST', {}), ids(caseId))).status).toBe(201);
  });

  it('合約沒有設備附件：設備列是 0 列，仍可建立', async () => {
    const { caseId } = await seedCase({ annex: [] });
    const view = (await json(await postCreate(jsonReq('POST', {}), ids(caseId)))).data;
    expect(view.record.rows).toEqual([]);
  });

  it('權限：viewer 被拒，別的組織與承租人被拒，沒有案件成員的人被拒，回應與案件不存在逐位元相同', async () => {
    const { caseId, lessees } = await seedCase();
    asOrg(kit.orgA, TEST_PARTY_ID, 'viewer');
    expect(await snap(await postCreate(jsonReq('POST', {}), ids(caseId)))).toEqual(NOT_FOUND);
    asOrg(kit.orgB, TEST_PARTY_ID);
    expect(await snap(await postCreate(jsonReq('POST', {}), ids(caseId)))).toEqual(NOT_FOUND);
    asTenant(lessees['lessee1@example.com']);
    expect((await postCreate(jsonReq('POST', {}), ids(caseId))).status).toBe(403);
    actAs(kit.orgA);
    expect(await snap(await postCreate(jsonReq('POST', {}), ids('not-a-ulid')))).toEqual(NOT_FOUND);
    expect(await snap(await postCreate(jsonReq('POST', {}), ids(newUlid())))).toEqual(NOT_FOUND);
  });
});

describe('PATCH：改草稿', () => {
  it('填度數、日期、設備列狀態與備註，200，其餘欄位不變', async () => {
    const { caseId } = await seedCase();
    const id = await createDraft(caseId);
    const res = await patchDraft(jsonReq('PATCH', FULL_PATCH), rec(caseId, id));
    expect(res.status).toBe(200);
    const record = (await json(res)).data.record;
    expect(record).toMatchObject({ inspectedOn: '2026-11-29', meters: { electricity: 1234.5, gas: 56, water: null }, note: '整體良好', state: 'draft' });
    expect(record.rows).toEqual([
      { rowNo: 0, movableId: '01MVB0000000000000BHVEJFKE', provider: 'host', name: '冷氣', quantity: 1, repair: 'landlord', condition: '正常', note: '' },
      { rowNo: 1, movableId: '01MVB00000000000008SVA5X92', provider: 'host', name: '冰箱', quantity: 1, repair: 'tenant', condition: '有刮痕', note: '右側門板' },
    ]);
    // 只改一個欄位，其他的保留
    const second = await json(await patchDraft(jsonReq('PATCH', { meters: { water: 12 } }), rec(caseId, id)));
    expect(second.data.record.meters).toEqual({ electricity: 1234.5, gas: 56, water: 12 });
    expect(await auditActions()).toEqual(['inspection.create', 'inspection.update', 'inspection.update']);
  });

  it.each([
    ['未知欄位', { state: 'confirmed' }],
    ['負的度數', { meters: { electricity: -1 } }],
    ['度數不是數字', { meters: { gas: '12' } }],
    ['不認得的度數', { meters: { solar: 1 } }],
    ['度數超過三位小數', { meters: { gas: 1.2345 } }],
    ['不存在的日期', { inspectedOn: '2026-02-30' }],
    ['改設備名稱', { rows: [{ rowNo: 0, name: '偷改' }] }],
    ['rowNo 不是整數', { rows: [{ rowNo: 'a' }] }],
    ['rowNo 重複', { rows: [{ rowNo: 0 }, { rowNo: 0 }] }],
  ])('400：%s', async (_name, payload) => {
    const { caseId } = await seedCase();
    const id = await createDraft(caseId);
    expect((await patchDraft(jsonReq('PATCH', payload), rec(caseId, id))).status).toBe(400);
  });

  it('rowNo 不是這份紀錄的設備列：400 unknown_row', async () => {
    const { caseId } = await seedCase();
    const id = await createDraft(caseId);
    const res = await patchDraft(jsonReq('PATCH', { rows: [{ rowNo: 9, condition: '正常' }] }), rec(caseId, id));
    expect(res.status).toBe(400);
    expect((await json(res)).code).toBe('unknown_row');
  });

  it('送出後改內容：409 immutable_use_supplement', async () => {
    const { caseId } = await seedCase();
    const id = await submitted(caseId);
    const res = await patchDraft(jsonReq('PATCH', { note: '偷改' }), rec(caseId, id));
    expect(res.status).toBe(409);
    expect((await json(res)).code).toBe('immutable_use_supplement');
  });
});

describe('POST submit：送出', () => {
  it('缺必填欄位：422 incomplete，說明缺什麼，狀態不變', async () => {
    const { caseId } = await seedCase();
    const id = await createDraft(caseId);
    const res = await postSubmit(jsonReq('POST'), rec(caseId, id));
    expect(res.status).toBe(422);
    const body = await json(res);
    expect(body.code).toBe('incomplete');
    expect(body.error).toMatch(/點交日期.*電表度數.*瓦斯表度數.*每一列設備都必須填狀態/);
    const view = (await json(await getOne(getReq(), rec(caseId, id)))).data;
    expect(view.record.state).toBe('draft');
  });

  it('送出：待承租人確認，通知每位承租人（只寄 email），信件不含屋況細節', async () => {
    const { caseId } = await seedCase({ lessees: ['a@example.com', 'b@example.com'] });
    const id = await createDraft(caseId);
    await patchDraft(jsonReq('PATCH', FULL_PATCH), rec(caseId, id));
    const res = await postSubmit(jsonReq('POST'), rec(caseId, id));
    expect(res.status).toBe(200);
    const view = (await json(res)).data;
    expect(view.record.state).toBe('pending_lessee_confirmation');
    expect(view.record.submittedAt).toEqual(expect.any(String));
    expect(view.progress).toEqual({ requiredCount: 2, confirmedCount: 0 });

    const sent = await mailer.listSent();
    expect(sent.map((m) => m.to).sort()).toEqual(['a@example.com', 'b@example.com']);
    for (const mail of sent) {
      expect(mail.kind).toBe('inspection.submitted');
      expect(mail.subject).toBe('有一筆入住點交待你確認');
      expect(mail.text).toContain('有一筆入住點交待你確認');
      expect(mail.text).not.toMatch(/1234|電表|冷氣|刮痕|整體良好/);
    }
    // 只寄 email，沒有站內通知
    const inApp = await withTx({ kind: 'org', orgId: kit.orgA }, async (tx) => (await tx.query(`SELECT 1 FROM org.notifications WHERE kind = 'inspection.submitted'`)).rows);
    expect(inApp).toEqual([]);
    expect(await auditActions()).toContain('inspection.submit');
  });

  it('送出兩次：409 invalid_transition，不再寄信', async () => {
    const { caseId } = await seedCase();
    const id = await submitted(caseId);
    const before = (await mailer.listSent()).length;
    const res = await postSubmit(jsonReq('POST'), rec(caseId, id));
    expect(res.status).toBe(409);
    expect((await json(res)).code).toBe('invalid_transition');
    expect((await mailer.listSent()).length).toBe(before);
  });

  it('案件沒有有效的承租人：409 no_lessee', async () => {
    const { caseId } = await seedCase({ lessees: [] });
    const id = await createDraft(caseId);
    await patchDraft(jsonReq('PATCH', FULL_PATCH), rec(caseId, id));
    const res = await postSubmit(jsonReq('POST'), rec(caseId, id));
    expect(res.status).toBe(409);
    expect((await json(res)).code).toBe('no_lessee');
  });

  it('承租人不上線時平台不代為確認：送出後一直停在待承租人確認', async () => {
    const { caseId } = await seedCase();
    const id = await submitted(caseId);
    const view = (await json(await getOne(getReq(), rec(caseId, id)))).data;
    expect(view.record).toMatchObject({ state: 'pending_lessee_confirmation', confirmedAt: null });
  });
});

describe('照片', () => {
  it('草稿上傳：201，檔案寫進 FileStore，key 含 org_id；回應沒有 key 與 SHA-256', async () => {
    const { caseId } = await seedCase();
    const id = await createDraft(caseId);
    const res = await postPhoto(formReq({ rowNo: '1', caption: '冰箱右側' }, [{ field: 'photo', bytes: JPEG, name: 'a.jpg', type: 'image/jpeg' }]), rec(caseId, id));
    expect(res.status).toBe(201);
    const photo = (await json(res)).data;
    expect(photo).toMatchObject({ recordId: id, supplementId: null, rowNo: 1, caption: '冰箱右側', fileName: 'a.jpg', contentType: 'image/jpeg', byteSize: JPEG.byteLength });
    expect(photo).not.toHaveProperty('objectKey');
    expect(photo).not.toHaveProperty('sha256');
    expect([...stored.keys()]).toHaveLength(1);
    expect([...stored.keys()][0]).toMatch(new RegExp(`^org/${kit.orgA}/inspection/${id}/[0-9A-Z]{26}\\.jpg$`));
  });

  it('SHA-256 存進資料庫，是檔案內容的雜湊', async () => {
    const { caseId } = await seedCase();
    const id = await createDraft(caseId);
    await postPhoto(formReq({}, [{ field: 'photo', bytes: PNG, name: 'b.png', type: 'image/png' }]), rec(caseId, id));
    const { createHash } = await import('node:crypto');
    const row = await inA(async (tx) => (await tx.query<{ sha256: string }>(`SELECT sha256 FROM org.inspection_photos`)).rows[0]);
    expect(row.sha256).toBe(createHash('sha256').update(PNG).digest('hex'));
  });

  it.each([
    ['不是圖檔（檔頭不符）', new Uint8Array([1, 2, 3, 4]), 400],
    ['PDF', new TextEncoder().encode('%PDF-1.4'), 400],
  ])('400：%s', async (_name, bytes, status) => {
    const { caseId } = await seedCase();
    const id = await createDraft(caseId);
    const res = await postPhoto(formReq({}, [{ field: 'photo', bytes, name: 'x.jpg', type: 'image/jpeg' }]), rec(caseId, id));
    expect(res.status).toBe(status);
    expect(stored.size).toBe(0);
  });

  it('沒有檔案：400；rowNo 不存在：400 且不留檔', async () => {
    const { caseId } = await seedCase();
    const id = await createDraft(caseId);
    expect((await postPhoto(formReq({}), rec(caseId, id))).status).toBe(400);
    const res = await postPhoto(formReq({ rowNo: '9' }, [{ field: 'photo', bytes: JPEG, name: 'a.jpg', type: 'image/jpeg' }]), rec(caseId, id));
    expect(res.status).toBe(400);
    expect((await json(res)).code).toBe('unknown_row');
    expect(stored.size).toBe(0);
  });

  it('送出後不能再上傳或刪除照片：409，而且不寫檔', async () => {
    const { caseId } = await seedCase();
    const id = await createDraft(caseId);
    const photo = (await json(await postPhoto(formReq({}, [{ field: 'photo', bytes: JPEG, name: 'a.jpg', type: 'image/jpeg' }]), rec(caseId, id)))).data.id;
    await patchDraft(jsonReq('PATCH', FULL_PATCH), rec(caseId, id));
    await postSubmit(jsonReq('POST'), rec(caseId, id));
    const keysBefore = [...stored.keys()];
    const upload = await postPhoto(formReq({}, [{ field: 'photo', bytes: JPEG, name: 'a.jpg', type: 'image/jpeg' }]), rec(caseId, id));
    expect(upload.status).toBe(409);
    expect((await json(upload)).code).toBe('immutable_use_supplement');
    expect([...stored.keys()]).toEqual(keysBefore);
    const del = await deletePhoto(getReq(), photoCtx(caseId, id, photo));
    expect(del.status).toBe(409);
    expect([...stored.keys()]).toEqual(keysBefore);
  });

  it('草稿刪除照片：資料列與檔案都刪除', async () => {
    const { caseId } = await seedCase();
    const id = await createDraft(caseId);
    const photo = (await json(await postPhoto(formReq({}, [{ field: 'photo', bytes: JPEG, name: 'a.jpg', type: 'image/jpeg' }]), rec(caseId, id)))).data.id;
    expect(stored.size).toBe(1);
    expect((await deletePhoto(getReq(), photoCtx(caseId, id, photo))).status).toBe(200);
    expect(stored.size).toBe(0);
    expect((await json(await getOne(getReq(), rec(caseId, id)))).data.photos).toEqual([]);
    expect((await deletePhoto(getReq(), photoCtx(caseId, id, photo))).status).toBe(404);
  });

  it('下載：核對 SHA-256 後回圖檔。檔案被改過時回 404，不提供下載', async () => {
    const { caseId } = await seedCase();
    const id = await createDraft(caseId);
    const photo = (await json(await postPhoto(formReq({}, [{ field: 'photo', bytes: JPEG, name: 'a.jpg', type: 'image/jpeg' }]), rec(caseId, id)))).data.id;
    const ok = await getPhoto(getReq(), photoCtx(caseId, id, photo));
    expect(ok.status).toBe(200);
    expect(ok.headers.get('content-type')).toBe('image/jpeg');
    expect(ok.headers.get('cache-control')).toBe('private, no-store');
    expect(new Uint8Array(await ok.arrayBuffer())).toEqual(JPEG);

    const key = [...stored.keys()][0];
    stored.set(key, new Uint8Array([0xff, 0xd8, 0xff, 9, 9, 9]));
    expect((await getPhoto(getReq(), photoCtx(caseId, id, photo))).status).toBe(404);
    stored.delete(key);
    expect((await getPhoto(getReq(), photoCtx(caseId, id, photo))).status).toBe(404);
  });

  it('別的組織與沒有權限的人下載：與案件不存在逐位元相同', async () => {
    const { caseId } = await seedCase();
    const id = await createDraft(caseId);
    const photo = (await json(await postPhoto(formReq({}, [{ field: 'photo', bytes: JPEG, name: 'a.jpg', type: 'image/jpeg' }]), rec(caseId, id)))).data.id;
    // 別的組織的人（不是案件成員）：與案件不存在逐位元相同
    asOrg(kit.orgB, newUlid());
    expect(await snap(await getPhoto(getReq(), photoCtx(caseId, id, photo)))).toEqual(NOT_FOUND);
    expect(await snap(await deletePhoto(getReq(), photoCtx(caseId, id, photo)))).toEqual(NOT_FOUND);
    expect(await snap(await postPhoto(formReq({}, [{ field: 'photo', bytes: JPEG, name: 'a.jpg', type: 'image/jpeg' }]), rec(caseId, id)))).toEqual(NOT_FOUND);
    expect(stored.size).toBe(1);
  });
});

describe('承租人確認', () => {
  it('一位承租人：確認後進入已確認，同一個交易寫稽核，之後改內容被資料庫擋下', async () => {
    const { caseId, lessees } = await seedCase();
    const id = await submitted(caseId);
    asTenant(lessees['lessee1@example.com']);
    const res = await tenantConfirm(jsonReq('POST'), rec(caseId, id));
    expect(res.status).toBe(200);
    const body = (await json(res)).data;
    expect(body).toMatchObject({ alreadyConfirmed: false, completed: true });
    expect(body.view.record).toMatchObject({ state: 'confirmed', confirmedAt: expect.any(String) });
    expect(body.view.confirmations).toEqual([{ partyName: '承租人1', relation: 'lessee', confirmedAt: expect.any(String), isMe: true }]);
    expect(await auditActions()).toEqual(expect.arrayContaining(['inspection.confirm', 'inspection.complete']));

    // 出租方改內容：route 先擋（409）。資料庫的觸發器也擋，直接寫 SQL 也過不去
    actAs(kit.orgA);
    expect((await patchDraft(jsonReq('PATCH', { note: '偷改' }), rec(caseId, id))).status).toBe(409);
    await expect(
      withTx({ kind: 'org', orgId: kit.orgA }, (tx) => tx.query(`UPDATE org.inspection_records SET note = '偷改' WHERE id = $1`, [id])),
    ).rejects.toThrow(/送出後內容不得修改/);
  });

  it('兩位承租人：一位確認時還不算完成，兩位都確認才完成', async () => {
    const { caseId, lessees } = await seedCase({ lessees: ['a@example.com', 'b@example.com'] });
    const id = await submitted(caseId);
    asTenant(lessees['a@example.com']);
    const first = (await json(await tenantConfirm(jsonReq('POST'), rec(caseId, id)))).data;
    expect(first).toMatchObject({ alreadyConfirmed: false, completed: false });
    expect(first.view.record.state).toBe('pending_lessee_confirmation');
    expect(first.view.progress).toEqual({ requiredCount: 2, confirmedCount: 1 });

    // 同一位再按一次：不報錯，仍然沒完成
    const again = (await json(await tenantConfirm(jsonReq('POST'), rec(caseId, id)))).data;
    expect(again).toMatchObject({ alreadyConfirmed: true, completed: false });

    asTenant(lessees['b@example.com']);
    const second = (await json(await tenantConfirm(jsonReq('POST'), rec(caseId, id)))).data;
    expect(second).toMatchObject({ alreadyConfirmed: false, completed: true });
    expect(second.view.record.state).toBe('confirmed');
    expect(second.view.progress).toEqual({ requiredCount: 2, confirmedCount: 2 });
  });

  it('已確認的紀錄再確認：409 invalid_transition', async () => {
    const { caseId, lessees } = await seedCase();
    const id = await submitted(caseId);
    asTenant(lessees['lessee1@example.com']);
    await tenantConfirm(jsonReq('POST'), rec(caseId, id));
    const res = await tenantConfirm(jsonReq('POST'), rec(caseId, id));
    expect(res.status).toBe(409);
    expect((await json(res)).code).toBe('invalid_transition');
  });

  it('草稿：承租人讀不到，確認回 404，不洩漏紀錄存在', async () => {
    const { caseId, lessees } = await seedCase();
    const id = await createDraft(caseId);
    asTenant(lessees['lessee1@example.com']);
    const res = await tenantConfirm(jsonReq('POST'), rec(caseId, id));
    expect(res.status).toBe(404);
    expect((await json(await tenantList(getReq(), ids(caseId)))).data).toEqual([]);
  });

  it('出租人、別案件的承租人、沒有成員資格的人不能確認：與案件不存在逐位元相同，而且什麼都沒寫', async () => {
    const { caseId, lessees } = await seedCase();
    const other = await seedCase({ lessees: ['other@example.com'] });
    const id = await submitted(caseId);
    // 出租人（案件成員，關係是 lessor）以 party 脈絡呼叫：通過 withCaseMemberTx，被承租人關係檢查擋下
    asTenant(TEST_PARTY_ID);
    expect(await snap(await tenantConfirm(jsonReq('POST'), rec(caseId, id)))).toEqual(NOT_FOUND);
    asTenant(other.lessees['other@example.com']);
    expect(await snap(await tenantConfirm(jsonReq('POST'), rec(caseId, id)))).toEqual(NOT_FOUND);
    asTenant(newUlid());
    expect(await snap(await tenantConfirm(jsonReq('POST'), rec(caseId, id)))).toEqual(NOT_FOUND);
    // 組織脈絡不接受
    actAs(kit.orgA);
    expect((await tenantConfirm(jsonReq('POST'), rec(caseId, id))).status).toBe(403);
    const rows = await inA(async (tx) => (await tx.query(`SELECT 1 FROM org.inspection_confirmations`)).rows);
    expect(rows).toEqual([]);
    expect(lessees).toBeTruthy();
  });

  it('成員資格結束後不能確認', async () => {
    const { caseId, lessees } = await seedCase();
    const id = await submitted(caseId);
    await withTx({ kind: 'org', orgId: kit.orgA }, (tx) =>
      tx.query(`UPDATE org.case_members SET valid_period = tstzrange(now() - interval '2 days', now() - interval '1 day', '[)') WHERE party_id = $1`, [lessees['lessee1@example.com']]),
    );
    asTenant(lessees['lessee1@example.com']);
    expect(await snap(await tenantConfirm(jsonReq('POST'), rec(caseId, id)))).toEqual(NOT_FOUND);
  });

  it('案件結案後不能確認（動作表擋下），但仍讀得到', async () => {
    const { caseId, lessees } = await seedCase();
    const id = await submitted(caseId);
    await withTx({ kind: 'org', orgId: kit.orgA }, (tx) => tx.query(`UPDATE org.cases SET state = 'closed' WHERE id = $1`, [caseId]));
    asTenant(lessees['lessee1@example.com']);
    expect(await snap(await tenantConfirm(jsonReq('POST'), rec(caseId, id)))).toEqual(NOT_FOUND);
    expect((await json(await tenantList(getReq(), ids(caseId)))).data).toHaveLength(1);
  });

  it('出租方的路徑沒有確認：出租方 PATCH 與 submit 之外，沒有能把狀態改成已確認的 route', async () => {
    const { caseId } = await seedCase();
    const id = await submitted(caseId);
    await expect(
      withTx({ kind: 'org', orgId: kit.orgA }, (tx) => tx.query(`UPDATE org.inspection_records SET state = 'confirmed', confirmed_at = now() WHERE id = $1`, [id])),
    ).rejects.toThrow(/尚有承租人未確認/);
  });
});

describe('補充紀錄', () => {
  it('草稿不接受補充紀錄（409 record_is_draft）', async () => {
    const { caseId } = await seedCase();
    const id = await createDraft(caseId);
    const res = await postSupplement(jsonReq('POST', { body: '補充' }), rec(caseId, id));
    expect(res.status).toBe(409);
    expect((await json(res)).code).toBe('record_is_draft');
  });

  it('出租方補充：201，待承租人確認與已確認都允許；出租方不能表示不同意', async () => {
    const { caseId, lessees } = await seedCase();
    const id = await submitted(caseId);
    const first = await postSupplement(jsonReq('POST', { body: '補拍了照片' }), rec(caseId, id));
    expect(first.status).toBe(201);
    expect((await json(first)).data.supplement).toMatchObject({ authorSide: 'lessor_side', stance: 'note', body: '補拍了照片' });
    expect((await postSupplement(jsonReq('POST', { body: '我不同意', stance: 'disagree' }), rec(caseId, id))).status).toBe(400);
    asTenant(lessees['lessee1@example.com']);
    await tenantConfirm(jsonReq('POST'), rec(caseId, id));
    actAs(kit.orgA);
    expect((await postSupplement(jsonReq('POST', { body: '確認後補充' }), rec(caseId, id))).status).toBe(201);
    const view = (await json(await getOne(getReq(), rec(caseId, id)))).data;
    expect(view.supplements.map((s: { body: string }) => s.body)).toEqual(['補拍了照片', '確認後補充']);
    expect(view.record.state).toBe('confirmed');
  });

  it('承租人不同意：不必先確認，用補充紀錄留下意見，紀錄仍待確認', async () => {
    const { caseId, lessees } = await seedCase();
    const id = await submitted(caseId);
    asTenant(lessees['lessee1@example.com']);
    const res = await tenantSupplement(jsonReq('POST', { body: '冷氣其實是壞的', stance: 'disagree' }), rec(caseId, id));
    expect(res.status).toBe(201);
    expect((await json(res)).data.supplement).toMatchObject({ authorSide: 'lessee_side', stance: 'disagree', authorName: '承租人1', body: '冷氣其實是壞的' });
    const list = (await json(await tenantList(getReq(), ids(caseId)))).data;
    expect(list[0].record.state).toBe('pending_lessee_confirmation');
    expect(list[0].supplements).toHaveLength(1);
    expect(await auditActions()).toContain('inspection.supplement');
  });

  it('補充紀錄只增不改：資料庫擋 UPDATE 與 DELETE', async () => {
    const { caseId } = await seedCase();
    const id = await submitted(caseId);
    await postSupplement(jsonReq('POST', { body: '補充' }), rec(caseId, id));
    await expect(withTx({ kind: 'org', orgId: kit.orgA }, (tx) => tx.query(`UPDATE org.inspection_supplements SET body = '改'`))).rejects.toThrow(/permission denied/);
    await expect(withTx({ kind: 'org', orgId: kit.orgA }, (tx) => tx.query(`DELETE FROM org.inspection_supplements`))).rejects.toThrow(/permission denied/);
  });

  it.each([
    ['沒有 body', {}],
    ['body 是空白', { body: '   ' }],
    ['立場不認得', { body: 'x', stance: 'reject' }],
    ['body 太長', { body: 'x'.repeat(2001) }],
  ])('400：%s', async (_name, payload) => {
    const { caseId, lessees } = await seedCase();
    const id = await submitted(caseId);
    asTenant(lessees['lessee1@example.com']);
    expect((await tenantSupplement(jsonReq('POST', payload), rec(caseId, id))).status).toBe(400);
  });

  it('補充紀錄附照片：存進補充紀錄，不能刪；出租方與承租人都下載得到；失敗時不留孤兒檔', async () => {
    const { caseId, lessees } = await seedCase();
    const id = await submitted(caseId);
    asTenant(lessees['lessee1@example.com']);
    const res = await tenantSupplement(
      formReq({ body: '照片為證', stance: 'disagree' }, [
        { field: 'photo', bytes: JPEG, name: 'a.jpg', type: 'image/jpeg' },
        { field: 'photo', bytes: PNG, name: 'b.png', type: 'image/png' },
      ]),
      rec(caseId, id),
    );
    expect(res.status).toBe(201);
    const photos = (await json(res)).data.photos as Array<{ id: string; supplementId: string }>;
    expect(photos).toHaveLength(2);
    expect(stored.size).toBe(2);
    const download = await tenantPhoto(getReq(), photoCtx(caseId, id, photos[0].id));
    expect(download.status).toBe(200);
    actAs(kit.orgA);
    expect((await getPhoto(getReq(), photoCtx(caseId, id, photos[1].id))).status).toBe(200);
    expect((await deletePhoto(getReq(), photoCtx(caseId, id, photos[0].id))).status).toBe(409);

    // 第四張：超過上限，400，不寫檔
    stored.clear();
    asTenant(lessees['lessee1@example.com']);
    const tooMany = await tenantSupplement(
      formReq({ body: '太多' }, [0, 1, 2, 3].map((i) => ({ field: 'photo', bytes: JPEG, name: `${i}.jpg`, type: 'image/jpeg' }))),
      rec(caseId, id),
    );
    expect(tooMany.status).toBe(400);
    expect(stored.size).toBe(0);
  });
});

describe('讀取與不洩漏', () => {
  it('出租方看得到草稿；承租人只看得到送出後的紀錄，也只看得到自己案件的', async () => {
    const { caseId, lessees } = await seedCase();
    const other = await seedCase({ lessees: ['other@example.com'] });
    const id = await createDraft(caseId);
    await createDraft(other.caseId);
    expect((await json(await getList(getReq(), ids(caseId)))).data).toHaveLength(1);
    asTenant(lessees['lessee1@example.com']);
    expect((await json(await tenantList(getReq(), ids(caseId)))).data).toEqual([]);
    actAs(kit.orgA);
    await patchDraft(jsonReq('PATCH', FULL_PATCH), rec(caseId, id));
    await postSubmit(jsonReq('POST'), rec(caseId, id));
    asTenant(lessees['lessee1@example.com']);
    const list = (await json(await tenantList(getReq(), ids(caseId)))).data;
    expect(list).toHaveLength(1);
    expect(list[0].record.id).toBe(id);
    // 別案件：回應與案件不存在逐位元相同
    expect(await snap(await tenantList(getReq(), ids(other.caseId)))).toEqual(NOT_FOUND);
  });

  it('出租人的讀取：自己組織的成員讀得到，別的組織讀不到', async () => {
    const { caseId } = await seedCase();
    const id = await createDraft(caseId);
    expect((await getOne(getReq(), rec(caseId, id))).status).toBe(200);
    asOrg(kit.orgB, newUlid());
    expect(await snap(await getOne(getReq(), rec(caseId, id)))).toEqual(NOT_FOUND);
    expect(await snap(await getList(getReq(), ids(caseId)))).toEqual(NOT_FOUND);
    expect(await snap(await patchDraft(jsonReq('PATCH', { note: 'x' }), rec(caseId, id)))).toEqual(NOT_FOUND);
    expect(await snap(await postSubmit(jsonReq('POST'), rec(caseId, id)))).toEqual(NOT_FOUND);
    expect(await snap(await postSupplement(jsonReq('POST', { body: 'x' }), rec(caseId, id)))).toEqual(NOT_FOUND);
  });

  it('屋主（別的組織、出租人關係）：讀得到含草稿的紀錄，但寫不進去（寫入路徑只有主辦組織的脈絡）', async () => {
    const { caseId } = await seedCase();
    const id = await createDraft(caseId);
    // TEST_PARTY_ID 是案件的出租人關係。以別的組織的身分呼叫，等於屋主以自己的組織讀代管業者的案件
    asOrg(kit.orgB, TEST_PARTY_ID);
    const list = (await json(await getList(getReq(), ids(caseId)))).data;
    expect(list).toHaveLength(1);
    expect(list[0].record).toMatchObject({ id, state: 'draft' });
    expect((await getOne(getReq(), rec(caseId, id))).status).toBe(200);
    expect(await snap(await patchDraft(jsonReq('PATCH', { note: '偷改' }), rec(caseId, id)))).toEqual(NOT_FOUND);
    expect(await snap(await postSubmit(jsonReq('POST'), rec(caseId, id)))).toEqual(NOT_FOUND);
    // 組織 A 的資料沒有被改
    actAs(kit.orgA);
    expect((await json(await getOne(getReq(), rec(caseId, id)))).data.record.note).toBe('');
  });

  it('GET 列表帶 meta.canWrite：主辦組織的寫入角色是 true，viewer、屋主、承租人是 false', async () => {
    const { caseId, lessees } = await seedCase();
    const id = await createDraft(caseId);
    expect((await json(await getList(getReq(), ids(caseId)))).meta).toEqual({ canWrite: true });
    asOrg(kit.orgA, TEST_PARTY_ID, 'staff');
    expect((await json(await getList(getReq(), ids(caseId)))).meta).toEqual({ canWrite: true });
    // viewer 讀得到，但沒有寫入的權限
    asOrg(kit.orgA, TEST_PARTY_ID, 'viewer');
    const viewerRes = await json(await getList(getReq(), ids(caseId)));
    expect(viewerRes.data).toHaveLength(1);
    expect(viewerRes.meta).toEqual({ canWrite: false });
    // 屋主（別的組織、出租人關係）讀得到，寫不進去
    asOrg(kit.orgB, TEST_PARTY_ID);
    expect((await json(await getList(getReq(), ids(caseId)))).meta).toEqual({ canWrite: false });
    // 承租人端沒有 meta
    asTenant(lessees['lessee1@example.com']);
    expect((await json(await tenantList(getReq(), ids(caseId)))).meta).toBeUndefined();
    // 讀單筆的回應形狀不變
    actAs(kit.orgA);
    expect((await json(await getOne(getReq(), rec(caseId, id)))).meta).toBeUndefined();
  });

  it('meta.canWrite 看案件狀態：案件進結算中之後，主辦組織也是 false', async () => {
    const { caseId } = await seedCase({ state: 'settling' });
    const res = await json(await getList(getReq(), ids(caseId)));
    expect(res.meta).toEqual({ canWrite: false });
  });

  it('轉租案件的所有權人（owner 關係）讀不到', async () => {
    const { caseId } = await seedCase({ caseKind: 'sublease', businessType: null });
    await createDraft(caseId);
    const ownerParty = newUlid();
    await withTx({ kind: 'org', orgId: kit.orgA }, async (tx) => {
      await tx.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'owner135@example.com', '所有權人')`, [ownerParty]);
      await insertCaseMember(tx, caseId, { partyId: ownerParty, relation: 'owner' }, PAST);
    });
    asOrg(kit.orgB, ownerParty);
    expect(await snap(await getList(getReq(), ids(caseId)))).toEqual(NOT_FOUND);
  });

  it('承租人端的讀取不接受組織脈絡（403），也不接受出租人的 party', async () => {
    const { caseId } = await seedCase();
    await submitted(caseId);
    actAs(kit.orgA);
    expect((await tenantList(getReq(), ids(caseId))).status).toBe(403);
    asTenant(TEST_PARTY_ID);
    expect(await snap(await tenantList(getReq(), ids(caseId)))).toEqual(NOT_FOUND);
  });

  it('承租人下載照片：草稿的照片 404，送出後 200，別案件的照片 404', async () => {
    const { caseId, lessees } = await seedCase();
    const id = await createDraft(caseId);
    const photo = (await json(await postPhoto(formReq({}, [{ field: 'photo', bytes: JPEG, name: 'a.jpg', type: 'image/jpeg' }]), rec(caseId, id)))).data.id;
    asTenant(lessees['lessee1@example.com']);
    expect((await tenantPhoto(getReq(), photoCtx(caseId, id, photo))).status).toBe(404);
    actAs(kit.orgA);
    await patchDraft(jsonReq('PATCH', FULL_PATCH), rec(caseId, id));
    await postSubmit(jsonReq('POST'), rec(caseId, id));
    asTenant(lessees['lessee1@example.com']);
    expect((await tenantPhoto(getReq(), photoCtx(caseId, id, photo))).status).toBe(200);
    const other = await seedCase({ lessees: ['other@example.com'] });
    asTenant(other.lessees['other@example.com']);
    expect((await tenantPhoto(getReq(), photoCtx(caseId, id, photo))).status).toBe(404);
    expect((await tenantPhoto(getReq(), photoCtx(other.caseId, id, photo))).status).toBe(404);
  });
});
