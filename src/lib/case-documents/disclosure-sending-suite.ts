import fs from 'node:fs';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { PDFDocument } from 'pdf-lib';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as postAbandon } from '@/app/api/cases/[id]/abandon/route';
import { PUT as putBroker } from '@/app/api/cases/[id]/brokering/[leaseCaseId]/broker/route';
import { POST as postDisclosure } from '@/app/api/cases/[id]/brokering/[leaseCaseId]/disclosure/route';
import { POST as postVoid } from '@/app/api/cases/[id]/documents/[documentId]/void/route';
import { POST as postSend } from '@/app/api/cases/[id]/documents/property-disclosure/send/route';
import { PATCH as patchMember } from '@/app/api/cases/[id]/members/[memberId]/route';
import { POST as postDelivery } from '@/app/api/contracts/[id]/review-delivery/route';
import { DELETE as deleteContract, PUT as putContract } from '@/app/api/contracts/[id]/route';
import { createTaskHook } from '@/app/api/contracts/create-task-hook-test-kit';
import { POST as postContract } from '@/app/api/contracts/route';
import { addCaseMember, findOrCreateParty, listCaseMembers } from '../case-store';
import { activateCase, grantPropertyToPractice, seedPracticeOrg } from '../case-store/entry-test-kit';
import { DATA_DIR } from '../db';
import { getFileStore, parseObjectKey } from '../file-store';
import { callAs, type ConcurrentRouteDb } from '../pg/concurrent-route-test-kit';
import { withTx } from '../pg/database';
import { TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '../pg/route-test-kit';
import { newUlid } from '../pg/ulid';
import { taiwanDate } from '../practitioners/dates';
import type { RequestContext } from '../request-context';
import { OUTBOX_STALE_MS } from '../signing-module/outbox';
import { afterReadHook } from './after-read-hook-test-kit';
import { asAnotherRequest } from '../pg/half-write-test-kit';

// 不動產說明書送簽處理中換檔案（#1641）的測試本體。PGlite 版是 disclosure-sending.test.ts，真實 PostgreSQL 版是 disclosure-sending.pg.test.ts。
// 送簽的工具（useDisclosureKit）和換簽署人、放棄案件的測試共用（disclosure-signers-suite.ts，#1654）。
// 上傳與送簽都從使用者的入口（route）走。「送簽處理中」是服務商建立任務的期間，在兩個交易之間，PGlite 也測得到。
// 使用的測試檔必須自己 vi.mock 請求的身分（callerRequestContext）、模擬服務商（withCreateTaskHook）、說明書的 PDF（withAfterReadHook）與 DATA_DIR。

const OWNER = newUlid();
const BROKER = { partyId: newUlid(), email: 'broker@example.com', name: '周經紀' };
/** 同一家經紀業者的另一位經紀人，改派用。 */
export const OTHER_BROKER = { partyId: newUlid(), email: 'other-broker@example.com', name: '鄭經紀' };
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

/** 送簽處理中換檔案、換簽署人、放棄案件或刪除租約草稿：資料庫擋下，使用者看到同一句說明。 */
export const SENDING_BLOCKED = { status: 409, body: { error: '不動產說明書正在送簽，暫時不能做這項變更，請稍後重新整理再試', code: 'disclosure_sending' } };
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
  contractId: string;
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
    await kit.asOwner(async (x) => {
      const [practitionerId, key] = [newUlid(), 'real_estate_broker:112:北市地登:000002'];
      await x.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, $3)`, [OTHER_BROKER.partyId, OTHER_BROKER.email, OTHER_BROKER.name]);
      await x.query(
        `INSERT INTO registry.practitioners (id, party_id, certificate_kind, cert_year, cert_word, cert_serial, certificate_key, issued_on, valid_until, state)
         VALUES ($1, $2, 'real_estate_broker', '112', '北市地登', '000002', $3, '2024-03-01', '2036-03-01', 'verified')`,
        [practitionerId, OTHER_BROKER.partyId, key],
      );
      await x.query(
        `INSERT INTO registry.practitioner_employments (id, practitioner_id, certificate_key, certificate_kind, entity_id, state, started_on)
         SELECT $1, $2, $3, 'real_estate_broker', e.id, 'verified', '2026-01-01' FROM registry.practice_entities e WHERE e.org_id = $4`,
        [newUlid(), practitionerId, key, kit.orgA],
      );
    });
  }

  /** 經紀業者上傳說明書。 */
  const upload = (lease: Lease, width: number): Promise<Reply> =>
    callAs(brokerage, async () => {
      const form = new FormData();
      form.append('file', await pdfOfWidth(width));
      return reply(await postDisclosure(new NextRequest('http://localhost/api/x', { method: 'POST', body: form }), params({ id: lease.mandateCaseId, leaseCaseId: lease.caseId })));
    });

  /** 經紀業者指派或改派經紀人。 */
  async function assignBroker(lease: Pick<Lease, 'mandateCaseId' | 'caseId'>, broker: { partyId: string }): Promise<Reply> {
    const [{ id }] = await kit.asOwner(
      async (x) => (await x.query<{ id: string }>(`SELECT m.id FROM registry.practitioner_employments m JOIN registry.practitioners p ON p.id = m.practitioner_id WHERE p.party_id = $1`, [broker.partyId])).rows,
    );
    return callAs(brokerage, async () => reply(await putBroker(req('PUT', { employment_id: id }), params({ id: lease.mandateCaseId, leaseCaseId: lease.caseId }))));
  }

  /** 屋主改租約草稿的欄位、記錄交付日、刪除租約草稿、放棄案件。 */
  const saveFields = (lease: Lease, fields: Record<string, unknown>): Promise<Reply> => callAs(host, async () => reply(await putContract(req('PUT', { fields }), params({ id: lease.contractId }))));
  const deleteDraft = (lease: Lease): Promise<Reply> => callAs(host, async () => reply(await deleteContract(req('DELETE'), params({ id: lease.contractId }))));
  const recordDelivery = (lease: Lease): Promise<Reply> =>
    callAs(host, async () => reply(await postDelivery(req('POST', { delivered_on: taiwanDate(new Date()) }), params({ id: lease.contractId }))));
  const abandon = (lease: Lease): Promise<Reply> => callAs(host, async () => reply(await postAbandon(req('POST', {}), params({ id: lease.caseId }))));

  /** 承租人成為案件成員，回傳成員編號。正式流程在租約送簽時加入；這裡直接加，才能在租約草稿階段更正 Email。 */
  const joinLessee = (lease: Lease): Promise<string> =>
    withTx({ kind: 'org', orgId: kit.orgB, partyId: OWNER }, async (tx) => {
      await addCaseMember(tx, lease.caseId, { partyId: await findOrCreateParty(tx, 'lessee@example.com', '王小明'), relation: 'lessee' });
      return (await listCaseMembers(tx, lease.caseId)).find((m) => m.relation === 'lessee')!.id;
    });

  /** 屋主在案件成員更正承租人的 Email。 */
  const correctLesseeEmail = (lease: Lease, memberId: string, email: string): Promise<Reply> =>
    callAs(host, async () => reply(await patchMember(req('PATCH', { email }), params({ id: lease.caseId, memberId }))));

  /** 屋主撤回簽署中的不動產說明書。 */
  async function withdraw(lease: Lease): Promise<Reply> {
    const [{ id }] = await inHost<{ id: string }>(`SELECT id FROM org.documents WHERE case_id = $1 AND document_type = 'property_disclosure' ORDER BY id DESC LIMIT 1`, [lease.caseId]);
    return callAs(host, async () => reply(await postVoid(req('POST'), params({ id: lease.caseId, documentId: id }))));
  }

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
    // 模擬時間經過是測試自己動的手，不算在進行中的送簽請求頭上（#1720 的自動檢查）
    const rows = await asAnotherRequest(() =>
      inHost(
        `UPDATE org.outbox o SET updated_at = clock_timestamp() - ($2::int * interval '1 minute') FROM org.documents d
          WHERE d.case_id = $1 AND o.subject_type = 'property_disclosure' AND o.subject_id = d.id AND o.status = 'sending' RETURNING o.id`,
        [lease.caseId, minutes],
      ),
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
    const lease = { mandateCaseId: mandate.case_id, caseId: contract.case_id, contractId: contract.id };
    const fields = { landlordName: '林屋主', landlordEmail: 'owner@example.com', tenantName: '王小明', tenantEmail: 'lessee@example.com', rent: 20000 };
    expect((await callAs(host, () => putContract(req('PUT', { fields, signing_method: 'online' }), params({ id: contract.id })))).status).toBe(200);
    expect(await assignBroker(lease, BROKER)).toMatchObject({ status: 200 });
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

  /** 案件與租約草稿現在的樣子。草稿已刪除時 draft 是 null。 */
  async function leaseOf(lease: Lease): Promise<{ caseState: string; draft: { tenantName: string; tenantEmail: string; landlordName: string; landlordEmail: string; rent: number } | null; broker: string }> {
    const [kase] = await inHost<{ state: string }>('SELECT state FROM org.cases WHERE id = $1', [lease.caseId]);
    const [draft] = await inHost<{ fields: Record<string, never> }>('SELECT fields FROM org.contracts WHERE id = $1', [lease.contractId]);
    const [seat] = await inHost<{ party_id: string }>(`SELECT party_id FROM org.case_members WHERE case_id = $1 AND slot = 'lease.broker'`, [lease.caseId]);
    const pick = ({ tenantName, tenantEmail, landlordName, landlordEmail, rent }: Record<string, never>) => ({ tenantName, tenantEmail, landlordName, landlordEmail, rent });
    return { caseState: kase.state, draft: draft ? pick(draft.fields) : null, broker: seat.party_id === OTHER_BROKER.partyId ? OTHER_BROKER.name : BROKER.name };
  }

  /** 不動產說明書的簽署任務上，依序是誰。還沒有簽署任務時是空的。 */
  const signersOf = async (lease: Lease): Promise<string[]> =>
    (
      await inHost<{ who: string }>(
        `SELECT s.name || ' ' || s.email AS who FROM org.signers s JOIN org.sign_tasks t ON t.id = s.sign_task_id JOIN org.documents d ON d.id = t.subject_id
          WHERE d.case_id = $1 AND d.document_type = 'property_disclosure' ORDER BY s.position`,
        [lease.caseId],
      )
    ).map((r) => r.who);

  return { kit, broker: BROKER, seed, inHost, upload, assignBroker, saveFields, recordDelivery, deleteDraft, abandon, joinLessee, correctLesseeEmail, withdraw, send, startedAgo, readyToSend, stateOf, leaseOf, signersOf };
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
      expect(blocked).toEqual(SENDING_BLOCKED);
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
          expect(await s.d.upload(lease, NEW_FILE)).toEqual(SENDING_BLOCKED);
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
