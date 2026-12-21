// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { ClipboardUnsupportedError, type SignLinkClipboard } from './copy-sign-link';
import { issueConsentLink } from '@/components/case-detail/consent-delivery-api';
import { CONSENT_LINK_TEXT, createConsentLinkCopy, type ConsentLinkFetch } from './copy-consent-link';

// 取得轉租同意確認書的連結（#1051）。和簽署連結（#979）一樣不顯示網址、在點擊當下複製；
// 不同的地方：取得連結會讓這位收件人先前的連結立刻失效，所以複製失敗後的「再試一次」只複製已取得的同一個連結，不再取得。

const ORIGIN = 'https://rent.example.com';
const PATH = '/sublease-consent/abc123';
const LINK = `${ORIGIN}${PATH}`;
const found: ConsentLinkFetch = async () => ({ ok: true, data: { linkPath: PATH, expiresAt: '2026-12-29T02:00:00.000Z' } });
const textOnly = (writeText: SignLinkClipboard['writeText']): SignLinkClipboard => ({ writeText });
const denied = () => Object.assign(new Error('denied'), { name: 'NotAllowedError' });

describe('文字', () => {
  it('按鈕、回饋與標題寫出收件人姓名', () => {
    expect(CONSENT_LINK_TEXT.button).toBe('取得下載連結');
    expect(CONSENT_LINK_TEXT.buttonLabel('李小姐')).toBe('取得下載連結：李小姐的轉租同意確認書');
    expect(CONSENT_LINK_TEXT.copied('李小姐')).toBe('已複製李小姐的轉租同意確認書連結');
    expect(CONSENT_LINK_TEXT.copyFailedTitle('李小姐')).toBe('無法複製李小姐的轉租同意確認書連結');
  });
});

describe('複製成功', () => {
  it('完整網址由站內路徑加來源組成，複製進剪貼簿；結果不帶網址', async () => {
    const writeText = vi.fn(async () => undefined);
    const copy = createConsentLinkCopy({ name: '李小姐', origin: ORIGIN, fetchLink: found, clipboard: textOnly(writeText) });
    const outcome = await copy.run();
    expect(writeText).toHaveBeenCalledWith(LINK);
    expect(outcome).toEqual({ kind: 'copied', message: '已複製李小姐的轉租同意確認書連結', expiresAt: '2026-12-29T02:00:00.000Z' });
    expect(JSON.stringify(outcome)).not.toContain('sublease-consent');
  });

  it('ClipboardItem 路徑：同步呼叫 writeLazy，不等取得連結完成（Safari）', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const fetchLink: ConsentLinkFetch = async () => {
      await gate;
      return { ok: true, data: { linkPath: PATH, expiresAt: '2026-12-29T02:00:00.000Z' } };
    };
    let lazyText: Promise<string> | null = null;
    const writeLazy = vi.fn(async (text: Promise<string>) => {
      lazyText = text;
      await text;
    });
    const copy = createConsentLinkCopy({ name: '李小姐', origin: ORIGIN, fetchLink, clipboard: { writeLazy, writeText: vi.fn() } });
    const pending = copy.run();
    expect(writeLazy).toHaveBeenCalledTimes(1);
    release();
    expect((await pending).kind).toBe('copied');
    expect(await lazyText).toBe(LINK);
  });
});

describe('取得連結失敗', () => {
  it('後端明確拒絕（4xx）：寫後端的原因，不再接「請稍後再按一次」；沒有取得連結', async () => {
    const writeLazy = vi.fn(async (text: Promise<string>) => void (await text));
    const copy = createConsentLinkCopy({ name: '李小姐', origin: ORIGIN, fetchLink: async () => ({ ok: false, unknown: false, message: '轉租同意確認書沒有電子檔，請交付紙本給這位收件人' }), clipboard: { writeLazy, writeText: vi.fn() } });
    const outcome = await copy.run();
    expect(outcome).toEqual({ kind: 'fetch_failed', unknown: false, message: '取得連結失敗：轉租同意確認書沒有電子檔，請交付紙本給這位收件人' });
    expect(copy.hasLink()).toBe(false);
  });

  it('沒有原因：由固定句子補，只出現一次「請稍後再按一次」', async () => {
    const copy = createConsentLinkCopy({ name: '李小姐', origin: ORIGIN, fetchLink: async () => ({ ok: false, unknown: false, message: '' }), clipboard: textOnly(vi.fn()) });
    const outcome = await copy.run();
    expect(outcome).toEqual({ kind: 'fetch_failed', unknown: false, message: '取得連結失敗：系統暫時無法回應。請稍後再按一次。' });
  });

  it('API 層與複製層接起來：4xx 的訊息只寫一次原因，5xx 與網路中斷寫結果不明', async () => {
    const via = (fetcher: typeof fetch) => createConsentLinkCopy({ name: '李小姐', origin: ORIGIN, fetchLink: () => issueConsentLink('C1', 'P1', fetcher), clipboard: textOnly(vi.fn()) }).run();
    const rejected = await via(async () => new Response(JSON.stringify({ error: '同一位收件人 24 小時內最多重寄 3 次' }), { status: 429 }));
    expect(rejected).toEqual({ kind: 'fetch_failed', unknown: false, message: '取得連結失敗：同一位收件人 24 小時內最多重寄 3 次' });
    const bare = await via(async () => new Response('x', { status: 403 }));
    expect(bare).toEqual({ kind: 'fetch_failed', unknown: false, message: '取得連結失敗：系統暫時無法回應。請稍後再按一次。' });
    for (const fetcher of [
      async () => new Response('x', { status: 500 }),
      async () => {
        throw new TypeError('fetch failed');
      },
    ]) {
      expect(await via(fetcher)).toEqual({ kind: 'fetch_failed', unknown: true, message: CONSENT_LINK_TEXT.fetchUnknown });
    }
    expect(CONSENT_LINK_TEXT.fetchUnknown).toContain('先前的連結可能已失效');
    expect(CONSENT_LINK_TEXT.fetchUnknown).toContain('請再取得一次');
  });

  it('取得失敗後再按一次，會再取得一次（連結還沒取得）', async () => {
    const fetchLink = vi.fn<ConsentLinkFetch>().mockResolvedValueOnce({ ok: false, unknown: false, message: '' }).mockResolvedValueOnce({ ok: true, data: { linkPath: PATH, expiresAt: '2026-12-29T02:00:00.000Z' } });
    const writeText = vi.fn(async () => undefined);
    const copy = createConsentLinkCopy({ name: '李小姐', origin: ORIGIN, fetchLink, clipboard: textOnly(writeText) });
    expect((await copy.run()).kind).toBe('fetch_failed');
    expect((await copy.run()).kind).toBe('copied');
    expect(fetchLink).toHaveBeenCalledTimes(2);
  });
});

describe('瀏覽器不支援剪貼簿', () => {
  it('在取得連結之前就說明，不呼叫取得（取得會讓先前的連結作廢）', async () => {
    const fetchLink = vi.fn(found);
    const copy = createConsentLinkCopy({ name: '李小姐', origin: ORIGIN, fetchLink, clipboard: { writeText: vi.fn(), unsupported: true } });
    const outcome = await copy.run();
    expect(outcome).toMatchObject({ kind: 'unsupported' });
    expect(outcome.kind === 'unsupported' && outcome.message).toContain('不支援');
    expect(fetchLink).not.toHaveBeenCalled();
  });
});

describe('複製失敗後再試一次', () => {
  it('第一次被瀏覽器擋下：回複製失敗與原因；連結已取得，記在這個物件裡，結果不帶網址', async () => {
    const writeText = vi.fn(async () => {
      throw denied();
    });
    const copy = createConsentLinkCopy({ name: '李小姐', origin: ORIGIN, fetchLink: found, clipboard: textOnly(writeText) });
    const outcome = await copy.run();
    expect(outcome).toMatchObject({ kind: 'copy_blocked', cause: 'denied', title: '無法複製李小姐的轉租同意確認書連結' });
    expect(JSON.stringify(outcome)).not.toContain('sublease-consent');
    expect(copy.hasLink()).toBe(true);
  });

  it('再試一次：複製的是同一個連結，不再取得（取得會讓這位先前的連結再作廢一次）', async () => {
    const fetchLink = vi.fn(found);
    const writeText = vi.fn<SignLinkClipboard['writeText']>().mockRejectedValueOnce(denied()).mockResolvedValueOnce(undefined);
    const copy = createConsentLinkCopy({ name: '李小姐', origin: ORIGIN, fetchLink, clipboard: textOnly(writeText) });
    expect((await copy.run()).kind).toBe('copy_blocked');
    const second = await copy.run();
    expect(second).toEqual({ kind: 'copied', message: '已複製李小姐的轉租同意確認書連結', expiresAt: '2026-12-29T02:00:00.000Z' });
    expect(fetchLink).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledTimes(2);
    expect(writeText).toHaveBeenNthCalledWith(1, LINK);
    expect(writeText).toHaveBeenNthCalledWith(2, LINK);
  });

  it('再試一次也被擋下：仍是複製失敗，仍然只取得一次', async () => {
    const fetchLink = vi.fn(found);
    const copy = createConsentLinkCopy({
      name: '李小姐',
      origin: ORIGIN,
      fetchLink,
      clipboard: textOnly(async () => {
        throw new ClipboardUnsupportedError();
      }),
    });
    expect(await copy.run()).toMatchObject({ kind: 'copy_blocked', cause: 'unsupported' });
    expect(await copy.run()).toMatchObject({ kind: 'copy_blocked', cause: 'unsupported' });
    expect(fetchLink).toHaveBeenCalledTimes(1);
  });

  it('ClipboardItem 路徑被擋下後，再試一次改用 writeText 複製同一個連結（連結已在手上，不必再等）', async () => {
    const writeLazy = vi.fn(async (text: Promise<string>) => {
      await text;
      throw denied();
    });
    const writeText = vi.fn(async () => undefined);
    const fetchLink = vi.fn(found);
    const copy = createConsentLinkCopy({ name: '李小姐', origin: ORIGIN, fetchLink, clipboard: { writeLazy, writeText } });
    expect((await copy.run()).kind).toBe('copy_blocked');
    expect((await copy.run()).kind).toBe('copied');
    expect(writeText).toHaveBeenCalledWith(LINK);
    expect(fetchLink).toHaveBeenCalledTimes(1);
  });

  it('再試一次在點擊當下同步複製：呼叫後、第一個 await 之前就寫剪貼簿（Safari）', async () => {
    const writeText = vi.fn<SignLinkClipboard['writeText']>().mockRejectedValueOnce(denied()).mockResolvedValueOnce(undefined);
    const copy = createConsentLinkCopy({ name: '李小姐', origin: ORIGIN, fetchLink: found, clipboard: textOnly(writeText) });
    await copy.run();
    const pending = copy.run();
    expect(writeText).toHaveBeenCalledTimes(2);
    await pending;
  });
});

describe('文字：複製失敗的說明', () => {
  it('寫出連結已取得、先前的連結已失效，與關閉後不能再取得', () => {
    const t = CONSENT_LINK_TEXT.blockedNote;
    expect(t).toContain('先前的連結已失效');
    expect(t).toContain('關閉');
    expect(t).toContain('重新取得');
  });
});
