// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { createConsentLinkCopy, type ConsentLinkOutcome } from '@/lib/sign-link/copy-consent-link';
import type { SignLinkClipboard } from '@/lib/sign-link/copy-sign-link';
import { issueConsentLink, resendConsentDelivery } from '@/lib/case-detail/consent-delivery-api';
import { INITIAL_LINK_FLOW, linkFlowClosed, linkFlowSettled, linkFlowStarted, resendSettled } from './consent-link-flow';

// 取得連結與重寄按下之後的流程（#1051）：成功、失敗、結果不明、取消、關閉後重新讀取。
// 專案沒有 DOM 測試環境，流程寫成純函式的狀態轉換；元件只負責把結果交給它。

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const denied = () => Object.assign(new Error('denied'), { name: 'NotAllowedError' });
const textOnly = (writeText: SignLinkClipboard['writeText']): SignLinkClipboard => ({ writeText });
const OK = { link_path: '/sublease-consent/abc', link_expires_at: '2026-12-29T02:00:00.000Z' };

describe('取得連結', () => {
  it('開始：忙碌中，清掉先前的錯誤', () => {
    expect(linkFlowStarted({ ...INITIAL_LINK_FLOW, error: '舊的錯誤' })).toMatchObject({ busy: true, error: null });
  });

  it('成功複製：關閉視窗，回饋寫姓名與期限與先前的連結已失效，並重新讀取頁面', () => {
    const outcome: ConsentLinkOutcome = { kind: 'copied', message: '已複製李小姐的轉租同意確認書連結', expiresAt: '2026-12-29T02:00:00.000Z' };
    const r = linkFlowSettled(linkFlowStarted(INITIAL_LINK_FLOW), outcome);
    expect(r.close).toBe(true);
    expect(r.feedback).toBe('已複製李小姐的轉租同意確認書連結。連結有效到 2026-12-29。先前的連結已失效。');
    expect(linkFlowClosed(r.view)).toEqual({ refresh: true });
  });

  it('後端明確拒絕（4xx）：視窗留著寫原因；沒有取得連結，關閉時不必重新讀取', () => {
    const r = linkFlowSettled(linkFlowStarted(INITIAL_LINK_FLOW), { kind: 'fetch_failed', unknown: false, message: '取得連結失敗：沒有電子檔' });
    expect(r).toMatchObject({ close: false, feedback: null, view: { busy: false, error: '取得連結失敗：沒有電子檔', blocked: null } });
    expect(linkFlowClosed(r.view)).toEqual({ refresh: false });
  });

  it('結果不明：寫先前的連結可能已失效，關閉視窗時一定重新讀取頁面', () => {
    const r = linkFlowSettled(linkFlowStarted(INITIAL_LINK_FLOW), { kind: 'fetch_failed', unknown: true, message: '無法確認有沒有取得連結。先前的連結可能已失效，請再取得一次。' });
    expect(r.view.error).toContain('先前的連結可能已失效');
    expect(linkFlowClosed(r.view)).toEqual({ refresh: true });
  });

  it('結果不明之後再試，這次被 4xx 拒絕：仍要重新讀取（前一次可能已經作廢）', () => {
    const first = linkFlowSettled(linkFlowStarted(INITIAL_LINK_FLOW), { kind: 'fetch_failed', unknown: true, message: 'x' });
    const second = linkFlowSettled(linkFlowStarted(first.view), { kind: 'fetch_failed', unknown: false, message: 'y' });
    expect(linkFlowClosed(second.view)).toEqual({ refresh: true });
  });

  it('複製被擋下：視窗留著，寫原因與再試一次；連結已取得，關閉時重新讀取', () => {
    const r = linkFlowSettled(linkFlowStarted(INITIAL_LINK_FLOW), { kind: 'copy_blocked', cause: 'denied', title: '無法複製李小姐的轉租同意確認書連結', message: '請允許剪貼簿' });
    expect(r).toMatchObject({ close: false, view: { busy: false, error: null, blocked: { title: '無法複製李小姐的轉租同意確認書連結', message: '請允許剪貼簿' } } });
    expect(linkFlowClosed(r.view)).toEqual({ refresh: true });
  });

  it('瀏覽器不支援剪貼簿：視窗留著寫原因，沒有取得連結，關閉時不必重新讀取', () => {
    const r = linkFlowSettled(linkFlowStarted(INITIAL_LINK_FLOW), { kind: 'unsupported', message: '這個瀏覽器不支援複製到剪貼簿。請改用其他瀏覽器。' });
    expect(r.view.error).toContain('不支援');
    expect(linkFlowClosed(r.view)).toEqual({ refresh: false });
  });

  it('取消（沒有按確認就關閉）：不重新讀取', () => {
    expect(linkFlowClosed(INITIAL_LINK_FLOW)).toEqual({ refresh: false });
  });

  it('從按下到結果：送出的 recipient_party_id 是那一位；後端已提交、回應遺失時走結果不明', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => {
      throw new TypeError('connection lost');
    });
    const copy = createConsentLinkCopy({ name: '陳先生', origin: 'https://rent.example.com', fetchLink: () => issueConsentLink('C1', 'P-CHEN', fetcher), clipboard: textOnly(vi.fn()) });
    const r = linkFlowSettled(linkFlowStarted(INITIAL_LINK_FLOW), await copy.run());
    expect(JSON.parse((fetcher.mock.calls[0] as unknown as [string, { body: string }])[1].body)).toEqual({ recipient_party_id: 'P-CHEN' });
    expect(r.close).toBe(false);
    expect(r.view.error).toContain('先前的連結可能已失效');
    expect(linkFlowClosed(r.view)).toEqual({ refresh: true });
  });

  it('從按下到結果：複製被擋下後再試一次，只取得一次，最後複製成功並關閉', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => json(201, { data: OK }));
    const writeText = vi.fn<SignLinkClipboard['writeText']>().mockRejectedValueOnce(denied()).mockResolvedValueOnce(undefined);
    const copy = createConsentLinkCopy({ name: '李小姐', origin: 'https://rent.example.com', fetchLink: () => issueConsentLink('C1', 'P1', fetcher), clipboard: textOnly(writeText) });
    const first = linkFlowSettled(linkFlowStarted(INITIAL_LINK_FLOW), await copy.run());
    expect(first.view.blocked).not.toBeNull();
    const second = linkFlowSettled(linkFlowStarted(first.view), await copy.run());
    expect(second.close).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});

describe('重寄', () => {
  it('成功：關閉視窗，回饋寫姓名與結果，並重新讀取頁面', () => {
    expect(resendSettled('李小姐', { ok: true, message: '已排入重寄，寄出後這裡會顯示結果。' })).toEqual({ close: true, error: null, feedback: '李小姐：已排入重寄，寄出後這裡會顯示結果。', refresh: true });
  });

  it('失敗：視窗留著寫原因，不重新讀取', () => {
    expect(resendSettled('李小姐', { ok: false, message: '同一位收件人 24 小時內最多重寄 3 次' })).toEqual({ close: false, error: '同一位收件人 24 小時內最多重寄 3 次', feedback: null, refresh: false });
  });

  it('從按下到結果：送出的 recipient_party_id 是那一位', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => json(201, { data: { id: 'D2' } }));
    const result = await resendConsentDelivery('C1', 'P-CHEN', fetcher);
    expect(JSON.parse((fetcher.mock.calls[0] as unknown as [string, { body: string }])[1].body)).toEqual({ recipient_party_id: 'P-CHEN' });
    expect(resendSettled('陳先生', result).close).toBe(true);
  });
});
