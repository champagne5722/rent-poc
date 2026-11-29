// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getOwnerNoticeStatus, ownerNoticeUrl, postOwnerNoticeResend } from './sublease-notice-api';

// 通知屋主的 API 呼叫與補寄錯誤碼對照（MIL-211 畫面段甲）。

const CASE_ID = '01HZ0000000000000000000001';

function mockFetch(status: number, body: unknown) {
  const fn = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));
  vi.stubGlobal('fetch', fn);
  return fn;
}

afterEach(() => vi.unstubAllGlobals());

describe('讀通知狀態', () => {
  it('GET /api/cases/[id]/sublease-owner-notice，回傳 data', async () => {
    const data = { applicable: true, completedOn: '2026-12-01', dueOn: '2026-12-31', notified: false, hasOwner: true, notices: [] };
    const fn = mockFetch(200, { data });
    expect(await getOwnerNoticeStatus(CASE_ID)).toEqual({ ok: true, data });
    expect(fn.mock.calls[0][0]).toBe(ownerNoticeUrl(CASE_ID));
    expect(fn.mock.calls[0][1]).toBeUndefined();
  });

  it('404：回 ok false 與狀態碼，畫面據此不畫這一區', async () => {
    mockFetch(404, { error: '找不到' });
    expect(await getOwnerNoticeStatus(CASE_ID)).toEqual({ ok: false, status: 404 });
  });

  it('網路失敗：status 0', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new Error('offline'))));
    expect(await getOwnerNoticeStatus(CASE_ID)).toEqual({ ok: false, status: 0 });
  });
});

describe('補寄', () => {
  it('POST，沒有請求本文', async () => {
    const fn = mockFetch(201, { data: { id: 'n1' } });
    expect(await postOwnerNoticeResend(CASE_ID)).toEqual({ ok: true });
    const [url, init] = fn.mock.calls[0];
    expect(url).toBe(ownerNoticeUrl(CASE_ID));
    expect(init?.method).toBe('POST');
    expect(init?.body).toBeUndefined();
  });

  it('429 sublease_owner_notice_rate_limited：固定文字，不顯示伺服器訊息', async () => {
    mockFetch(429, { error: '24 小時內最多補寄 3 次，請稍後再試', code: 'sublease_owner_notice_rate_limited' });
    const result = await postOwnerNoticeResend(CASE_ID);
    expect(result).toMatchObject({ ok: false, status: 429, code: 'sublease_owner_notice_rate_limited' });
    expect(!result.ok && result.message).toBe('24 小時內最多補寄 3 次，已達上限，請稍後再試。');
  });

  it('409 no_recipient 與 not_applicable：各有固定文字', async () => {
    mockFetch(409, { error: 'x', code: 'sublease_owner_notice_no_recipient' });
    expect((await postOwnerNoticeResend(CASE_ID)) as { message: string }).toMatchObject({ message: '案件沒有能收到 email 的屋主。請另以書面通知屋主，再記錄通知。' });
    mockFetch(409, { error: 'x', code: 'sublease_owner_notice_not_applicable' });
    expect((await postOwnerNoticeResend(CASE_ID)) as { message: string }).toMatchObject({ message: '轉租合約還沒有簽完，沒有需要通知屋主的事項。' });
  });

  it('404 與網路失敗與其他錯誤：固定文字', async () => {
    mockFetch(404, { error: 'x' });
    expect((await postOwnerNoticeResend(CASE_ID)) as { message: string }).toMatchObject({ message: '找不到這個案件，或你沒有補寄通知的權限。' });
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new Error('offline'))));
    expect(await postOwnerNoticeResend(CASE_ID)).toMatchObject({ ok: false, status: 0, message: '網路連線失敗，請檢查連線後再試。' });
    mockFetch(500, { error: '內部錯誤的細節' });
    expect((await postOwnerNoticeResend(CASE_ID)) as { message: string }).toMatchObject({ message: '補寄失敗，請稍後再試。' });
  });
});
