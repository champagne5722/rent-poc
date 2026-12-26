import { NextRequest } from 'next/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { custodyLockedBy } from '@/lib/case-store/case-custodies-suite';
import { sha256Hex } from '@/lib/file-store';
import { proxyAccountEmail } from '@/lib/auth/reserved-email';
import { seedCertificateCase, type CertificateCaseVariant } from '@/lib/inspection-certificates/test-kit';
import { withTx } from '@/lib/pg/database';
import { actAs, actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import type { OrgTx } from '@/lib/pg/with-tx';
import type { OrgRole } from '@/lib/request-context';
import { GET as tenantInspections } from '../tenant/cases/[id]/inspections/route';
import { GET as hostInspections } from './[id]/inspections/route';
import { POST as postCheck } from './[id]/inspections/[inspectionId]/certificates/[certId]/check/route';
import { POST as postSend } from './[id]/inspections/[inspectionId]/certificates/[certId]/send/route';
import { GET as getExternal, POST as postExternal } from './[id]/inspections/[inspectionId]/external-completion/route';
import { GET as getScan } from './[id]/inspections/[inspectionId]/external-completion/scan/route';

// 點交證明在系統外完成的 route（MIL-254 資料段）：記錄後案件進結算中、掃描檔、權限、資料庫守門與承租人端的讀取。
// 接縫是 route handler 的 response body。連線是 PGlite 的 app_rw，RLS、觸發器與 authorize() 都生效。
// 租賃代管案件的業者要有生效的委託才能寫入（凍結規則，MIL-245），委託的設定很重，這裡只測包租與轉租。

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
beforeEach(async () => {
  await kit.reset();
  files.clear();
  actAs(kit.orgA);
});
afterEach(() => vi.restoreAllMocks());

const NOT_FOUND = { status: 404, body: JSON.stringify({ error: '案件不存在' }) };
const snap = async (res: Response) => ({ status: res.status, body: await res.text() });
const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const ctx = (id: string, inspectionId: string) => ({ params: Promise.resolve({ id, inspectionId }) });
const caseCtx = (id: string) => ({ params: Promise.resolve({ id }) });

const taipeiDay = (offsetDays = 0): string => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei' }).format(new Date(Date.now() + offsetDays * 86_400_000));
const OK_BODY = { completedOn: '2026-01-15', note: '承租人拒簽，專任管理人員已在紙本簽章' };
const jsonReq = (payload: unknown) =>
  new NextRequest('http://localhost/api/x', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
const formReq = (fields: Record<string, string>, file?: { name: string; bytes: Uint8Array; type?: string }) => {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  if (file) form.set('scan', new File([new Uint8Array(file.bytes)], file.name, { type: file.type ?? 'application/octet-stream' }));
  return new NextRequest('http://localhost/api/x', { method: 'POST', body: form });
};
const getReq = () => new NextRequest('http://localhost/api/x', { method: 'GET' });

const PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, 1, 2, 3]);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 9]);

interface Seeded {
  caseId: string;
  recordId: string;
  lessee: string;
}

async function seed(
  opts: { variant?: CertificateCaseVariant; state?: string; kind?: 'move_in' | 'move_out'; record?: 'draft' | 'pending' | 'confirmed'; landlordEmail?: string } = {},
): Promise<Seeded> {
  const seeded = await seedCertificateCase(kit, {
    ...(opts.landlordEmail ? { landlord: { name: '林屋主', email: opts.landlordEmail } } : {}),
    variant: opts.variant ?? 'sublease',
    state: opts.state ?? 'move_out',
    recordKind: opts.kind ?? 'move_out',
    record: opts.record ?? 'confirmed',
  });
  return { caseId: seeded.caseId, recordId: seeded.recordId, lessee: seeded.lessees['lessee1@example.com'] };
}

const inA = <T,>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: kit.orgA }, fn);
const caseState = (caseId: string) => inA(async (tx) => (await tx.query<{ state: string }>(`SELECT state FROM org.cases WHERE id = $1`, [caseId])).rows[0].state);
const rowsOf = (caseId: string) =>
  inA(async (tx) => (await tx.query<Record<string, any>>(`SELECT * FROM org.inspection_external_completions WHERE case_id = $1`, [caseId])).rows); // eslint-disable-line @typescript-eslint/no-explicit-any
const caseEvents = (caseId: string) =>
  inA(async (tx) => (await tx.query<{ type: string; payload: Record<string, unknown> }>(`SELECT type, payload FROM org.case_events WHERE case_id = $1 ORDER BY occurred_at, id`, [caseId])).rows);
const audits = () => inA(async (tx) => (await tx.query<{ action: string; payload: Record<string, unknown> }>(`SELECT action, payload FROM audit.events ORDER BY seq`)).rows);
const certificatesOf = (inspectionId: string) =>
  inA(async (tx) => (await tx.query<{ id: string; state: string; lapse_reason: string | null }>(`SELECT id, state, lapse_reason FROM org.inspection_certificates WHERE inspection_id = $1`, [inspectionId])).rows);

async function seedCertificate(seeded: Seeded, state: 'generated' | 'signing' | 'completed' | 'lapsed'): Promise<string> {
  const id = newUlid();
  await inA(async (tx) => {
    await tx.query(
      `INSERT INTO org.inspection_certificates (id, org_id, case_id, inspection_id, kind, content, content_sha256, generated_by_party_id)
       VALUES ($1, $2, $3, $4, 'move_out', '{"version":1}'::jsonb, $5, $6)`,
      [id, kit.orgA, seeded.caseId, seeded.recordId, 'e'.repeat(64), TEST_PARTY_ID],
    );
    if (state === 'generated') return;
    if (state === 'lapsed') {
      await tx.query(`UPDATE org.inspection_certificates SET state = 'lapsed', lapse_reason = 'declined', lapsed_at = now(), sent_at = now(), rule_id = 'x', rule_version = 1 WHERE id = $1`, [id]);
      return;
    }
    await tx.query(`UPDATE org.inspection_certificates SET state = 'signing', sent_at = now(), rule_id = 'handover_certificate.managed', rule_version = 3 WHERE id = $1`, [id]);
    if (state === 'completed') await tx.query(`UPDATE org.inspection_certificates SET state = 'completed', completed_at = now() WHERE id = $1`, [id]);
  });
  return id;
}

const asOrg = (role: OrgRole, orgId = kit.orgA) =>
  actAsContext({ kind: 'org', orgId, hasPracticeEntity: false, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role, requestId: 't' });
const asTenant = (partyId: string) => actAsContext({ kind: 'party', userId: TEST_USER_ID, partyId, requestId: 't' });

describe('POST .../external-completion 記錄後案件進結算中', () => {
  it.each(['sublease', 'master_lease'] as const)('%s 案件：寫入紀錄、案件進結算中、寫稽核', async (variant) => {
    const { caseId, recordId } = await seed({ variant });
    const res = await postExternal(jsonReq(OK_BODY), ctx(caseId, recordId));
    expect(res.status).toBe(201);
    const body = await json(res);
    expect(body.data).toMatchObject({
      state: 'settling',
      record: { caseId, inspectionId: recordId, completedOn: '2026-01-15', note: OK_BODY.note, hasScan: false, scanName: null, scanContentType: null },
    });
    expect(Object.keys(body.data.record).sort()).toEqual(['caseId', 'completedOn', 'hasScan', 'id', 'inspectionId', 'note', 'recordedAt', 'scanContentType', 'scanName']);

    expect(await caseState(caseId)).toBe('settling');
    const rows = await rowsOf(caseId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ note: OK_BODY.note, recorded_by_party_id: TEST_PARTY_ID, scan_key: null });

    // 案件事件只放固定文字，不放備註
    const events = await caseEvents(caseId);
    const advanced = events.find((e) => e.type === 'move_out_inspection_completed');
    expect(advanced?.payload).toEqual({ via: 'certificate_external' });
    expect(JSON.stringify(events)).not.toContain(OK_BODY.note);

    const log = await audits();
    const entry = log.find((a) => a.action === 'inspection_certificate.external_complete');
    expect(entry?.payload).toEqual({ case_id: caseId, inspection_id: recordId, has_scan: false });
    expect(JSON.stringify(log)).not.toContain(OK_BODY.note);
  });

  it('備註前後的空白會去掉，今天的完成日期可以，備註剛好 200 字可以', async () => {
    const { caseId, recordId } = await seed();
    const res = await postExternal(jsonReq({ completedOn: taipeiDay(), note: `  ${'字'.repeat(200)}  ` }), ctx(caseId, recordId));
    expect(res.status).toBe(201);
    expect((await rowsOf(caseId))[0].note).toBe('字'.repeat(200));
  });

  it('附 PDF 掃描檔：檔案寫進 FileStore，key 在這個組織的前綴下，雜湊對得上，稽核只放是否附檔', async () => {
    const { caseId, recordId } = await seed();
    const res = await postExternal(formReq(OK_BODY, { name: '點交證明.pdf', bytes: PDF }), ctx(caseId, recordId));
    expect(res.status).toBe(201);
    const record = (await json(res)).data.record;
    expect(record).toMatchObject({ hasScan: true, scanName: '點交證明.pdf', scanContentType: 'application/pdf' });
    const rows = await rowsOf(caseId);
    expect(rows[0].scan_key).toMatch(new RegExp(`^org/${kit.orgA}/inspection-completion/[0-9A-Z]{26}\\.pdf$`));
    expect(rows[0].scan_sha256).toBe(sha256Hex(PDF));
    expect(files.get(rows[0].scan_key)).toEqual(PDF);
    const log = await audits();
    expect(log.find((a) => a.action === 'inspection_certificate.external_complete')?.payload).toEqual({ case_id: caseId, inspection_id: recordId, has_scan: true });
    expect(JSON.stringify(log)).not.toContain('點交證明.pdf');
    expect(JSON.stringify(log)).not.toContain(rows[0].scan_key);
  });

  it('還沒送簽的證明（已產出）在同一個交易作廢，失效的證明不動', async () => {
    const seeded = await seed();
    const lapsed = await seedCertificate(seeded, 'lapsed');
    const generated = await seedCertificate(seeded, 'generated');
    expect((await postExternal(jsonReq(OK_BODY), ctx(seeded.caseId, seeded.recordId))).status).toBe(201);
    const states = Object.fromEntries((await certificatesOf(seeded.recordId)).map((c) => [c.id, c]));
    expect(states[generated]).toMatchObject({ state: 'lapsed', lapse_reason: 'discarded' });
    expect(states[lapsed]).toMatchObject({ state: 'lapsed', lapse_reason: 'declined' });
  });

  it('被拒簽失效的證明之後也能記錄（承租人一直不簽也有出口）', async () => {
    const seeded = await seed();
    await seedCertificate(seeded, 'lapsed');
    expect((await postExternal(jsonReq(OK_BODY), ctx(seeded.caseId, seeded.recordId))).status).toBe(201);
    expect(await caseState(seeded.caseId)).toBe('settling');
  });

  it('沒有任何證明也能記錄', async () => {
    const { caseId, recordId } = await seed();
    expect((await postExternal(jsonReq(OK_BODY), ctx(caseId, recordId))).status).toBe(201);
  });

  it.each([
    ['沒有完成日期', { note: '備註' }],
    ['完成日期格式錯誤', { completedOn: '2026/01/15', note: '備註' }],
    ['完成日期不存在', { completedOn: '2026-02-30', note: '備註' }],
    ['沒有備註', { completedOn: '2026-01-15' }],
    ['備註是空白', { completedOn: '2026-01-15', note: '   ' }],
    ['備註超過 200 字', { completedOn: '2026-01-15', note: '字'.repeat(201) }],
    ['備註不是字串', { completedOn: '2026-01-15', note: 5 }],
  ])('400：%s，不寫任何東西', async (_label, payload) => {
    const { caseId, recordId } = await seed();
    const res = await postExternal(jsonReq(payload), ctx(caseId, recordId));
    expect(res.status).toBe(400);
    expect(await caseState(caseId)).toBe('move_out');
    expect(await rowsOf(caseId)).toHaveLength(0);
  });

  it('完成日期晚於今天（台北日期）回 422，不寫任何東西，也不留掃描檔', async () => {
    const { caseId, recordId } = await seed();
    const res = await postExternal(formReq({ completedOn: taipeiDay(1), note: '備註' }, { name: 'a.pdf', bytes: PDF }), ctx(caseId, recordId));
    expect(res.status).toBe(422);
    expect((await json(res)).code).toBe('completed_on_in_future');
    expect(await caseState(caseId)).toBe('move_out');
    expect(await rowsOf(caseId)).toHaveLength(0);
    expect(files.size).toBe(0);
  });

  it('掃描檔不是 PDF 回 400 scan_not_pdf；檔頭是 PNG 但檔名與類型寫 PDF 也擋下', async () => {
    const { caseId, recordId } = await seed();
    const res = await postExternal(formReq(OK_BODY, { name: 'a.pdf', bytes: PNG, type: 'application/pdf' }), ctx(caseId, recordId));
    expect(res.status).toBe(400);
    expect((await json(res)).code).toBe('scan_not_pdf');
    const text = await postExternal(formReq(OK_BODY, { name: 'a.pdf', bytes: new TextEncoder().encode('hello'), type: 'application/pdf' }), ctx(caseId, recordId));
    expect(text.status).toBe(400);
    expect(await rowsOf(caseId)).toHaveLength(0);
    expect(files.size).toBe(0);
  });

  it('掃描檔超過 10 MB 回 413，剛好 10 MB 可以', async () => {
    const { caseId, recordId } = await seed();
    const big = new Uint8Array(10 * 1024 * 1024 + 1);
    big.set(PDF);
    const res = await postExternal(formReq(OK_BODY, { name: 'big.pdf', bytes: big }), ctx(caseId, recordId));
    expect(res.status).toBe(413);
    expect(files.size).toBe(0);
    const exact = new Uint8Array(10 * 1024 * 1024);
    exact.set(PDF);
    expect((await postExternal(formReq(OK_BODY, { name: 'ok.pdf', bytes: exact }), ctx(caseId, recordId))).status).toBe(201);
  });

  describe('案件與點交紀錄的事實', () => {
    it('租賃自管案件回 409 not_applicable', async () => {
      const { caseId, recordId } = await seed({ variant: 'self_managed' });
      const res = await postExternal(jsonReq(OK_BODY), ctx(caseId, recordId));
      expect({ status: res.status, code: (await json(res)).code }).toEqual({ status: 409, code: 'not_applicable' });
      expect(await rowsOf(caseId)).toHaveLength(0);
    });

    it.each(['active', 'settling', 'closed'])('案件在 %s 回 409 wrong_state，不留掃描檔', async (state) => {
      const { caseId, recordId } = await seed({ state });
      const res = await postExternal(formReq(OK_BODY, { name: 'a.pdf', bytes: PDF }), ctx(caseId, recordId));
      expect({ status: res.status, code: (await json(res)).code }).toEqual({ status: 409, code: 'wrong_state' });
      expect(await rowsOf(caseId)).toHaveLength(0);
      expect(files.size).toBe(0);
    });

    it('入住點交回 409 not_move_out', async () => {
      const { caseId, recordId } = await seed({ kind: 'move_in' });
      const res = await postExternal(jsonReq(OK_BODY), ctx(caseId, recordId));
      expect({ status: res.status, code: (await json(res)).code }).toEqual({ status: 409, code: 'not_move_out' });
    });

    it.each(['draft', 'pending'] as const)('退租點交還沒確認（%s）回 409 inspection_not_confirmed', async (record) => {
      const { caseId, recordId } = await seed({ record });
      const res = await postExternal(jsonReq(OK_BODY), ctx(caseId, recordId));
      expect({ status: res.status, code: (await json(res)).code }).toEqual({ status: 409, code: 'inspection_not_confirmed' });
    });

    it('點交紀錄不存在回 404（點交紀錄不存在）', async () => {
      const { caseId } = await seed();
      const res = await postExternal(jsonReq(OK_BODY), ctx(caseId, newUlid()));
      expect(res.status).toBe(404);
      expect((await json(res)).error).toBe('點交紀錄不存在');
    });

    it('線上的證明簽署中回 409 certificate_signing，先撤回才能記錄；撤回後（失效）就能記錄', async () => {
      const seeded = await seed();
      const id = await seedCertificate(seeded, 'signing');
      const res = await postExternal(formReq(OK_BODY, { name: 'a.pdf', bytes: PDF }), ctx(seeded.caseId, seeded.recordId));
      expect({ status: res.status, code: (await json(res)).code }).toEqual({ status: 409, code: 'certificate_signing' });
      expect(await rowsOf(seeded.caseId)).toHaveLength(0);
      expect(files.size).toBe(0);
      expect(await caseState(seeded.caseId)).toBe('move_out');
      // 撤回：簽署模組把證明標成失效（subscriber.markLapsed）
      await inA((tx) => tx.query(`UPDATE org.inspection_certificates SET state = 'lapsed', lapse_reason = 'voided', lapsed_at = now() WHERE id = $1`, [id]));
      expect((await postExternal(jsonReq(OK_BODY), ctx(seeded.caseId, seeded.recordId))).status).toBe(201);
    });

    it('線上的證明已經簽完回 409 certificate_completed', async () => {
      const seeded = await seed();
      await seedCertificate(seeded, 'completed');
      const res = await postExternal(jsonReq(OK_BODY), ctx(seeded.caseId, seeded.recordId));
      expect({ status: res.status, code: (await json(res)).code }).toEqual({ status: 409, code: 'certificate_completed' });
    });

    it('記錄過之後再記錄：案件已在結算中，回 409 wrong_state，紀錄還是一筆', async () => {
      const { caseId, recordId } = await seed();
      expect((await postExternal(jsonReq(OK_BODY), ctx(caseId, recordId))).status).toBe(201);
      const again = await postExternal(jsonReq({ ...OK_BODY, note: '再記一次' }), ctx(caseId, recordId));
      expect({ status: again.status, code: (await json(again)).code }).toEqual({ status: 409, code: 'wrong_state' });
      expect(await rowsOf(caseId)).toHaveLength(1);
    });
  });

  describe('權限：只有主辦組織的 admin 與 staff', () => {
    it('staff 可以', async () => {
      const { caseId, recordId } = await seed();
      asOrg('staff');
      expect((await postExternal(jsonReq(OK_BODY), ctx(caseId, recordId))).status).toBe(201);
    });

    it('viewer 回應與案件不存在逐位元相同，不寫任何東西', async () => {
      const { caseId, recordId } = await seed();
      asOrg('viewer');
      expect(await snap(await postExternal(jsonReq(OK_BODY), ctx(caseId, recordId)))).toEqual(NOT_FOUND);
      expect(await rowsOf(caseId)).toHaveLength(0);
      expect(await caseState(caseId)).toBe('move_out');
    });

    it('承租人（個人身分）、別的組織的管理員、不存在的案件，回應逐位元相同', async () => {
      const { caseId, recordId, lessee } = await seed();
      asTenant(lessee);
      expect(await snap(await postExternal(jsonReq(OK_BODY), ctx(caseId, recordId)))).toEqual(NOT_FOUND);
      asOrg('admin', kit.orgB);
      expect(await snap(await postExternal(jsonReq(OK_BODY), ctx(caseId, recordId)))).toEqual(NOT_FOUND);
      actAs(kit.orgA);
      expect(await snap(await postExternal(jsonReq(OK_BODY), ctx(newUlid(), recordId)))).toEqual(NOT_FOUND);
      expect(await snap(await postExternal(jsonReq(OK_BODY), ctx('not-an-id', recordId)))).toEqual(NOT_FOUND);
      expect(await rowsOf(caseId)).toHaveLength(0);
    });

    it('沒有權限時不寫掃描檔', async () => {
      const { caseId, recordId } = await seed();
      asOrg('viewer');
      await postExternal(formReq(OK_BODY, { name: 'a.pdf', bytes: PDF }), ctx(caseId, recordId));
      expect(files.size).toBe(0);
    });
  });
});

describe('GET .../external-completion 主辦組織讀記錄全文', () => {
  it('還沒記錄：data 是 null，meta.canRecord 是 true', async () => {
    const { caseId, recordId } = await seed();
    const body = await json(await getExternal(getReq(), ctx(caseId, recordId)));
    expect(body).toEqual({ data: null, meta: { canRecord: true, blocker: null } });
  });

  it('記錄之後：data 有備註與掃描檔資訊，meta.canRecord 是 false，blocker 是 wrong_state', async () => {
    const { caseId, recordId } = await seed();
    await postExternal(formReq(OK_BODY, { name: 'a.pdf', bytes: PDF }), ctx(caseId, recordId));
    const body = await json(await getExternal(getReq(), ctx(caseId, recordId)));
    expect(body.data).toMatchObject({ caseId, inspectionId: recordId, completedOn: '2026-01-15', note: OK_BODY.note, hasScan: true, scanName: 'a.pdf' });
    expect(body.meta).toEqual({ canRecord: false, blocker: 'wrong_state' });
  });

  it('證明簽署中：canRecord 是 false，blocker 是 certificate_signing，畫面據此顯示「請先撤回」', async () => {
    const seeded = await seed();
    await seedCertificate(seeded, 'signing');
    const body = await json(await getExternal(getReq(), ctx(seeded.caseId, seeded.recordId)));
    expect(body.meta).toEqual({ canRecord: false, blocker: 'certificate_signing' });
  });

  it('viewer 讀得到，但 canRecord 是 false，blocker 是 null', async () => {
    const { caseId, recordId } = await seed();
    asOrg('viewer');
    const body = await json(await getExternal(getReq(), ctx(caseId, recordId)));
    expect(body).toEqual({ data: null, meta: { canRecord: false, blocker: null } });
  });

  it('租賃自管案件的 blocker 是 not_applicable', async () => {
    const { caseId, recordId } = await seed({ variant: 'self_managed' });
    expect((await json(await getExternal(getReq(), ctx(caseId, recordId)))).meta).toEqual({ canRecord: false, blocker: 'not_applicable' });
  });

  it('承租人與別的組織回應與案件不存在逐位元相同，讀不到備註', async () => {
    const { caseId, recordId, lessee } = await seed();
    await postExternal(jsonReq(OK_BODY), ctx(caseId, recordId));
    asTenant(lessee);
    expect(await snap(await getExternal(getReq(), ctx(caseId, recordId)))).toEqual(NOT_FOUND);
    asOrg('admin', kit.orgB);
    expect(await snap(await getExternal(getReq(), ctx(caseId, recordId)))).toEqual(NOT_FOUND);
  });
});

describe('GET .../external-completion/scan 下載掃描檔', () => {
  it('主辦組織的成員（含 viewer）讀得到，讀檔前寫稽核，標頭禁止快取與猜類型', async () => {
    const { caseId, recordId } = await seed();
    await postExternal(formReq(OK_BODY, { name: '點交證明.pdf', bytes: PDF }), ctx(caseId, recordId));
    for (const role of ['admin', 'viewer'] as const) {
      asOrg(role);
      // 每次下載都寫稽核，所以和寫入一樣先鎖住經手紀錄（#1594）
      const lockedBy = () => kit.asOwner((db) => db.transaction((t) => custodyLockedBy((sql, params) => t.query(sql, params), kit.orgA, caseId)));
      const before = await lockedBy();
      const res = await getScan(getReq(), ctx(caseId, recordId));
      expect(await lockedBy()).not.toBe(before);
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe('application/pdf');
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      expect(res.headers.get('cache-control')).toBe('private, no-store');
      expect(new Uint8Array(await res.arrayBuffer())).toEqual(PDF);
    }
    const reads = (await audits()).filter((a) => a.action === 'inspection_certificate.external_scan_read');
    expect(reads).toHaveLength(2);
    expect(reads[0].payload).toEqual({ case_id: caseId, inspection_id: recordId });
  });

  it('沒有掃描檔回 404 no_scan，不寫讀取稽核', async () => {
    const { caseId, recordId } = await seed();
    await postExternal(jsonReq(OK_BODY), ctx(caseId, recordId));
    const res = await getScan(getReq(), ctx(caseId, recordId));
    expect({ status: res.status, code: (await json(res)).code }).toEqual({ status: 404, code: 'no_scan' });
    expect((await audits()).filter((a) => a.action === 'inspection_certificate.external_scan_read')).toHaveLength(0);
  });

  it('檔案遺失回 404 file_missing，內容被換掉回 409 file_corrupted', async () => {
    const { caseId, recordId } = await seed();
    await postExternal(formReq(OK_BODY, { name: 'a.pdf', bytes: PDF }), ctx(caseId, recordId));
    const [key] = [...files.keys()];
    files.set(key, new Uint8Array([1, 2, 3]));
    const corrupted = await getScan(getReq(), ctx(caseId, recordId));
    expect({ status: corrupted.status, code: (await json(corrupted)).code }).toEqual({ status: 409, code: 'file_corrupted' });
    files.delete(key);
    const missing = await getScan(getReq(), ctx(caseId, recordId));
    expect({ status: missing.status, code: (await json(missing)).code }).toEqual({ status: 404, code: 'file_missing' });
  });

  it('承租人與別的組織回應與案件不存在逐位元相同，不寫讀取稽核', async () => {
    const { caseId, recordId, lessee } = await seed();
    await postExternal(formReq(OK_BODY, { name: 'a.pdf', bytes: PDF }), ctx(caseId, recordId));
    asTenant(lessee);
    expect(await snap(await getScan(getReq(), ctx(caseId, recordId)))).toEqual(NOT_FOUND);
    asOrg('admin', kit.orgB);
    expect(await snap(await getScan(getReq(), ctx(caseId, recordId)))).toEqual(NOT_FOUND);
    expect((await audits()).filter((a) => a.action === 'inspection_certificate.external_scan_read')).toHaveLength(0);
  });
});

describe('承租人與出租人讀點交資料：多一個欄位，沒有備註與掃描檔', () => {
  it('承租人：certificateExternalCompletion 只有完成日期與記錄時間', async () => {
    const { caseId, recordId, lessee } = await seed();
    asTenant(lessee);
    const before = await json(await tenantInspections(getReq(), caseCtx(caseId)));
    expect(before.data[0].certificateExternalCompletion).toBeNull();

    actAs(kit.orgA);
    await postExternal(formReq(OK_BODY, { name: '點交證明.pdf', bytes: PDF }), ctx(caseId, recordId));

    asTenant(lessee);
    const res = await tenantInspections(getReq(), caseCtx(caseId));
    const text = await res.clone().text();
    const body = await json(res);
    expect(body.data[0].certificateExternalCompletion).toEqual({ completedOn: '2026-01-15', recordedAt: expect.any(String) });
    for (const secret of [OK_BODY.note, '點交證明.pdf', 'inspection-completion']) expect(text).not.toContain(secret);
  });

  it('主辦組織的點交列表也帶這個欄位', async () => {
    const { caseId, recordId } = await seed();
    await postExternal(jsonReq(OK_BODY), ctx(caseId, recordId));
    const body = await json(await hostInspections(getReq(), caseCtx(caseId)));
    expect(body.data[0].certificateExternalCompletion).toEqual({ completedOn: '2026-01-15', recordedAt: expect.any(String) });
  });
});

describe('屋主是代辦帳號（MIL-258 資料段二）：點交證明不能線上送簽，記錄系統外完成是出口', () => {
  const certCtx = (caseId: string, inspectionId: string, certId: string) => ({ params: Promise.resolve({ id: caseId, inspectionId, certId }) });
  const PROXY_CODE = 'proxy_owner_online_sign_unavailable';

  it('包租案件（屋主是出租人）：送簽前檢查與送簽都列出固定的原因，不建立簽署任務', async () => {
    const seeded = await seed({ variant: 'master_lease', landlordEmail: proxyAccountEmail(newUlid()) });
    const certId = await seedCertificate(seeded, 'generated');
    const checked = await json(await postCheck(jsonReq({}), certCtx(seeded.caseId, seeded.recordId, certId)));
    expect(checked.data.ok).toBe(false);
    expect(checked.data.reasons).toContainEqual({ code: PROXY_CODE, message: '這位屋主沒有帳號，請改用紙本簽署' });
    const sent = await postSend(jsonReq({}), certCtx(seeded.caseId, seeded.recordId, certId));
    expect(sent.status).toBe(400);
    expect((await json(sent)).reasons).toContainEqual({ code: PROXY_CODE, message: '這位屋主沒有帳號，請改用紙本簽署' });
    expect((await certificatesOf(seeded.recordId)).map((c) => c.state)).toEqual(['generated']);
  });

  it('對照：出租人是真的 email，原因清單沒有這個碼', async () => {
    const seeded = await seed({ variant: 'master_lease' });
    const certId = await seedCertificate(seeded, 'generated');
    const checked = await json(await postCheck(jsonReq({}), certCtx(seeded.caseId, seeded.recordId, certId)));
    expect(checked.data.reasons.map((r: { code: string }) => r.code)).not.toContain(PROXY_CODE);
  });

  it('出口：業者記錄系統外完成之後，案件進結算中，還沒送簽的證明作廢', async () => {
    const seeded = await seed({ variant: 'master_lease', landlordEmail: proxyAccountEmail(newUlid()) });
    const certId = await seedCertificate(seeded, 'generated');
    expect((await postExternal(jsonReq(OK_BODY), ctx(seeded.caseId, seeded.recordId))).status).toBe(201);
    expect(await caseState(seeded.caseId)).toBe('settling');
    expect((await certificatesOf(seeded.recordId)).find((c) => c.id === certId)).toMatchObject({ state: 'lapsed', lapse_reason: 'discarded' });
  });
});
