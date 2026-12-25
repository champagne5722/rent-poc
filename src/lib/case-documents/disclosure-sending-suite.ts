import fs from 'node:fs';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { PDFDocument } from 'pdf-lib';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PUT as putBroker } from '@/app/api/cases/[id]/brokering/[leaseCaseId]/broker/route';
import { POST as postDisclosure } from '@/app/api/cases/[id]/brokering/[leaseCaseId]/disclosure/route';
import { POST as postSend } from '@/app/api/cases/[id]/documents/property-disclosure/send/route';
import { PUT as putContract } from '@/app/api/contracts/[id]/route';
import { createTaskHook } from '@/app/api/contracts/create-task-hook-test-kit';
import { POST as postContract } from '@/app/api/contracts/route';
import { activateCase, grantPropertyToPractice, seedPracticeOrg } from '../case-store/entry-test-kit';
import { DATA_DIR } from '../db';
import { getFileStore, parseObjectKey } from '../file-store';
import { callAs, type ConcurrentRouteDb } from '../pg/concurrent-route-test-kit';
import { withTx } from '../pg/database';
import { TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '../pg/route-test-kit';
import { newUlid } from '../pg/ulid';
import type { RequestContext } from '../request-context';
import { OUTBOX_STALE_MS } from '../signing-module/outbox';
import { afterReadHook } from './after-read-hook-test-kit';

// 不動產說明書送簽處理中換檔案（#1641）的測試本體。PGlite 版是 disclosure-sending.test.ts，真實 PostgreSQL 版是 disclosure-sending.pg.test.ts。
// 上傳與送簽都從使用者的入口（route）走。「送簽處理中」是服務商建立任務的期間，在兩個交易之間，PGlite 也測得到。
// 使用的測試檔必須自己 vi.mock 請求的身分（callerRequestContext）、模擬服務商（withCreateTaskHook）、說明書的 PDF（withAfterReadHook）與 DATA_DIR。

const OWNER = newUlid();
const BROKER = { partyId: newUlid(), email: 'broker@example.com', name: '周經紀' };
const params = <T extends Record<string, string>>(value: T) => ({ params: Promise.resolve(value) });
const req = (method: string, payload?: unknown) => new NextRequest('http://localhost/api/x', { method, body: payload === undefined ? undefined : JSON.stringify(payload) });

/** 用頁寬分辨是哪一份檔案：送給服務商的 PDF 在最後多一頁簽署欄，第一頁仍是上傳的那一頁。 */
const pdfs = new Map<number, Uint8Array<ArrayBuffer>>();
async function pdfOfWidth(width: number): Promise<File> {
  if (!pdfs.has(width)) {
    const doc = await PDFDocument.create();
    doc.addPage([width, 800]);
    pdfs.set(width, (await doc.save()) as Uint8Array<ArrayBuffer>);
  }
  return new File([pdfs.get(width)!], `說明書-${width}.pdf`, { type: 'application/pdf' });
}
const widthOf = async (bytes: Uint8Array) => (await PDFDocument.load(bytes)).getPage(0).getWidth();

export const OLD_FILE = 500;
export const NEW_FILE = 600;

/** 送簽處理中上傳：資料庫擋下，使用者看到一句說明。 */
export const UPLOAD_BLOCKED = { status: 409, body: { error: '這份不動產說明書正在送簽，暫時不能更換檔案，請稍後重新整理再試', code: 'disclosure_sending' } };
/** 讀檔之後檔案換過：這次送簽不成立。 */
export const SEND_REFUSED = { status: 409, body: { error: '不動產說明書的檔案剛被換過，這次沒有送出。請確認檔案後重新送簽', code: 'disclosure_changed' } };
export const UPLOADED = { status: 201, body: { data: { ok: true } } };

export interface Reply {
  status: number;
  body: { error?: string; code?: string; data?: unknown };
}
export interface Lease {
  mandateCaseId: string;
  caseId: string;
}

export function createDisclosureKit(db: ConcurrentRouteDb) {
  const { kit } = db;
  const brokerage: RequestContext = { kind: 'org', orgId: kit.orgA, hasPracticeEntity: true, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role: 'admin', requestId: 't' };
  const host: RequestContext = { kind: 'org', orgId: kit.orgB, hasPracticeEntity: false, userId: newUlid(), partyId: OWNER, role: 'admin', requestId: 't' };
  const reply = async (res: Response): Promise<Reply> => ({ status: res.status, body: (await res.json()) as Reply['body'] });
  const inHost = <T>(sql: string, values: unknown[]) => withTx({ kind: 'org', orgId: kit.orgB, partyId: OWNER }, async (tx) => (await tx.query<T>(sql, values)).rows);

  async function seed(): Promise<void> {
    await kit.asOwner((x) => x.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'owner@example.com', '林屋主')`, [OWNER]));
    await seedPracticeOrg(kit as RouteDb, { orgId: kit.orgA, licenses: { management: null, master_lease: null, brokerage: 'verified' }, withManager: false, broker: BROKER });
  }

  /** 經紀業者上傳說明書。 */
  const upload = (lease: Lease, width: number): Promise<Reply> =>
    callAs(brokerage, async () => {
      const form = new FormData();
      form.append('file', await pdfOfWidth(width));
      return reply(await postDisclosure(new NextRequest('http://localhost/api/x', { method: 'POST', body: form }), params({ id: lease.mandateCaseId, leaseCaseId: lease.caseId })));
    });

  /** 屋主送簽說明書。afterRead 在讀完檔案、寫入「送簽處理中」之前執行，during 在服務商建立任務的期間執行。sentFile 是服務商收到的檔案，沒有走到服務商時是 null。 */
  async function send(lease: Lease, { afterRead, during }: { afterRead?: () => Promise<void>; during?: () => Promise<void> } = {}): Promise<Reply & { sentFile: number | null }> {
    let sentFile: number | null = null;
    afterReadHook.run = afterRead ?? null;
    createTaskHook.during = async (input) => {
      sentFile = await widthOf(input.document.pdf);
      await during?.();
    };
    const result = await callAs(host, async () => reply(await postSend(req('POST'), params({ id: lease.caseId }))));
    createTaskHook.during = null;
    afterReadHook.run = null;
    return { ...result, sentFile };
  }

  /** 把送簽處理中的那一列當成 `minutes` 分鐘前開始的。 */
  async function startedAgo(lease: Lease, minutes: number): Promise<void> {
    const rows = await inHost(
      `UPDATE org.outbox o SET updated_at = clock_timestamp() - ($2::int * interval '1 minute') FROM org.documents d
        WHERE d.case_id = $1 AND o.subject_type = 'property_disclosure' AND o.subject_id = d.id AND o.status = 'sending' RETURNING o.id`,
      [lease.caseId, minutes],
    );
    expect(rows).toHaveLength(1);
  }

  /** 說明書已上傳、經紀人已指派、租約當事人已填，等屋主送簽。 */
  async function readyToSend(): Promise<Lease> {
    const granted = await grantPropertyToPractice(kit as RouteDb, { practiceOrgId: kit.orgA, kind: 'letting_mandate', submittedByPartyId: OWNER, ownerName: '林屋主' });
    const created = async (rc: RequestContext, payload: unknown) => {
      const { status, body } = await callAs(rc, async () => reply(await postContract(req('POST', payload))));
      expect({ status, error: body.error }).toEqual({ status: 201, error: undefined });
      return body.data as { id: string; case_id: string };
    };
    const mandate = await created(brokerage, { case_kind: 'letting_mandate', request_id: granted.requestId });
    await activateCase(kit as RouteDb, kit.orgA, mandate.case_id, { startDate: '2026-01-01', endDate: '2029-12-31' });
    const contract = await created(host, { property_id: granted.ownerPropertyId, case_kind: 'lease', routing: { brokerMediated: false } });
    const lease = { mandateCaseId: mandate.case_id, caseId: contract.case_id };
    const fields = { landlordName: '林屋主', landlordEmail: 'owner@example.com', tenantName: '王小明', tenantEmail: 'lessee@example.com', rent: 20000 };
    expect((await callAs(host, () => putContract(req('PUT', { fields, signing_method: 'online' }), params({ id: contract.id })))).status).toBe(200);
    const [{ id: employmentId }] = await kit.asOwner(async (x) => (await x.query<{ id: string }>(`SELECT id FROM registry.practitioner_employments WHERE certificate_kind = 'real_estate_broker'`)).rows);
    expect((await callAs(brokerage, () => putBroker(req('PUT', { employment_id: employmentId }), params({ id: lease.mandateCaseId, leaseCaseId: lease.caseId })))).status).toBe(200);
    expect(await upload(lease, OLD_FILE)).toMatchObject({ status: 201 });
    return lease;
  }

  /** 說明書現在的狀態、系統留存的檔案，與每一次送簽在送出佇列的結果。 */
  async function stateOf(lease: Lease): Promise<{ status: string; keptFile: number; outbox: string[] }> {
    const [doc] = await inHost<{ id: string; status: string; file_key: string }>(`SELECT id, status, file_key FROM org.documents WHERE case_id = $1 AND document_type = 'property_disclosure'`, [lease.caseId]);
    const bytes = await getFileStore('general').read(parseObjectKey(doc.file_key));
    const outbox = await inHost<{ status: string }>('SELECT status FROM org.outbox WHERE subject_id = $1 ORDER BY id', [doc.id]);
    return { status: doc.status, keptFile: await widthOf(bytes!), outbox: outbox.map((o) => o.status) };
  }

  return { kit, seed, upload, send, startedAgo, readyToSend, stateOf };
}

export type DisclosureKit = ReturnType<typeof createDisclosureKit>;

/** 儲存區裡上傳的說明書有幾份。擋下的上傳不得留下檔案。只數上傳的資料夾：模擬的簽署服務商也把 PDF 存在同一個暫存位置。 */
export const uploadedFiles = (): number =>
  fs.readdirSync(DATA_DIR, { recursive: true, withFileTypes: true }).filter((f) => f.isFile() && f.parentPath.split(path.sep).includes('case-documents')).length;

/** 開資料庫並備好兩個組織，測試結束後收掉。 */
export function useDisclosureKit(open: () => Promise<ConcurrentRouteDb>): { readonly d: DisclosureKit; readonly db: ConcurrentRouteDb } {
  const state = {} as { d: DisclosureKit; db: ConcurrentRouteDb };
  beforeAll(async () => {
    vi.stubEnv('PRACTICE_REGISTRY', 'live');
    state.db = await open();
    state.d = createDisclosureKit(state.db);
    await state.d.seed();
  }, 120_000);
  afterAll(async () => {
    vi.unstubAllEnvs();
    await state.db?.close();
  });
  beforeEach(() => {
    createTaskHook.created.length = 0;
    createTaskHook.voided.length = 0;
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  return state;
}

export function describeDisclosureSending(label: string, open: () => Promise<ConcurrentRouteDb>): void {
  describe(label, () => {
    const s = useDisclosureKit(open);

    it('服務商建立任務的期間換檔案：擋下並說明，送給服務商的檔案和系統留存的檔案相同', async () => {
      const lease = await s.d.readyToSend();
      let blocked!: Reply;
      const sent = await s.d.send(lease, {
        during: async () => {
          const before = uploadedFiles();
          expect(before).toBeGreaterThan(0);
          blocked = await s.d.upload(lease, NEW_FILE);
          expect(uploadedFiles(), '擋下的檔案不留在儲存區').toBe(before);
        },
      });
      expect(blocked).toEqual(UPLOAD_BLOCKED);
      expect(sent).toMatchObject({ status: 200, sentFile: OLD_FILE });
      expect(await s.d.stateOf(lease)).toEqual({ status: 'signing', keptFile: OLD_FILE, outbox: ['done'] });
      expect(createTaskHook.voided).toEqual([]);
    });

    it('讀檔之後、開始建立任務之前換檔案：不呼叫服務商，說明檔案換過；重新送簽送的是新檔案', async () => {
      const lease = await s.d.readyToSend();
      const refused = await s.d.send(lease, { afterRead: async () => expect(await s.d.upload(lease, NEW_FILE)).toEqual(UPLOADED) });
      expect(refused).toEqual({ ...SEND_REFUSED, sentFile: null });
      expect(await s.d.stateOf(lease)).toEqual({ status: 'draft', keptFile: NEW_FILE, outbox: [] });

      expect(await s.d.send(lease)).toMatchObject({ status: 200, sentFile: NEW_FILE });
      expect(await s.d.stateOf(lease)).toEqual({ status: 'signing', keptFile: NEW_FILE, outbox: ['done'] });
    });

    it('讀檔之後重新上傳同一份檔案：內容相同，送簽照常成立', async () => {
      const lease = await s.d.readyToSend();
      const sent = await s.d.send(lease, { afterRead: async () => expect(await s.d.upload(lease, OLD_FILE)).toEqual(UPLOADED) });
      expect(sent).toMatchObject({ status: 200, sentFile: OLD_FILE });
      expect(await s.d.stateOf(lease)).toEqual({ status: 'signing', keptFile: OLD_FILE, outbox: ['done'] });
    });

    it('送簽中斷超過 10 分鐘後能再上傳；那一次晚回來時不成立，服務商的任務撤回，之後能再送一次', async () => {
      expect(OUTBOX_STALE_MS).toBe(10 * 60_000);
      const lease = await s.d.readyToSend();
      const late = await s.d.send(lease, {
        during: async () => {
          await s.d.startedAgo(lease, 9);
          expect(await s.d.upload(lease, NEW_FILE)).toEqual(UPLOAD_BLOCKED);
          await s.d.startedAgo(lease, 11);
          expect(await s.d.upload(lease, NEW_FILE)).toEqual(UPLOADED);
        },
      });
      expect(late).toEqual({ ...SEND_REFUSED, sentFile: OLD_FILE });
      expect(createTaskHook.created).toHaveLength(1);
      expect(createTaskHook.voided).toEqual(createTaskHook.created);
      expect(await s.d.stateOf(lease)).toEqual({ status: 'draft', keptFile: NEW_FILE, outbox: ['failed'] });

      expect(await s.d.send(lease)).toMatchObject({ status: 200, sentFile: NEW_FILE });
      expect(await s.d.stateOf(lease)).toEqual({ status: 'signing', keptFile: NEW_FILE, outbox: ['failed', 'done'] });
    });

    it('服務商拒絕建立任務之後：能換檔案，能再送一次，送的是新檔案', async () => {
      const lease = await s.d.readyToSend();
      const failed = await s.d.send(lease, {
        during: async () => {
          throw new Error('服務商拒絕');
        },
      });
      expect(failed.status).toBe(502);
      expect(await s.d.stateOf(lease)).toEqual({ status: 'draft', keptFile: OLD_FILE, outbox: ['failed'] });
      expect(await s.d.upload(lease, NEW_FILE)).toEqual(UPLOADED);
      expect(await s.d.send(lease)).toMatchObject({ status: 200, sentFile: NEW_FILE });
      expect(await s.d.stateOf(lease)).toEqual({ status: 'signing', keptFile: NEW_FILE, outbox: ['failed', 'done'] });
    });

    it('沒有人換檔案：送簽的回應不變，簽署中再上傳仍然是原來的說明', async () => {
      const lease = await s.d.readyToSend();
      const sent = await s.d.send(lease);
      expect(sent).toEqual({ status: 200, body: { data: { id: expect.any(String) } }, sentFile: OLD_FILE });
      expect(await s.d.stateOf(lease)).toEqual({ status: 'signing', keptFile: OLD_FILE, outbox: ['done'] });
      expect(createTaskHook.voided).toEqual([]);
      expect(await s.d.upload(lease, NEW_FILE)).toEqual({ status: 409, body: { error: '租約已送簽，或不是居間這件案件的租約', code: 'wrong_state' } });
    });
  });
}
