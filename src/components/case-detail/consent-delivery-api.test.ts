// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { issueConsentLink, resendConsentDelivery } from './consent-delivery-api';

// 轉租同意確認書交付的請求（#1051）。打 #1053 的兩個 POST；權限、狀態與次數限制都在 API，這裡只送出並把結果換成給使用者看的一句話。
// 取得連結要分清楚「沒有取得」與「結果不明」：後端可能已提交（先前的連結已失效），回應卻在途中遺失。

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('issueConsentLink', () => {
  it('指定收件人，回站內路徑與期限；不快取', async () => {
    const fetcher = vi.fn(async () => json(201, { data: { id: 'D1', link_path: '/sublease-consent/abc', link_expires_at: '2026-12-29T02:00:00.000Z' } }));
    const result = await issueConsentLink('C1', 'P1', fetcher);
    expect(fetcher).toHaveBeenCalledWith('/api/cases/C1/sublease-consent-delivery/link', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ recipient_party_id: 'P1' }), cache: 'no-store' });
    expect(result).toEqual({ ok: true, data: { linkPath: '/sublease-consent/abc', expiresAt: '2026-12-29T02:00:00.000Z' } });
  });

  it('合約上沒有 Email 的承租人：收件人用空值', async () => {
    const fetcher = vi.fn(async () => json(201, { data: { id: 'D1', link_path: '/sublease-consent/abc', link_expires_at: '2026-12-29T02:00:00.000Z' } }));
    await issueConsentLink('C1', null, fetcher);
    expect(JSON.parse((fetcher.mock.calls[0] as unknown as [string, { body: string }])[1].body)).toEqual({ recipient_party_id: null });
  });

  it('4xx：後端明確拒絕，沒有取得連結，原文交給畫面', async () => {
    expect(await issueConsentLink('C1', 'P1', async () => json(409, { error: '轉租同意確認書沒有電子檔，請交付紙本給這位收件人', code: 'sublease_consent_no_file' }))).toEqual({
      ok: false,
      unknown: false,
      message: '轉租同意確認書沒有電子檔，請交付紙本給這位收件人',
    });
  });

  it('4xx 沒有原因：原因回空字串，由畫面的固定句子補', async () => {
    expect(await issueConsentLink('C1', 'P1', async () => new Response('x', { status: 404 }))).toEqual({ ok: false, unknown: false, message: '' });
  });

  it('結果不明：5xx、網路中斷、逾時、201 缺欄位都不能說成沒有取得', async () => {
    const unknown = { ok: false, unknown: true, message: '' };
    expect(await issueConsentLink('C1', 'P1', async () => new Response('x', { status: 500 }))).toEqual(unknown);
    expect(await issueConsentLink('C1', 'P1', async () => json(201, { data: {} }))).toEqual(unknown);
    expect(
      await issueConsentLink('C1', 'P1', async () => {
        throw new TypeError('fetch failed');
      }),
    ).toEqual(unknown);
    expect(
      await issueConsentLink('C1', 'P1', async () => {
        throw new DOMException('timeout', 'TimeoutError');
      }),
    ).toEqual(unknown);
  });

  it('後端已提交、回應遺失：先前的連結已經作廢，這裡回結果不明，不是沒有取得', async () => {
    let committed = false;
    const fetcher = async () => {
      committed = true; // 後端已作廢先前的連結並產生新連結
      throw new TypeError('network connection lost'); // 回應在途中遺失
    };
    const result = await issueConsentLink('C1', 'P1', fetcher);
    expect(committed).toBe(true);
    expect(result).toEqual({ ok: false, unknown: true, message: '' });
  });
});

describe('resendConsentDelivery', () => {
  it('重寄成功', async () => {
    const fetcher = vi.fn(async () => json(201, { data: { id: 'D2' } }));
    const result = await resendConsentDelivery('C1', 'P1', fetcher);
    expect(fetcher).toHaveBeenCalledWith('/api/cases/C1/sublease-consent-delivery', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ recipient_party_id: 'P1' }) });
    expect(result).toEqual({ ok: true, message: '已排入重寄，寄出後這裡會顯示結果。' });
  });

  it('24 小時內超過 3 次（429）：原文交給畫面', async () => {
    expect(await resendConsentDelivery('C1', 'P1', async () => json(429, { error: '同一位收件人 24 小時內最多重寄 3 次，請稍後再試，或取得連結後轉交', code: 'sublease_consent_rate_limited' }))).toEqual({
      ok: false,
      message: '同一位收件人 24 小時內最多重寄 3 次，請稍後再試，或取得連結後轉交',
    });
  });

  it('沒有原因或網路中斷：寫通用說明', async () => {
    expect(await resendConsentDelivery('C1', 'P1', async () => new Response('x', { status: 500 }))).toEqual({ ok: false, message: '重寄失敗，請再試一次' });
    expect(
      await resendConsentDelivery('C1', 'P1', async () => {
        throw new TypeError('fetch failed');
      }),
    ).toEqual({ ok: false, message: '網路連線失敗，請檢查連線後再試' });
  });
});
