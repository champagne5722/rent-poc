// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EXTERNAL_COMPLETION_ERROR_TEXT, EXTERNAL_COMPLETION_TEXT, externalCompletionErrorText } from '@/lib/labels/inspection-external-completion-labels';
import { externalCompletionScanUrl, externalCompletionUrl, getExternalCompletion, recordExternalCompletion } from './external-completion-api';

// 點交證明在系統外完成的 API 呼叫與錯誤碼對照（MIL-254 畫面段）。

const CASE_ID = '01HZ0000000000000000000001';
const REC_ID = '01HZ0000000000000000000010';

const RECORD = {
  id: '01HZ0000000000000000000060',
  caseId: CASE_ID,
  inspectionId: REC_ID,
  completedOn: '2026-11-28',
  note: '紙本已簽',
  hasScan: false,
  scanName: null,
  scanContentType: null,
  recordedAt: '2026-11-29T03:00:00.000Z',
};

function mockFetch(status: number, body: unknown) {
  const fn = vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));
  vi.stubGlobal('fetch', fn);
  return fn;
}

afterEach(() => vi.unstubAllGlobals());

describe('網址', () => {
  it('記錄與掃描檔的路徑', () => {
    expect(externalCompletionUrl(CASE_ID, REC_ID)).toBe(`/api/cases/${CASE_ID}/inspections/${REC_ID}/external-completion`);
    expect(externalCompletionScanUrl(CASE_ID, REC_ID)).toBe(`/api/cases/${CASE_ID}/inspections/${REC_ID}/external-completion/scan`);
  });
});

describe('讀取', () => {
  it('呼叫 GET，回記錄、canRecord 與 blocker', async () => {
    const fn = mockFetch(200, { data: null, meta: { canRecord: true, blocker: null } });
    expect(await getExternalCompletion(CASE_ID, REC_ID)).toEqual({ ok: true, data: { record: null, canRecord: true, blocker: null } });
    expect((fn.mock.calls[0] as unknown as [string])[0]).toBe(externalCompletionUrl(CASE_ID, REC_ID));
  });

  it('簽署中：canRecord 是 false，blocker 是 certificate_signing', async () => {
    mockFetch(200, { data: null, meta: { canRecord: false, blocker: 'certificate_signing' } });
    expect(await getExternalCompletion(CASE_ID, REC_ID)).toEqual({ ok: true, data: { record: null, canRecord: false, blocker: 'certificate_signing' } });
  });

  it('已記錄：回全文', async () => {
    mockFetch(200, { data: RECORD, meta: { canRecord: false, blocker: 'wrong_state' } });
    expect(await getExternalCompletion(CASE_ID, REC_ID)).toEqual({ ok: true, data: { record: RECORD, canRecord: false, blocker: 'wrong_state' } });
  });

  it('404 與網路失敗回 ok: false', async () => {
    mockFetch(404, { error: '找不到' });
    expect(await getExternalCompletion(CASE_ID, REC_ID)).toEqual({ ok: false, status: 404 });
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new Error('offline'))));
    expect(await getExternalCompletion(CASE_ID, REC_ID)).toEqual({ ok: false, status: 0 });
  });
});

describe('記錄', () => {
  it('以 multipart POST，不設 Content-Type', async () => {
    const fn = mockFetch(201, { data: { state: 'settling', record: RECORD } });
    const body = new FormData();
    body.set('completedOn', '2026-11-28');
    body.set('note', '紙本已簽');
    expect(await recordExternalCompletion(CASE_ID, REC_ID, body)).toEqual({ ok: true, record: RECORD });
    const [url, init] = fn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(externalCompletionUrl(CASE_ID, REC_ID));
    expect(init.method).toBe('POST');
    expect(init.body).toBe(body);
    expect(init.headers).toBeUndefined();
  });

  it('失敗：用錯誤碼對照的文字', async () => {
    mockFetch(409, { error: '點交證明還在簽署中', code: 'certificate_signing' });
    expect(await recordExternalCompletion(CASE_ID, REC_ID, new FormData())).toEqual({
      ok: false,
      status: 409,
      code: 'certificate_signing',
      message: EXTERNAL_COMPLETION_ERROR_TEXT.certificate_signing,
    });
  });

  it('網路失敗：status 是 0', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new Error('offline'))));
    const result = await recordExternalCompletion(CASE_ID, REC_ID, new FormData());
    expect(result).toMatchObject({ ok: false, status: 0, code: null });
  });
});

describe('錯誤碼對照', () => {
  const CODES = [
    'not_applicable',
    'wrong_state',
    'not_move_out',
    'inspection_not_confirmed',
    'certificate_signing',
    'certificate_completed',
    'already_recorded',
    'completed_on_in_future',
    'scan_not_pdf',
    'no_scan',
    'file_missing',
    'file_corrupted',
  ];

  it('資料段回報的 12 個錯誤碼都有文字，而且每句 40 字以內', () => {
    for (const code of CODES) {
      const text = externalCompletionErrorText(409, code);
      expect(text).toBe(EXTERNAL_COMPLETION_ERROR_TEXT[code]);
      for (const sentence of text.split('。').filter(Boolean)) expect([...sentence].length).toBeLessThanOrEqual(40);
    }
  });

  it('沒有對照的碼：400 用伺服器的訊息，413 說掃描檔太大，其他用保底', () => {
    expect(externalCompletionErrorText(400, null, '備註最多 200 字')).toBe('備註最多 200 字');
    expect(externalCompletionErrorText(413, null)).toContain('10 MB');
    expect(externalCompletionErrorText(500, null)).toContain('記錄失敗');
    expect(externalCompletionErrorText(404, null)).toContain('找不到');
    expect(externalCompletionErrorText(0, null)).toContain('網路');
  });

  it('不寫「視為完成」', () => {
    const all = JSON.stringify([EXTERNAL_COMPLETION_TEXT, EXTERNAL_COMPLETION_ERROR_TEXT]);
    expect(all).not.toContain('視為完成');
  });
});
