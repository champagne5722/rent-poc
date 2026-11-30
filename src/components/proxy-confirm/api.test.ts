// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PROXY_DRAFT_INVALID_MESSAGE, PROXY_LINK_INVALID_MESSAGE, PROXY_STORE_UNAVAILABLE_MESSAGE } from '@/lib/proxy-requests/texts';
import { loadProxyConfirmation, parseContactView, parseView, proxyConfirmPath, submitProxyAnswer, submitProxyContact, type ProxyConfirmView } from './api';
import { apiData, contactApiData } from './fixtures';
import { NETWORK_FAILED_MESSAGE } from './texts';

// 代辦申請確認頁呼叫公開 API 的部分（MIL-258 畫面段乙）。用假的 fetch 檢查請求的內容與各種回應的處理。

const CODE = 'B'.repeat(43);
const VIEW = parseView(apiData()) as ProxyConfirmView;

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
  it('200：回傳資料。請求打 GET /api/proxy-confirm/<碼>，只送同網域、不送 Referer、不快取', async () => {
    const calls = stubFetch(() => json({ data: apiData() }));
    const load = await loadProxyConfirmation(CODE);
    expect(load).toEqual({ kind: 'ready', view: apiData() });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`/api/proxy-confirm/${CODE}`);
    expect(calls[0].init).toMatchObject({ cache: 'no-store', credentials: 'same-origin', referrerPolicy: 'no-referrer' });
    expect(calls[0].init?.method).toBeUndefined();
  });

  it('憑證模式是 same-origin，不是 omit：demo 的 Basic Auth 要靠瀏覽器帶憑證', async () => {
    const calls = stubFetch(() => json({ data: apiData() }));
    await loadProxyConfirmation(CODE);
    await submitProxyAnswer(CODE, VIEW, 'confirmed');
    await submitProxyAnswer(CODE, VIEW, 'declined');
    expect(calls).toHaveLength(3);
    for (const call of calls) expect(call.init?.credentials).toBe('same-origin');
  });

  it('API 多回的欄位不會進到頁面：只留頁面要用的欄位', () => {
    const view = parseView({ ...apiData(), contract_id: 'C-1', expires_at: '2026-12-01', onboarded: true, proxy_owner: { id: 'x' } });
    expect(Object.keys(view as object).sort()).toEqual(
      ['kind', 'kind_label', 'notice', 'owner_name', 'practice', 'principal_notice', 'property', 'statement', 'transcript_notice'],
    );
    expect(JSON.stringify(view)).not.toContain('C-1');
    expect(JSON.stringify(view)).not.toContain('proxy_owner');
  });

  it('三份告知的全文原樣保留，不改寫也不刪標示文字', () => {
    const data = apiData();
    const view = parseView(data) as ProxyConfirmView;
    expect(view.notice.paragraphs).toEqual(data.notice.paragraphs);
    expect(view.transcript_notice).toEqual(data.transcript_notice);
    expect(view.principal_notice).toEqual(data.principal_notice);
    expect(view.transcript_notice.text).toBe(data.transcript_notice.text);
  });

  it('建號是 null 時，仍然是有效的資料', () => {
    const data = apiData();
    data.property.building_text = null as unknown as string;
    expect((parseView(data) as ProxyConfirmView).property.building_text).toBeNull();
  });

  it('404：回無效，文字用 API 回的訊息，不分原因', async () => {
    stubFetch(() => json({ error: PROXY_LINK_INVALID_MESSAGE }, 404));
    expect(await loadProxyConfirmation(CODE)).toEqual({ kind: 'invalid', message: PROXY_LINK_INVALID_MESSAGE });
  });

  it('404 沒有訊息時，用固定的後備文字', async () => {
    stubFetch(() => json({}, 404));
    expect(await loadProxyConfirmation(CODE)).toEqual({ kind: 'invalid', message: PROXY_LINK_INVALID_MESSAGE });
  });

  it('5xx、網路錯誤與形狀不對：都是載入失敗，不是連結的問題', async () => {
    stubFetch(() => json({ error: 'x' }, 500));
    expect(await loadProxyConfirmation(CODE)).toEqual({ kind: 'failed' });
    stubFetch(() => Promise.reject(new Error('offline')));
    expect(await loadProxyConfirmation(CODE)).toEqual({ kind: 'failed' });
    stubFetch(() => json({ data: { ...apiData(), transcript_notice: undefined } }));
    expect(await loadProxyConfirmation(CODE)).toEqual({ kind: 'failed' });
    stubFetch(() => json({ data: { ...apiData(), statement: { version: 'v', sentences: [], consent_sentence: '同意' } } }));
    expect(await loadProxyConfirmation(CODE)).toEqual({ kind: 'failed' });
  });

  it('碼放進網址前會編碼', () => {
    expect(proxyConfirmPath('a/b?c', '/confirm')).toBe('/api/proxy-confirm/a%2Fb%3Fc/confirm');
  });
});

describe('確認', () => {
  it('POST confirm，本文帶四個版本：兩個字串、兩個整數，都取自頁面載入時 API 給的值', async () => {
    const calls = stubFetch(() => json({ data: { outcome: 'confirmed' } }));
    expect(await submitProxyAnswer(CODE, VIEW, 'confirmed')).toEqual({ kind: 'done', outcome: 'confirmed' });
    expect(calls[0].url).toBe(`/api/proxy-confirm/${CODE}/confirm`);
    expect(calls[0].init?.method).toBe('POST');
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({
      noticeVersion: VIEW.notice.version,
      statementVersion: VIEW.statement.version,
      transcriptNoticeVersion: VIEW.transcript_notice.version,
      principalNoticeVersion: VIEW.principal_notice.version,
    });
    const body = JSON.parse(String(calls[0].init?.body));
    expect(Number.isInteger(body.transcriptNoticeVersion)).toBe(true);
    expect(Number.isInteger(body.principalNoticeVersion)).toBe(true);
  });

  it('409：回版本過期，不帶訊息。code 是四種中的哪一種都一樣處理', async () => {
    for (const code of ['notice_stale', 'statement_stale', 'transcript_notice_stale', 'principal_notice_stale']) {
      stubFetch(() => json({ error: '已更新', code }, 409));
      expect(await submitProxyAnswer(CODE, VIEW, 'confirmed')).toEqual({ kind: 'stale' });
    }
  });

  it('422：顯示 API 的固定訊息，能再按一次', async () => {
    stubFetch(() => json({ error: PROXY_DRAFT_INVALID_MESSAGE }, 422));
    expect(await submitProxyAnswer(CODE, VIEW, 'confirmed')).toEqual({ kind: 'retry', message: PROXY_DRAFT_INVALID_MESSAGE });
  });

  it('503：顯示 API 的固定訊息，能再按一次', async () => {
    stubFetch(() => json({ error: PROXY_STORE_UNAVAILABLE_MESSAGE }, 503));
    expect(await submitProxyAnswer(CODE, VIEW, 'confirmed')).toEqual({ kind: 'retry', message: PROXY_STORE_UNAVAILABLE_MESSAGE });
  });

  it('404：連結已失效，回無效', async () => {
    stubFetch(() => json({ error: PROXY_LINK_INVALID_MESSAGE }, 404));
    expect(await submitProxyAnswer(CODE, VIEW, 'confirmed')).toEqual({ kind: 'invalid', message: PROXY_LINK_INVALID_MESSAGE });
  });

  it('400、5xx 沒有訊息時，用固定的後備文字；網路錯誤用網路的後備文字', async () => {
    stubFetch(() => json({}, 500));
    expect((await submitProxyAnswer(CODE, VIEW, 'confirmed')).kind).toBe('retry');
    stubFetch(() => Promise.reject(new Error('offline')));
    expect(await submitProxyAnswer(CODE, VIEW, 'confirmed')).toEqual({ kind: 'retry', message: NETWORK_FAILED_MESSAGE });
  });
});

describe('否認', () => {
  it('POST decline，不帶本文', async () => {
    const calls = stubFetch(() => json({ data: { outcome: 'declined' } }));
    expect(await submitProxyAnswer(CODE, VIEW, 'declined')).toEqual({ kind: 'done', outcome: 'declined' });
    expect(calls[0].url).toBe(`/api/proxy-confirm/${CODE}/decline`);
    expect(calls[0].init?.method).toBe('POST');
    expect(calls[0].init?.body).toBeUndefined();
  });

  it('404：連結已失效，回無效', async () => {
    stubFetch(() => json({ error: PROXY_LINK_INVALID_MESSAGE }, 404));
    expect(await submitProxyAnswer(CODE, VIEW, 'declined')).toEqual({ kind: 'invalid', message: PROXY_LINK_INVALID_MESSAGE });
  });
});

describe('屋主填三項（MIL-265）', () => {
  const CONTACT = { registeredAddress: '台北市某路 1 號', mailingAddress: '台北市某路 2 號', phone: '0912-345-678' };

  it('確認時帶 mandatorContact', async () => {
    const calls = stubFetch(() => json({ data: { outcome: 'confirmed' } }));
    await submitProxyAnswer(CODE, VIEW, 'confirmed', CONTACT);
    expect(JSON.parse(String(calls[0].init?.body)).mandatorContact).toEqual(CONTACT);
    await submitProxyAnswer(CODE, VIEW, 'confirmed');
    expect(JSON.parse(String(calls[1].init?.body))).not.toHaveProperty('mandatorContact');
  });

  it('確認連結 404 時再讀補填連結，讀到就回補填頁的資料', async () => {
    const calls = stubFetch((call) =>
      call.url.endsWith('/contact') ? json({ data: contactApiData() }) : json({ error: '連結無效' }, 404),
    );
    const load = await loadProxyConfirmation(CODE);
    expect(load).toMatchObject({ kind: 'contact', view: { owner_name: '林屋主', property_address: null, notice: { version: 'proxy-notice-v3' } } });
    expect(calls.map((c) => c.url)).toEqual([`/api/proxy-confirm/${CODE}`, `/api/proxy-confirm/${CODE}/contact`]);
  });

  it('兩個連結都 404 才算無效', async () => {
    stubFetch(() => json({ error: '連結無效' }, 404));
    expect(await loadProxyConfirmation(CODE)).toEqual({ kind: 'invalid', message: '連結無效' });
  });

  const CONTACT_VIEW = parseContactView(contactApiData())!;

  it('補填頁的資料帶告知（版本與句子）與同意句', () => {
    expect(CONTACT_VIEW.notice.version).toBe('proxy-notice-v3');
    expect(CONTACT_VIEW.notice.lines.join('')).toContain('蒐集的目的：把你的戶籍地址、通訊地址與聯絡電話記載在你與北辰租賃的委託管理契約');
    expect(CONTACT_VIEW.consent_sentence).toContain('同意');
    expect(parseContactView({ ...contactApiData(), notice: undefined })).toBeNull();
    expect(parseContactView({ ...contactApiData(), consent_sentence: undefined })).toBeNull();
  });

  it('補填：POST contact，本文是告知版本加三項，成功回 done', async () => {
    const calls = stubFetch(() => json({ data: { outcome: 'filled' } }));
    expect(await submitProxyContact(CODE, CONTACT_VIEW, CONTACT)).toEqual({ kind: 'done' });
    expect(calls[0].url).toBe(`/api/proxy-confirm/${CODE}/contact`);
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({ noticeVersion: 'proxy-notice-v3', ...CONTACT });
  });

  it('補填：404 回無效，409 回告知過期，400 與網路錯誤可以再按一次', async () => {
    stubFetch(() => json({ error: '連結無效' }, 404));
    expect(await submitProxyContact(CODE, CONTACT_VIEW, CONTACT)).toEqual({ kind: 'invalid', message: '連結無效' });
    stubFetch(() => json({ error: '個資告知已更新' }, 409));
    expect(await submitProxyContact(CODE, CONTACT_VIEW, CONTACT)).toEqual({ kind: 'stale' });
    stubFetch(() => json({ error: '聯絡電話格式有誤' }, 400));
    expect(await submitProxyContact(CODE, CONTACT_VIEW, CONTACT)).toEqual({ kind: 'retry', message: '聯絡電話格式有誤' });
  });
});
