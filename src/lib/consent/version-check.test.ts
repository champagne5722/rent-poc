import { describe, expect, it } from 'vitest';
import { NOTICE_TYPES } from './notices';
import { NOTICE_STALE_CODE, NOTICE_STALE_MESSAGE, checkNoticeVersion, currentNoticeVersion, matchCurrentVersion, noticeStaleResponse } from './version-check';

// MIL-262：同意的請求必須帶使用者讀到的版本。測試不寫死版本號，用現行版本推算。

describe('matchCurrentVersion', () => {
  it.each(NOTICE_TYPES)('%s：現行版本符合，並回傳送出的版本', (type) => {
    const version = currentNoticeVersion(type);
    expect(matchCurrentVersion(type, version)).toEqual({ ok: true, version });
  });

  it.each(NOTICE_TYPES)('%s：不帶、舊版、新版、字串、非整數、null、物件都不符合', (type) => {
    const current = currentNoticeVersion(type);
    for (const submitted of [undefined, null, current - 1, current + 1, String(current), current + 0.5, Number.NaN, {}, [current]]) {
      expect(matchCurrentVersion(type, submitted)).toEqual({ ok: false });
    }
  });
});

describe('noticeStaleResponse', () => {
  it('預設：409，code 是 notice_stale，訊息沿用代辦確認頁的句子', async () => {
    const res = noticeStaleResponse();
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: NOTICE_STALE_MESSAGE, code: NOTICE_STALE_CODE });
    expect(NOTICE_STALE_CODE).toBe('notice_stale');
    expect(NOTICE_STALE_MESSAGE).toBe('個資告知已更新，請重新整理頁面並閱讀後再回答');
  });

  it('可指定 code、訊息與標頭（代辦確認頁一個請求有兩份告知）', async () => {
    const res = noticeStaleResponse({ code: 'transcript_notice_stale', message: '謄本個資告知已更新', headers: { 'Cache-Control': 'no-store' } });
    expect(res.status).toBe(409);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(await res.json()).toEqual({ code: 'transcript_notice_stale', error: '謄本個資告知已更新' });
  });
});

describe('checkNoticeVersion', () => {
  it('符合時回版本，不符時回 409 notice_stale', async () => {
    const version = currentNoticeVersion('transcript_id_pii');
    expect(checkNoticeVersion('transcript_id_pii', version)).toEqual({ ok: true, version });
    const stale = checkNoticeVersion('transcript_id_pii', version - 1);
    if (stale.ok) throw new Error('應該不符');
    expect(stale.response.status).toBe(409);
    expect(await stale.response.json()).toMatchObject({ code: 'notice_stale' });
  });
});
