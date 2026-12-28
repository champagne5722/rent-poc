// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SETTLEMENT_TEXT, settlementErrorText } from '@/lib/labels/case-settlement-labels';
import { getSettlement, recordSettlement, settlementEvidenceUrl, settlementUrl } from './settlement-api';

// 系統外結算的 API 呼叫與錯誤碼對照（MIL-243 畫面段）。

const CASE_ID = '01HZ0000000000000000000001';

const RECORD = {
  id: '01HZ0000000000000000000050',
  caseId: CASE_ID,
  method: 'external' as const,
  settledOn: '2026-11-28',
  note: '押金已退還',
  hasEvidence: true,
  evidenceName: '退款截圖.png',
  evidenceContentType: 'image/png',
  recordedAt: '2026-11-29T03:00:00.000Z',
};

function mockFetch(status: number, body: unknown) {
  const fn = vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));
  vi.stubGlobal('fetch', fn);
  return fn;
}

afterEach(() => vi.unstubAllGlobals());

describe('讀取', () => {
  it('呼叫 GET /api/cases/[id]/settlement，回紀錄與 canClose', async () => {
    const fn = mockFetch(200, { data: null, meta: { canClose: true } });
    expect(await getSettlement(CASE_ID)).toEqual({ ok: true, data: { record: null, canClose: true, unsettledReasonRequired: false, canCancelPeriods: false, cancelForOwner: false, terminationDate: null } });
    expect((fn.mock.calls[0] as unknown as [string])[0]).toBe(settlementUrl(CASE_ID));
  });

  it('已結案：回紀錄，canClose 是 false', async () => {
    mockFetch(200, { data: RECORD, meta: { canClose: false } });
    expect(await getSettlement(CASE_ID)).toEqual({ ok: true, data: { record: RECORD, canClose: false, unsettledReasonRequired: false, canCancelPeriods: false, cancelForOwner: false, terminationDate: null } });
  });

  it('押金餘額不是 0：回 unsettledReasonRequired（R2，#1038）', async () => {
    mockFetch(200, { data: null, meta: { canClose: true, unsettledReasonRequired: true, canCancelPeriods: false, terminationDate: null } });
    expect(await getSettlement(CASE_ID)).toEqual({ ok: true, data: { record: null, canClose: true, unsettledReasonRequired: true, canCancelPeriods: false, cancelForOwner: false, terminationDate: null } });
  });

  it('meta 缺漏時 canClose 當作 false', async () => {
    mockFetch(200, { data: null });
    expect(await getSettlement(CASE_ID)).toEqual({ ok: true, data: { record: null, canClose: false, unsettledReasonRequired: false, canCancelPeriods: false, cancelForOwner: false, terminationDate: null } });
  });

  it('取消應收期別：回 canCancelPeriods 與終止日（#1196）', async () => {
    const fn = mockFetch(200, { data: null, meta: { canClose: false, canCancelPeriods: true, terminationDate: '2026-12-10' } });
    expect(await getSettlement(CASE_ID)).toEqual({ ok: true, data: { record: null, canClose: false, unsettledReasonRequired: false, canCancelPeriods: true, cancelForOwner: false, terminationDate: '2026-12-10' } });
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('終止日不是 YYYY-MM-DD 時當作 null（防禦）', async () => {
    mockFetch(200, { data: null, meta: { canCancelPeriods: true, terminationDate: 'abc' } });
    expect(await getSettlement(CASE_ID)).toMatchObject({ ok: true, data: { canCancelPeriods: true, terminationDate: null } });
  });

  it('404：回 ok false，畫面不顯示這一區', async () => {
    mockFetch(404, { error: '案件不存在' });
    expect(await getSettlement(CASE_ID)).toEqual({ ok: false, status: 404 });
  });

  it('網路失敗：status 是 0', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new Error('offline'))));
    expect(await getSettlement(CASE_ID)).toEqual({ ok: false, status: 0 });
  });

  it('證明檔的下載網址', () => {
    expect(settlementEvidenceUrl(CASE_ID)).toBe(`/api/cases/${CASE_ID}/settlement/evidence`);
  });
});

describe('記錄', () => {
  it('POST multipart：直接送 FormData，不設 Content-Type', async () => {
    const fn = mockFetch(201, { data: { state: 'closed', record: RECORD, unsettledDeposit: true } });
    const body = new FormData();
    body.set('settledOn', '2026-11-28');
    body.set('note', '押金已退還');
    const result = await recordSettlement(CASE_ID, body);
    expect(result).toEqual({ ok: true, record: RECORD, unsettledDeposit: true });
    const [url, init] = fn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(settlementUrl(CASE_ID));
    expect(init.method).toBe('POST');
    expect(init.body).toBe(body);
    expect(init.headers).toBeUndefined();
  });

  it.each([
    ['wrong_state', 409],
    ['not_applicable', 409],
    ['settled_on_in_future', 422],
    ['unsettled_reason_required', 422],
  ])('錯誤碼 %s：顯示固定文字，不用伺服器訊息', async (code, status) => {
    mockFetch(status, { error: '伺服器訊息', code });
    const result = await recordSettlement(CASE_ID, new FormData());
    expect(result).toMatchObject({ ok: false, status, code, message: settlementErrorText(status, code) });
    if (!result.ok) expect(result.message).not.toBe('伺服器訊息');
  });

  it('open_subleases：回轉租案件的 ID 與總數', async () => {
    mockFetch(409, { error: '伺服器訊息', code: 'open_subleases', subleaseCaseIds: ['A1', 'B2'], total: 5 });
    const result = await recordSettlement(CASE_ID, new FormData());
    expect(result).toMatchObject({ ok: false, status: 409, code: 'open_subleases', subleases: { ids: ['A1', 'B2'], total: 5 } });
  });

  it('413：證明檔太大的固定文字', async () => {
    mockFetch(413, { error: '證明檔不得超過 5 MB' });
    expect(await recordSettlement(CASE_ID, new FormData())).toMatchObject({ ok: false, status: 413, message: '證明檔不能超過 5 MB，請換較小的檔案。' });
  });

  it('409 mandate_still_valid（屋主結案時委託仍然有效，MIL-246）：固定文字', async () => {
    mockFetch(409, { error: '委託管理仍然有效，案件由業者處理，不能結案', code: 'mandate_still_valid' });
    expect(await recordSettlement(CASE_ID, new FormData())).toMatchObject({ ok: false, status: 409, code: 'mandate_still_valid', message: '委託仍然有效，由業者照常處理。' });
  });

  it('400：顯示伺服器的檢查說明', async () => {
    mockFetch(400, { error: '備註必須是 1 到 500 字' });
    expect(await recordSettlement(CASE_ID, new FormData())).toMatchObject({ ok: false, status: 400, message: '備註必須是 1 到 500 字' });
  });

  it('網路失敗：status 0，文字說明輸入保留', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new Error('offline'))));
    const result = await recordSettlement(CASE_ID, new FormData());
    expect(result).toMatchObject({ ok: false, status: 0 });
    if (!result.ok) expect(result.message).toContain('仍保留');
  });
});

describe('文字守門', () => {
  it('固定說明文字與派工單一致', () => {
    expect(SETTLEMENT_TEXT.formNotice).toBe('押金與款項的結算在系統外完成。這裡只記錄結算日與備註，系統不經手款項。');
  });

  it('區段文字不用「押金結算單」', () => {
    const texts = Object.values(SETTLEMENT_TEXT).filter((v) => typeof v === 'string') as string[];
    expect(texts.length).toBeGreaterThan(10);
    for (const text of texts) expect(text).not.toContain('押金結算單');
    expect(SETTLEMENT_TEXT.subleasesLead(2)).not.toContain('押金結算單');
  });
});
