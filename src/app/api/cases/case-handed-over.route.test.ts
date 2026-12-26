import { inspect } from 'node:util';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { insertCaseEvent } from '@/lib/case-store';
import { handOver } from '@/lib/case-store/case-custodies-suite';
import { buildCaseEvent } from '@/lib/cases';
import { sha256Hex } from '@/lib/file-store';
import { withTx } from '@/lib/pg/database';
import { actAs, actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import type { OrgRole } from '@/lib/request-context';
import { GET as getSummaryHistory } from './[id]/case-history/route';
import { GET as getFile } from './[id]/handed-over/files/[kind]/[fileId]/route';
import { GET as getRecord } from './[id]/handed-over/route';
import { GET as getList } from './handed-over/route';

// 前一手讀紀錄的三個 route（#1593）。內容停在哪一刻由 src/lib/case-custody-record 的共用測試證明，這裡只看權限、回應格式與檔案。
// 接縫是 route handler 的回應。連線是 PGlite 的 app_rw。

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));
const files = new Map<string, Uint8Array>();
/** 檔案儲存丟出的例外。真的儲存服務會把物件的檔名寫進錯誤訊息。 */
let storeError: Error | null = null;
vi.mock('@/lib/file-store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/file-store')>()),
  getFileStore: () => ({
    read: async (key: string) => {
      if (storeError) throw storeError;
      return files.get(key) ?? null;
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
  files.clear();
  storeError = null;
  actAs(kit.orgA);
});

const req = () => new NextRequest('http://localhost/api/x');
const snap = async (res: Response) => ({ status: res.status, body: await res.text() });
const NOT_FOUND = { status: 404, body: JSON.stringify({ error: '案件不存在' }) };
const list = async () => (await (await getList()).json()) as { data: Array<{ caseId: string }> };
const record = (id: string) => getRecord(req(), { params: Promise.resolve({ id }) });
const file = (id: string, kind: string, fileId: string) => getFile(req(), { params: Promise.resolve({ id, kind, fileId }) });
const as = (role: OrgRole, orgId = kit.orgA) =>
  actAsContext({ kind: 'org', orgId, hasPracticeEntity: false, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role, requestId: 't' });

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 1, 2, 3]);

/** 甲的案件，有一張修繕照片。 */
async function seed(photoName = '照片.jpg', tenantPhone?: string): Promise<{ caseId: string; photoId: string; key: string }> {
  const [caseId, repairId, photoId] = [newUlid(), newUlid(), newUlid()];
  const key = `org/${kit.orgA}/repair/${repairId}/${photoId}.jpg`;
  await withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, async (tx) => {
    await tx.query(`INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title) VALUES ($1, $2, 'lease', 'active', 'self_managed', '案件')`, [caseId, kit.orgA]);
    await insertCaseEvent(tx, caseId, { event: buildCaseEvent('member_added', new Date(), { note: '換手前' }), actorPartyId: null });
    await tx.query(
      `INSERT INTO org.repair_records (id, org_id, case_id, reporter_party_id, reporter_relation, description, created_by_party_id) VALUES ($1, $2, $3, $4, 'host', '漏水', $4)`,
      [repairId, kit.orgA, caseId, TEST_PARTY_ID],
    );
    await tx.query(
      `INSERT INTO org.repair_photos (id, org_id, case_id, record_id, object_key, sha256, content_type, byte_size, file_name, uploaded_by_party_id)
       VALUES ($1, $2, $3, $4, $5, $6, 'image/jpeg', 6, $8, $7)`,
      [photoId, kit.orgA, caseId, repairId, key, sha256Hex(JPEG), TEST_PARTY_ID, photoName],
    );
    if (tenantPhone) await tx.query(`INSERT INTO org.contracts (id, org_id, case_id, fields) VALUES ($1, $2, $3, $4)`, [newUlid(), kit.orgA, caseId, JSON.stringify({ partyB: { phone: tenantPhone } })]);
  });
  files.set(key, JPEG);
  return { caseId, photoId, key };
}
const toB = (caseId: string) =>
  kit.asOwner(async (db) => {
    await db.exec('BEGIN');
    await handOver((sql, params) => db.query(sql, params), { orgId: kit.orgA, caseId, to: kit.orgB });
    await db.exec('COMMIT');
  });

describe('前一手讀紀錄的 route', () => {
  it('換手之後：清單、紀錄與檔案都讀得到，任何角色都行；現在的案件資料是「案件不存在」', async () => {
    const { caseId, photoId } = await seed();
    await toB(caseId);
    for (const role of ['admin', 'staff', 'viewer'] as const) {
      as(role);
      expect((await list()).data.map((c) => c.caseId)).toEqual([caseId]);
      const res = await record(caseId);
      expect(res.status).toBe(200);
      const { data } = (await res.json()) as { data: { files: unknown[]; events: Array<{ note: string }> } };
      expect(data.events.map((e) => e.note)).toEqual(['換手前']);
      expect(data.files).toEqual([{ kind: 'repair_photo', id: photoId, recordId: expect.any(String), fileName: '照片.jpg', contentType: 'image/jpeg' }]);
      const got = await file(caseId, 'repair_photo', photoId);
      expect(got.status).toBe(200);
      expect(got.headers.get('content-type')).toBe('image/jpeg');
      expect(got.headers.get('x-content-type-options')).toBe('nosniff');
      expect(got.headers.get('cache-control')).toBe('private, no-store');
      expect(new Uint8Array(await got.arrayBuffer())).toEqual(JPEG);
    }
    expect(await snap(await getSummaryHistory(req(), { params: Promise.resolve({ id: caseId }) }))).toEqual(NOT_FOUND);
  });

  it('還在經手、從來沒有經手、不存在、編號格式不對：紀錄與檔案都是逐位元相同的 404', async () => {
    const { caseId, photoId } = await seed();
    const refused = async () => [await snap(await record(caseId)), await snap(await file(caseId, 'repair_photo', photoId))];
    expect((await list()).data).toEqual([]);
    expect(await refused()).toEqual([NOT_FOUND, NOT_FOUND]);
    await toB(caseId);
    as('admin', kit.orgB);
    expect((await list()).data).toEqual([]);
    expect(await refused()).toEqual([NOT_FOUND, NOT_FOUND]);
    as('admin');
    for (const id of [newUlid(), 'nope']) {
      expect(await snap(await record(id))).toEqual(NOT_FOUND);
      expect(await snap(await file(id, 'repair_photo', photoId))).toEqual(NOT_FOUND);
    }
    expect(await snap(await file(caseId, 'repair_photo', newUlid()))).toEqual(NOT_FOUND);
    expect(await snap(await file(caseId, 'document', photoId))).toEqual(NOT_FOUND);
  });

  it('下載的回應標頭與找不到檔案的訊息，不含承租人的電話', async () => {
    const { caseId, photoId, key } = await seed('漏水0912、345、678.jpg', '0912-345-678');
    await toB(caseId);
    const got = await file(caseId, 'repair_photo', photoId);
    expect(got.headers.get('content-disposition')).toBe(`inline; filename*=UTF-8''${encodeURIComponent('漏水.jpg')}`);
    files.delete(key);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const missing = await snap(await file(caseId, 'repair_photo', photoId));
    expect(missing.body.replace(/\D/g, '')).not.toContain('912345678');
    expect(JSON.stringify([await list(), await (await record(caseId)).json()]).replace(/、/g, '')).not.toContain('912345678');
  });

  it('檔案儲存丟出含電話與 Email 的例外：回應與伺服器的紀錄都沒有電話與 Email', async () => {
    const { caseId, photoId } = await seed();
    await toB(caseId);
    storeError = new Error('讀取失敗：wang.lessee@example.com 0912-345-678.jpg', { cause: { key: '0912345678', email: 'wang.lessee@example.com' } });
    const written: unknown[] = [];
    for (const level of ['error', 'warn', 'info', 'log'] as const) vi.spyOn(console, level).mockImplementation((...args) => void written.push(...args));
    // 沒接住的例外由 Next.js 印出整個例外，所以也算寫進紀錄
    const res = await file(caseId, 'repair_photo', photoId).catch((e: unknown) => {
      written.push(e);
      return null;
    });
    const logged = inspect(written, { depth: null });
    vi.restoreAllMocks();
    expect(logged.replace(/\D/g, '')).not.toContain('912345678');
    expect(logged).not.toContain('wang.lessee');
    expect(res && (await snap(res))).toEqual({ status: 404, body: JSON.stringify({ error: '檔案暫時無法讀取', code: 'file_unavailable' }) });
  });

  it('檔案本體不在，或內容和紀錄的雜湊不同：不提供下載', async () => {
    const { caseId, photoId, key } = await seed();
    await toB(caseId);
    files.set(key, new Uint8Array([1]));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect((await file(caseId, 'repair_photo', photoId)).status).toBe(404);
    files.delete(key);
    expect((await file(caseId, 'repair_photo', photoId)).status).toBe(404);
  });
});
