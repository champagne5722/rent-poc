// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { SIGN_LINK_TEXT, browserWriteText, copySignLink, type SignLinkFetch } from './copy-sign-link';

// 「取得簽署連結」的共用做法（#979）：按下後現查連結、複製到剪貼簿、不顯示網址。
const LINK = 'https://sign.example.com/secret-token';
const found: SignLinkFetch = async () => ({ ok: true, data: { name: '王大同', signLink: LINK } });

describe('文字', () => {
  it('按鈕寫出簽署人姓名', () => {
    expect(SIGN_LINK_TEXT.button('王大同')).toBe('取得王大同的簽署連結');
  });
});

describe('複製成功', () => {
  it('連結進剪貼簿，回饋的姓名取自 API 回應', async () => {
    const writeText = vi.fn(async () => undefined);
    const fetchLink: SignLinkFetch = async () => ({ ok: true, data: { name: '李換人', signLink: LINK } });
    const outcome = await copySignLink(fetchLink, writeText);
    expect(writeText).toHaveBeenCalledWith(LINK);
    expect(outcome).toEqual({ kind: 'copied', name: '李換人', message: '已複製李換人的簽署連結' });
  });
});

describe('瀏覽器擋下複製', () => {
  it('回錯誤，寫明無法複製與原因，結果任何欄位都沒有網址', async () => {
    const writeText = vi.fn(async () => {
      throw new DOMException('denied', 'NotAllowedError');
    });
    const outcome = await copySignLink(found, writeText);
    expect(outcome.kind).toBe('copy_blocked');
    if (outcome.kind !== 'copy_blocked') return;
    expect(outcome.message).toContain('無法複製簽署連結');
    expect(outcome.message).toContain('瀏覽器不允許');
    expect(JSON.stringify(outcome)).not.toContain(LINK);
  });

  it('按「再試一次」：再呼叫一次就重新現查並再複製', async () => {
    const fetchLink = vi.fn(found);
    const writeText = vi.fn().mockRejectedValueOnce(new Error('x')).mockResolvedValueOnce(undefined);
    expect((await copySignLink(fetchLink, writeText)).kind).toBe('copy_blocked');
    expect((await copySignLink(fetchLink, writeText)).kind).toBe('copied');
    expect(fetchLink).toHaveBeenCalledTimes(2);
  });

  it('沒有剪貼簿功能：寫明這個瀏覽器不支援', async () => {
    const outcome = await copySignLink(found, browserWriteText);
    expect(outcome.kind).toBe('copy_blocked');
    expect(outcome.message).toContain('不支援');
  });
});

describe('取得連結失敗', () => {
  it('原因原文加稍後再按', async () => {
    const outcome = await copySignLink(async () => ({ ok: false, message: '沒有待簽方' }), vi.fn());
    expect(outcome).toEqual({ kind: 'fetch_failed', message: '取得簽署連結失敗：沒有待簽方。請稍後再按一次。' });
  });

  it('沒有原因時用固定說明，也不呼叫剪貼簿', async () => {
    const writeText = vi.fn();
    const outcome = await copySignLink(async () => ({ ok: false, message: '' }), writeText);
    expect(outcome.message).toContain('簽署服務暫時無法回應');
    expect(writeText).not.toHaveBeenCalled();
  });
});
