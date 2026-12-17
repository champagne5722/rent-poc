// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TENANT_REPAIR_TEXT, tenantRepairErrorText } from '@/lib/labels/tenant-repair-labels';
import { listTenantRepairs, reportTenantRepair, tenantRepairPhotoUrl } from './tenant-repair-api';
import { checkTenantPhotos, emptyTenantReportForm, validateTenantReport, visibleErrors, type TenantReportField } from './tenant-repair-form';

// 承租人端修繕的 API 呼叫、錯誤文字與表單驗證（MIL-141）。

const CASE_ID = '01HZ0000000000000000000001';
const REPAIR_ID = '01HZ0000000000000000000020';

function mockFetch(status: number, body: unknown) {
  const fn = vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));
  vi.stubGlobal('fetch', fn);
  return fn;
}

afterEach(() => vi.unstubAllGlobals());

const jpeg = (name: string, size = 10) => new File([new Uint8Array(size).fill(1)], name, { type: 'image/jpeg' });

describe('API 呼叫', () => {
  it('列表：GET /api/tenant/cases/[id]/repairs，取出 data', async () => {
    const fn = mockFetch(200, { data: [{ record: { id: REPAIR_ID } }] });
    const result = await listTenantRepairs(CASE_ID);
    expect(fn).toHaveBeenCalledWith(`/api/tenant/cases/${CASE_ID}/repairs`, undefined);
    expect(result).toEqual({ ok: true, data: [{ record: { id: REPAIR_ID } }] });
  });

  it('列表失敗：404 與網路失敗都用固定的「無法讀取」', async () => {
    mockFetch(404, { error: '案件不存在' });
    expect(await listTenantRepairs(CASE_ID)).toEqual({ ok: false, status: 404, code: null, message: TENANT_REPAIR_TEXT.loadFailed });
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new Error('offline'))));
    expect(await listTenantRepairs(CASE_ID)).toEqual({ ok: false, status: 0, code: null, message: TENANT_REPAIR_TEXT.genericError });
  });

  it('報修：POST multipart，只有 description、location、annexRowNo 與 photo，沒有報修人、管道、報修日', async () => {
    const fn = mockFetch(201, { data: { record: { id: REPAIR_ID } } });
    const a = jpeg('a.jpg');
    const b = jpeg('b.jpg');
    const result = await reportTenantRepair(CASE_ID, { description: '  浴室漏水  ', location: ' 浴室 ', annexRowNo: '0', photos: [a, b] });
    const [url, init] = fn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`/api/tenant/cases/${CASE_ID}/repairs`);
    expect(init.method).toBe('POST');
    expect(init.headers).toBeUndefined();
    const form = init.body as FormData;
    expect([...new Set([...form.keys()])].sort()).toEqual(['annexRowNo', 'description', 'location', 'photo']);
    expect(form.get('description')).toBe('浴室漏水');
    expect(form.get('location')).toBe('浴室');
    expect(form.getAll('photo')).toHaveLength(2);
    expect(result).toEqual({ ok: true, data: { record: { id: REPAIR_ID } } });
  });

  it('報修：沒填的部位與沒選的設備不送', async () => {
    const fn = mockFetch(201, { data: {} });
    await reportTenantRepair(CASE_ID, { description: '漏水', location: '  ', annexRowNo: '', photos: [] });
    const form = (fn.mock.calls[0] as unknown as [string, RequestInit])[1].body as FormData;
    expect([...form.keys()]).toEqual(['description']);
  });

  it('照片網址帶案件、修繕紀錄與照片', () => {
    expect(tenantRepairPhotoUrl(CASE_ID, REPAIR_ID, 'PH1')).toBe(`/api/tenant/cases/${CASE_ID}/repairs/${REPAIR_ID}/photos/PH1`);
  });
});

describe('拒絕的固定文字', () => {
  it('403、404、409 都寫「現在不能報修」，不透露原因', async () => {
    for (const status of [403, 404, 409]) {
      mockFetch(status, { error: '案件已結案，不能新增', code: 'closed' });
      const result = await reportTenantRepair(CASE_ID, { description: '漏水', location: '', annexRowNo: '', photos: [] });
      expect(result).toMatchObject({ ok: false, status, message: TENANT_REPAIR_TEXT.rejected });
    }
  });

  it('400 與 413 用伺服器寫明修正方法的訊息，沒有訊息時用通用文字', () => {
    expect(tenantRepairErrorText(400, null, '報修內容必須填寫')).toBe('報修內容必須填寫');
    expect(tenantRepairErrorText(413, null, '照片不得超過 10 MB')).toBe('照片不得超過 10 MB');
    expect(tenantRepairErrorText(400, null)).toBe(TENANT_REPAIR_TEXT.genericError);
    expect(tenantRepairErrorText(500, null, '內部錯誤的細節')).toBe(TENANT_REPAIR_TEXT.genericError);
  });

  it('對應設備的列不存在時請使用者重新整理，不顯示欄位代號', () => {
    expect(tenantRepairErrorText(400, 'unknown_annex_row', 'annexRowNo 必須是列序號')).toBe(TENANT_REPAIR_TEXT.annexRowGone);
  });

  it('too_many_photos 寫照片上限', () => {
    expect(tenantRepairErrorText(400, 'too_many_photos', '報修最多 3 張照片')).toBe(TENANT_REPAIR_TEXT.tooManyPhotos);
    expect(TENANT_REPAIR_TEXT.tooManyPhotos).toContain('3 張');
  });
});

describe('表單驗證', () => {
  it('報修內容必填，空白與全空格都算沒填', () => {
    expect(validateTenantReport(emptyTenantReportForm()).description).toBe(TENANT_REPAIR_TEXT.descriptionRequired);
    expect(validateTenantReport({ description: '   ', location: '', annexRowNo: '' }).description).toBe(TENANT_REPAIR_TEXT.descriptionRequired);
    expect(validateTenantReport({ description: '漏水', location: '', annexRowNo: '' })).toEqual({});
  });

  it('長度上限：內容 2000 字，部位 100 字', () => {
    expect(validateTenantReport({ description: '字'.repeat(2000), location: '', annexRowNo: '' })).toEqual({});
    expect(validateTenantReport({ description: '字'.repeat(2001), location: '', annexRowNo: '' }).description).toContain('2000');
    expect(validateTenantReport({ description: '漏水', location: '字'.repeat(101), annexRowNo: '' }).location).toContain('100');
  });

  it('錯誤在離開欄位或送出後才顯示（F8）', () => {
    const errors = validateTenantReport(emptyTenantReportForm());
    const none = new Set<TenantReportField>();
    expect(visibleErrors(errors, none, false)).toEqual({});
    expect(visibleErrors(errors, new Set<TenantReportField>(['description']), false)).toEqual({ description: TENANT_REPAIR_TEXT.descriptionRequired });
    expect(visibleErrors(errors, none, true)).toEqual(errors);
  });

  it('照片：最多 3 張，超過時寫上限', () => {
    expect(checkTenantPhotos([jpeg('1.jpg'), jpeg('2.jpg'), jpeg('3.jpg')])).toBeNull();
    expect(checkTenantPhotos([jpeg('1.jpg'), jpeg('2.jpg'), jpeg('3.jpg'), jpeg('4.jpg')])).toBe(TENANT_REPAIR_TEXT.tooManyPhotos);
  });

  it('照片：只收 JPEG 與 PNG，每張 10 MB 以內，錯誤帶檔名', () => {
    expect(checkTenantPhotos([new File(['x'], 'a.gif', { type: 'image/gif' })])).toBe('a.gif：照片只收 JPEG 與 PNG');
    expect(checkTenantPhotos([jpeg('big.jpg', 10 * 1024 * 1024 + 1)])).toBe('big.jpg：照片不得超過 10 MB');
    expect(checkTenantPhotos([])).toBeNull();
  });
});
