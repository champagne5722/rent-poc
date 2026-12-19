import { describe, expect, it, vi } from 'vitest';
import { copyRequestLink, REQUEST_LINK_TEXT } from './copy-request-link';

// 申請連結與代填確認連結的複製（#980，規則：畫面不顯示網址，回饋寫明是哪一位屋主的連結）。

const URL_TEXT = 'https://example.test/owner-request/SECRETCODE';

describe('REQUEST_LINK_TEXT', () => {
  it('按鈕與回饋都寫明是哪一位屋主的哪種連結', () => {
    expect(REQUEST_LINK_TEXT.button('王小明', '確認連結')).toBe('複製給王小明的確認連結');
    expect(REQUEST_LINK_TEXT.copied('王小明', '確認連結')).toBe('已複製王小明的確認連結');
    expect(REQUEST_LINK_TEXT.copyFailed('王小明', '確認連結')).toContain('王小明的確認連結');
  });
});

describe('copyRequestLink', () => {
  it('把連結寫進剪貼簿，結果只有回饋文字、沒有網址', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const outcome = await copyRequestLink(URL_TEXT, '王小明', '申請連結', { writeText });
    expect(writeText).toHaveBeenCalledWith(URL_TEXT);
    expect(outcome).toEqual({ ok: true, message: '已複製王小明的申請連結' });
    expect(JSON.stringify(outcome)).not.toContain('SECRETCODE');
  });

  it('剪貼簿拒絕時回失敗回饋，寫明是哪一位的連結，也不含網址', async () => {
    const writeText = vi.fn().mockRejectedValue(new DOMException('no', 'NotAllowedError'));
    const outcome = await copyRequestLink(URL_TEXT, '屋主', '申請連結', { writeText });
    expect(outcome.ok).toBe(false);
    expect(outcome.message).toContain('屋主的申請連結');
    expect(outcome.message).not.toContain('SECRETCODE');
    expect(outcome.message).not.toContain('選取連結文字');
  });

  it('瀏覽器沒有剪貼簿功能時回失敗，不丟例外', async () => {
    const outcome = await copyRequestLink(URL_TEXT, '屋主', '申請連結', undefined);
    expect(outcome.ok).toBe(false);
  });
});
