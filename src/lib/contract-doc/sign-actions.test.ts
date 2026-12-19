import { describe, expect, it, vi } from 'vitest';
import type { SignLinkClipboard } from '../sign-link/copy-sign-link';
import { getSignLink, RESEND_TEXT, resendNotice, type FetchLike } from './sign-actions';

// 文件頁兩個簽署操作的行為（#944，規格 #989 的測試清單 6 到 13）。只驗外部行為：打了哪個 API、使用者讀到什麼、剪貼簿裡有什麼。

const URL_TEXT = 'https://sign.example.com/s/abcdef?token=SECRET';
const reply = (status: number, body: unknown): Awaited<ReturnType<FetchLike>> => ({ ok: status < 400, status, json: async () => body }) as never;
const clipboardOf = (writes: string[], deny = false): SignLinkClipboard => ({
  writeText: async (t) => {
    if (deny) throw Object.assign(new Error('x'), { name: 'NotAllowedError' });
    writes.push(t);
  },
});

describe('getSignLink：取得簽署連結', () => {
  it('成功：複製連結，回饋寫 API 回應的姓名，結果裡沒有網址', async () => {
    const writes: string[] = [];
    const f = vi.fn(async () => reply(200, { data: { role: 'party_b', name: '王小明', email: 'w@example.com', sign_link: URL_TEXT } }));
    const { outcome, reload } = await getSignLink('C1', '王小明', f, clipboardOf(writes));
    expect(f).toHaveBeenCalledWith('/api/contracts/C1/sign-link', { method: 'GET' });
    expect(writes).toEqual([URL_TEXT]);
    expect(outcome).toEqual({ kind: 'copied', name: '王小明', message: '已複製王小明的簽署連結' });
    expect(JSON.stringify(outcome)).not.toContain('sign.example.com');
    expect(reload).toBe(false);
  });

  it('簽署人在頁面載入後已換人：回饋用回應的姓名，並要求重新載入', async () => {
    const f = async () => reply(200, { data: { name: '李房東', sign_link: URL_TEXT } });
    const { outcome, reload } = await getSignLink('C1', '王小明', f, clipboardOf([]));
    expect(outcome).toMatchObject({ kind: 'copied', message: '已複製李房東的簽署連結' });
    expect(reload).toBe(true);
  });

  it('剪貼簿被拒絕：錯誤含「無法複製」與再試一次的原因，沒有網址；再按一次會重新現查', async () => {
    const f = vi.fn(async () => reply(200, { data: { name: '王小明', sign_link: URL_TEXT } }));
    const first = await getSignLink('C1', '王小明', f, clipboardOf([], true));
    expect(first.outcome).toMatchObject({ kind: 'copy_blocked', title: '無法複製王小明的簽署連結', cause: 'denied' });
    expect(JSON.stringify(first.outcome)).not.toContain('sign.example.com');
    const writes: string[] = [];
    const second = await getSignLink('C1', '王小明', f, clipboardOf(writes));
    expect(f).toHaveBeenCalledTimes(2);
    expect(second.outcome.kind).toBe('copied');
    expect(writes).toEqual([URL_TEXT]);
  });

  it('伺服器失敗：回饋是伺服器的原因加「請稍後再按一次」', async () => {
    const f = async () => reply(502, { error: '點點簽服務暫時無法回應' });
    const { outcome, reload } = await getSignLink('C1', '王小明', f, clipboardOf([]));
    expect(outcome).toEqual({ kind: 'fetch_failed', message: '取得簽署連結失敗：點點簽服務暫時無法回應。請稍後再按一次。' });
    expect(reload).toBe(false);
  });

  it('網路中斷或沒有原因時用固定說明', async () => {
    const f = async () => {
      throw new Error('network');
    };
    const { outcome } = await getSignLink('C1', '王小明', f, clipboardOf([]));
    expect(outcome).toMatchObject({ kind: 'fetch_failed', message: expect.stringContaining('簽署服務暫時無法回應') });
  });

  it('409（待簽方已不在）：顯示原因並要求重新載入', async () => {
    const f = async () => reply(409, { error: '目前沒有待簽方' });
    const { outcome, reload } = await getSignLink('C1', '王小明', f, clipboardOf([]));
    expect(outcome).toMatchObject({ kind: 'fetch_failed', message: expect.stringContaining('目前沒有待簽方') });
    expect(reload).toBe(true);
  });
});

describe('resendNotice：重寄簽署通知', () => {
  const signer = { name: '王小明', email: 'w@example.com' };

  it('成功：POST 重寄 API，回饋寫寄給誰', async () => {
    const f = vi.fn(async () => reply(200, { data: { resent_to: 'w@example.com', name: '王小明', role: 'party_b' } }));
    const r = await resendNotice('C1', signer, f);
    expect(f).toHaveBeenCalledWith('/api/contracts/C1/resend', { method: 'POST' });
    expect(r).toEqual({ kind: 'resent', message: '已重寄簽署通知給王小明（w@example.com）', name: '王小明', email: 'w@example.com', reload: false });
  });

  it('收件人和確認視窗顯示的不同：回饋用回應的收件人並重新載入', async () => {
    const f = async () => reply(200, { data: { resent_to: 'li@example.com', name: '李房東', role: 'party_a' } });
    const r = await resendNotice('C1', signer, f);
    expect(r).toMatchObject({ kind: 'resent', message: '已重寄簽署通知給李房東（li@example.com）', reload: true });
  });

  it('502 帶說明：原因原文加「取得〈姓名〉的簽署連結」的指引', async () => {
    const f = async () => reply(502, { error: '點點簽拒絕重寄：sandbox 不提供 resend，正式環境才能驗證' });
    const r = await resendNotice('C1', signer, f);
    expect(r).toEqual({
      kind: 'failed',
      message: '重寄簽署通知失敗：點點簽拒絕重寄：sandbox 不提供 resend，正式環境才能驗證。可改按「取得王小明的簽署連結」，把連結轉交王小明。',
      reload: false,
    });
  });

  it('409：顯示原因並要求重新載入', async () => {
    const r = await resendNotice('C1', signer, async () => reply(409, { error: '重寄處理中，請稍後再試' }));
    expect(r).toMatchObject({ kind: 'failed', reload: true });
    expect(r.message).toContain('重寄處理中');
  });

  it('沒有原因時用固定說明', async () => {
    const r = await resendNotice('C1', signer, async () => {
      throw new Error('network');
    });
    expect(r.message).toContain('簽署服務暫時無法回應');
  });

  it('確認視窗文字寫明收件人姓名與 email，主要按鈕寫「重寄」', () => {
    expect(RESEND_TEXT.dialogBody('王小明', 'w@example.com')).toBe('將重寄給王小明（w@example.com）。信寄出後無法收回。');
    expect(RESEND_TEXT.confirm).toBe('重寄');
    expect(RESEND_TEXT.cancel).toBe('取消');
  });
});
