// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { INSPECTION_ERROR_TEXT, INSPECTION_TEXT, createBlockedCode, inspectionErrorText } from '@/lib/labels/inspection-labels';
import { addSupplement, confirmOnSite, createMoveIn, listInspections, photoUrl, saveDraft, submitInspection, uploadDraftPhoto } from './inspection-api';
import { checkPhotoFile, PHOTO_MAX_BYTES } from './photo-check';
import { tenantConfirmationRows } from './confirmation-status';

// 入住點交的 API 呼叫、錯誤碼對照、照片檢查、承租人確認狀態（MIL-135 畫面段）。

const CASE_ID = '01HZ0000000000000000000001';
const REC_ID = '01HZ0000000000000000000010';

function mockFetch(status: number, body: unknown) {
  const fn = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));
  vi.stubGlobal('fetch', fn);
  return fn;
}

afterEach(() => vi.unstubAllGlobals());

describe('API 呼叫', () => {
  it('列出：GET /api/cases/[id]/inspections，回 data', async () => {
    const fn = mockFetch(200, { data: [] });
    expect(await listInspections(CASE_ID)).toEqual({ ok: true, data: [] });
    expect(fn).toHaveBeenCalledWith(`/api/cases/${CASE_ID}/inspections`, undefined);
  });

  it('建立：POST，body 是 { kind: move_in }', async () => {
    const fn = mockFetch(201, { data: { record: { id: REC_ID } } });
    await createMoveIn(CASE_ID);
    const [url, init] = fn.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`/api/cases/${CASE_ID}/inspections`);
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual({ kind: 'move_in' });
  });

  it('存草稿：PATCH，body 是 patch 原樣', async () => {
    const fn = mockFetch(200, { data: {} });
    await saveDraft(CASE_ID, REC_ID, { note: 'x' });
    const [url, init] = fn.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`/api/cases/${CASE_ID}/inspections/${REC_ID}`);
    expect(init.method).toBe('PATCH');
    expect(JSON.parse(init.body as string)).toEqual({ note: 'x' });
  });

  it('現場確認：POST .../on-site-confirm，body 帶 partyId，回 view 與是否完成', async () => {
    const fn = mockFetch(200, { data: { view: { record: { id: REC_ID } }, alreadyConfirmed: false, completed: true, caseAdvanced: false } });
    const result = await confirmOnSite(CASE_ID, REC_ID, 'P1');
    const [url, init] = fn.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`/api/cases/${CASE_ID}/inspections/${REC_ID}/on-site-confirm`);
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual({ partyId: 'P1' });
    expect(result).toMatchObject({ ok: true, data: { completed: true, caseAdvanced: false } });
  });

  it('現場確認失敗：不是承租人、要指定承租人，各寫一句人話', async () => {
    mockFetch(400, { error: 'x', code: 'not_a_lessee' });
    expect(await confirmOnSite(CASE_ID, REC_ID, 'P1')).toMatchObject({ ok: false, status: 400, message: INSPECTION_ERROR_TEXT.not_a_lessee });
    mockFetch(400, { error: 'x', code: 'party_required' });
    expect(await confirmOnSite(CASE_ID, REC_ID, 'P1')).toMatchObject({ ok: false, message: INSPECTION_ERROR_TEXT.party_required });
  });

  it('送出：POST .../submit', async () => {
    const fn = mockFetch(200, { data: {} });
    await submitInspection(CASE_ID, REC_ID);
    expect(fn.mock.calls[0][0]).toBe(`/api/cases/${CASE_ID}/inspections/${REC_ID}/submit`);
  });

  it('上傳照片：multipart 帶 photo、rowNo、caption，沒有說明時不帶 caption', async () => {
    const fn = mockFetch(201, { data: {} });
    const file = new File([new Uint8Array([1])], 'a.jpg', { type: 'image/jpeg' });
    await uploadDraftPhoto(CASE_ID, REC_ID, file, { rowNo: 2, caption: ' 冷氣 ' });
    await uploadDraftPhoto(CASE_ID, REC_ID, file, { rowNo: null, caption: '' });
    const first = (fn.mock.calls[0] as unknown as [string, RequestInit])[1].body as FormData;
    const second = (fn.mock.calls[1] as unknown as [string, RequestInit])[1].body as FormData;
    expect(first.get('rowNo')).toBe('2');
    expect(first.get('caption')).toBe('冷氣');
    expect(second.has('rowNo')).toBe(false);
    expect(second.has('caption')).toBe(false);
  });

  it('補充紀錄：沒有照片送 JSON，有照片送 multipart', async () => {
    const fn = mockFetch(201, { data: {} });
    await addSupplement(CASE_ID, REC_ID, '說明', []);
    const json = (fn.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect(JSON.parse(json.body as string)).toEqual({ body: '說明' });
    const file = new File([new Uint8Array([1])], 'a.png', { type: 'image/png' });
    await addSupplement(CASE_ID, REC_ID, '說明', [file, file]);
    const multi = (fn.mock.calls[1] as unknown as [string, RequestInit])[1].body as FormData;
    expect(multi.get('body')).toBe('說明');
    expect(multi.getAll('photo')).toHaveLength(2);
  });

  it('錯誤碼對照成文字，不直接顯示碼', async () => {
    mockFetch(409, { error: '案件必須在生效中，才能建立入住點交', code: 'wrong_state' });
    const result = await createMoveIn(CASE_ID);
    expect(result).toEqual({ ok: false, status: 409, code: 'wrong_state', message: INSPECTION_ERROR_TEXT.wrong_state });
  });

  it('沒有碼的錯誤用伺服器訊息，連訊息都沒有用通用文字', async () => {
    mockFetch(404, { error: '案件不存在' });
    expect(await listInspections(CASE_ID)).toMatchObject({ ok: false, status: 404, code: null, message: '案件不存在' });
    mockFetch(500, {});
    expect(await listInspections(CASE_ID)).toMatchObject({ ok: false, status: 500, message: INSPECTION_TEXT.genericError });
  });

  it('網路失敗回 status 0，不丟例外', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('offline'))));
    expect(await listInspections(CASE_ID)).toMatchObject({ ok: false, status: 0 });
  });

  it('照片網址帶案件與點交紀錄', () => {
    expect(photoUrl(CASE_ID, REC_ID, 'PH1')).toBe(`/api/cases/${CASE_ID}/inspections/${REC_ID}/photos/PH1`);
  });
});

describe('錯誤碼文字', () => {
  const CODES = [
    'already_exists',
    'wrong_state',
    'no_completed_contract',
    'not_applicable',
    'kind_not_supported',
    'equipment_too_large',
    'immutable_use_supplement',
    'unknown_row',
    'incomplete',
    'invalid_transition',
    'no_lessee',
    'record_is_draft',
    'too_many',
    'too_many_photos',
  ];

  it('資料段回的每一個錯誤碼都有對應的文字', () => {
    for (const code of CODES) expect(INSPECTION_ERROR_TEXT[code], code).toBeTruthy();
  });

  it('文字不含碼本身，也不含「視為」', () => {
    for (const code of CODES) {
      expect(INSPECTION_ERROR_TEXT[code]).not.toContain(code);
      expect(INSPECTION_ERROR_TEXT[code]).not.toContain('視為');
    }
  });

  it('inspectionErrorText 的優先順序：碼、伺服器訊息、通用文字', () => {
    expect(inspectionErrorText('no_lessee', 'x')).toBe(INSPECTION_ERROR_TEXT.no_lessee);
    expect(inspectionErrorText('unknown_code', '伺服器說的')).toBe('伺服器說的');
    expect(inspectionErrorText(null, '')).toBe(INSPECTION_TEXT.genericError);
  });
});

describe('createBlockedCode', () => {
  it('委託管理案件不適用，不論狀態', () => {
    expect(createBlockedCode('management', 'active')).toBe('not_applicable');
  });

  it('租賃、包租、轉租案件只有生效中能建立', () => {
    for (const kind of ['lease', 'master_lease', 'sublease']) {
      expect(createBlockedCode(kind, 'active')).toBeNull();
      expect(createBlockedCode(kind, 'draft')).toBe('wrong_state');
      expect(createBlockedCode(kind, 'signing')).toBe('wrong_state');
      expect(createBlockedCode(kind, 'move_out')).toBe('wrong_state');
    }
  });
});

describe('checkPhotoFile', () => {
  it('接受 JPEG 與 PNG', () => {
    expect(checkPhotoFile({ type: 'image/jpeg', size: 100 })).toBeNull();
    expect(checkPhotoFile({ type: 'image/png', size: PHOTO_MAX_BYTES })).toBeNull();
  });

  it('拒絕其他類型、空檔與超過 10 MB', () => {
    expect(checkPhotoFile({ type: 'image/gif', size: 100 })).toContain('JPEG 與 PNG');
    expect(checkPhotoFile({ type: 'image/jpeg', size: 0 })).toContain('空');
    expect(checkPhotoFile({ type: 'image/jpeg', size: PHOTO_MAX_BYTES + 1 })).toContain('10 MB');
  });
});

describe('tenantConfirmationRows', () => {
  const members = [
    { partyId: 'A', displayName: '王承租', relation: 'lessee' as const, validUntil: null },
    { partyId: 'B', displayName: '林共同', relation: 'co_lessee' as const, validUntil: null },
    { partyId: 'C', displayName: '陳出租', relation: 'lessor' as const, validUntil: null },
    { partyId: 'D', displayName: '舊承租', relation: 'co_lessee' as const, validUntil: '2026-11-01T00:00:00.000Z' },
  ];

  it('只列有效的承租人與共同承租人，尚未確認的 confirmedAt 是 null', () => {
    const rows = tenantConfirmationRows(members, [{ partyId: 'A', partyName: '王承租', relation: 'lessee', confirmedAt: '2026-11-29T02:00:00.000Z', method: 'link', recordedByName: null }]);
    expect(rows.map((r) => [r.name, r.confirmedAt])).toEqual([
      ['王承租', '2026-11-29T02:00:00.000Z'],
      ['林共同', null],
    ]);
  });

  it('已確認但不在目前成員裡的人仍然列出', () => {
    const rows = tenantConfirmationRows([], [{ partyId: 'Z', partyName: '前承租人', relation: 'lessee', confirmedAt: '2026-11-29T02:00:00.000Z', method: 'link', recordedByName: null }]);
    expect(rows).toHaveLength(1);
    expect(rows[0].name).toBe('前承租人');
  });
});
