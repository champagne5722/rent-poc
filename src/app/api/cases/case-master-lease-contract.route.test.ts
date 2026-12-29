import fs from 'fs';
import os from 'os';
import path from 'path';
import { NextRequest } from 'next/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { activateCase, grantPropertyToPractice, seedPracticeOrg } from '@/lib/case-store/entry-test-kit';
import { buildObjectKey, sha256Hex, type FileStore } from '@/lib/file-store';
import { createLocalFileStore } from '@/lib/file-store/local-file-store';
import { withTx } from '@/lib/pg/database';
import { actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import { POST } from '../contracts/route';
import { GET as getContractPdf } from '../contracts/[id]/pdf/route';
import { GET as getContractRoute } from '../contracts/[id]/route';
import { GET as getCase } from './[id]/route';
import { GET as getMasterContract } from './[id]/master-lease-contract/route';

// MIL-211 資料段二甲：屋主讀包租合約本文的入口。只讀，只給已簽完的包租合約的已簽 PDF，限包租案件的屋主（lessor 成員）。
// 接縫是 GET /api/cases/[id]/master-lease-contract。連線是 PGlite 的 app_rw，RLS 生效。
// 甲組織（kit.orgA）是業者，乙組織（kit.orgB）是屋主（王大明）。

const store = vi.hoisted(() => ({ current: null as FileStore | null }));
vi.mock('@/lib/file-store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/file-store')>()),
  getFileStore: () => store.current!,
}));
vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

let kit: RouteDb;
let dataDir: string;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());

const OWNER_PARTY = newUlid();
const STRANGER_PARTY = newUlid();
const PDF = new TextEncoder().encode('%PDF-已簽包租合約');

beforeEach(async () => {
  await kit.reset();
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'master-lease-files-'));
  store.current = createLocalFileStore(dataDir);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  await seedPracticeOrg(kit, { orgId: kit.orgA });
  await kit.asOwner(async (db) => {
    await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'owner-wang@example.com', '王大明'), ($2, 'stranger@example.com', '路人') ON CONFLICT DO NOTHING`, [OWNER_PARTY, STRANGER_PARTY]);
  });
  actAsPractice();
});
afterEach(() => fs.rmSync(dataDir, { recursive: true, force: true }));

const snap = async (res: Response) => ({ status: res.status, body: await res.text() });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = () => new NextRequest('http://localhost/api/x', { method: 'GET' });
const post = (body: Record<string, unknown>) => POST(new NextRequest('http://localhost/api/contracts', { method: 'POST', body: JSON.stringify(body) }));

function actAsPractice(): void {
  actAsContext({ kind: 'org', orgId: kit.orgA, hasPracticeEntity: true, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role: 'admin', requestId: 't' });
}
function actAsOwner(party = OWNER_PARTY, orgId = kit.orgB): void {
  actAsContext({ kind: 'org', orgId, hasPracticeEntity: false, userId: TEST_USER_ID, partyId: party, role: 'admin', requestId: 't' });
}

interface Seeded {
  masterCaseId: string;
  masterContractId: string;
  propertyId: string;
}

/** 包租案件簽完（案件 active，合約 completed），並保存已簽 PDF。file 決定檔案的狀況。 */
async function masterLeaseDone(file: 'saved' | 'missing' | 'tampered' | 'none' = 'saved'): Promise<Seeded> {
  actAsPractice();
  const g = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'master_lease', submittedByPartyId: OWNER_PARTY });
  const created = await post({ property_id: g.propertyId, case_kind: 'master_lease', request_id: g.requestId });
  expect(created.status).toBe(201);
  const body = (await created.json()).data;
  await activateCase(kit, kit.orgA, body.case_id);
  if (file !== 'none') {
    await withTx({ kind: 'org', orgId: kit.orgA }, async (tx) => {
      const taskId = newUlid();
      await tx.query(
        `INSERT INTO org.sign_tasks (id, org_id, provider, provider_task_ref, subject_type, subject_id) VALUES ($1, $2, 'mock', $3, 'contract', $4)`,
        [taskId, kit.orgA, `ref-${taskId}`, body.id],
      );
      const key = buildObjectKey(kit.orgA, 'sign-tasks', taskId, 'signed.pdf');
      if (file !== 'missing') await store.current!.write(key, file === 'tampered' ? new TextEncoder().encode('被改過') : PDF, { contentType: 'application/pdf' });
      await tx.query(
        `INSERT INTO org.sign_task_files (id, org_id, sign_task_id, kind, status, file_name, object_key, sha256, byte_size, content_type)
         VALUES ($1, $2, $3, 'signed_pdf', 'saved', '住宅包租契約書.pdf', $4, $5, $6, 'application/pdf')`,
        [newUlid(), kit.orgA, taskId, key, sha256Hex(PDF), PDF.byteLength],
      );
    });
  }
  return { masterCaseId: body.case_id, masterContractId: body.id, propertyId: g.propertyId };
}

describe('屋主讀包租合約本文（只讀 PDF）', () => {
  it('屋主讀得到已簽完的包租合約 PDF，檔名與內容正確，不給共用快取留存', async () => {
    const s = await masterLeaseDone();
    actAsOwner();
    const res = await getMasterContract(req(), ctx(s.masterCaseId));
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('application/pdf');
    expect(res.headers.get('Cache-Control')).toBe('private, no-store');
    expect(res.headers.get('Content-Disposition')).toContain(encodeURIComponent('住宅包租契約書.pdf'));
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(PDF);
  });

  it('不改 GET /api/contracts/[id] 對主辦組織的行為：業者讀得到，屋主仍是 404', async () => {
    const s = await masterLeaseDone();
    expect((await getContractRoute(req(), ctx(s.masterContractId))).status).toBe(200);
    actAsOwner();
    expect((await getContractRoute(req(), ctx(s.masterContractId))).status).toBe(404);
  });

  it('同一位屋主：案件讀得到，合約資料與即時預覽在簽署中與簽完後都讀不到；簽完後的已簽下載照舊（#1783）', async () => {
    const s = await masterLeaseDone();
    const statuses = async () => ({
      case: (await getCase(req(), ctx(s.masterCaseId))).status,
      contract: (await getContractRoute(req(), ctx(s.masterContractId))).status,
      preview: (await getContractPdf(req(), ctx(s.masterContractId))).status,
      signed: (await getMasterContract(req(), ctx(s.masterCaseId))).status,
    });
    actAsOwner();
    expect(await statuses()).toEqual({ case: 200, contract: 404, preview: 404, signed: 200 });
    await kit.asOwner(async (db) => {
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
      await db.query(`UPDATE org.contracts SET status = 'awaiting_landlord' WHERE id = $1`, [s.masterContractId]);
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    });
    expect(await statuses()).toEqual({ case: 200, contract: 404, preview: 404, signed: 404 });
  });

  it('讀不到的一切情況，回應與「合約不存在」逐位元相同', async () => {
    const s = await masterLeaseDone();
    const notFound = await snap(await getContractRoute(req(), ctx(newUlid()))); // 業者讀不存在的合約
    expect(notFound.status).toBe(404);

    const ghost = async () => snap(await getMasterContract(req(), ctx(newUlid())));
    // 案件不存在、格式錯誤的 ID
    actAsOwner();
    expect(await ghost()).toEqual(notFound);
    expect(await snap(await getMasterContract(req(), ctx('not-a-ulid')))).toEqual(notFound);
    // 不是這個案件成員的屋主（例如別的屋主）
    actAsOwner(STRANGER_PARTY);
    expect(await snap(await getMasterContract(req(), ctx(s.masterCaseId)))).toEqual(notFound);
    // 別的組織的人員
    actAsContext({ kind: 'org', orgId: kit.orgB, hasPracticeEntity: true, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role: 'admin', requestId: 't' });
    expect(await snap(await getMasterContract(req(), ctx(s.masterCaseId)))).toEqual(notFound);
    // 業者自己的人員（主辦組織，不是 lessor 成員）：走 GET /api/contracts/[id]，這支不給
    actAsPractice();
    expect(await snap(await getMasterContract(req(), ctx(s.masterCaseId)))).toEqual(notFound);
    // 沒有組織的 party 身分，但不是成員
    actAsContext({ kind: 'party', userId: TEST_USER_ID, partyId: STRANGER_PARTY, requestId: 't' });
    expect(await snap(await getMasterContract(req(), ctx(s.masterCaseId)))).toEqual(notFound);
  });

  it('合約還沒簽完、沒有已簽檔案、檔案不在、內容被改過：都與合約不存在相同，不給草稿', async () => {
    // 合約還沒簽完
    const draft = await masterLeaseDone();
    await kit.asOwner(async (db) => {
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
      await db.query(`UPDATE org.contracts SET status = 'awaiting_landlord' WHERE id = $1`, [draft.masterContractId]);
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    });
    actAsPractice();
    const notFound = await snap(await getContractRoute(req(), ctx(newUlid())));
    actAsOwner();
    const first = await snap(await getMasterContract(req(), ctx(draft.masterCaseId)));
    expect(first).toEqual(notFound);

    for (const file of ['none', 'missing', 'tampered'] as const) {
      const s = await masterLeaseDone(file);
      actAsOwner();
      expect(await snap(await getMasterContract(req(), ctx(s.masterCaseId))), file).toEqual(first);
    }
  });

  it('只限包租案件：轉租案件的屋主（owner）與業者（lessor）、都讀不到', async () => {
    const s = await masterLeaseDone();
    const sub = await post({ property_id: s.propertyId, case_kind: 'sublease' });
    expect(sub.status).toBe(201);
    const subCaseId = (await sub.json()).data.case_id as string;
    const notFound = await snap(await getMasterContract(req(), ctx(newUlid())));
    actAsOwner();
    expect(await snap(await getMasterContract(req(), ctx(subCaseId)))).toEqual(notFound);
    actAsPractice();
    expect(await snap(await getMasterContract(req(), ctx(subCaseId)))).toEqual(notFound);
  });

  it('資料庫的讀取沒有因這個入口放寬：屋主在 sign_task_files 只讀得到已簽 PDF 本身，讀不到 Audit Trail File', async () => {
    await masterLeaseDone();
    // 多放一份 Audit Trail File 的紀錄
    await withTx({ kind: 'org', orgId: kit.orgA }, async (tx) => {
      const { rows } = await tx.query<{ id: string }>('SELECT id FROM org.sign_tasks LIMIT 1');
      await tx.query(
        `INSERT INTO org.sign_task_files (id, org_id, sign_task_id, kind, status, file_name, object_key, sha256, byte_size, content_type)
         VALUES ($1, $2, $3, 'audit_trail', 'saved', 'audit.pdf', $4, $5, 1, 'application/pdf')`,
        [newUlid(), kit.orgA, rows[0].id, buildObjectKey(kit.orgA, 'sign-tasks', rows[0].id, 'audit.pdf'), sha256Hex(PDF)],
      );
    });
    const kinds = await withTx({ kind: 'org', orgId: kit.orgB, partyId: OWNER_PARTY }, async (tx) => (await tx.query<{ kind: string }>(`SELECT kind FROM org.sign_task_files`)).rows);
    expect(kinds.map((r) => r.kind)).toEqual(['signed_pdf']);
  });
});
