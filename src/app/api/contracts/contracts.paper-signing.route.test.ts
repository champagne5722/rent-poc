import { NextRequest } from 'next/server';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DATA_DIR } from '@/lib/db';
import { getFileStore, sha256Hex } from '@/lib/file-store';
import { verifyProperty } from '@/lib/ownership/test-kit';
import { answerConfirmation } from '@/lib/paper-signing/public';
import { paperScanKey } from '@/lib/paper-signing/scan-key';
import { PAPER_DECLARATION_TEXTS, PAPER_DECLARATION_VERSION, PAPER_NOTICE_VERSION, PAPER_STATEMENT_VERSION } from '@/lib/paper-signing/texts';
import { withTx } from '@/lib/pg/database';
import { actAs, actAsContext, actAsError, actAsParty, nextAnchorKey, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import type { OrgTx } from '@/lib/pg/with-tx';
import { Unauthenticated } from '@/lib/request-context';
import { taipeiDateOf } from '@/lib/review-period';
import { signing } from '@/lib/signing-module';
import { GET as getPublicView } from '../paper-confirm/[code]/route';
import { POST as postConfirm } from '../paper-confirm/[code]/confirm/route';
import { POST as postDecline } from '../paper-confirm/[code]/decline/route';
import { GET as getPublicScan } from '../paper-confirm/[code]/scan/route';
import { POST as createProperty } from '../properties/route';
import { DELIVERED_LONG_AGO, deliverDraft } from './review-delivery-test-kit';
import { GET as getOne, PUT } from './[id]/route';
import { POST as copy } from './[id]/copy/route';
import { GET as getPdf } from './[id]/pdf/route';
import { GET as getStatus, POST as upload } from './[id]/paper-signing/route';
import { POST as revokeLink } from './[id]/paper-signing/confirmations/[confirmationId]/revoke/route';
import { POST as reissueLink } from './[id]/paper-signing/seats/[signerId]/link/route';
import { POST as send } from './[id]/send/route';
import { GET as getSignedPdf } from './[id]/signed-pdf/route';
import { POST as voidContract } from './[id]/void/route';
import { POST as create } from './route';

// 紙本簽署的業者端（MIL-249）：紙本送出、上傳掃描檔、連結管理、補送事件、權限、撤回與複製，以及從送出到完成的整段流程。
// 走真實的 route 與簽署模組（mock 模式的線上服務商加紙本服務商），PGlite 的 app_rw 連線，本機 FileStore。
// 租賃自管：主辦方是出租人（party_a），對方是承租人（party_b）一位。兩位對方的代管租賃在 src/lib/paper-signing/ 的資料層測試。

vi.mock('@/lib/db', async (importOriginal) => {
  const os = await import('node:os');
  const fsMod = await import('node:fs');
  const pathMod = await import('node:path');
  return {
    ...(await importOriginal<typeof import('@/lib/db')>()),
    DATA_DIR: fsMod.mkdtempSync(pathMod.join(os.tmpdir(), 'contracts-paper-')),
  };
});

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
}, 60_000);
afterAll(async () => {
  await kit.close();
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});
beforeEach(async () => {
  await kit.reset();
  actAs(kit.orgA);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  // DB 重建，FileStore 的檔案也要清掉：測試用磁碟上有沒有掃描檔判斷有沒有寫檔
  fs.rmSync(path.join(DATA_DIR, 'files'), { recursive: true, force: true });
});
afterEach(() => {
  vi.restoreAllMocks();
});

const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const snap = async (res: Response) => ({ status: res.status, body: await res.text() });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (method: string, payload?: unknown) =>
  new NextRequest('http://localhost/api/contracts/x', { method, body: payload === undefined ? undefined : JSON.stringify(payload) });
const codeCtx = (code: string) => ({ params: Promise.resolve({ code }) });
const publicReq = (method: string, body?: unknown) =>
  new Request('http://localhost/api/paper-confirm/x', {
    method,
    headers: { 'content-type': 'application/json', 'user-agent': 'paper-route-test' },
    body: body === undefined ? undefined : JSON.stringify(body),
  }) as never;

const SIGNATURE_FIELDS = [
  { id: 'f1', signer: 'party_a', page: 0, x: 0.6, y: 0.8, w: 0.2, h: 0.1 },
  { id: 'f2', signer: 'party_b', page: 0, x: 0.1, y: 0.8, w: 0.2, h: 0.1 },
];
const READY_FIELDS = {
  landlordName: '林房東',
  landlordEmail: 'landlord@example.com',
  tenantName: '王租客',
  tenantEmail: 'tenant@example.com',
  startDate: '2026-09-01',
  endDate: '2027-08-31',
};

/** 欄位齊全、簽名框設好的租賃自管草稿。deliveredOn 有值時先記錄交付日（審閱期）。 */
async function readyDraft(deliveredOn?: string): Promise<string> {
  const propertyRes = await createProperty(
    new NextRequest('http://localhost/api/properties', {
      method: 'POST',
      body: JSON.stringify({ name: '大安區溫馨兩房', address: '台北市大安區某路 1 號', default_rent: 20000, anchor: { key: nextAnchorKey() } }),
    }),
  );
  const propertyId = (await json(propertyRes)).data.id;
  await verifyProperty(kit, propertyId);
  const res = await create(new NextRequest('http://localhost/api/contracts', { method: 'POST', body: JSON.stringify({ property_id: propertyId, case_kind: 'lease' }) }));
  const id = (await json(res)).data.id;
  expect((await PUT(req('PUT', { fields: READY_FIELDS, signature_fields: SIGNATURE_FIELDS, signing_method: 'online' }), ctx(id))).status).toBe(200);
  if (deliveredOn) await deliverDraft(id, deliveredOn);
  return id;
}

const sendPaper = (id: string) => send(req('POST', { method: 'paper' }), ctx(id));
/** 紙本送出的合約。 */
async function sentOnPaper(deliveredOn?: string): Promise<string> {
  const id = await readyDraft(deliveredOn);
  const res = await sendPaper(id);
  expect(res.status, await res.clone().text()).toBe(200);
  return id;
}

const PDF = new TextEncoder().encode('%PDF-1.7\n紙本掃描檔的內容\n%%EOF');
const today = () => taipeiDateOf(new Date());
const addDays = (date: string, n: number) => {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
};

interface UploadOptions {
  file?: Uint8Array | null;
  fileName?: string;
  type?: string;
  signedOn?: string | null;
  declared?: [boolean, boolean, boolean];
  declarationVersion?: string;
  extra?: Record<string, string>;
}
function uploadRequest(options: UploadOptions = {}): NextRequest {
  const form = new FormData();
  const file = options.file === undefined ? PDF : options.file;
  if (file !== null) form.append('file', new File([file as BlobPart], options.fileName ?? 'scan.pdf', { type: options.type ?? 'application/pdf' }));
  if (options.signedOn !== null) form.append('signed_on', options.signedOn ?? today());
  const [a, b, c] = options.declared ?? [true, true, true];
  form.append('declared_scan_complete', String(a));
  form.append('declared_counterparty_informed', String(b));
  form.append('declared_authorized', String(c));
  if (options.declarationVersion !== undefined) form.append('declaration_version', options.declarationVersion);
  for (const [key, value] of Object.entries(options.extra ?? {})) form.append(key, value);
  return new NextRequest('http://localhost/api/contracts/x/paper-signing', { method: 'POST', body: form });
}
const uploadScan = (id: string, options: UploadOptions = {}) => upload(uploadRequest(options), ctx(id));
const statusOf = async (id: string) => json(await getStatus(req('GET'), ctx(id)));
const contractStatus = async (id: string) => (await json(await getOne(req('GET'), ctx(id)))).data.status as string;

const asA = <T,>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, fn);
const rows = <T,>(sql: string, params: unknown[] = []) => asA(async (tx) => (await tx.query<T>(sql, params)).rows);
const signingRows = () =>
  rows<{ id: string; host_role: string | null; scan_key: string; scan_sha256: string; scan_byte_size: string; signed_on: string; declaration_version: string; uploaded_by: string }>(
    'SELECT id, host_role, scan_key, scan_sha256, scan_byte_size, signed_on::text AS signed_on, declaration_version, uploaded_by FROM org.paper_signings',
  );
const confirmationRows = () => rows<Record<string, unknown>>('SELECT * FROM org.paper_confirmations ORDER BY created_at, id');
const auditRows = (action: string) => rows<{ payload: Record<string, unknown>; object_id: string }>('SELECT payload, object_id FROM audit.events WHERE action = $1 ORDER BY seq', [action]);
const scanFilesOnDisk = () => {
  const dir = path.join(DATA_DIR, 'files', 'signed-document', 'org', kit.orgA, 'paper-scans');
  return fs.existsSync(dir) ? fs.readdirSync(dir) : [];
};

describe('紙本送出：與線上送簽共用同一個入口', () => {
  it('{ method: "paper" } 送出：合約進入簽署中，任務是紙本，回應帶 method', async () => {
    const id = await readyDraft();
    const res = await sendPaper(id);
    expect(res.status).toBe(200);
    expect((await json(res)).data).toMatchObject({ id, method: 'paper', mock: false });
    expect(await contractStatus(id)).not.toBe('draft');
    expect(await rows('SELECT provider, status FROM org.sign_tasks WHERE subject_id = $1', [id])).toEqual([{ provider: 'paper', status: 'in_progress' }]);
  });

  it('沒有本文與 { method: "online" } 都是線上：審閱期的閘門照常擋，紙本不擋（同一份草稿、沒有交付日）', async () => {
    const id = await readyDraft();
    for (const body of [undefined, { method: 'online' }, {}]) {
      const res = await send(req('POST', body), ctx(id));
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect((await json(res)).reasons.map((r: { code: string }) => r.code)).toEqual(['review_not_delivered']);
    }
    expect((await sendPaper(id)).status).toBe(200);
  });

  it('送簽前的檢查與線上相同：欄位不齊時紙本一樣被擋，原因相同', async () => {
    const propertyRes = await createProperty(
      new NextRequest('http://localhost/api/properties', {
        method: 'POST',
        body: JSON.stringify({ name: '欄位不齊', address: '台北市大安區某路 2 號', default_rent: 20000, anchor: { key: nextAnchorKey() } }),
      }),
    );
    const propertyId = (await json(propertyRes)).data.id;
    await verifyProperty(kit, propertyId);
    const id = (await json(await create(new NextRequest('http://localhost/api/contracts', { method: 'POST', body: JSON.stringify({ property_id: propertyId, case_kind: 'lease' }) })))).data.id;
    expect((await PUT(req('PUT', { signing_method: 'online' }), ctx(id))).status).toBe(200);
    const online = await send(req('POST'), ctx(id));
    const paper = await sendPaper(id);
    expect(online.status).toBe(400);
    expect(await snap(paper)).toEqual(await snap(online));
    expect(await rows('SELECT 1 FROM org.sign_tasks')).toEqual([]);
  });

  it('方式不認得、本文不是 JSON 物件：400，不送簽', async () => {
    const id = await readyDraft(DELIVERED_LONG_AGO);
    for (const body of [{ method: 'fax' }, { method: 7 }, { method: null }]) {
      const res = await send(req('POST', body), ctx(id));
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect((await json(res)).code).toBe('invalid_method');
    }
    for (const raw of ['not json', '[1]', '"paper"']) {
      expect((await send(new NextRequest('http://localhost/x', { method: 'POST', body: raw }), ctx(id))).status, raw).toBe(400);
    }
    expect(await contractStatus(id)).toBe('draft');
  });

  it('紙本待簽時，列印用的 PDF 能下載：不另存，用既有的 PDF route 即時產生', async () => {
    const id = await sentOnPaper();
    const res = await getPdf(req('GET'), ctx(id));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/pdf');
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe('%PDF-');
    expect(bytes.length).toBeGreaterThan(1000);
    // 下載不會新增任何檔案紀錄：列印用的 PDF 沒有另存
    expect(await rows('SELECT 1 FROM org.sign_task_files')).toEqual([]);
  });
});

describe('草稿的簽署方式與紙本不需要簽名框（#785）', () => {
  it('草稿存檔帶 signing_method：存在自己的欄位，讀回來是紙本；不清空交付日', async () => {
    const id = await readyDraft(DELIVERED_LONG_AGO);
    const before = (await json(await getOne(req('GET'), ctx(id)))).data;
    expect(before.signing_method).toBe('online');
    expect((await PUT(req('PUT', { signing_method: 'paper' }), ctx(id))).status).toBe(200);
    const after = (await json(await getOne(req('GET'), ctx(id)))).data;
    expect(after.signing_method).toBe('paper');
    expect(after.review_delivered_on).toBe(before.review_delivered_on);
    expect(after.fields).toEqual(before.fields);
  });

  it('signing_method 不認得：400，不改草稿', async () => {
    const id = await readyDraft();
    const res = await PUT(req('PUT', { signing_method: 'fax' }), ctx(id));
    expect(res.status).toBe(400);
    expect((await json(await getOne(req('GET'), ctx(id)))).data.signing_method).toBe('online');
  });

  it('沒有簽名框的草稿：紙本可以送出，線上仍要求每位簽署人有簽名框', async () => {
    const id = await readyDraft(DELIVERED_LONG_AGO);
    expect((await PUT(req('PUT', { signature_fields: [] }), ctx(id))).status).toBe(200);
    await deliverDraft(id, DELIVERED_LONG_AGO);
    const online = await send(req('POST'), ctx(id));
    expect(online.status).toBe(400);
    expect(await online.text()).toContain('簽署區域');
    const paper = await sendPaper(id);
    expect(paper.status, await paper.clone().text()).toBe(200);
    expect(await rows('SELECT provider FROM org.sign_tasks WHERE subject_id = $1', [id])).toEqual([{ provider: 'paper' }]);
  });
});

describe('讀狀態：上傳之前', () => {
  it('待上傳掃描檔：階段、沒有席位、上傳表單的上限與聲明（文字與版本取自伺服端）', async () => {
    const id = await sentOnPaper();
    const res = await getStatus(req('GET'), ctx(id));
    expect(res.status).toBe(200);
    const { data } = await json(res);
    expect(data).toMatchObject({
      contract_id: id,
      task_status: 'in_progress',
      stage: 'awaiting_scan',
      signing: null,
      seats: [],
      event_resend: 'none',
      upload: { max_bytes: 10 * 1024 * 1024, declaration_version: PAPER_DECLARATION_VERSION, declaration_texts: [...PAPER_DECLARATION_TEXTS] },
    });
  });

  it('沒有簽署任務（草稿）或任務是線上：409 not_paper_task', async () => {
    const draft = await readyDraft(DELIVERED_LONG_AGO);
    const noTask = await getStatus(req('GET'), ctx(draft));
    expect(noTask.status).toBe(409);
    expect((await json(noTask)).code).toBe('not_paper_task');
    expect((await send(req('POST'), ctx(draft))).status).toBe(200);
    const online = await getStatus(req('GET'), ctx(draft));
    expect(online.status).toBe(409);
    expect((await json(online)).code).toBe('not_paper_task');
  });
});

describe('上傳掃描檔', () => {
  it('成功：201。紙本簽署登記、掃描檔與每位對方的確認連結同時建立，host_role 由規則表決定', async () => {
    const id = await sentOnPaper(DELIVERED_LONG_AGO);
    const res = await uploadScan(id, { signedOn: '2026-11-20' });
    expect(res.status).toBe(201);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const { data } = await json(res);
    expect(data).toMatchObject({ signed_on: '2026-11-20', scan: { byte_size: PDF.length, sha256: sha256Hex(PDF) }, warnings: [] });
    expect(data.links).toHaveLength(1);
    const [link] = data.links;
    expect(link).toMatchObject({ role: 'party_b', role_title: '承租人', name: '王租客', path: `/confirm/${link.code}` });
    expect(link.code).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Date.parse(link.expires_at) - Date.now()).toBeGreaterThan(6.9 * 24 * 3600 * 1000);

    const [row, ...rest] = await signingRows();
    expect(rest).toEqual([]);
    expect(row).toMatchObject({
      id: data.paper_signing_id,
      host_role: 'party_a',
      scan_key: paperScanKey(kit.orgA, data.paper_signing_id),
      scan_sha256: sha256Hex(PDF),
      signed_on: '2026-11-20',
      declaration_version: PAPER_DECLARATION_VERSION,
      uploaded_by: TEST_PARTY_ID,
    });
    expect(Number(row.scan_byte_size)).toBe(PDF.length);
    // 檔案在簽署文件的 FileStore，內容與上傳的相同
    expect(Buffer.from((await getFileStore('signed-document').read(paperScanKey(kit.orgA, data.paper_signing_id) as never))!)).toEqual(Buffer.from(PDF));
  });

  it('資料庫只存碼的雜湊，確認紀錄與稽核事件都沒有明碼', async () => {
    const id = await sentOnPaper(DELIVERED_LONG_AGO);
    const { data } = await json(await uploadScan(id));
    const code = data.links[0].code as string;
    const dump = JSON.stringify([await confirmationRows(), await rows('SELECT * FROM audit.events'), await signingRows()]);
    expect(dump).not.toContain(code);
    const [confirmation] = await confirmationRows();
    expect(confirmation.code_hash).toBe(sha256Hex(new TextEncoder().encode(code)));
    expect(confirmation.snapshot).toMatchObject({ practice_name: expect.any(String), party_b_name: '王租客', seat_title: '承租人', property_address: expect.any(String) });
    expect(Object.keys(confirmation.snapshot as object).sort()).toEqual(
      ['document_name', 'party_a_name', 'party_a_title', 'party_b_name', 'party_b_title', 'practice_name', 'property_address', 'seat_title'],
    );
  });

  it('稽核事件：上傳記一筆，payload 只有編號、位元組數、簽署日與連結數', async () => {
    const id = await sentOnPaper(DELIVERED_LONG_AGO);
    const { data } = await json(await uploadScan(id, { signedOn: '2026-11-20' }));
    const events = await auditRows('paper_signing.upload');
    expect(events).toHaveLength(1);
    expect(events[0].object_id).toBe(id);
    expect(events[0].payload).toEqual({ paperSigningId: data.paper_signing_id, byteSize: PDF.length, signedOn: '2026-11-20', linkCount: 1 });
  });

  it('請求裡的 host_role、簽署人、上傳者、路徑與期限一律不看：由伺服端決定', async () => {
    const id = await sentOnPaper(DELIVERED_LONG_AGO);
    const res = await uploadScan(id, {
      extra: {
        host_role: 'party_b',
        hostRole: 'party_b',
        uploaded_by: newUlid(),
        scan_key: 'org/other/paper-scans/x/scan.pdf',
        paper_signing_id: newUlid(),
        expires_at: '2099-01-01T00:00:00Z',
        signer_id: newUlid(),
      },
    });
    expect(res.status).toBe(201);
    const [row] = await signingRows();
    // 租賃自管的主辦方是出租人（party_a）：對方是承租人，不是請求說的出租人
    expect(row.host_role).toBe('party_a');
    expect(row.uploaded_by).toBe(TEST_PARTY_ID);
    expect(row.scan_key).toBe(paperScanKey(kit.orgA, row.id));
    expect((await json(res)).data.links.map((l: { role: string }) => l.role)).toEqual(['party_b']);
    const [confirmation] = await confirmationRows();
    expect(Date.parse(String(confirmation.expires_at)) - Date.now()).toBeLessThan(7.1 * 24 * 3600 * 1000);
  });

  it('只看檔頭：副檔名與 Content-Type 不對的 PDF 照收，名字與型別像 PDF 的別種檔不收', async () => {
    const accepted = await sentOnPaper(DELIVERED_LONG_AGO);
    expect((await uploadScan(accepted, { fileName: 'scan.png', type: 'image/png' })).status).toBe(201);
    const rejected = await sentOnPaper(DELIVERED_LONG_AGO);
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
    const res = await uploadScan(rejected, { file: png, fileName: 'scan.pdf', type: 'application/pdf' });
    expect(res.status).toBe(400);
    expect((await json(res)).code).toBe('not_pdf');
  });

  it('請求有問題時回 400 與固定的碼，不寫任何檔案與資料列', async () => {
    const id = await sentOnPaper(DELIVERED_LONG_AGO);
    const big = new Uint8Array(10 * 1024 * 1024 + 1);
    big.set(PDF);
    const cases: Array<[string, UploadOptions, string]> = [
      ['沒有檔案', { file: null }, 'file_required'],
      ['空檔', { file: new Uint8Array(0) }, 'file_required'],
      ['超過 10 MB', { file: big }, 'file_too_large'],
      ['不是 PDF', { file: new TextEncoder().encode('hello') }, 'not_pdf'],
      ['沒有簽署日', { signedOn: null }, 'signed_on_invalid'],
      ['簽署日格式不對', { signedOn: '2026/11/20' }, 'signed_on_invalid'],
      ['簽署日晚於今天', { signedOn: addDays(today(), 1) }, 'signed_on_future'],
      ['少勾第一項聲明', { declared: [false, true, true] }, 'declarations_required'],
      ['少勾第二項聲明', { declared: [true, false, true] }, 'declarations_required'],
      ['少勾第三項聲明', { declared: [true, true, false] }, 'declarations_required'],
      ['聲明版本過期', { declarationVersion: 'paper-declaration-v0' }, 'declaration_stale'],
    ];
    for (const [label, options, code] of cases) {
      const res = await uploadScan(id, options);
      expect(res.status, label).toBe(code === 'declaration_stale' ? 409 : 400);
      expect((await json(res)).code, label).toBe(code);
    }
    expect(await signingRows()).toEqual([]);
    expect(await confirmationRows()).toEqual([]);
    expect(scanFilesOnDisk()).toEqual([]);
  });

  it('本文遠超過上限時不讀完：沒有 Content-Length 也一樣擋下（分塊傳輸），不寫檔案', async () => {
    const id = await sentOnPaper(DELIVERED_LONG_AGO);
    const huge = new Uint8Array(12 * 1024 * 1024);
    huge.set(PDF);
    const res = await uploadScan(id, { file: huge });
    expect(res.status).toBe(400);
    expect((await json(res)).code).toBe('file_too_large');
    // 宣告的長度已經超過上限：不讀本文
    const declared = uploadRequest();
    const lying = new NextRequest('http://localhost/x', { method: 'POST', body: await declared.arrayBuffer(), headers: { 'content-type': declared.headers.get('content-type')!, 'content-length': String(50 * 1024 * 1024) } });
    expect((await json(await upload(lying, ctx(id)))).code).toBe('file_too_large');
    expect(await signingRows()).toEqual([]);
    expect(scanFilesOnDisk()).toEqual([]);
  });

  it('不是表單的本文：400 form_invalid', async () => {
    const id = await sentOnPaper(DELIVERED_LONG_AGO);
    const res = await upload(new NextRequest('http://localhost/x', { method: 'POST', body: '{"a":1}', headers: { 'content-type': 'application/json' } }), ctx(id));
    expect(res.status).toBe(400);
    expect((await json(res)).code).toBe('form_invalid');
  });

  it('一個紙本任務只能上傳一次：第二次回 409 scan_already_uploaded，原來的掃描檔、紀錄與連結不變', async () => {
    const id = await sentOnPaper(DELIVERED_LONG_AGO);
    const first = await json(await uploadScan(id, { signedOn: '2026-11-20' }));
    const other = new TextEncoder().encode('%PDF-另一份');
    const res = await uploadScan(id, { file: other, signedOn: '2026-11-21' });
    expect(res.status).toBe(409);
    expect((await json(res)).code).toBe('scan_already_uploaded');
    const signings = await signingRows();
    expect(signings).toHaveLength(1);
    expect(signings[0]).toMatchObject({ id: first.data.paper_signing_id, signed_on: '2026-11-20', scan_sha256: sha256Hex(PDF) });
    expect(await confirmationRows()).toHaveLength(1);
    expect(scanFilesOnDisk()).toEqual([first.data.paper_signing_id]);
    expect(Buffer.from((await getFileStore('signed-document').read(paperScanKey(kit.orgA, first.data.paper_signing_id) as never))!)).toEqual(Buffer.from(PDF));
  });

  it('草稿與線上任務不能上傳：沒有進行中的紙本任務', async () => {
    const draft = await readyDraft(DELIVERED_LONG_AGO);
    expect((await uploadScan(draft)).status).toBe(409);
    expect((await send(req('POST'), ctx(draft))).status).toBe(200);
    const res = await uploadScan(draft);
    expect(res.status).toBe(409);
    expect((await json(res)).code).toBe('not_paper_task');
    expect(await signingRows()).toEqual([]);
    expect(scanFilesOnDisk()).toEqual([]);
  });

  it('簽署日早於可簽日：成功並帶警示，不擋。警示帶可簽日', async () => {
    const delivered = today();
    const id = await sentOnPaper(delivered);
    const res = await uploadScan(id, { signedOn: today() });
    expect(res.status).toBe(201);
    expect((await json(res)).data.warnings).toEqual([
      { code: 'signed_before_signable_date', message: expect.stringContaining(addDays(delivered, 4)), signable_on: addDays(delivered, 4) },
    ]);
    expect(await signingRows()).toHaveLength(1);
  });

  it('適用審閱期的契約沒有記錄交付日：成功並帶另一個警示', async () => {
    const id = await sentOnPaper();
    const res = await uploadScan(id);
    expect(res.status).toBe(201);
    expect((await json(res)).data.warnings.map((w: { code: string }) => w.code)).toEqual(['review_delivery_not_recorded']);
  });

  it('簽署日晚於可簽日：沒有警示', async () => {
    const id = await sentOnPaper(DELIVERED_LONG_AGO);
    expect((await json(await uploadScan(id))).data.warnings).toEqual([]);
  });
});

describe('上傳之後的狀態與公開入口', () => {
  it('狀態：待對方確認，席位 pending，沒有明碼也沒有雜湊，沒有上傳表單', async () => {
    const id = await sentOnPaper(DELIVERED_LONG_AGO);
    const uploaded = await json(await uploadScan(id, { signedOn: '2026-11-20' }));
    const res = await getStatus(req('GET'), ctx(id));
    const text = await res.clone().text();
    const { data } = await json(res);
    expect(data).toMatchObject({
      stage: 'awaiting_confirmation',
      task_status: 'in_progress',
      upload: null,
      event_resend: 'none',
      signing: { id: uploaded.data.paper_signing_id, signed_on: '2026-11-20', scan_byte_size: PDF.length, declaration_version: PAPER_DECLARATION_VERSION },
    });
    expect(data.seats).toEqual([
      expect.objectContaining({ role: 'party_b', role_title: '承租人', name: '王租客', status: 'pending', confirmation_id: uploaded.data.links[0].confirmation_id, outcome_at: null }),
    ]);
    expect(text).not.toContain(uploaded.data.links[0].code);
    expect(text).not.toContain('code_hash');
  });

  it('對方用連結打開：看得到契約與簽署日，讀得到掃描檔原檔', async () => {
    const id = await sentOnPaper(DELIVERED_LONG_AGO);
    const { data } = await json(await uploadScan(id, { signedOn: '2026-11-20' }));
    const code = data.links[0].code;
    const view = await getPublicView(publicReq('GET'), codeCtx(code));
    expect(view.status).toBe(200);
    expect((await json(view)).data).toMatchObject({ signed_on: '2026-11-20', seat_title: '承租人', party_b: { name: '王租客' } });
    const file = await getPublicScan(publicReq('GET'), codeCtx(code));
    expect(file.status).toBe(200);
    expect(Buffer.from(await file.arrayBuffer())).toEqual(Buffer.from(PDF));
  });

  it('對方讀掃描檔每個連結最多 20 次，第 21 次回與無效連結相同的 404，不再寫稽核事件', async () => {
    const id = await sentOnPaper(DELIVERED_LONG_AGO);
    const { data } = await json(await uploadScan(id));
    const code = data.links[0].code;
    for (let i = 1; i <= 20; i += 1) expect((await getPublicScan(publicReq('GET'), codeCtx(code))).status, `第 ${i} 次`).toBe(200);
    const over = await getPublicScan(publicReq('GET'), codeCtx(code));
    const invalid = await getPublicScan(publicReq('GET'), codeCtx('x'.repeat(43)));
    expect(await snap(over)).toEqual(await snap(invalid));
    expect(over.status).toBe(404);
    expect(await rows(`SELECT 1 FROM audit.events WHERE action = 'vault.read'`)).toHaveLength(20);
    // 確認頁與回答不受影響
    expect((await getPublicView(publicReq('GET'), codeCtx(code))).status).toBe(200);
  });
});

describe('連結管理：重發與作廢', () => {
  it('重發：舊碼立刻無效，新碼有效，回應帶新的明碼。狀態指向新的連結', async () => {
    const id = await sentOnPaper(DELIVERED_LONG_AGO);
    const uploaded = await json(await uploadScan(id));
    const old = uploaded.data.links[0];
    const res = await reissueLink(req('POST'), { params: Promise.resolve({ id, signerId: old.signer_id }) });
    expect(res.status).toBe(201);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const fresh = (await json(res)).data;
    expect(fresh).toMatchObject({ signer_id: old.signer_id, role: 'party_b', role_title: '承租人', name: '王租客', path: `/confirm/${fresh.code}` });
    expect(fresh.code).not.toBe(old.code);
    expect(fresh.confirmation_id).not.toBe(old.confirmation_id);
    expect((await getPublicView(publicReq('GET'), codeCtx(old.code))).status).toBe(404);
    expect((await getPublicScan(publicReq('GET'), codeCtx(old.code))).status).toBe(404);
    expect((await getPublicView(publicReq('GET'), codeCtx(fresh.code))).status).toBe(200);
    expect((await statusOf(id)).data.seats[0]).toMatchObject({ status: 'pending', confirmation_id: fresh.confirmation_id });
    // 稽核事件記新舊連結的編號，沒有碼
    const [event] = await auditRows('paper_signing.link_issue');
    expect(event.payload).toEqual({ paperSigningId: uploaded.data.paper_signing_id, confirmationId: fresh.confirmation_id, replacedConfirmationId: old.confirmation_id });
    expect(JSON.stringify(await rows('SELECT * FROM audit.events'))).not.toContain(fresh.code);
    // 資料庫只留雜湊
    expect(JSON.stringify(await confirmationRows())).not.toContain(fresh.code);
  });

  it('重發時快照取自伺服端：請求本文的欄位不看', async () => {
    const id = await sentOnPaper(DELIVERED_LONG_AGO);
    const old = (await json(await uploadScan(id))).data.links[0];
    const res = await reissueLink(
      req('POST', { snapshot: { party_b_name: '被改過的名字' }, practice_name: '假的業者' }),
      { params: Promise.resolve({ id, signerId: old.signer_id }) },
    );
    const fresh = (await json(res)).data;
    const view = (await json(await getPublicView(publicReq('GET'), codeCtx(fresh.code)))).data;
    expect(view.party_b.name).toBe('王租客');
    expect(view.practice_name).not.toBe('假的業者');
  });

  it('作廢：連結立刻無效，席位回到沒有連結。再作廢回 409，之後可以重發', async () => {
    const id = await sentOnPaper(DELIVERED_LONG_AGO);
    const old = (await json(await uploadScan(id))).data.links[0];
    const params = { params: Promise.resolve({ id, confirmationId: old.confirmation_id }) };
    const res = await revokeLink(req('POST'), params);
    expect(res.status).toBe(200);
    expect((await json(res)).data).toEqual({ confirmation_id: old.confirmation_id, signer_id: old.signer_id });
    expect((await getPublicView(publicReq('GET'), codeCtx(old.code))).status).toBe(404);
    expect((await statusOf(id)).data.seats[0]).toMatchObject({ status: 'no_link', confirmation_id: null });
    const again = await revokeLink(req('POST'), params);
    expect(again.status).toBe(409);
    expect((await json(again)).code).toBe('link_not_active');
    expect((await auditRows('paper_signing.link_revoke')).map((e) => e.payload)).toEqual([
      { paperSigningId: expect.any(String), confirmationId: old.confirmation_id },
    ]);
    const reissued = await reissueLink(req('POST'), { params: Promise.resolve({ id, signerId: old.signer_id }) });
    expect(reissued.status).toBe(201);
    expect((await statusOf(id)).data.seats[0].status).toBe('pending');
  });

  it('作廢別的合約的連結、不存在的連結、格式不對的編號：404 link_not_found', async () => {
    const mine = await sentOnPaper(DELIVERED_LONG_AGO);
    await uploadScan(mine);
    const theirs = await sentOnPaper(DELIVERED_LONG_AGO);
    const link = (await json(await uploadScan(theirs))).data.links[0];
    for (const confirmationId of [link.confirmation_id, newUlid(), 'not-a-ulid']) {
      const res = await revokeLink(req('POST'), { params: Promise.resolve({ id: mine, confirmationId }) });
      expect(res.status, confirmationId).toBe(404);
      expect((await json(res)).code, confirmationId).toBe('link_not_found');
    }
    expect((await getPublicView(publicReq('GET'), codeCtx(link.code))).status).toBe(200);
  });

  it('重發不是對方席位或不存在的席位：404 seat_not_found。主辦方自己的席位也不行', async () => {
    const id = await sentOnPaper(DELIVERED_LONG_AGO);
    await uploadScan(id);
    const hostSigner = (await rows<{ id: string }>(`SELECT id FROM org.signers WHERE role = 'party_a'`))[0].id;
    for (const signerId of [hostSigner, newUlid(), 'not-a-ulid']) {
      const res = await reissueLink(req('POST'), { params: Promise.resolve({ id, signerId }) });
      expect(res.status, signerId).toBe(404);
      expect((await json(res)).code, signerId).toBe('seat_not_found');
    }
  });

  it('還沒上傳掃描檔：不能重發與作廢（409 scan_not_uploaded）', async () => {
    const id = await sentOnPaper();
    const signerId = (await rows<{ id: string }>(`SELECT id FROM org.signers WHERE role = 'party_b'`))[0].id;
    const res = await reissueLink(req('POST'), { params: Promise.resolve({ id, signerId }) });
    expect(res.status).toBe(409);
    expect((await json(res)).code).toBe('scan_not_uploaded');
    expect((await revokeLink(req('POST'), { params: Promise.resolve({ id, confirmationId: newUlid() }) })).status).toBe(409);
  });

  it('對方已確認後：不能重發（seat_already_answered），也不能作廢（link_not_active）', async () => {
    const id = await sentOnPaper(DELIVERED_LONG_AGO);
    const link = (await json(await uploadScan(id))).data.links[0];
    // 只寫資料庫，不送事件：任務仍在簽署中
    await withTx({ kind: 'control' }, (tx) =>
      answerConfirmation(tx, link.code, { answer: 'confirmed', noticeVersion: PAPER_NOTICE_VERSION, statementVersion: PAPER_STATEMENT_VERSION, userAgent: 'x' }),
    );
    const reissue = await reissueLink(req('POST'), { params: Promise.resolve({ id, signerId: link.signer_id }) });
    expect(reissue.status).toBe(409);
    expect((await json(reissue)).code).toBe('seat_already_answered');
    const revoke = await revokeLink(req('POST'), { params: Promise.resolve({ id, confirmationId: link.confirmation_id }) });
    expect(revoke.status).toBe(409);
    expect((await json(revoke)).code).toBe('link_not_active');
  });
});

describe('權限：只有主辦組織的 admin 與 staff', () => {
  /** 已上傳的紙本合約，回傳打各個 route 要用的參數。 */
  async function uploaded() {
    const id = await sentOnPaper(DELIVERED_LONG_AGO);
    const link = (await json(await uploadScan(id))).data.links[0];
    return { id, link };
  }
  const calls = (id: string, link: { signer_id: string; confirmation_id: string }) => ({
    status: () => getStatus(req('GET'), ctx(id)),
    upload: () => uploadScan(id),
    reissue: () => reissueLink(req('POST'), { params: Promise.resolve({ id, signerId: link.signer_id }) }),
    revoke: () => revokeLink(req('POST'), { params: Promise.resolve({ id, confirmationId: link.confirmation_id }) }),
  });
  const hostContext = (role: 'admin' | 'staff' | 'viewer') =>
    actAsContext({ kind: 'org', orgId: kit.orgA, hasPracticeEntity: false, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role, requestId: 't' });

  it('staff 能讀狀態、重發與作廢', async () => {
    const { id, link } = await uploaded();
    hostContext('staff');
    expect((await calls(id, link).status()).status).toBe(200);
    expect((await calls(id, link).reissue()).status).toBe(201);
  });

  it('viewer：全部回 404，與不存在的合約逐位元相同，也不改任何資料', async () => {
    const { id, link } = await uploaded();
    hostContext('viewer');
    const missing = newUlid();
    const expected = await snap(await getStatus(req('GET'), ctx(missing)));
    for (const [name, call] of Object.entries(calls(id, link))) {
      const res = await call();
      expect(res.status, name).toBe(404);
      expect(await snap(res), name).toEqual({ ...expected, body: expected.body });
    }
    hostContext('admin');
    expect(await signingRows()).toHaveLength(1);
    expect(await confirmationRows()).toHaveLength(1);
  });

  it('別的組織的 admin：全部回 404，與不存在的合約逐位元相同', async () => {
    const { id, link } = await uploaded();
    actAs(kit.orgB);
    const expected = await snap(await getStatus(req('GET'), ctx(newUlid())));
    for (const [name, call] of Object.entries(calls(id, link))) {
      const res = await call();
      expect(await snap(res), name).toEqual(expected);
    }
    // 送出也是（既有的授權）
    expect((await sendPaper(id)).status).toBe(404);
    actAs(kit.orgA);
    expect(await confirmationRows()).toHaveLength(1);
    expect((await getPublicView(publicReq('GET'), codeCtx(link.code))).status).toBe(200);
  });

  it('案件的其他成員（別的組織的 admin 同時是這個案件的承租人成員）：全部 404', async () => {
    const { id, link } = await uploaded();
    const partyId = newUlid();
    const [{ case_id: caseId }] = await rows<{ case_id: string }>('SELECT case_id FROM org.contracts WHERE id = $1', [id]);
    await kit.asOwner(async (db) => {
      await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'member@example.com', '案件成員')`, [partyId]);
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
      await db.query(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation) VALUES ($1, $2, $3, $4, 'lessee')`, [newUlid(), kit.orgA, caseId, partyId]);
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    });
    actAsContext({ kind: 'org', orgId: kit.orgB, hasPracticeEntity: false, userId: TEST_USER_ID, partyId, role: 'admin', requestId: 't' });
    const expected = await snap(await getStatus(req('GET'), ctx(newUlid())));
    for (const [name, call] of Object.entries(calls(id, link))) {
      expect(await snap(await call()), name).toEqual(expected);
    }
    // 以承租人（沒有組織）身分也一樣：不是組織身分
    actAsContext({ kind: 'party', userId: newUlid(), partyId, requestId: 't' });
    for (const [name, call] of Object.entries(calls(id, link))) {
      expect((await call()).status, name).toBe(403);
    }
  });

  it('沒登入 401，承租人身分 403。格式不對的合約編號回 404', async () => {
    const { id, link } = await uploaded();
    actAsError(new Unauthenticated());
    for (const [name, call] of Object.entries(calls(id, link))) expect((await call()).status, name).toBe(401);
    actAsParty();
    for (const [name, call] of Object.entries(calls(id, link))) expect((await call()).status, name).toBe(403);
    actAs(kit.orgA);
    expect((await getStatus(req('GET'), ctx('not-a-ulid'))).status).toBe(404);
    expect((await uploadScan('not-a-ulid')).status).toBe(404);
  });

  it('不存在的合約：404 與別的組織的合約相同', async () => {
    const { id, link } = await uploaded();
    actAs(kit.orgB);
    const foreign = await snap(await calls(id, link).status());
    expect(foreign).toEqual(await snap(await getStatus(req('GET'), ctx(newUlid()))));
  });
});

describe('撤回與複製', () => {
  it('撤回後確認連結立刻無效：頁面、掃描檔與回答都是 404。狀態是 voided，不能再上傳、重發', async () => {
    const id = await sentOnPaper(DELIVERED_LONG_AGO);
    const link = (await json(await uploadScan(id))).data.links[0];
    expect((await getPublicView(publicReq('GET'), codeCtx(link.code))).status).toBe(200);

    expect((await voidContract(req('POST', { reason: '測試撤回' }), ctx(id))).status).toBe(200);

    const invalid = await snap(await getPublicView(publicReq('GET'), codeCtx('x'.repeat(43))));
    expect(await snap(await getPublicView(publicReq('GET'), codeCtx(link.code)))).toEqual(invalid);
    expect((await getPublicScan(publicReq('GET'), codeCtx(link.code))).status).toBe(404);
    expect((await postConfirm(publicReq('POST', { noticeVersion: PAPER_NOTICE_VERSION, statementVersion: PAPER_STATEMENT_VERSION }), codeCtx(link.code))).status).toBe(404);
    expect((await postDecline(publicReq('POST', { noticeVersion: PAPER_NOTICE_VERSION }), codeCtx(link.code))).status).toBe(404);
    expect(await contractStatus(id)).toBe('voided');

    const status = (await statusOf(id)).data;
    expect(status).toMatchObject({ task_status: 'voided', stage: 'voided' });
    const reissue = await reissueLink(req('POST'), { params: Promise.resolve({ id, signerId: link.signer_id }) });
    // 撤回後案件回到草稿，不在簽署中
    expect(reissue.status).toBe(409);
    expect((await uploadScan(id)).status).toBe(409);
  });

  it('撤回後能複製成新草稿，新草稿能再用紙本送出與上傳。舊的紙本簽署登記與掃描檔原樣留著', async () => {
    const id = await sentOnPaper(DELIVERED_LONG_AGO);
    const first = (await json(await uploadScan(id))).data;
    expect((await voidContract(req('POST', { reason: '測試撤回' }), ctx(id))).status).toBe(200);

    const copied = await copy(req('POST'), ctx(id));
    expect(copied.status).toBe(201);
    const newId = (await json(copied)).data.id as string;
    expect(newId).not.toBe(id);
    expect(await contractStatus(newId)).toBe('draft');

    // 複製的新草稿還沒選簽署方式（#1137），也沒有交付日。選紙本後不受交付日擋，能直接送
    expect((await PUT(req('PUT', { signing_method: 'paper' }), ctx(newId))).status).toBe(200);
    const sent = await sendPaper(newId);
    expect(sent.status).toBe(200);
    const second = await uploadScan(newId, { file: new TextEncoder().encode('%PDF-第二份') });
    expect(second.status).toBe(201);
    expect(await signingRows()).toHaveLength(2);
    expect(Buffer.from((await getFileStore('signed-document').read(paperScanKey(kit.orgA, first.paper_signing_id) as never))!)).toEqual(Buffer.from(PDF));
  });
});

describe('補送卡住的事件', () => {
  /** 上傳後只寫資料庫的確認，不送事件：模擬提交之後、送事件之前請求中斷。 */
  async function stuck(answer: 'confirmed' | 'declined') {
    const id = await sentOnPaper(DELIVERED_LONG_AGO);
    const link = (await json(await uploadScan(id))).data.links[0];
    await withTx({ kind: 'control' }, (tx) =>
      answerConfirmation(tx, link.code, {
        answer,
        noticeVersion: PAPER_NOTICE_VERSION,
        statementVersion: answer === 'confirmed' ? PAPER_STATEMENT_VERSION : undefined,
        userAgent: 'x',
      }),
    );
    return { id, link };
  }

  it('卡住前：任務仍在簽署中，合約沒有完成，沒有任何事件', async () => {
    const { id } = await stuck('confirmed');
    expect(await contractStatus(id)).not.toBe('completed');
    expect(await rows('SELECT 1 FROM control.inbox_messages')).toEqual([]);
  });

  it('全部對方都已確認：讀狀態時補送完成事件，合約完成，回應是補送之後的狀態。再讀一次不再補送', async () => {
    const { id } = await stuck('confirmed');
    const res = await getStatus(req('GET'), ctx(id));
    expect(res.status).toBe(200);
    expect((await json(res)).data).toMatchObject({ event_resend: 'sent', task_status: 'completed', stage: 'completed' });
    expect(await contractStatus(id)).toBe('completed');
    expect((await json(await getStatus(req('GET'), ctx(id)))).data).toMatchObject({ event_resend: 'none', task_status: 'completed' });
    // 事件只處理一次
    expect(await rows('SELECT 1 FROM control.inbox_messages')).toHaveLength(1);
  });

  it('補送的事件與公開入口用相同的去重鍵：對方之後再按確認重送，簽署模組不會處理第二次', async () => {
    const { id, link } = await stuck('confirmed');
    await getStatus(req('GET'), ctx(id));
    expect(await rows('SELECT 1 FROM control.inbox_messages')).toHaveLength(1);
    // 對方之後再按一次確認：資料庫回相同的事件與去重鍵（MIL-248 的冪等），簽署模組回已收過，不會處理第二次
    const replay = await postConfirm(publicReq('POST', { noticeVersion: PAPER_NOTICE_VERSION, statementVersion: PAPER_STATEMENT_VERSION }), codeCtx(link.code));
    expect(replay.status).toBe(200);
    expect(await rows('SELECT 1 FROM control.inbox_messages')).toHaveLength(1);
    expect(await contractStatus(id)).toBe('completed');
  });

  it('有人否認：讀狀態時補送拒簽事件，合約拒簽', async () => {
    const { id } = await stuck('declined');
    const res = await getStatus(req('GET'), ctx(id));
    expect((await json(res)).data).toMatchObject({ event_resend: 'sent', task_status: 'declined', stage: 'declined' });
    expect(await contractStatus(id)).toBe('declined');
  });

  it('補送失敗不影響讀取：event_resend 是 failed，任務仍在簽署中，下次讀取再補送', async () => {
    const { id } = await stuck('confirmed');
    vi.spyOn(signing, 'ingestDirectEvent').mockRejectedValueOnce(new Error('簽署模組暫時失敗'));
    const first = await getStatus(req('GET'), ctx(id));
    expect(first.status).toBe(200);
    expect((await json(first)).data).toMatchObject({ event_resend: 'failed', task_status: 'in_progress' });
    expect(await contractStatus(id)).not.toBe('completed');
    const second = await getStatus(req('GET'), ctx(id));
    expect((await json(second)).data).toMatchObject({ event_resend: 'sent', task_status: 'completed' });
    expect(await contractStatus(id)).toBe('completed');
  });

  it('還沒有人回答：不補送任何事件', async () => {
    const id = await sentOnPaper(DELIVERED_LONG_AGO);
    await uploadScan(id);
    const spy = vi.spyOn(signing, 'ingestDirectEvent');
    expect((await json(await getStatus(req('GET'), ctx(id)))).data.event_resend).toBe('none');
    expect(spy).not.toHaveBeenCalled();
  });
});

describe('整段流程：紙本送出、上傳、對方確認、合約完成、已簽的 PDF 是掃描檔', () => {
  it('租賃自管', async () => {
    const id = await readyDraft(DELIVERED_LONG_AGO);
    expect((await sendPaper(id)).status).toBe(200);
    expect(await contractStatus(id)).not.toBe('completed');

    const uploaded = (await json(await uploadScan(id, { signedOn: '2026-11-20' }))).data;
    const code = uploaded.links[0].code as string;
    // 還沒確認：合約沒完成，已簽的 PDF 還沒有
    expect(await contractStatus(id)).not.toBe('completed');
    expect((await getSignedPdf(req('GET'), ctx(id))).status).toBe(409);

    const confirmed = await postConfirm(publicReq('POST', { noticeVersion: PAPER_NOTICE_VERSION, statementVersion: PAPER_STATEMENT_VERSION }), codeCtx(code));
    expect(confirmed.status).toBe(200);
    expect((await json(confirmed)).data).toEqual({ outcome: 'confirmed' });

    expect(await contractStatus(id)).toBe('completed');
    const status = (await statusOf(id)).data;
    expect(status).toMatchObject({ stage: 'completed', task_status: 'completed', event_resend: 'none' });
    expect(status.seats[0]).toMatchObject({ status: 'confirmed', notice_version: PAPER_NOTICE_VERSION, statement_version: PAPER_STATEMENT_VERSION });

    const signed = await getSignedPdf(req('GET'), ctx(id));
    expect(signed.status).toBe(200);
    expect(signed.headers.get('content-type')).toBe('application/pdf');
    expect(Buffer.from(await signed.arrayBuffer())).toEqual(Buffer.from(PDF));
    // 掃描檔沒有為已簽的 PDF 另外登記一份：同一個物件鍵
    expect(scanFilesOnDisk()).toEqual([uploaded.paper_signing_id]);
    // 完成後連結作廢
    expect((await getPublicScan(publicReq('GET'), codeCtx(code))).status).toBe(404);
  });

  it('對方否認：任務拒簽，合約拒簽，沒有已簽的 PDF', async () => {
    const id = await sentOnPaper(DELIVERED_LONG_AGO);
    const code = (await json(await uploadScan(id))).data.links[0].code as string;
    const declined = await postDecline(publicReq('POST', { noticeVersion: PAPER_NOTICE_VERSION, reason: '我沒簽過' }), codeCtx(code));
    expect(declined.status).toBe(200);
    expect(await contractStatus(id)).toBe('declined');
    expect((await statusOf(id)).data).toMatchObject({ stage: 'declined', task_status: 'declined' });
    expect((await getSignedPdf(req('GET'), ctx(id))).status).toBe(409);
  });
});
