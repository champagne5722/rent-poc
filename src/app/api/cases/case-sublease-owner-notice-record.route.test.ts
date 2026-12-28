import { NextRequest } from 'next/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadCaseDetail } from '@/lib/case-detail-load';
import { custodyLockedBy } from '@/lib/case-store/case-custodies-suite';
import { onContractOutcomeForCase, onContractSentForCase } from '@/lib/case-store/contract-subscription';
import { activateCase, grantPropertyToPractice, seedPracticeOrg } from '@/lib/case-store/entry-test-kit';
import { getContract } from '@/lib/contracts';
import { sha256Hex } from '@/lib/file-store';
import { withTx } from '@/lib/pg/database';
import { actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import type { OrgTx, PartyTx } from '@/lib/pg/with-tx';
import { GET as getEvidence } from './[id]/sublease-owner-notice/evidence/route';
import { POST as recordNotice } from './[id]/sublease-owner-notice/record/route';
import { GET as getNotice, POST as resendNotice } from './[id]/sublease-owner-notice/route';
import { PUT as putContract } from '../contracts/[id]/route';
import { POST } from '../contracts/route';

// MIL-259：轉租通知屋主的第二種完成方式，記錄系統外的書面通知（條例第 29 條第 3 項）。
// 接縫是 POST /api/cases/[id]/sublease-owner-notice/record、GET .../evidence、GET .../sublease-owner-notice 與案件詳情的載入，
// 加資料庫的 RLS 與觸發器（migration 0040_contracts_and_cases）。連線是 PGlite 的 app_rw。甲組織（kit.orgA）是業者，乙組織（kit.orgB）是屋主（王大明）。

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

// 記憶體內的 FileStore：測試要看到「寫了什麼」「失敗後有沒有刪」。
const files = new Map<string, Uint8Array>();
vi.mock('@/lib/file-store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/file-store')>()),
  getFileStore: () => ({
    write: async (key: string, bytes: Uint8Array) => {
      files.set(key, bytes);
      return { sha256: '', byteSize: bytes.byteLength };
    },
    read: async (key: string) => files.get(key) ?? null,
    exists: async (key: string) => files.has(key),
    delete: async (key: string) => {
      files.delete(key);
    },
  }),
}));

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());

const OWNER_PARTY = newUlid();
const LI_PARTY = newUlid();
const OWNER_EMAIL = 'owner-wang@example.com';
const LI_EMAIL = 'miss-li@example.com';
const PROXY_OWNER_EMAIL = 'agent-owner@proxy.invalid';

beforeEach(async () => {
  await kit.reset();
  files.clear();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  await seedPracticeOrg(kit, { orgId: kit.orgA });
  await kit.asOwner(async (db) => {
    await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, '王大明'), ($3, $4, '李小姐') ON CONFLICT DO NOTHING`, [OWNER_PARTY, OWNER_EMAIL, LI_PARTY, LI_EMAIL]);
  });
  actAsPractice();
});
afterEach(() => vi.restoreAllMocks());

const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const snap = async (res: Response) => ({ status: res.status, body: await res.text() });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (method: string, payload?: unknown) =>
  new NextRequest('http://localhost/api/x', { method, headers: { 'content-type': 'application/json' }, body: payload === undefined ? undefined : JSON.stringify(payload) });
const formReq = (fields: Record<string, string>, file?: { name: string; bytes: Uint8Array }) => {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  if (file) form.set('evidence', new File([new Uint8Array(file.bytes)], file.name, { type: 'application/octet-stream' }));
  return new NextRequest('http://localhost/api/x', { method: 'POST', body: form });
};
const post = (body: Record<string, unknown>) => POST(new NextRequest('http://localhost/api/contracts', { method: 'POST', body: JSON.stringify(body) }));

const taipeiDay = (offsetDays = 0): string => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei' }).format(new Date(Date.now() + offsetDays * 86_400_000));
const OK_BODY = { notifiedOn: taipeiDay(-1), method: 'registered_mail', note: '掛號單號 RR123456789TW' };
const PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, 1, 2, 3]);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 9]);

function actAsPractice(role: 'admin' | 'staff' | 'viewer' = 'admin'): void {
  actAsContext({ kind: 'org', orgId: kit.orgA, hasPracticeEntity: true, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role, requestId: 't' });
}
function actAsOwner(): void {
  actAsContext({ kind: 'org', orgId: kit.orgB, hasPracticeEntity: false, userId: TEST_USER_ID, partyId: OWNER_PARTY, role: 'admin', requestId: 't' });
}

const inPractice = <T,>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, fn);
const rows = <T,>(sql: string, params: unknown[] = []) => inPractice(async (tx) => (await tx.query<T>(sql, params)).rows);
const asOwnerOf = (sql: string, params: unknown[]) =>
  kit.asOwner(async (db) => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
    try {
      await db.query(sql, params);
    } finally {
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    }
  });

const SUBLEASE_FIELDS = {
  tenantName: '李小姐',
  tenantEmail: LI_EMAIL,
  startDate: '2027-02-01',
  endDate: '2028-01-31',
  rent: 20000,
  deposit: 40000,
  payDay: 5,
  propertyAddress: '臺北市大安區和平東路一段 1 號 3 樓',
  terms: { scope: 'whole', partyB: { mailingAddress: '新北市板橋區文化路一段 100 號' } },
};

interface Done {
  propertyId: string;
  masterCaseId: string;
  subleaseId: string;
  subleaseCaseId: string;
}

/** 包租案件簽完，業者建轉租案件並填欄位，送簽。ownerEmail 是屋主帳號的 email，預設能收信。 */
async function subleaseSent(options: { ownerEmail?: string } = {}): Promise<Done> {
  let ownerParty = OWNER_PARTY;
  if (options.ownerEmail) {
    ownerParty = newUlid();
    await kit.asOwner(async (db) => {
      await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, '代辦屋主')`, [ownerParty, options.ownerEmail]);
    });
  }
  const g = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'master_lease', submittedByPartyId: ownerParty });
  const created = await post({ property_id: g.propertyId, case_kind: 'master_lease', request_id: g.requestId });
  expect(created.status).toBe(201);
  const masterCaseId = (await json(created)).data.case_id;
  await activateCase(kit, kit.orgA, masterCaseId);
  const sub = await post({ property_id: g.propertyId, case_kind: 'sublease' });
  expect(sub.status).toBe(201);
  const data = (await json(sub)).data;
  expect((await putContract(req('PUT', { fields: SUBLEASE_FIELDS }), ctx(data.id))).status).toBe(200);
  await inPractice(async (tx) => onContractSentForCase(tx, (await getContract(tx, data.id))!));
  return { propertyId: g.propertyId, masterCaseId, subleaseId: data.id, subleaseCaseId: data.case_id };
}

async function complete(s: Done): Promise<void> {
  await asOwnerOf(`UPDATE org.contracts SET status = 'completed' WHERE id = $1`, [s.subleaseId]);
  await inPractice((tx) => onContractOutcomeForCase(tx, s.subleaseId, { type: 'completed' }));
}

async function doneSublease(options: { ownerEmail?: string } = {}): Promise<Done> {
  const s = await subleaseSent(options);
  await complete(s);
  return s;
}

interface NoticeRow {
  id: string;
  origin: string;
  recipient_email: string | null;
  subject: string | null;
  body_text: string | null;
  owner_party_id: string | null;
  requested_by_party_id: string | null;
  notification_email_id: string | null;
  notified_on: string | null;
  notice_method: string | null;
  note: string | null;
  evidence_key: string | null;
  evidence_sha256: string | null;
  evidence_name: string | null;
}
const externalRows = () => rows<NoticeRow>(`SELECT *, to_char(notified_on, 'YYYY-MM-DD') AS notified_on FROM org.sublease_owner_notices WHERE origin = 'external_record' ORDER BY id`);
const audits = () => rows<{ action: string; payload: Record<string, unknown> }>(`SELECT action, payload FROM audit.events WHERE action LIKE 'sublease_owner_notice.%' ORDER BY seq`);

// ---------------------------------------------------------------------------------------------------------------------

describe('記錄（POST record）：業者說的事實，同一張表，同一個節點（決定 2、3、4）', () => {
  it('管理員記錄：寫一列 external_record，記錄人由伺服端寫，沒有 email 與信，節點變成已通知', async () => {
    const s = await doneSublease();
    const before = await rows('SELECT 1 FROM org.notification_emails');
    const res = await recordNotice(req('POST', { ...OK_BODY, requested_by_party_id: LI_PARTY, owner_party_id: LI_PARTY, recipient_email: 'attacker@example.com' }), ctx(s.subleaseCaseId));
    expect(res.status).toBe(201);
    const record = (await json(res)).data;
    expect(record).toMatchObject({ notifiedOn: OK_BODY.notifiedOn, method: 'registered_mail', note: OK_BODY.note, hasEvidence: false, evidenceName: null });

    const [row] = await externalRows();
    expect(row).toMatchObject({
      origin: 'external_record',
      requested_by_party_id: TEST_PARTY_ID,
      owner_party_id: null,
      recipient_email: null,
      subject: null,
      body_text: null,
      notification_email_id: null,
      notice_method: 'registered_mail',
    });
    // 沒有排入任何新的信
    expect(await rows('SELECT 1 FROM org.notification_emails')).toHaveLength(before.length);

    const status = (await json(await getNotice(req('GET'), ctx(s.subleaseCaseId)))).data;
    expect(status).toMatchObject({ notified: true, externalRecord: { notifiedOn: OK_BODY.notifiedOn, method: 'registered_mail' } });
    // email 的歷程仍在，沒有混進記錄
    expect(status.notices.every((n: { origin: string }) => n.origin !== 'external_record')).toBe(true);
  });

  it('稽核事件只放通知 ID、合約 ID、方式與是否附憑證，不放備註', async () => {
    const s = await doneSublease();
    expect((await recordNotice(req('POST', OK_BODY), ctx(s.subleaseCaseId))).status).toBe(201);
    const event = (await audits()).find((a) => a.action === 'sublease_owner_notice.record_external')!;
    expect(Object.keys(event.payload).sort()).toEqual(['contract_id', 'has_evidence', 'method', 'notice_id']);
    expect(event.payload).toMatchObject({ method: 'registered_mail', has_evidence: false, contract_id: s.subleaseId });
    expect(JSON.stringify(event.payload)).not.toContain('RR123456789TW');
  });

  it('備註選填，也可以只有必填欄位', async () => {
    const s = await doneSublease();
    expect((await recordNotice(req('POST', { notifiedOn: taipeiDay(), method: 'hand_delivery_signed' }), ctx(s.subleaseCaseId))).status).toBe(201);
    expect((await externalRows())[0]).toMatchObject({ note: null, notice_method: 'hand_delivery_signed', notified_on: taipeiDay() });
  });

  it('只增不改，一份轉租合約最多一筆：第二次回 409 already_recorded，沒有多寫任何列', async () => {
    const s = await doneSublease();
    expect((await recordNotice(req('POST', OK_BODY), ctx(s.subleaseCaseId))).status).toBe(201);
    const second = await recordNotice(req('POST', { ...OK_BODY, method: 'other' }), ctx(s.subleaseCaseId));
    expect(second.status).toBe(409);
    expect(await json(second)).toMatchObject({ code: 'already_recorded' });
    const all = await externalRows();
    expect(all).toHaveLength(1);
    expect(all[0].notice_method).toBe('registered_mail');
  });

  it('email 已寄出之後也能記錄（兩種方式掛在同一個節點）', async () => {
    const s = await doneSublease();
    await asOwnerOf(`UPDATE org.notification_emails SET sent_at = now()`, []);
    expect((await recordNotice(req('POST', OK_BODY), ctx(s.subleaseCaseId))).status).toBe(201);
    const status = (await json(await getNotice(req('GET'), ctx(s.subleaseCaseId)))).data;
    expect(status.notified).toBe(true);
    expect(status.externalRecord).not.toBeNull();
    expect(status.notices).toHaveLength(1);
  });

  it.each([
    ['沒有日期', { method: 'other' }],
    ['日期不存在', { notifiedOn: '2026-02-30', method: 'other' }],
    ['沒有通知方式', { notifiedOn: taipeiDay() }],
    ['通知方式不在清單', { notifiedOn: taipeiDay(), method: 'email' }],
    ['備註超過 200 字', { notifiedOn: taipeiDay(), method: 'other', note: '字'.repeat(201) }],
  ])('請求不合法回 400，什麼都沒寫：%s', async (_name, payload) => {
    const s = await doneSublease();
    expect((await recordNotice(req('POST', payload), ctx(s.subleaseCaseId))).status).toBe(400);
    expect(await externalRows()).toEqual([]);
  });

  it('通知日期晚於台北的今天：422，什麼都沒寫，剛上傳的憑證不留孤兒檔', async () => {
    const s = await doneSublease();
    const res = await recordNotice(formReq({ notifiedOn: taipeiDay(1), method: 'other' }, { name: '憑證.pdf', bytes: PDF }), ctx(s.subleaseCaseId));
    expect(res.status).toBe(422);
    expect(await json(res)).toMatchObject({ code: 'notified_on_in_future' });
    expect(await externalRows()).toEqual([]);
    expect(files.size).toBe(0);
  });

  it('今天的日期可以', async () => {
    const s = await doneSublease();
    expect((await recordNotice(req('POST', { notifiedOn: taipeiDay(), method: 'other' }), ctx(s.subleaseCaseId))).status).toBe(201);
  });

  it('轉租合約還沒簽完（案件在簽署中）：被動作表擋下，與案件不存在相同', async () => {
    const s = await subleaseSent();
    const ghost = await snap(await recordNotice(req('POST', OK_BODY), ctx(newUlid())));
    expect(await snap(await recordNotice(req('POST', OK_BODY), ctx(s.subleaseCaseId)))).toEqual(ghost);
    expect(await externalRows()).toEqual([]);
  });

  it('包租案件沒有這個入口：回應與案件不存在相同', async () => {
    const s = await doneSublease();
    const ghost = await snap(await recordNotice(req('POST', OK_BODY), ctx(newUlid())));
    expect(await snap(await recordNotice(req('POST', OK_BODY), ctx(s.masterCaseId)))).toEqual(ghost);
    expect(await snap(await recordNotice(req('POST', OK_BODY), ctx('not-a-ulid')))).toEqual(ghost);
  });
});

// ---------------------------------------------------------------------------------------------------------------------

describe('憑證：只收 PDF，檢查檔頭，10 MB 以內，讀取要寫稽核', () => {
  it('附 PDF：檔案寫進 FileStore，key 在這個組織的前綴下，雜湊對得上，稽核只放是否附檔', async () => {
    const s = await doneSublease();
    const res = await recordNotice(formReq(OK_BODY, { name: '掛號回執.pdf', bytes: PDF }), ctx(s.subleaseCaseId));
    expect(res.status).toBe(201);
    expect((await json(res)).data).toMatchObject({ hasEvidence: true, evidenceName: '掛號回執.pdf' });
    const [row] = await externalRows();
    expect(row.evidence_key).toMatch(new RegExp(`^org/${kit.orgA}/sublease-notice/[0-9A-Z]{26}\\.pdf$`));
    expect(row.evidence_sha256).toBe(sha256Hex(PDF));
    expect(files.get(row.evidence_key!)).toEqual(PDF);
    const log = await audits();
    expect(log.find((a) => a.action === 'sublease_owner_notice.record_external')?.payload).toMatchObject({ has_evidence: true });
    expect(JSON.stringify(log)).not.toContain('掛號回執.pdf');
    expect(JSON.stringify(log)).not.toContain(row.evidence_key!);
  });

  it('副檔名是 pdf、內容是圖片：400 evidence_not_pdf，不寫檔也不寫列', async () => {
    const s = await doneSublease();
    const res = await recordNotice(formReq(OK_BODY, { name: '偽裝.pdf', bytes: PNG }), ctx(s.subleaseCaseId));
    expect(res.status).toBe(400);
    expect(await json(res)).toMatchObject({ code: 'evidence_not_pdf' });
    expect(files.size).toBe(0);
    expect(await externalRows()).toEqual([]);
  });

  it('超過 10 MB：413，不寫檔也不寫列。剛好 10 MB 可以', async () => {
    const s = await doneSublease();
    const max = 10 * 1024 * 1024;
    const big = new Uint8Array(max + 1);
    big.set(PDF);
    expect((await recordNotice(formReq(OK_BODY, { name: '大.pdf', bytes: big }), ctx(s.subleaseCaseId))).status).toBe(413);
    expect(files.size).toBe(0);
    expect(await externalRows()).toEqual([]);
    const exact = new Uint8Array(max);
    exact.set(PDF);
    expect((await recordNotice(formReq(OK_BODY, { name: '剛好.pdf', bytes: exact }), ctx(s.subleaseCaseId))).status).toBe(201);
  });

  it('第二次記錄被擋下時，第二次上傳的檔案不留下', async () => {
    const s = await doneSublease();
    expect((await recordNotice(formReq(OK_BODY, { name: 'a.pdf', bytes: PDF }), ctx(s.subleaseCaseId))).status).toBe(201);
    expect((await recordNotice(formReq(OK_BODY, { name: 'b.pdf', bytes: PDF }), ctx(s.subleaseCaseId))).status).toBe(409);
    expect(files.size).toBe(1);
  });

  it('下載：回 PDF 本體與防護標頭，並在讀檔前寫稽核事件，事件不放檔名與 key', async () => {
    const s = await doneSublease();
    await recordNotice(formReq(OK_BODY, { name: '掛號回執.pdf', bytes: PDF }), ctx(s.subleaseCaseId));
    actAsPractice('viewer');
    // 每次下載都寫稽核，所以和寫入一樣先鎖住經手紀錄：換手同時發生時，這一筆不會記在前一手（#1594）
    const lockedBy = () => kit.asOwner((db) => db.transaction((t) => custodyLockedBy((sql, params) => t.query(sql, params), kit.orgA, s.subleaseCaseId)));
    const before = await lockedBy();
    const res = await getEvidence(req('GET'), ctx(s.subleaseCaseId));
    expect(await lockedBy()).not.toBe(before);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/pdf');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(PDF);
    const read = (await audits()).filter((a) => a.action === 'sublease_owner_notice.evidence_read');
    expect(read).toHaveLength(1);
    expect(Object.keys(read[0].payload).sort()).toEqual(['case_id', 'notice_id']);
  });

  it('沒有憑證回 404 no_evidence；檔案遺失回 404 file_missing；內容被換掉回 409 file_corrupted', async () => {
    const s = await doneSublease();
    await recordNotice(req('POST', OK_BODY), ctx(s.subleaseCaseId));
    expect(await json(await getEvidence(req('GET'), ctx(s.subleaseCaseId)))).toMatchObject({ code: 'no_evidence' });

    const t = await doneSublease();
    await recordNotice(formReq(OK_BODY, { name: 'x.pdf', bytes: PDF }), ctx(t.subleaseCaseId));
    const [row] = await rows<{ evidence_key: string }>(`SELECT evidence_key FROM org.sublease_owner_notices WHERE case_id = $1 AND origin = 'external_record'`, [t.subleaseCaseId]);
    files.set(row.evidence_key, new Uint8Array([0x25, 0x50, 0x44, 0x46, 7, 7, 7]));
    const readsBefore = (await audits()).filter((a) => a.action === 'sublease_owner_notice.evidence_read').length;
    const corrupted = await getEvidence(req('GET'), ctx(t.subleaseCaseId));
    expect(corrupted.status).toBe(409);
    expect(await json(corrupted)).toMatchObject({ code: 'file_corrupted' });
    files.delete(row.evidence_key);
    const missing = await getEvidence(req('GET'), ctx(t.subleaseCaseId));
    expect(missing.status).toBe(404);
    expect(await json(missing)).toMatchObject({ code: 'file_missing' });
    // 保留寫入（#1720）：兩次都被拒絕，讀檔的稽核事件仍然各留一筆
    expect((await audits()).filter((a) => a.action === 'sublease_owner_notice.evidence_read')).toHaveLength(readsBefore + 2);
  });
});

// ---------------------------------------------------------------------------------------------------------------------

describe('權限（決定 6）：只有主辦組織的 admin 與 staff 能記錄，屋主讀不到備註與憑證', () => {
  it('staff 能記錄', async () => {
    const s = await doneSublease();
    actAsPractice('staff');
    expect((await recordNotice(req('POST', OK_BODY), ctx(s.subleaseCaseId))).status).toBe(201);
  });

  it('viewer 不能記錄，回應與案件不存在相同，沒有留下任何列；讀得到狀態與憑證', async () => {
    const s = await doneSublease();
    actAsPractice('viewer');
    const ghost = await snap(await recordNotice(req('POST', OK_BODY), ctx(newUlid())));
    expect(await snap(await recordNotice(req('POST', OK_BODY), ctx(s.subleaseCaseId)))).toEqual(ghost);
    expect(await externalRows()).toEqual([]);
    expect((await getNotice(req('GET'), ctx(s.subleaseCaseId))).status).toBe(200);
  });

  it('別的組織：記錄不到、讀不到憑證，回應與案件不存在相同', async () => {
    const s = await doneSublease();
    await recordNotice(formReq(OK_BODY, { name: 'x.pdf', bytes: PDF }), ctx(s.subleaseCaseId));
    actAsContext({ kind: 'org', orgId: kit.orgB, hasPracticeEntity: true, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role: 'admin', requestId: 't' });
    const ghost = newUlid();
    expect(await snap(await recordNotice(req('POST', OK_BODY), ctx(s.subleaseCaseId)))).toEqual(await snap(await recordNotice(req('POST', OK_BODY), ctx(ghost))));
    expect(await snap(await getEvidence(req('GET'), ctx(s.subleaseCaseId)))).toEqual(await snap(await getEvidence(req('GET'), ctx(ghost))));
  });

  it('屋主：不能記錄、不能下載憑證，回應與案件不存在相同；資料庫層對留存表是零列', async () => {
    const s = await doneSublease();
    await recordNotice(formReq(OK_BODY, { name: 'x.pdf', bytes: PDF }), ctx(s.subleaseCaseId));
    actAsOwner();
    const ghost = newUlid();
    expect(await snap(await recordNotice(req('POST', OK_BODY), ctx(s.subleaseCaseId)))).toEqual(await snap(await recordNotice(req('POST', OK_BODY), ctx(ghost))));
    expect(await snap(await getEvidence(req('GET'), ctx(s.subleaseCaseId)))).toEqual(await snap(await getEvidence(req('GET'), ctx(ghost))));
    expect(await snap(await getNotice(req('GET'), ctx(s.subleaseCaseId)))).toEqual(await snap(await getNotice(req('GET'), ctx(ghost))));

    const asOwnerParty = <T,>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: kit.orgB, partyId: OWNER_PARTY }, fn);
    expect(await asOwnerParty(async (tx) => (await tx.query('SELECT 1 FROM org.sublease_owner_notices')).rows)).toEqual([]);
    const asParty = <T,>(fn: (tx: PartyTx) => Promise<T>) => withTx({ kind: 'party', partyId: OWNER_PARTY }, fn);
    expect(await asParty(async (tx) => (await tx.query('SELECT 1 FROM org.sublease_owner_notices')).rows)).toEqual([]);
    actAsPractice();
    expect(await externalRows()).toHaveLength(1);
  });

  it('次承租人（轉租案件的承租人）對留存表是零列', async () => {
    const s = await doneSublease();
    await recordNotice(req('POST', OK_BODY), ctx(s.subleaseCaseId));
    const asLi = <T,>(fn: (tx: PartyTx) => Promise<T>) => withTx({ kind: 'party', partyId: LI_PARTY }, fn);
    expect(await asLi(async (tx) => (await tx.query('SELECT 1 FROM org.sublease_owner_notices')).rows)).toEqual([]);
  });

  it('案件詳情的旗標：canRecordOwnerNotice 管理員與業務人員 true，唯讀角色與屋主 false', async () => {
    const s = await doneSublease();
    const flag = async () => {
      const result = await loadCaseDetail(s.subleaseCaseId);
      return result.kind === 'ok' ? result.canRecordOwnerNotice : null;
    };
    for (const role of ['admin', 'staff'] as const) {
      actAsPractice(role);
      expect(await flag()).toBe(true);
    }
    actAsPractice('viewer');
    expect(await flag()).toBe(false);
    actAsOwner();
    expect(await flag()).toBe(false);
  });

  it('屋主在案件詳情看到通知日期，看不到備註、方式與憑證；沒記錄時是 null；主辦組織自己是 null', async () => {
    const s = await doneSublease();
    actAsOwner();
    const detailOf = async () => {
      const result = await loadCaseDetail(s.subleaseCaseId);
      if (result.kind !== 'ok') throw new Error(`載入案件詳情失敗：${result.kind}`);
      return result;
    };
    expect((await detailOf()).ownerNoticeRecordedOn).toBeNull();

    actAsPractice();
    await recordNotice(formReq(OK_BODY, { name: '機密憑證.pdf', bytes: PDF }), ctx(s.subleaseCaseId));
    expect((await detailOf()).ownerNoticeRecordedOn).toBeNull();

    actAsOwner();
    const detail = await detailOf();
    expect(detail.ownerNoticeRecordedOn).toBe(OK_BODY.notifiedOn);
    const text = JSON.stringify(detail);
    for (const secret of ['RR123456789TW', 'registered_mail', '機密憑證.pdf', 'sublease-notice']) expect(text, secret).not.toContain(secret);
  });
});

// ---------------------------------------------------------------------------------------------------------------------

describe('屋主的帳號沒有可寄的 email（決定 5）：系統不寄 email，只提醒業者去通知', () => {
  it('保留網域 .invalid：簽完時不排信，站內通知提醒業者；狀態說屋主收不到 email；補寄回 409', async () => {
    const s = await doneSublease({ ownerEmail: PROXY_OWNER_EMAIL });
    expect(await rows('SELECT 1 FROM org.sublease_owner_notices')).toEqual([]);
    expect(await rows(`SELECT 1 FROM org.notification_emails WHERE kind = 'sublease.owner_notice'`)).toEqual([]);
    const [n] = await rows<{ title: string; body: string }>(`SELECT title, body FROM org.notifications WHERE kind = 'sublease.owner_notified'`);
    expect(n.title).toBe('尚未通知屋主');
    expect(n.body).toContain('另以書面通知屋主');

    const status = (await json(await getNotice(req('GET'), ctx(s.subleaseCaseId)))).data;
    expect(status).toMatchObject({ applicable: true, hasOwner: true, ownerCanReceiveEmail: false, notified: false, externalRecord: null });
    const resend = await resendNotice(req('POST'), ctx(s.subleaseCaseId));
    expect(resend.status).toBe(409);
    expect(await json(resend)).toMatchObject({ code: 'sublease_owner_notice_no_recipient' });
  });

  it('這種屋主的轉租案件仍然能記錄書面通知，節點完成', async () => {
    const s = await doneSublease({ ownerEmail: PROXY_OWNER_EMAIL });
    expect((await recordNotice(req('POST', OK_BODY), ctx(s.subleaseCaseId))).status).toBe(201);
    const status = (await json(await getNotice(req('GET'), ctx(s.subleaseCaseId)))).data;
    expect(status).toMatchObject({ notified: true, ownerCanReceiveEmail: false });
  });

  it('能收信的屋主：ownerCanReceiveEmail 是 true', async () => {
    const s = await doneSublease();
    const status = (await json(await getNotice(req('GET'), ctx(s.subleaseCaseId)))).data;
    expect(status).toMatchObject({ hasOwner: true, ownerCanReceiveEmail: true });
  });
});

// ---------------------------------------------------------------------------------------------------------------------

describe('資料庫守門：app_rw 直接寫入也不能偽造記錄，只增不改（migration 0040_contracts_and_cases）', () => {
  async function insertExternal(
    s: Done,
    override: Partial<{ requestedBy: string | null; notifiedOn: string; method: string; note: string | null; recipient: string | null; evidenceKey: string | null; origin: string; contractId: string; caseId: string }> = {},
  ): Promise<void> {
    await inPractice(async (tx) => {
      await tx.query(
        `INSERT INTO org.sublease_owner_notices
           (id, org_id, case_id, master_case_id, contract_id, origin, requested_by_party_id, notified_on, notice_method, note, recipient_email,
            evidence_key, evidence_sha256, evidence_name, evidence_content_type)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
        [
          newUlid(),
          kit.orgA,
          override.caseId ?? s.subleaseCaseId,
          s.masterCaseId,
          override.contractId ?? s.subleaseId,
          override.origin ?? 'external_record',
          override.requestedBy === undefined ? TEST_PARTY_ID : override.requestedBy,
          override.notifiedOn ?? taipeiDay(-1),
          override.method ?? 'other',
          override.note === undefined ? null : override.note,
          override.recipient === undefined ? null : override.recipient,
          override.evidenceKey ?? null,
          override.evidenceKey ? 'a'.repeat(64) : null,
          override.evidenceKey ? 'x.pdf' : null,
          override.evidenceKey ? 'application/pdf' : null,
        ],
      );
    });
  }

  it('正常的直接寫入通過（確認輔助函式本身沒問題），第二筆同一份合約被唯一鍵擋下', async () => {
    const s = await doneSublease();
    await insertExternal(s);
    await expect(insertExternal(s)).rejects.toThrow(/sublease_owner_notices_one_external|duplicate key/);
  });

  it('記錄人不是目前請求的使用者：被觸發器擋下', async () => {
    const s = await doneSublease();
    await expect(insertExternal(s, { requestedBy: LI_PARTY })).rejects.toThrow(/記錄人必須是目前請求的使用者/);
  });

  it('通知日期晚於台北的今天：被觸發器擋下', async () => {
    const s = await doneSublease();
    await expect(insertExternal(s, { notifiedOn: taipeiDay(2) })).rejects.toThrow(/通知日期不得晚於今天/);
  });

  it('轉租合約還沒簽完：被觸發器擋下', async () => {
    const s = await subleaseSent();
    await expect(insertExternal(s)).rejects.toThrow(/已簽完的轉租合約/);
  });

  it('不是轉租案件（包租案件）：被觸發器擋下', async () => {
    const s = await doneSublease();
    await expect(insertExternal(s, { caseId: s.masterCaseId })).rejects.toThrow(/只有轉租案件能記通知屋主/);
  });

  it('external_record 帶收件地址、或沒有記錄人、或通知方式不在清單、或備註是空字串：被 CHECK 擋下', async () => {
    const s = await doneSublease();
    await expect(insertExternal(s, { recipient: OWNER_EMAIL })).rejects.toThrow(/sublease_owner_notices_shape/);
    await expect(insertExternal(s, { requestedBy: null })).rejects.toThrow(/sublease_owner_notices_requester/);
    await expect(insertExternal(s, { method: 'email' })).rejects.toThrow(/sublease_owner_notices_method_check/);
    await expect(insertExternal(s, { note: '   ' })).rejects.toThrow(/sublease_owner_notices_note_check/);
  });

  it('憑證的 key 不在這個組織的 sublease-notice 前綴下：被 CHECK 擋下', async () => {
    const s = await doneSublease();
    await expect(insertExternal(s, { evidenceKey: `org/${kit.orgB}/sublease-notice/${newUlid()}.pdf` })).rejects.toThrow(/sublease_owner_notices_evidence_prefix/);
    await expect(insertExternal(s, { evidenceKey: `org/${kit.orgA}/other-area/${newUlid()}.pdf` })).rejects.toThrow(/sublease_owner_notices_evidence_prefix/);
  });

  it('email 來源的列少了屋主與信：被觸發器擋下', async () => {
    const s = await doneSublease();
    // email 來源的觸發器先檢查：沒有屋主與信，連 CHECK 都走不到
    await expect(insertExternal(s, { origin: 'resend', recipient: OWNER_EMAIL })).rejects.toThrow(/收件人必須是轉租案件現在有效的屋主/);
    await expect(insertExternal(s, { origin: 'resend' })).rejects.toThrow(/收件人必須是轉租案件現在有效的屋主/);
  });

  it('記錄之後 UPDATE、DELETE、TRUNCATE 都被擋下', async () => {
    const s = await doneSublease();
    await insertExternal(s);
    await expect(inPractice((tx) => tx.query(`UPDATE org.sublease_owner_notices SET note = '改' WHERE origin = 'external_record'`))).rejects.toThrow();
    await expect(inPractice((tx) => tx.query(`DELETE FROM org.sublease_owner_notices WHERE origin = 'external_record'`))).rejects.toThrow();
    await expect(inPractice((tx) => tx.query(`TRUNCATE org.sublease_owner_notices`))).rejects.toThrow();
    expect(await externalRows()).toHaveLength(1);
  });
});
