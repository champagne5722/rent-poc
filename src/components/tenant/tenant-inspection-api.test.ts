// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TENANT_INSPECTION_TEXT } from '@/lib/labels/tenant-inspection-labels';
import { CASE_ID, CERT_ID, MOVE_IN_ID } from './tenant-inspection-fixtures';
import { TENANT_API_ROOT, confirmInspection, submitTenantSupplement, tenantCertificateSignedPdfUrl, tenantPhotoUrl } from './tenant-inspection-api';

// 承租人端點交 API 的封裝（MIL-141 畫面段 B）：路徑都在 /api/tenant/cases，確認的錯誤文字，補充紀錄的 stance。

function mockFetch(status: number, body: unknown) {
  const fn = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));
  vi.stubGlobal('fetch', fn);
  return fn;
}

afterEach(() => vi.unstubAllGlobals());

const BASE = `/api/tenant/cases/${CASE_ID}/inspections/${MOVE_IN_ID}`;

describe('路徑', () => {
  it('根路徑是 /api/tenant/cases，不是業者端的 /api/cases', () => {
    expect(TENANT_API_ROOT).toBe('/api/tenant/cases');
  });

  it('照片與已簽點交證明的連結', () => {
    expect(tenantPhotoUrl(CASE_ID, MOVE_IN_ID, 'PH1')).toBe(`${BASE}/photos/PH1`);
    expect(tenantCertificateSignedPdfUrl(CASE_ID, CERT_ID)).toBe(`/api/tenant/cases/${CASE_ID}/inspection-certificates/${CERT_ID}/signed-pdf`);
  });
});

describe('確認', () => {
  it('POST .../confirm，不帶請求本文，回 view 與旗標', async () => {
    const fn = mockFetch(200, { data: { view: { record: { id: MOVE_IN_ID } }, alreadyConfirmed: false, completed: true, caseAdvanced: false } });
    const result = await confirmInspection(CASE_ID, MOVE_IN_ID);
    const [url, init] = fn.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${BASE}/confirm`);
    expect(init).toEqual({ method: 'POST' });
    expect(result.ok && result.data.completed).toBe(true);
  });

  it('409 invalid_transition：說紀錄現在不能確認，不套用業者端「已經送出」的說法', async () => {
    mockFetch(409, { error: '這份點交紀錄現在不能確認', code: 'invalid_transition' });
    const result = await confirmInspection(CASE_ID, MOVE_IN_ID);
    expect(result).toEqual({ ok: false, status: 409, code: 'invalid_transition', message: TENANT_INSPECTION_TEXT.confirmInvalid });
  });

  it('404：用伺服器的訊息，網路失敗時 status 是 0', async () => {
    mockFetch(404, { error: '點交紀錄不存在' });
    expect(await confirmInspection(CASE_ID, MOVE_IN_ID)).toMatchObject({ ok: false, status: 404, message: '點交紀錄不存在' });
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new Error('offline'))));
    expect(await confirmInspection(CASE_ID, MOVE_IN_ID)).toMatchObject({ ok: false, status: 0 });
  });
});

describe('補充紀錄', () => {
  const file = new File([new Uint8Array([1])], 'a.jpg', { type: 'image/jpeg' });

  it('沒有照片：JSON，帶 stance', async () => {
    const fn = mockFetch(201, { data: { supplement: {}, photos: [] } });
    await submitTenantSupplement({ caseId: CASE_ID, inspectionId: MOVE_IN_ID, body: '冷氣有異音', files: [], stance: 'disagree' });
    const [url, init] = fn.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${BASE}/supplements`);
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual({ body: '冷氣有異音', stance: 'disagree' });
  });

  it('一般補充說明帶 stance: note', async () => {
    const fn = mockFetch(201, { data: {} });
    await submitTenantSupplement({ caseId: CASE_ID, inspectionId: MOVE_IN_ID, body: 'x', files: [], stance: 'note' });
    expect(JSON.parse((fn.mock.calls[0] as unknown as [string, RequestInit])[1].body as string)).toEqual({ body: 'x', stance: 'note' });
  });

  it('有照片：multipart，欄位 body、stance、photo（可多張）', async () => {
    const fn = mockFetch(201, { data: {} });
    await submitTenantSupplement({ caseId: CASE_ID, inspectionId: MOVE_IN_ID, body: 'x', files: [file, file], stance: 'disagree' });
    const [url, init] = fn.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${BASE}/supplements`);
    const form = init.body as FormData;
    expect(form.get('body')).toBe('x');
    expect(form.get('stance')).toBe('disagree');
    expect(form.getAll('photo')).toHaveLength(2);
  });

  it('伺服器錯誤碼用業者端同一份對照：too_many_photos', async () => {
    mockFetch(400, { error: 'x', code: 'too_many_photos' });
    const result = await submitTenantSupplement({ caseId: CASE_ID, inspectionId: MOVE_IN_ID, body: 'x', files: [], stance: 'note' });
    expect(result).toMatchObject({ ok: false, status: 400, message: '補充紀錄最多 3 張照片。' });
  });
});
