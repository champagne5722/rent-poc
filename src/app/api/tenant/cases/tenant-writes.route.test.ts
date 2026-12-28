import { ATTACH_CONTRACT_SQL } from '@/lib/case-store/link-sql';
import { NextRequest } from 'next/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { findOrCreateParty, insertCaseMember } from '@/lib/case-store';
import { setMailer } from '@/lib/mailer';
import { createMockMailer } from '@/lib/mailer/mock-mailer';
import { withTx } from '@/lib/pg/database';
import { actAs, actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import type { OrgTx } from '@/lib/pg/with-tx';
import { POST as hostCreateInspection } from '../../cases/[id]/inspections/route';
import { PATCH as hostPatchInspection } from '../../cases/[id]/inspections/[inspectionId]/route';
import { POST as hostSubmitInspection } from '../../cases/[id]/inspections/[inspectionId]/submit/route';
import { POST as hostPostInspectionPhoto } from '../../cases/[id]/inspections/[inspectionId]/photos/route';
import { POST as hostPostSupplement } from '../../cases/[id]/inspections/[inspectionId]/supplements/route';
import { GET as hostGetRepairs, POST as hostPostRepair } from '../../cases/[id]/repairs/route';
import { POST as hostPostRepairNote } from '../../cases/[id]/repairs/[repairId]/notes/route';
import { POST as hostRepairTransition } from '../../cases/[id]/repairs/[repairId]/transition/route';
import { GET as tenantInspections } from './[id]/inspections/route';
import { POST as tenantConfirm } from './[id]/inspections/[inspectionId]/confirm/route';
import { POST as tenantSupplement } from './[id]/inspections/[inspectionId]/supplements/route';
import { GET as tenantInspectionPhoto } from './[id]/inspections/[inspectionId]/photos/[photoId]/route';
import { GET as tenantRepairs, POST as tenantReport } from './[id]/repairs/route';
import { GET as tenantRepair } from './[id]/repairs/[repairId]/route';
import { GET as tenantRepairPhoto } from './[id]/repairs/[repairId]/photos/[photoId]/route';

// 承租人端寫入的 route 層測試（MIL-141，安全相關）。接縫是 route handler 的 response body。
// 連線是 PGlite 的 app_rw，RLS、觸發器與 authorize() 都生效。照片寫進記憶體版的 FileStore。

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
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());
beforeEach(async () => {
  await kit.reset();
  actAs(kit.orgA);
  stored.clear();
  setMailer(createMockMailer());
});
afterEach(() => setMailer(undefined));

const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const PAST = new Date('2026-01-01T00:00:00.000Z');
const NOT_FOUND = { status: 404, body: JSON.stringify({ error: '案件不存在' }) };
const snap = async (res: Response) => ({ status: res.status, body: await res.text() });
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2]);

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const inspCtx = (id: string, inspectionId: string) => ({ params: Promise.resolve({ id, inspectionId }) });
const inspPhotoCtx = (id: string, inspectionId: string, photoId: string) => ({ params: Promise.resolve({ id, inspectionId, photoId }) });
const repairCtx = (id: string, repairId: string) => ({ params: Promise.resolve({ id, repairId }) });
const repairPhotoCtx = (id: string, repairId: string, photoId: string) => ({ params: Promise.resolve({ id, repairId, photoId }) });
const jsonReq = (method: string, payload?: unknown) =>
  new NextRequest('http://localhost/api/x', { method, headers: { 'content-type': 'application/json' }, body: payload === undefined ? undefined : JSON.stringify(payload) });
const getReq = () => new NextRequest('http://localhost/api/x', { method: 'GET' });
function formReq(fields: Record<string, string>, files: Array<{ field?: string; bytes: Uint8Array; name: string; type: string }> = []) {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  for (const f of files) form.append(f.field ?? 'photo', new File([new Uint8Array(f.bytes)], f.name, { type: f.type }));
  return new NextRequest('http://localhost/api/x', { method: 'POST', body: form });
}
const photoFiles = (n: number) => Array.from({ length: n }, (_, i) => ({ bytes: JPEG, name: `${i}.jpg`, type: 'image/jpeg' }));

const ANNEX = [
  { movableId: '01MVB0000000000000BHVEJFKE', provider: 'host', name: '冷氣', quantity: 1, repair: 'landlord', note: '' },
  { movableId: '01MVB00000000000008SVA5X92', provider: 'host', name: '冰箱', quantity: 1, repair: 'tenant', note: '二手' },
];

async function seedCase(opts: { state?: string; lessees?: string[] } = {}): Promise<{ caseId: string; lessees: Record<string, string> }> {
  const caseId = newUlid();
  const lessees: Record<string, string> = {};
  await withTx({ kind: 'org', orgId: kit.orgA }, async (tx) => {
    await tx.query(`INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title) VALUES ($1, $2, 'lease', $3, 'self_managed', '某某路 3 樓')`, [
      caseId,
      kit.orgA,
      opts.state ?? 'active',
    ]);
    const contractId = newUlid();
    await tx.query(`INSERT INTO org.contracts (id, org_id, case_id, status, fields) VALUES ($1, $2, $3, 'completed', $4::jsonb)`, [
      contractId,
      kit.orgA,
      caseId,
      JSON.stringify({ equipmentAnnex: ANNEX }),
    ]);
    await tx.query(ATTACH_CONTRACT_SQL, [caseId, contractId]);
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
const inA = <T,>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: kit.orgA }, fn);
const setCaseState = (caseId: string, state: string) => inA((tx) => tx.query(`UPDATE org.cases SET state = $2 WHERE id = $1`, [caseId, state]));
const auditActions = (prefix: string) =>
  inA(async (tx) => (await tx.query<{ action: string }>(`SELECT action FROM audit.events WHERE action LIKE $1 ORDER BY seq`, [`${prefix}.%`])).rows.map((r) => r.action));
const notices = () => inA(async (tx) => (await tx.query<{ kind: string; title: string; body: string; link_path: string }>(`SELECT kind, title, body, link_path FROM org.notifications ORDER BY id`)).rows);

/** 出租方建立、填完、送出入住點交（以 orgA 的身分）。回傳紀錄 ID。 */
async function submittedInspection(caseId: string): Promise<string> {
  actAs(kit.orgA);
  const created = await hostCreateInspection(jsonReq('POST', { kind: 'move_in' }), ctx(caseId));
  expect(created.status).toBe(201);
  const id = (await json(created)).data.record.id as string;
  const patch = { inspectedOn: '2026-11-29', meters: { electricity: 1, gas: 2, water: null }, rows: [{ rowNo: 0, condition: '正常' }, { rowNo: 1, condition: '正常' }], note: '' };
  expect((await hostPatchInspection(jsonReq('PATCH', patch), inspCtx(caseId, id))).status).toBe(200);
  expect((await hostSubmitInspection(jsonReq('POST'), inspCtx(caseId, id))).status).toBe(200);
  return id;
}

const PARTY_ID_PATTERN = /[0-9A-HJKMNP-TV-Z]{26}/g;
/** 回應本文裡出現的 ULID 集合。用來證明沒有別人的 party ID。 */
const ulidsIn = (body: unknown) => new Set(JSON.stringify(body).match(PARTY_ID_PATTERN) ?? []);

describe('POST /api/tenant/cases/[id]/repairs：報修', () => {
  it('自己的案件：201，狀態已報修，報修人、管道、報修日由伺服器決定，同一個交易寫稽核，通知主辦組織', async () => {
    const { caseId, lessees } = await seedCase();
    const me = lessees['lessee1@example.com'];
    asTenant(me);
    const res = await tenantReport(jsonReq('POST', { description: '浴室漏水', location: '浴室' }), ctx(caseId));
    expect(res.status).toBe(201);
    const view = (await json(res)).data;
    expect(view.record).toMatchObject({
      caseId,
      kind: 'repair',
      state: 'reported',
      // 承租人端不給主辦組織填的姓名（#1783）：自己是帳號名稱，合約完成後是合約上的姓名
      reporterName: 'lessee1',
      reporterRelation: 'lessee',
      reportedByMe: true,
      reportChannel: 'platform',
      description: '浴室漏水',
      location: '浴室',
      annexRow: null,
    });
    expect(view.record.reportedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(view.photos).toEqual([]);
    expect(await auditActions('repair')).toEqual(['repair.create']);
    // 通知：只寫進主辦組織，不放報修內容與承租人的聯絡方式
    const sent = await notices();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ kind: 'repair.reported', link_path: `/cases/${caseId}` });
    expect(JSON.stringify(sent)).not.toMatch(/浴室漏水|lessee1@example\.com|09\d{8}/);
    expect((await inA((tx) => tx.query(`SELECT 1 FROM org.notification_emails`))).rows).toEqual([]);
    // 回應沒有任何 party ID
    expect(JSON.stringify(view)).not.toContain(me);
    expect(JSON.stringify(view)).not.toContain(TEST_PARTY_ID);
  });

  it('multipart 附最多 3 張照片：201，照片能下載，不含 object key 與雜湊', async () => {
    const { caseId, lessees } = await seedCase();
    asTenant(lessees['lessee1@example.com']);
    const res = await tenantReport(formReq({ description: '冷氣不冷', location: '客廳' }, [photoFiles(1)[0], { bytes: PNG, name: 'b.png', type: 'image/png' }, ...photoFiles(1)]), ctx(caseId));
    expect(res.status).toBe(201);
    const view = (await json(res)).data;
    expect(view.photos).toHaveLength(3);
    expect(Object.keys(view.photos[0]).sort()).toEqual(['byteSize', 'caption', 'contentType', 'createdAt', 'fileName', 'id', 'recordId']);
    expect(JSON.stringify(view)).not.toMatch(/org\/|sha256|object_key|objectKey/);
    expect(stored.size).toBe(3);
    const download = await tenantRepairPhoto(getReq(), repairPhotoCtx(caseId, view.record.id, view.photos[0].id));
    expect(download.status).toBe(200);
    expect(download.headers.get('cache-control')).toBe('private, no-store');
    expect(download.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('照片：第 4 張回 400 不寫檔；超過 10 MB 回 413；不是 JPEG 或 PNG 回 400；失敗時不留紀錄', async () => {
    const { caseId, lessees } = await seedCase();
    asTenant(lessees['lessee1@example.com']);
    const four = await tenantReport(formReq({ description: '太多' }, photoFiles(4)), ctx(caseId));
    expect(four.status).toBe(400);
    expect((await json(four)).code).toBe('too_many_photos');
    const big = new Uint8Array(10 * 1024 * 1024 + 1);
    big.set(JPEG);
    expect((await tenantReport(formReq({ description: '太大' }, [{ bytes: big, name: 'big.jpg', type: 'image/jpeg' }]), ctx(caseId))).status).toBe(413);
    expect((await tenantReport(formReq({ description: '偽裝' }, [{ bytes: new Uint8Array([1, 2, 3, 4]), name: 'x.jpg', type: 'image/jpeg' }]), ctx(caseId))).status).toBe(400);
    expect(stored.size).toBe(0);
    expect((await inA((tx) => tx.query(`SELECT 1 FROM org.repair_records`))).rows).toEqual([]);
    expect(await notices()).toEqual([]);
  });

  it.each([
    ['報修內容空白', { description: '   ' }],
    ['沒有報修內容', { location: '浴室' }],
    ['報修內容太長', { description: 'x'.repeat(2001) }],
    ['指定報修人', { description: 'x', reporterPartyId: newUlid() }],
    ['指定管道', { description: 'x', channel: 'phone' }],
    ['指定報修日', { description: 'x', reportedOn: '2020-01-01' }],
    ['對應設備的列不存在', { description: 'x', annexRowNo: 99 }],
    ['對應設備的序號格式不對', { description: 'x', annexRowNo: '一' }],
    ['另填動產編號', { description: 'x', movableId: newUlid() }],
    ['指定狀態', { description: 'x', state: 'completed' }],
  ])('400：%s（JSON），什麼都沒寫', async (_name, payload) => {
    const { caseId, lessees } = await seedCase();
    asTenant(lessees['lessee1@example.com']);
    expect((await tenantReport(jsonReq('POST', payload), ctx(caseId))).status).toBe(400);
    expect((await inA((tx) => tx.query(`SELECT 1 FROM org.repair_records`))).rows).toEqual([]);
    expect(await notices()).toEqual([]);
  });

  it('multipart 帶不認得的欄位也回 400，不默默忽略', async () => {
    const { caseId, lessees } = await seedCase();
    asTenant(lessees['lessee1@example.com']);
    for (const extra of ['channel', 'reporterPartyId', 'reportedOn', 'movableId']) {
      expect((await tenantReport(formReq({ description: 'x', [extra]: '1' }, photoFiles(1)), ctx(caseId))).status).toBe(400);
    }
    expect(stored.size).toBe(0);
  });

  it('選對應設備：列表回合約的附件列，報修記下那一列的動產編號；回應不帶動產編號與提供者', async () => {
    const { caseId, lessees } = await seedCase();
    asTenant(lessees['lessee1@example.com']);
    const list = await json(await tenantRepairs(getReq(), ctx(caseId)));
    expect(list.annexRows.length).toBeGreaterThan(0);
    const row = list.annexRows[0];
    expect(Object.keys(row).sort()).toEqual(['name', 'note', 'quantity', 'repair', 'rowNo']);
    for (const request of [jsonReq('POST', { description: '壞了', annexRowNo: row.rowNo }), formReq({ description: '壞了', annexRowNo: String(row.rowNo) })]) {
      const res = await tenantReport(request, ctx(caseId));
      expect(res.status).toBe(201);
      expect((await json(res)).data.record.annexRow).toEqual(row);
    }
    const { rows } = await inA((tx) => tx.query<{ movable_id: string | null }>('SELECT movable_id FROM org.repair_records'));
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.movable_id !== null)).toBe(true);
  });

  it('別人的案件、不存在的案件、格式錯誤的 ID、出租人、沒有成員資格的人：回應逐位元相同，連請求本文有問題也先回 404', async () => {
    const { caseId } = await seedCase();
    const other = await seedCase({ lessees: ['other@example.com'] });
    const body = { description: '報修' };
    asTenant(other.lessees['other@example.com']);
    expect(await snap(await tenantReport(jsonReq('POST', body), ctx(caseId)))).toEqual(NOT_FOUND);
    expect(await snap(await tenantReport(jsonReq('POST', body), ctx(newUlid())))).toEqual(NOT_FOUND);
    expect(await snap(await tenantReport(jsonReq('POST', body), ctx('not-a-ulid')))).toEqual(NOT_FOUND);
    // 請求本文有問題（多餘的欄位、太多照片）：對非成員仍是 404，不洩漏案件存在
    expect(await snap(await tenantReport(jsonReq('POST', { description: 'x', reporterPartyId: newUlid() }), ctx(caseId)))).toEqual(NOT_FOUND);
    expect(await snap(await tenantReport(formReq({ description: 'x' }, photoFiles(4)), ctx(caseId)))).toEqual(NOT_FOUND);
    asTenant(TEST_PARTY_ID);
    expect(await snap(await tenantReport(jsonReq('POST', body), ctx(caseId)))).toEqual(NOT_FOUND);
    asTenant(newUlid());
    expect(await snap(await tenantReport(jsonReq('POST', body), ctx(caseId)))).toEqual(NOT_FOUND);
    actAs(kit.orgA);
    expect((await tenantReport(jsonReq('POST', body), ctx(caseId))).status).toBe(403);
    expect((await inA((tx) => tx.query(`SELECT 1 FROM org.repair_records`))).rows).toEqual([]);
    expect(stored.size).toBe(0);
  });

  it('案件 ID 只來自路徑：請求本文帶 caseId 被拒，不能寫進別的案件', async () => {
    const mine = await seedCase();
    const other = await seedCase({ lessees: ['other@example.com'] });
    asTenant(mine.lessees['lessee1@example.com']);
    expect((await tenantReport(jsonReq('POST', { description: 'x', caseId: other.caseId }), ctx(mine.caseId))).status).toBe(400);
    expect((await inA((tx) => tx.query(`SELECT 1 FROM org.repair_records`))).rows).toEqual([]);
  });

  it('案件狀態：生效中、退租中、結算中都能報修；草稿、簽署中、結案後與中止被拒絕（404）', async () => {
    const { caseId, lessees } = await seedCase();
    asTenant(lessees['lessee1@example.com']);
    for (const state of ['active', 'move_out', 'settling']) {
      await setCaseState(caseId, state);
      expect((await tenantReport(jsonReq('POST', { description: `在 ${state}` }), ctx(caseId))).status).toBe(201);
    }
    for (const state of ['closed', 'aborted', 'signing', 'draft']) {
      await setCaseState(caseId, state);
      expect(await snap(await tenantReport(jsonReq('POST', { description: `在 ${state}` }), ctx(caseId)))).toEqual(NOT_FOUND);
    }
    expect((await inA((tx) => tx.query(`SELECT 1 FROM org.repair_records`))).rows).toHaveLength(3);
  });

  it('成員資格結束後不能報修', async () => {
    const { caseId, lessees } = await seedCase();
    await inA((tx) =>
      tx.query(`UPDATE org.case_members SET valid_period = tstzrange(now() - interval '2 days', now() - interval '1 day', '[)') WHERE party_id = $1`, [lessees['lessee1@example.com']]),
    );
    asTenant(lessees['lessee1@example.com']);
    expect(await snap(await tenantReport(jsonReq('POST', { description: 'x' }), ctx(caseId)))).toEqual(NOT_FOUND);
  });
});

describe('GET /api/tenant/cases/[id]/repairs：讀取與白名單', () => {
  /** 承租人 A 報一筆，出租方補內部備註並完成（費用由出租人付）。 */
  async function seedWorkedRepair() {
    const { caseId, lessees } = await seedCase({ lessees: ['a@example.com', 'b@example.com'] });
    asTenant(lessees['a@example.com']);
    const repairId = (await json(await tenantReport(jsonReq('POST', { description: '水龍頭滴水' }), ctx(caseId)))).data.record.id as string;
    actAs(kit.orgA);
    expect((await hostPostRepairNote(jsonReq('POST', { body: '內部：這位承租人常報修' }), repairCtx(caseId, repairId))).status).toBe(201);
    expect((await hostRepairTransition(jsonReq('POST', { type: 'start' }), repairCtx(caseId, repairId))).status).toBe(200);
    expect((await hostRepairTransition(jsonReq('POST', { type: 'complete', cost: 1500, payer: 'lessor' }), repairCtx(caseId, repairId))).status).toBe(200);
    return { caseId, lessees, repairId };
  }

  it('回應的鍵集合固定：沒有 party ID、內部備註、租賃單位；費用與付款方被濾掉', async () => {
    const { caseId, lessees, repairId } = await seedWorkedRepair();
    asTenant(lessees['a@example.com']);
    const list = await tenantRepairs(getReq(), ctx(caseId));
    expect(list.status).toBe(200);
    const body = await json(list);
    expect(Object.keys(body)).toEqual(['data', 'annexRows']);
    expect(JSON.stringify(body)).not.toMatch(/movableId|provider/);
    expect(body.data).toHaveLength(1);
    const view = body.data[0];
    expect(Object.keys(view).sort()).toEqual(['photos', 'record']);
    expect(Object.keys(view.record).sort()).toEqual(
      [
        'advancedBy', 'annexRow', 'cancelReason', 'cancelledAt', 'caseId', 'completedAt', 'completedOn', 'cost', 'createdAt', 'demandDeadline', 'demandOn', 'demandVia',
        'description', 'entryNoticeOn', 'handlerName', 'id', 'impactFrom', 'impactScope', 'impactTo', 'kind', 'lessorNotifiedOn', 'lessorNotifiedVia', 'lessorResponse',
        'lessorRespondedOn', 'lesseeTerminatedOn', 'liabilityBasis', 'location', 'payer', 'relatedRecordId', 'repairedBy', 'reportChannel', 'reportedByMe', 'reportedOn',
        'reporterName', 'reporterRelation', 'settlementMethod', 'settlementOn', 'startedAt', 'state', 'updatedAt',
      ].sort(),
    );
    expect(view.record).toMatchObject({ id: repairId, state: 'completed', cost: null, payer: null, advancedBy: null, settlementMethod: null, settlementOn: null, reportedByMe: true });
    const text = JSON.stringify(body);
    expect(text).not.toContain('內部：這位承租人常報修');
    expect(text).not.toMatch(/internalNotes|rentalUnitId|createdByPartyId|handlerPartyId|reporterPartyId/);
    // 整份回應裡沒有任何 ULID 形狀的 party ID（紀錄 ID 與案件 ID 除外）
    const allowed = new Set([repairId, caseId]);
    expect([...ulidsIn(body)].filter((u) => !allowed.has(u))).toEqual([]);
  });

  it('共同承租人看得到同案件的報修，reportedByMe 是 false；單筆讀取同樣經白名單', async () => {
    const { caseId, lessees, repairId } = await seedWorkedRepair();
    asTenant(lessees['b@example.com']);
    const one = await tenantRepair(getReq(), repairCtx(caseId, repairId));
    expect(one.status).toBe(200);
    const view = (await json(one)).data;
    expect(view.record).toMatchObject({ id: repairId, reporterName: '沒有權限看姓名', reportedByMe: false });
    expect(JSON.stringify(view)).not.toContain('內部：');
    expect(Object.keys(view).sort()).toEqual(['photos', 'record']);
  });

  it('付款方是承租人時，費用整筆給承租人（民法第 430 條）', async () => {
    const { caseId, lessees } = await seedCase();
    asTenant(lessees['lessee1@example.com']);
    const repairId = (await json(await tenantReport(jsonReq('POST', { description: '自己先修' }), ctx(caseId)))).data.record.id as string;
    actAs(kit.orgA);
    await hostRepairTransition(jsonReq('POST', { type: 'start' }), repairCtx(caseId, repairId));
    await hostRepairTransition(jsonReq('POST', { type: 'complete', cost: 800, payer: 'lessee' }), repairCtx(caseId, repairId));
    asTenant(lessees['lessee1@example.com']);
    const view = (await json(await tenantRepair(getReq(), repairCtx(caseId, repairId)))).data;
    expect(view.record).toMatchObject({ cost: 800, payer: 'lessee' });
  });

  it('別人的案件、不存在的案件、格式錯誤的 ID：列表、單筆、照片的回應與案件不存在逐位元相同', async () => {
    const { caseId, repairId } = await seedWorkedRepair();
    const other = await seedCase({ lessees: ['other@example.com'] });
    asTenant(other.lessees['other@example.com']);
    expect(await snap(await tenantRepairs(getReq(), ctx(caseId)))).toEqual(NOT_FOUND);
    expect(await snap(await tenantRepair(getReq(), repairCtx(caseId, repairId)))).toEqual(NOT_FOUND);
    expect(await snap(await tenantRepairPhoto(getReq(), repairPhotoCtx(caseId, repairId, newUlid())))).toEqual(NOT_FOUND);
    expect(await snap(await tenantRepairs(getReq(), ctx(newUlid())))).toEqual(NOT_FOUND);
    expect(await snap(await tenantRepair(getReq(), repairCtx(caseId, 'bad')))).toEqual(NOT_FOUND);
    // 自己案件裡不存在的紀錄、別的案件的紀錄 ID：同一個 404（修繕紀錄不存在）
    const mine = await seedCase({ lessees: ['mine@example.com'] });
    asTenant(mine.lessees['mine@example.com']);
    const missing = await snap(await tenantRepair(getReq(), repairCtx(mine.caseId, newUlid())));
    expect(missing.status).toBe(404);
    expect(await snap(await tenantRepair(getReq(), repairCtx(mine.caseId, repairId)))).toEqual(missing);
  });

  it('出租人以 party 脈絡呼叫、組織脈絡呼叫：不能讀（404、403）', async () => {
    const { caseId } = await seedWorkedRepair();
    asTenant(TEST_PARTY_ID);
    expect(await snap(await tenantRepairs(getReq(), ctx(caseId)))).toEqual(NOT_FOUND);
    actAs(kit.orgA);
    expect((await tenantRepairs(getReq(), ctx(caseId))).status).toBe(403);
    // 主辦組織自己的 route 仍看得到內部備註，證明白名單是承租人端獨有
    const host = await json(await hostGetRepairs(getReq(), ctx(caseId)));
    expect(JSON.stringify(host)).toContain('內部：這位承租人常報修');
  });

  it('結案後仍讀得到，報修被拒絕', async () => {
    const { caseId, lessees } = await seedWorkedRepair();
    await setCaseState(caseId, 'closed');
    asTenant(lessees['a@example.com']);
    expect((await json(await tenantRepairs(getReq(), ctx(caseId)))).data).toHaveLength(1);
    expect(await snap(await tenantReport(jsonReq('POST', { description: '結案後' }), ctx(caseId)))).toEqual(NOT_FOUND);
  });

  it('主辦組織代為登錄的報修（電話）：承租人讀得到，reportedByMe 是 false，沒有主辦人員的 party ID', async () => {
    const { caseId, lessees } = await seedCase();
    actAs(kit.orgA);
    const created = await hostPostRepair(jsonReq('POST', { description: '電話報修', channel: 'phone' }), ctx(caseId));
    expect(created.status).toBe(201);
    asTenant(lessees['lessee1@example.com']);
    const body = await json(await tenantRepairs(getReq(), ctx(caseId)));
    expect(body.data[0].record).toMatchObject({ reporterRelation: 'host', reportChannel: 'phone', reportedByMe: false });
    expect(JSON.stringify(body)).not.toContain(TEST_PARTY_ID);
  });
});

describe('點交：承租人端回應的白名單', () => {
  it('列表與確認的回應：沒有 party ID，確認進度只有 isMe；鍵集合固定', async () => {
    const { caseId, lessees } = await seedCase({ lessees: ['a@example.com', 'b@example.com'] });
    const id = await submittedInspection(caseId);
    asTenant(lessees['a@example.com']);
    const confirmed = await json(await tenantConfirm(jsonReq('POST'), inspCtx(caseId, id)));
    expect(Object.keys(confirmed.data).sort()).toEqual(['alreadyConfirmed', 'caseAdvanced', 'completed', 'view']);
    asTenant(lessees['b@example.com']);
    const list = await json(await tenantInspections(getReq(), ctx(caseId)));
    const view = list.data[0];
    expect(Object.keys(view).sort()).toEqual(['certificateExternalCompletion', 'comparison', 'confirmations', 'demand', 'photos', 'progress', 'record', 'supplements']);
    expect(Object.keys(view.record).sort()).toEqual(
      ['caseId', 'confirmedAt', 'createdAt', 'deemedCompletedAt', 'deemedNoticeId', 'id', 'inspectedOn', 'kind', 'meters', 'note', 'rows', 'state', 'submittedAt'].sort(),
    );
    expect(Object.keys(view.demand).sort()).toEqual(['deadlinePassed', 'latestDeadlineOn', 'notices']);
    expect(view.confirmations).toEqual([{ partyName: '沒有權限看姓名', relation: 'lessee', confirmedAt: expect.any(String), isMe: false }]);
    for (const text of [JSON.stringify(list), JSON.stringify(confirmed)]) {
      expect(text).not.toMatch(/createdByPartyId|partyId|canDeemCompleted/);
      expect(text).not.toContain(lessees['a@example.com']);
      expect(text).not.toContain(lessees['b@example.com']);
      expect(text).not.toContain(TEST_PARTY_ID);
    }
    // 確認的人自己看到 isMe: true
    asTenant(lessees['a@example.com']);
    expect((await json(await tenantInspections(getReq(), ctx(caseId)))).data[0].confirmations[0].isMe).toBe(true);
  });

  it('草稿的紀錄與照片：承租人讀不到，下載照片回 404', async () => {
    const { caseId, lessees } = await seedCase();
    actAs(kit.orgA);
    const id = (await json(await hostCreateInspection(jsonReq('POST', { kind: 'move_in' }), ctx(caseId)))).data.record.id as string;
    const photo = (await json(await hostPostInspectionPhoto(formReq({}, photoFiles(1)), inspCtx(caseId, id)))).data.id as string;
    asTenant(lessees['lessee1@example.com']);
    expect((await json(await tenantInspections(getReq(), ctx(caseId)))).data).toEqual([]);
    expect((await tenantInspectionPhoto(getReq(), inspPhotoCtx(caseId, id, photo))).status).toBe(404);
    expect((await tenantConfirm(jsonReq('POST'), inspCtx(caseId, id))).status).toBe(404);
    expect((await tenantSupplement(jsonReq('POST', { body: '補充' }), inspCtx(caseId, id))).status).toBe(404);
  });
});

describe('POST /api/tenant/cases/[id]/inspections/[inspectionId]/supplements：inspection.supplement', () => {
  it('結算中承租人仍能新增補充紀錄，但不能確認', async () => {
    const { caseId, lessees } = await seedCase();
    const id = await submittedInspection(caseId);
    await setCaseState(caseId, 'settling');
    asTenant(lessees['lessee1@example.com']);
    expect(await snap(await tenantConfirm(jsonReq('POST'), inspCtx(caseId, id)))).toEqual(NOT_FOUND);
    const res = await tenantSupplement(jsonReq('POST', { body: '結算期間補充' }), inspCtx(caseId, id));
    expect(res.status).toBe(201);
    const body = await json(res);
    expect(Object.keys(body.data).sort()).toEqual(['photos', 'supplement']);
    expect(body.data.supplement).toMatchObject({ authorSide: 'lessee_side', stance: 'note', body: '結算期間補充', authorName: 'lessee1' });
    expect(Object.keys(body.data.supplement).sort()).toEqual(['authorName', 'authorSide', 'body', 'createdAt', 'id', 'recordId', 'stance']);
    expect(await auditActions('inspection')).toContain('inspection.supplement');
  });

  it('生效中、退租中也能補充（沿用原本的行為）', async () => {
    const { caseId, lessees } = await seedCase();
    const id = await submittedInspection(caseId);
    asTenant(lessees['lessee1@example.com']);
    for (const state of ['active', 'move_out']) {
      await setCaseState(caseId, state);
      expect((await tenantSupplement(jsonReq('POST', { body: `在 ${state}` }), inspCtx(caseId, id))).status).toBe(201);
    }
  });

  it('結案後與中止一律拒絕（租賃案件的終態是 closed 與 aborted），什麼都沒寫', async () => {
    const { caseId, lessees } = await seedCase();
    const id = await submittedInspection(caseId);
    asTenant(lessees['lessee1@example.com']);
    for (const state of ['closed', 'aborted']) {
      await setCaseState(caseId, state);
      expect(await snap(await tenantSupplement(jsonReq('POST', { body: `在 ${state}` }), inspCtx(caseId, id)))).toEqual(NOT_FOUND);
      expect(await snap(await tenantConfirm(jsonReq('POST'), inspCtx(caseId, id)))).toEqual(NOT_FOUND);
    }
    expect((await inA((tx) => tx.query(`SELECT 1 FROM org.inspection_supplements`))).rows).toEqual([]);
    expect(stored.size).toBe(0);
  });

  it('出租人、別案件的承租人、非成員、組織脈絡：與案件不存在逐位元相同，不寫檔', async () => {
    const { caseId } = await seedCase();
    const other = await seedCase({ lessees: ['other@example.com'] });
    const id = await submittedInspection(caseId);
    asTenant(TEST_PARTY_ID);
    expect(await snap(await tenantSupplement(formReq({ body: 'x' }, photoFiles(1)), inspCtx(caseId, id)))).toEqual(NOT_FOUND);
    asTenant(other.lessees['other@example.com']);
    expect(await snap(await tenantSupplement(formReq({ body: 'x' }, photoFiles(1)), inspCtx(caseId, id)))).toEqual(NOT_FOUND);
    asTenant(newUlid());
    expect(await snap(await tenantSupplement(formReq({ body: 'x' }, photoFiles(1)), inspCtx(caseId, id)))).toEqual(NOT_FOUND);
    actAs(kit.orgA);
    expect((await tenantSupplement(jsonReq('POST', { body: 'x' }), inspCtx(caseId, id))).status).toBe(403);
    expect(stored.size).toBe(0);
    expect((await inA((tx) => tx.query(`SELECT 1 FROM org.inspection_supplements`))).rows).toEqual([]);
  });

  it('標示不同意：同一個交易通知主辦組織，內文不含補充內容與承租人聯絡方式；一般補充與出租方補充不通知', async () => {
    const { caseId, lessees } = await seedCase();
    const id = await submittedInspection(caseId);
    const before = (await notices()).length;
    asTenant(lessees['lessee1@example.com']);
    expect((await tenantSupplement(jsonReq('POST', { body: '只是備註' }), inspCtx(caseId, id))).status).toBe(201);
    expect(await notices()).toHaveLength(before);
    actAs(kit.orgA);
    expect((await hostPostSupplement(jsonReq('POST', { body: '出租方補充' }), inspCtx(caseId, id))).status).toBe(201);
    expect(await notices()).toHaveLength(before);

    asTenant(lessees['lessee1@example.com']);
    expect((await tenantSupplement(jsonReq('POST', { body: '冷氣其實是壞的', stance: 'disagree' }), inspCtx(caseId, id))).status).toBe(201);
    const after = await notices();
    expect(after).toHaveLength(before + 1);
    const notice = after.find((n) => n.kind === 'inspection.disagreed')!;
    expect(notice).toMatchObject({ link_path: `/cases/${caseId}` });
    expect(JSON.stringify(notice)).not.toMatch(/冷氣其實是壞的|lessee1@example\.com|09\d{8}/);
    expect((await inA((tx) => tx.query(`SELECT 1 FROM org.notification_emails WHERE kind = 'inspection.disagreed'`))).rows).toEqual([]);
  });

  it('不同意的補充失敗時，通知一起回滾：太多照片被擋在寫入之前，沒有通知也沒有檔案', async () => {
    const { caseId, lessees } = await seedCase();
    const id = await submittedInspection(caseId);
    const before = (await notices()).length;
    asTenant(lessees['lessee1@example.com']);
    expect((await tenantSupplement(formReq({ body: '不同意', stance: 'disagree' }, photoFiles(4)), inspCtx(caseId, id))).status).toBe(400);
    expect(await notices()).toHaveLength(before);
    expect(stored.size).toBe(0);
  });

  it('全員確認完成不通知（只有確認的稽核）', async () => {
    const { caseId, lessees } = await seedCase();
    const id = await submittedInspection(caseId);
    const before = (await notices()).length;
    asTenant(lessees['lessee1@example.com']);
    expect((await tenantConfirm(jsonReq('POST'), inspCtx(caseId, id))).status).toBe(200);
    expect(await notices()).toHaveLength(before);
    expect(await auditActions('inspection')).toEqual(expect.arrayContaining(['inspection.confirm', 'inspection.complete']));
  });
});
