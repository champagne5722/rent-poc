// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { formatRepairCost, REPAIR_ERROR_TEXT, REPAIR_TEXT, repairErrorText, REPAIR_UNAVAILABLE_ERROR } from '@/lib/labels/repair-labels';
import { checkPhotoSelection, uploadPhotos } from './photo-upload';
import { addRepairNote, createRepair, forwardRepair, listRepairs, repairPhotoUrl, saveDetails, transitionRepair, transitionRepairByOwner, uploadRepairPhoto } from './repair-api';

// 修繕紀錄的 API 呼叫、錯誤碼對照、照片批次上傳（MIL-133 畫面段）。

const CASE_ID = '01HZ0000000000000000000001';
const REPAIR_ID = '01HZ0000000000000000000020';

function mockFetch(status: number, body: unknown) {
  const fn = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));
  vi.stubGlobal('fetch', fn);
  return fn;
}

afterEach(() => vi.unstubAllGlobals());

const jpeg = (name: string, size = 10) => new File([new Uint8Array(size).fill(1)], name, { type: 'image/jpeg' });

describe('API 呼叫', () => {
  it('列表：GET，取出 data、annexRows 與 meta', async () => {
    const fn = mockFetch(200, { data: [], annexRows: [{ rowNo: 0, movableId: '01MVB0000000000000BHVEJFKE', provider: 'host', name: '冷氣', quantity: 1, repair: 'landlord', note: '' }], meta: { canManage: true, canForward: false, canOwnerHandle: false } });
    const result = await listRepairs(CASE_ID);
    expect(fn).toHaveBeenCalledWith(`/api/cases/${CASE_ID}/repairs`, undefined);
    expect(result).toEqual({ ok: true, data: { views: [], annexRows: [{ rowNo: 0, movableId: '01MVB0000000000000BHVEJFKE', provider: 'host', name: '冷氣', quantity: 1, repair: 'landlord', note: '' }], meta: { canManage: true, canForward: false, canOwnerHandle: false } } });
  });

  it('列表：伺服器沒帶 meta 時一律當成唯讀', async () => {
    mockFetch(200, { data: [] });
    expect(await listRepairs(CASE_ID)).toEqual({ ok: true, data: { views: [], annexRows: [], meta: { canManage: false, canForward: false, canOwnerHandle: false } } });
  });

  it('登錄：POST，body 原樣，回 data', async () => {
    const fn = mockFetch(201, { data: { record: { id: REPAIR_ID } } });
    const result = await createRepair(CASE_ID, { description: '漏水', channel: 'phone' });
    const [url, init] = fn.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`/api/cases/${CASE_ID}/repairs`);
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual({ description: '漏水', channel: 'phone' });
    expect(result).toEqual({ ok: true, data: { record: { id: REPAIR_ID } } });
  });

  it('儲存處理過程：PATCH', async () => {
    const fn = mockFetch(200, { data: {} });
    await saveDetails(CASE_ID, REPAIR_ID, { demandOn: '2026-11-21', demandVia: null });
    const [url, init] = fn.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`/api/cases/${CASE_ID}/repairs/${REPAIR_ID}`);
    expect(init.method).toBe('PATCH');
    expect(JSON.parse(init.body as string)).toEqual({ demandOn: '2026-11-21', demandVia: null });
  });

  it('狀態轉移：POST .../transition，三種 body', async () => {
    const fn = mockFetch(200, { data: {} });
    await transitionRepair(CASE_ID, REPAIR_ID, { type: 'start' });
    await transitionRepair(CASE_ID, REPAIR_ID, { type: 'complete', cost: 0, payer: 'lessor' });
    await transitionRepair(CASE_ID, REPAIR_ID, { type: 'cancel', reason: '重複報修' });
    const bodies = fn.mock.calls.map((c) => JSON.parse((c as unknown as [string, RequestInit])[1].body as string));
    expect(bodies).toEqual([{ type: 'start' }, { type: 'complete', cost: 0, payer: 'lessor' }, { type: 'cancel', reason: '重複報修' }]);
    expect(fn.mock.calls[0][0]).toBe(`/api/cases/${CASE_ID}/repairs/${REPAIR_ID}/transition`);
  });

  it('屋主的狀態轉移：POST /api/owner/cases/.../transition，body 與業者端相同', async () => {
    const fn = mockFetch(200, { data: {} });
    await transitionRepairByOwner(CASE_ID, REPAIR_ID, { type: 'start' });
    await transitionRepairByOwner(CASE_ID, REPAIR_ID, { type: 'complete', cost: 0, payer: 'owner' });
    expect(fn.mock.calls[0][0]).toBe(`/api/owner/cases/${CASE_ID}/repairs/${REPAIR_ID}/transition`);
    expect(fn.mock.calls.map((c) => JSON.parse((c as unknown as [string, RequestInit])[1].body as string))).toEqual([{ type: 'start' }, { type: 'complete', cost: 0, payer: 'owner' }]);
  });

  it('屋主的狀態轉移被擋下：回傳錯誤碼對應的原因', async () => {
    mockFetch(409, { error: 'x', code: 'invalid_transition' });
    const result = await transitionRepairByOwner(CASE_ID, REPAIR_ID, { type: 'start' });
    expect(result).toEqual({ ok: false, status: 409, code: 'invalid_transition', message: REPAIR_ERROR_TEXT.invalid_transition });
  });

  it('上傳照片：multipart 帶 photo，沒有說明時不帶 caption', async () => {
    const fn = mockFetch(201, { data: { id: 'PH1' } });
    await uploadRepairPhoto(CASE_ID, REPAIR_ID, jpeg('a.jpg'), ' 水龍頭 ');
    await uploadRepairPhoto(CASE_ID, REPAIR_ID, jpeg('b.jpg'), '');
    const first = (fn.mock.calls[0] as unknown as [string, RequestInit])[1].body as FormData;
    const second = (fn.mock.calls[1] as unknown as [string, RequestInit])[1].body as FormData;
    expect(first.get('caption')).toBe('水龍頭');
    expect(first.get('photo')).toBeInstanceOf(File);
    expect(second.has('caption')).toBe(false);
    expect(fn.mock.calls[0][0]).toBe(`/api/cases/${CASE_ID}/repairs/${REPAIR_ID}/photos`);
  });

  it('內部備註與轉知', async () => {
    const fn = mockFetch(201, { data: {} });
    await addRepairNote(CASE_ID, REPAIR_ID, '先估價');
    await forwardRepair(CASE_ID, { description: '電梯故障' });
    expect(fn.mock.calls[0][0]).toBe(`/api/cases/${CASE_ID}/repairs/${REPAIR_ID}/notes`);
    expect(JSON.parse((fn.mock.calls[0] as unknown as [string, RequestInit])[1].body as string)).toEqual({ body: '先估價' });
    expect(fn.mock.calls[1][0]).toBe(`/api/cases/${CASE_ID}/repair-forwards`);
  });

  it('照片網址帶案件與紀錄', () => {
    expect(repairPhotoUrl(CASE_ID, REPAIR_ID, 'PH1')).toBe(`/api/cases/${CASE_ID}/repairs/${REPAIR_ID}/photos/PH1`);
  });
});

describe('錯誤', () => {
  it('有碼的錯誤用對照文字，不用伺服器的訊息', async () => {
    mockFetch(409, { error: '伺服器訊息', code: 'immutable' });
    const result = await transitionRepair(CASE_ID, REPAIR_ID, { type: 'start' });
    expect(result).toEqual({ ok: false, status: 409, code: 'immutable', message: '已完成或已取消的修繕紀錄不能修改。' });
  });

  it('權限類的 404（沒有碼）一律顯示「目前無法操作」，分不出原因', async () => {
    mockFetch(404, { error: '修繕紀錄不存在' });
    const result = await listRepairs(CASE_ID);
    expect(result).toMatchObject({ ok: false, status: 404, code: null });
    expect(result.ok ? '' : result.message).toBe(REPAIR_UNAVAILABLE_ERROR);
    expect(REPAIR_UNAVAILABLE_ERROR).toContain('目前無法操作');
  });

  it('網路失敗：status 是 0，顯示通用文字', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new Error('offline'))));
    expect(await listRepairs(CASE_ID)).toEqual({ ok: false, status: 0, code: null, message: REPAIR_TEXT.genericError });
  });

  it('碼不認得時用伺服器的訊息，沒有訊息時用通用文字', () => {
    expect(repairErrorText('new_code', '新的訊息', 422)).toBe('新的訊息');
    expect(repairErrorText(null, undefined, 500)).toBe(REPAIR_TEXT.genericError);
    expect(repairErrorText('cost_required')).toBe(REPAIR_ERROR_TEXT.cost_required);
  });

  it('費用顯示：整數新台幣元加千分位', () => {
    expect(formatRepairCost(0)).toBe('新台幣 0 元');
    expect(formatRepairCost(1234567)).toBe('新台幣 1,234,567 元');
  });
});

describe('照片批次上傳', () => {
  it('選檔檢查：張數超過 20 張、類型不對、太大、是空的都擋下', () => {
    const files = Array.from({ length: 21 }, (_, i) => jpeg(`${i}.jpg`));
    expect(checkPhotoSelection(files)).toContain('20');
    expect(checkPhotoSelection([jpeg('a.jpg')], 20)).toContain('20');
    expect(checkPhotoSelection([new File(['x'], 'a.gif', { type: 'image/gif' })])).toContain('JPEG 與 PNG');
    expect(checkPhotoSelection([{ name: 'big.jpg', type: 'image/jpeg', size: 11 * 1024 * 1024 }])).toContain('10 MB');
    expect(checkPhotoSelection([{ name: 'e.jpg', type: 'image/jpeg', size: 0 }])).toContain('空的');
    expect(checkPhotoSelection([jpeg('a.jpg'), jpeg('b.jpg')])).toBeNull();
  });

  it('部分失敗：成功的計數，失敗的列出檔名與原因，不中斷其他張', async () => {
    let n = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        n += 1;
        return n === 2 ? new Response(JSON.stringify({ code: 'too_many', error: 'x' }), { status: 409 }) : new Response(JSON.stringify({ data: { id: `PH${n}` } }), { status: 201 });
      }),
    );
    const bad = new File(['x'], 'bad.gif', { type: 'image/gif' });
    const outcome = await uploadPhotos(CASE_ID, REPAIR_ID, [jpeg('a.jpg'), jpeg('b.jpg'), bad, jpeg('c.jpg')]);
    expect(outcome.uploaded).toBe(2);
    expect(outcome.failed.map((f) => f.file.name)).toEqual(['b.jpg', 'bad.gif']);
    expect(outcome.failed[0].message).toBe('照片張數已達上限。');
    expect(outcome.failed[1].message).toContain('JPEG 與 PNG');
  });
});
