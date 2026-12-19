// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ClipboardUnsupportedError, SIGN_LINK_TEXT, copySignLink, createBrowserClipboard, type SignLinkClipboard, type SignLinkFetch } from './copy-sign-link';

// 「取得簽署連結」的共用做法（#979）：按下後現查連結、複製到剪貼簿、不顯示網址。
const LINK = 'https://sign.example.com/secret-token';
const found: SignLinkFetch = async () => ({ ok: true, data: { name: '王大同', signLink: LINK } });
const textOnly = (writeText: SignLinkClipboard['writeText']): SignLinkClipboard => ({ writeText });

describe('文字', () => {
  it('按鈕與標題寫出簽署人姓名', () => {
    expect(SIGN_LINK_TEXT.button('王大同')).toBe('取得王大同的簽署連結');
    expect(SIGN_LINK_TEXT.copyFailedTitle('王大同')).toBe('無法複製王大同的簽署連結');
  });
});

describe('複製成功（退回 writeText 的路徑）', () => {
  it('連結進剪貼簿，回饋的姓名取自 API 回應', async () => {
    const writeText = vi.fn(async () => undefined);
    const fetchLink: SignLinkFetch = async () => ({ ok: true, data: { name: '李換人', signLink: LINK } });
    const outcome = await copySignLink(fetchLink, textOnly(writeText));
    expect(writeText).toHaveBeenCalledWith(LINK);
    expect(outcome).toEqual({ kind: 'copied', name: '李換人', message: '已複製李換人的簽署連結' });
  });
});

describe('複製成功（ClipboardItem 路徑，Safari 要求）', () => {
  it('同步呼叫 writeLazy，不等查連結完成；連結查完後才解開 Promise', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const fetchLink: SignLinkFetch = async () => {
      await gate;
      return { ok: true, data: { name: '王大同', signLink: LINK } };
    };
    let lazyText: Promise<string> | null = null;
    const writeLazy = vi.fn(async (text: Promise<string>) => {
      lazyText = text;
      await text;
    });
    const writeText = vi.fn();
    const pending = copySignLink(fetchLink, { writeLazy, writeText });
    // 還沒等任何東西，writeLazy 已經被呼叫：這就是「點擊當下」
    expect(writeLazy).toHaveBeenCalledTimes(1);
    release();
    expect(await pending).toEqual({ kind: 'copied', name: '王大同', message: '已複製王大同的簽署連結' });
    expect(await lazyText).toBe(LINK);
    expect(writeText).not.toHaveBeenCalled();
  });

  it('查連結失敗：回取得失敗，不是複製失敗', async () => {
    const writeLazy = vi.fn(async (text: Promise<string>) => void (await text));
    const outcome = await copySignLink(async () => ({ ok: false, message: '沒有待簽方' }), { writeLazy, writeText: vi.fn() });
    expect(outcome).toEqual({ kind: 'fetch_failed', message: '取得簽署連結失敗：沒有待簽方。請稍後再按一次。' });
  });
});

describe('createBrowserClipboard', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('支援 ClipboardItem：點擊當下同步呼叫 clipboard.write，內容是 Promise<Blob>', async () => {
    const write = vi.fn(async (items: unknown[]) => {
      const item = items[0] as { types: string[]; data: Record<string, Promise<Blob>> };
      expect(await (await item.data['text/plain']).text()).toBe(LINK);
    });
    class FakeItem {
      types: string[];
      constructor(public data: Record<string, Promise<Blob>>) {
        this.types = Object.keys(data);
      }
    }
    vi.stubGlobal('ClipboardItem', FakeItem);
    vi.stubGlobal('navigator', { clipboard: { write, writeText: vi.fn() } });
    const pending = copySignLink(found);
    expect(write).toHaveBeenCalledTimes(1);
    expect((await pending).kind).toBe('copied');
  });

  it('不支援 ClipboardItem：退回 writeText，查完連結才寫', async () => {
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal('ClipboardItem', undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    expect(createBrowserClipboard().writeLazy).toBeUndefined();
    expect((await copySignLink(found)).kind).toBe('copied');
    expect(writeText).toHaveBeenCalledWith(LINK);
  });

  it('沒有剪貼簿功能：不支援', async () => {
    vi.stubGlobal('ClipboardItem', undefined);
    vi.stubGlobal('navigator', {});
    const outcome = await copySignLink(found);
    expect(outcome).toMatchObject({ kind: 'copy_blocked', cause: 'unsupported' });
  });
});

describe('瀏覽器擋下複製', () => {
  it('標題寫姓名，描述只寫原因與下一步，結果任何欄位都沒有網址', async () => {
    const writeText = vi.fn(async () => {
      throw new DOMException('denied', 'NotAllowedError');
    });
    const outcome = await copySignLink(found, textOnly(writeText));
    expect(outcome).toEqual({
      kind: 'copy_blocked',
      name: '王大同',
      cause: 'denied',
      title: '無法複製王大同的簽署連結',
      message: SIGN_LINK_TEXT.copyBlocked.denied,
    });
    expect(JSON.stringify(outcome)).not.toContain(LINK);
    expect(SIGN_LINK_TEXT.copyBlocked.denied).not.toContain('無法複製');
  });

  it('ClipboardItem 路徑被擋下也是複製失敗，且知道是哪一位', async () => {
    const writeLazy = vi.fn(async (text: Promise<string>) => {
      void text;
      throw new DOMException('denied', 'NotAllowedError');
    });
    expect(await copySignLink(found, { writeLazy, writeText: vi.fn() })).toMatchObject({ kind: 'copy_blocked', name: '王大同', cause: 'denied' });
  });

  it('原因不明：附具體下一步，不指向重寄', async () => {
    const outcome = await copySignLink(found, textOnly(async () => Promise.reject(new Error('boom'))));
    expect(outcome).toMatchObject({ kind: 'copy_blocked', cause: 'unknown' });
    expect(SIGN_LINK_TEXT.copyBlocked.unknown).toContain('允許這個網站使用剪貼簿');
    expect(SIGN_LINK_TEXT.copyBlocked.unknown).toContain('其他瀏覽器');
    expect(SIGN_LINK_TEXT.copyBlocked.unknown).not.toContain('重寄');
  });

  it('不支援：寫明改用其他瀏覽器', async () => {
    const outcome = await copySignLink(found, textOnly(async () => Promise.reject(new ClipboardUnsupportedError())));
    expect(outcome).toMatchObject({ cause: 'unsupported' });
    expect(SIGN_LINK_TEXT.copyBlocked.unsupported).toContain('其他瀏覽器');
  });

  it('按「再試一次」：再呼叫一次就重新現查並再複製', async () => {
    const fetchLink = vi.fn(found);
    const writeText = vi.fn().mockRejectedValueOnce(new Error('x')).mockResolvedValueOnce(undefined);
    expect((await copySignLink(fetchLink, textOnly(writeText))).kind).toBe('copy_blocked');
    expect((await copySignLink(fetchLink, textOnly(writeText))).kind).toBe('copied');
    expect(fetchLink).toHaveBeenCalledTimes(2);
  });
});

describe('取得連結失敗', () => {
  it('原因原文加稍後再按', async () => {
    const outcome = await copySignLink(async () => ({ ok: false, message: '沒有待簽方' }), textOnly(vi.fn()));
    expect(outcome).toEqual({ kind: 'fetch_failed', message: '取得簽署連結失敗：沒有待簽方。請稍後再按一次。' });
  });

  it('沒有原因時用固定說明，也不呼叫剪貼簿', async () => {
    const writeText = vi.fn();
    const outcome = await copySignLink(async () => ({ ok: false, message: '' }), textOnly(writeText));
    expect(outcome.message).toContain('簽署服務暫時無法回應');
    expect(writeText).not.toHaveBeenCalled();
  });

  it('查連結丟出例外：同樣是取得失敗', async () => {
    const outcome = await copySignLink(async () => Promise.reject(new Error('net')), textOnly(vi.fn()));
    expect(outcome.kind).toBe('fetch_failed');
  });
});
