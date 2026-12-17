// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PAPER_LINK_INVALID_MESSAGE, PAPER_PROCESSING_FAILED_MESSAGE } from '@/lib/paper-signing/texts';
import { loadConfirmation, NETWORK_FAILED_MESSAGE, parseView, scanPath, submitAnswer, type ConfirmationView } from './api';

// 確認頁呼叫公開 API 的部分（MIL-250 畫面段乙，API 在 MIL-248）。用假的 fetch 檢查請求的內容與各種回應的處理。

const CODE = 'B'.repeat(43);

const DATA = {
  practice_name: '北辰租賃',
  document_name: '住宅租賃契約書',
  party_a: { title: '出租人', name: '林屋主' },
  party_b: { title: '承租人', name: '王小明' },
  property_address: '台北市大安區和平東路二段 100 號',
  signed_on: '2026-11-01',
  seat_title: '承租人',
  notice: { version: 'paper-notice-v1', paragraphs: ['告知一', '告知二'] },
  statement: { version: 'paper-statement-v1', text: '確認文字' },
};

const VIEW = parseView(DATA) as ConfirmationView;

type Call = { url: string; init: RequestInit | undefined };

function stubFetch(respond: (call: Call) => Response | Promise<Response>): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const call = { url, init };
      calls.push(call);
      return respond(call);
    }),
  );
  return calls;
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

afterEach(() => vi.unstubAllGlobals());

describe('讀資料', () => {
  it('200：回傳資料。請求打 GET /api/paper-confirm/<碼>，只送同網域、不送 Referer、不快取', async () => {
    const calls = stubFetch(() => json({ data: DATA }));
    const load = await loadConfirmation(CODE);
    expect(load).toEqual({ kind: 'ready', view: DATA });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`/api/paper-confirm/${CODE}`);
    expect(calls[0].init).toMatchObject({ cache: 'no-store', credentials: 'same-origin', referrerPolicy: 'no-referrer' });
    expect(calls[0].init?.method).toBeUndefined();
  });

  it('API 多回的欄位不會進到頁面：只留頁面要用的欄位', () => {
    const view = parseView({ ...DATA, contract_id: 'C-1', expires_at: '2026-12-01', other_party: { name: '別人' }, outcome: 'confirmed' });
    expect(Object.keys(view as object).sort()).toEqual(
      ['document_name', 'notice', 'party_a', 'party_b', 'practice_name', 'property_address', 'seat_title', 'signed_on', 'statement'],
    );
    expect(JSON.stringify(view)).not.toContain('C-1');
    expect(JSON.stringify(view)).not.toContain('別人');
  });

  it('404：無效的連結，用 API 回的訊息，不分原因', async () => {
    stubFetch(() => json({ error: PAPER_LINK_INVALID_MESSAGE }, 404));
    expect(await loadConfirmation(CODE)).toEqual({ kind: 'invalid', message: PAPER_LINK_INVALID_MESSAGE });
  });

  it('404 但本文不是 JSON：仍然是同一個無效連結的畫面，文字用固定的訊息', async () => {
    stubFetch(() => new Response('not found', { status: 404 }));
    expect(await loadConfirmation(CODE)).toEqual({ kind: 'invalid', message: PAPER_LINK_INVALID_MESSAGE });
  });

  it('5xx、網路錯誤、資料形狀不對：都是載入失敗，不當成無效連結', async () => {
    stubFetch(() => json({ error: 'x' }, 500));
    expect(await loadConfirmation(CODE)).toEqual({ kind: 'failed' });
    stubFetch(() => {
      throw new TypeError('network');
    });
    expect(await loadConfirmation(CODE)).toEqual({ kind: 'failed' });
    stubFetch(() => json({ data: { ...DATA, notice: { version: 1 } } }));
    expect(await loadConfirmation(CODE)).toEqual({ kind: 'failed' });
    stubFetch(() => json({ data: null }));
    expect(await loadConfirmation(CODE)).toEqual({ kind: 'failed' });
  });

  it('碼放進路徑前會編碼，掃描檔的連結也一樣', async () => {
    const calls = stubFetch(() => json({ data: DATA }));
    await loadConfirmation('a/b?c');
    expect(calls[0].url).toBe('/api/paper-confirm/a%2Fb%3Fc');
    expect(scanPath(CODE)).toBe(`/api/paper-confirm/${CODE}/scan`);
  });
});

describe('確認', () => {
  it('POST confirm，本文帶 API 給的告知版本與確認文字版本', async () => {
    const calls = stubFetch(() => json({ data: { outcome: 'confirmed' } }));
    const result = await submitAnswer(CODE, VIEW, 'confirmed', '這段原因不會送出');
    expect(result).toEqual({ kind: 'done', outcome: 'confirmed' });
    expect(calls[0].url).toBe(`/api/paper-confirm/${CODE}/confirm`);
    expect(calls[0].init?.method).toBe('POST');
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({ noticeVersion: 'paper-notice-v1', statementVersion: 'paper-statement-v1' });
    expect(calls[0].init).toMatchObject({ credentials: 'same-origin', referrerPolicy: 'no-referrer' });
  });
});

describe('否認', () => {
  it('POST decline，本文帶告知版本與原因（去掉前後空白）', async () => {
    const calls = stubFetch(() => json({ data: { outcome: 'declined' } }));
    const result = await submitAnswer(CODE, VIEW, 'declined', '  我沒有簽過  ');
    expect(result).toEqual({ kind: 'done', outcome: 'declined' });
    expect(calls[0].url).toBe(`/api/paper-confirm/${CODE}/decline`);
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({ noticeVersion: 'paper-notice-v1', reason: '我沒有簽過' });
  });

  it('原因沒填或只有空白時，不送 reason', async () => {
    const calls = stubFetch(() => json({ data: { outcome: 'declined' } }));
    await submitAnswer(CODE, VIEW, 'declined', '   ');
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({ noticeVersion: 'paper-notice-v1' });
  });
});

describe('送出的錯誤', () => {
  it('404：連結已失效，是同一個無效連結的畫面', async () => {
    stubFetch(() => json({ error: PAPER_LINK_INVALID_MESSAGE }, 404));
    expect(await submitAnswer(CODE, VIEW, 'confirmed', '')).toEqual({ kind: 'invalid', message: PAPER_LINK_INVALID_MESSAGE });
  });

  it('409：告知或確認文字已更新，請對方重新整理', async () => {
    stubFetch(() => json({ error: '個資告知已更新，請重新整理頁面並閱讀後再回答', code: 'notice_stale' }, 409));
    expect(await submitAnswer(CODE, VIEW, 'confirmed', '')).toEqual({
      kind: 'stale',
      message: '個資告知已更新，請重新整理頁面並閱讀後再回答',
    });
  });

  it('500：請對方稍後再按一次，用 API 的訊息', async () => {
    stubFetch(() => json({ error: PAPER_PROCESSING_FAILED_MESSAGE }, 500));
    expect(await submitAnswer(CODE, VIEW, 'declined', '')).toEqual({ kind: 'retry', message: PAPER_PROCESSING_FAILED_MESSAGE });
  });

  it('400 與本文不是 JSON：能再按一次，訊息用固定的文字', async () => {
    stubFetch(() => json({ error: '請求的內容不正確' }, 400));
    expect(await submitAnswer(CODE, VIEW, 'confirmed', '')).toEqual({ kind: 'retry', message: '請求的內容不正確' });
    stubFetch(() => new Response('<html>bad gateway</html>', { status: 502 }));
    expect(await submitAnswer(CODE, VIEW, 'confirmed', '')).toEqual({ kind: 'retry', message: PAPER_PROCESSING_FAILED_MESSAGE });
  });

  it('網路錯誤：請對方檢查連線後再按一次', async () => {
    stubFetch(() => {
      throw new TypeError('network');
    });
    expect(await submitAnswer(CODE, VIEW, 'confirmed', '')).toEqual({ kind: 'retry', message: NETWORK_FAILED_MESSAGE });
  });
});
