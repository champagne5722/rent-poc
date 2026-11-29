// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { postRelease, postTerminate, releaseUrl, terminateUrl } from './mandate-end-api';

// 終止委託與結束此案件的 API 呼叫與錯誤碼對照（MIL-245、MIL-246 畫面段）。

const CASE_ID = '01HZ0000000000000000000001';

function mockFetch(status: number, body: unknown) {
  const fn = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));
  vi.stubGlobal('fetch', fn);
  return fn;
}

afterEach(() => vi.unstubAllGlobals());

describe('終止委託', () => {
  it('POST /api/cases/[id]/terminate，本文只有 reason', async () => {
    const fn = mockFetch(200, { data: { state: 'terminated' } });
    expect(await postTerminate(CASE_ID, '雙方合意終止')).toEqual({ ok: true });
    const [url, init] = fn.mock.calls[0];
    expect(url).toBe(terminateUrl(CASE_ID));
    expect(url).not.toContain('雙方合意');
    expect(init?.method).toBe('POST');
    expect(JSON.parse(String(init?.body))).toEqual({ reason: '雙方合意終止' });
  });

  it('409 wrong_state：固定文字', async () => {
    mockFetch(409, { error: '委託管理案件不在生效中，不能終止', code: 'wrong_state' });
    const result = await postTerminate(CASE_ID, 'x');
    expect(result).toMatchObject({ ok: false, status: 409, code: 'wrong_state' });
    expect(!result.ok && result.message).toBe('案件不在生效中，不能終止。請重新整理頁面確認案件狀態。');
  });

  it('400：直接顯示伺服器的欄位檢查說明', async () => {
    mockFetch(400, { error: '請填寫終止原因' });
    const result = await postTerminate(CASE_ID, '');
    expect(!result.ok && result.message).toBe('請填寫終止原因');
  });

  it('404 與網路失敗：固定文字，提示輸入還在', async () => {
    mockFetch(404, { error: '案件不存在' });
    const notFound = await postTerminate(CASE_ID, 'x');
    expect(!notFound.ok && notFound.message).toContain('找不到這個案件');
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new Error('offline'))));
    const offline = await postTerminate(CASE_ID, 'x');
    expect(offline).toMatchObject({ ok: false, status: 0 });
    expect(!offline.ok && offline.message).toContain('輸入的原因還在');
  });

  it('500 且沒有 JSON 本文：保底文字', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('oops', { status: 500 })));
    const result = await postTerminate(CASE_ID, 'x');
    expect(!result.ok && result.message).toBe('終止失敗，輸入的原因還在，請稍後再試。');
  });
});

describe('結束此案件', () => {
  it('POST /api/cases/[id]/release，沒有本文', async () => {
    const fn = mockFetch(200, { data: { state: 'closed' } });
    expect(await postRelease(CASE_ID)).toEqual({ ok: true });
    const [url, init] = fn.mock.calls[0];
    expect(url).toBe(releaseUrl(CASE_ID));
    expect(init?.method).toBe('POST');
    expect(init?.body).toBeUndefined();
  });

  it('409 mandate_still_valid 與 wrong_state 各有固定文字', async () => {
    mockFetch(409, { error: '委託管理仍然有效，案件由業者處理，不能結束', code: 'mandate_still_valid' });
    const valid = await postRelease(CASE_ID);
    expect(!valid.ok && valid.message).toBe('委託仍然有效，由業者照常處理。');
    mockFetch(409, { error: '案件必須在生效中或退租中，才能結束', code: 'wrong_state' });
    const wrong = await postRelease(CASE_ID);
    expect(!wrong.ok && wrong.message).toContain('案件必須在生效中或退租中');
  });

  it('404 與網路失敗', async () => {
    mockFetch(404, { error: '案件不存在' });
    const notFound = await postRelease(CASE_ID);
    expect(!notFound.ok && notFound.message).toContain('找不到這個案件');
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new Error('offline'))));
    expect(await postRelease(CASE_ID)).toMatchObject({ ok: false, status: 0 });
  });
});
