// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { contractSendingResponse } from '@/lib/contract-sending';
import { MANDATOR_CONTACT_TEXT, mandatorContactSaveErrorText } from '@/lib/labels/mandator-contact-labels';
import { MANDATOR_CONTACT_MESSAGES } from '@/lib/mandator-contact-rules';
import { MANDATOR_NOTICE_MESSAGES, MANDATOR_NOTICE_TEXT_VERSION } from '@/lib/mandator-notice-choice';
import { getMandatorContact, putMandatorContact } from './mandator-contact-api';

// 委託人資料 API 的呼叫與錯誤文字對照（MIL-212 畫面段乙）。

const CASE_ID = '01HZ0000000000000000000001';
const VIEW = { contactFilled: true, editable: true, contact: { registeredAddress: '甲地址', mailingAddress: '乙地址', phone: '0912-345-678' }, notice: { applicable: false, choice: null } };

function mockFetch(status: number, body: unknown) {
  const fn = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));
  vi.stubGlobal('fetch', fn);
  return fn;
}

afterEach(() => vi.unstubAllGlobals());

describe('API 呼叫', () => {
  it('讀取：GET，網址不帶任何值，取出 data', async () => {
    const fn = mockFetch(200, { data: VIEW });
    const result = await getMandatorContact(CASE_ID);
    expect(fn).toHaveBeenCalledWith(`/api/cases/${CASE_ID}/mandator-contact`, undefined);
    expect(result).toEqual({ ok: true, data: VIEW });
  });

  it('讀取：404 回失敗與狀態碼，畫面據此不顯示', async () => {
    mockFetch(404, { error: '找不到案件' });
    const result = await getMandatorContact(CASE_ID);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.status).toBe(404);
  });

  it('存檔：PUT，本文只有三個鍵，網址不帶值', async () => {
    const fn = mockFetch(200, { data: VIEW });
    const result = await putMandatorContact(CASE_ID, { ...VIEW.contact });
    const [url, init] = fn.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`/api/cases/${CASE_ID}/mandator-contact`);
    expect(url).not.toContain('0912');
    expect(init.method).toBe('PUT');
    expect(JSON.parse(init.body as string)).toEqual(VIEW.contact);
    expect(result).toEqual({ ok: true, data: VIEW });
  });

  it('存檔帶電子通知的選擇（#1321）：本文多一個 electronicNotice，附現行的文字版本', async () => {
    const fn = mockFetch(200, { data: VIEW });
    await putMandatorContact(CASE_ID, { ...VIEW.contact }, { email: true, platform: false });
    const [, init] = fn.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({ ...VIEW.contact, electronicNotice: { email: true, platform: false, textVersion: MANDATOR_NOTICE_TEXT_VERSION } });
  });

  it('存檔：409 notice_stale 回請重新整理的說明', async () => {
    mockFetch(409, { error: 'x', code: 'notice_stale' });
    const result = await putMandatorContact(CASE_ID, { ...VIEW.contact }, { email: true, platform: true });
    expect(result).toMatchObject({ ok: false, status: 409, message: MANDATOR_NOTICE_MESSAGES.stale });
  });

  it('存檔：409 not_draft 回固定說明', async () => {
    mockFetch(409, { error: '合約已送出，不能再修改', code: 'not_draft' });
    const result = await putMandatorContact(CASE_ID, { ...VIEW.contact });
    expect(result).toEqual({ ok: false, status: 409, code: 'not_draft', message: MANDATOR_CONTACT_TEXT.notDraft });
  });

  it('存檔：送簽處理中（409 contract_sending）說明正在送簽，不說儲存失敗（#1639）', async () => {
    const refused = contractSendingResponse();
    mockFetch(refused.status, await refused.json());
    const result = await putMandatorContact(CASE_ID, { ...VIEW.contact });
    expect(result).toEqual({ ok: false, status: 409, code: 'contract_sending', message: '這份合約正在送簽，暫時不能修改，請稍後重新整理再試' });
  });

  it('存檔：400 只採用規則檔的訊息', async () => {
    mockFetch(400, { error: MANDATOR_CONTACT_MESSAGES.phoneInvalid });
    const result = await putMandatorContact(CASE_ID, { ...VIEW.contact });
    expect(result).toMatchObject({ ok: false, status: 400, message: MANDATOR_CONTACT_MESSAGES.phoneInvalid });
  });

  it('網路失敗：status 0，固定文字，不丟例外', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('offline');
      }),
    );
    expect(await putMandatorContact(CASE_ID, { ...VIEW.contact })).toEqual({ ok: false, status: 0, code: null, message: MANDATOR_CONTACT_TEXT.saveFailed });
  });

  it('回應沒有 JSON 本文時用狀態碼判斷', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('oops', { status: 500 })));
    const result = await getMandatorContact(CASE_ID);
    expect(result).toMatchObject({ ok: false, status: 500 });
  });
});

describe('mandatorContactSaveErrorText', () => {
  it('不認得的伺服器訊息不顯示', () => {
    expect(mandatorContactSaveErrorText(400, null, '含有地址 台北市的訊息')).toBe(MANDATOR_CONTACT_TEXT.saveFailed);
    expect(mandatorContactSaveErrorText(500, null, 'boom')).toBe(MANDATOR_CONTACT_TEXT.saveFailed);
    expect(mandatorContactSaveErrorText(409, 'other', null)).toBe(MANDATOR_CONTACT_TEXT.saveFailed);
  });
});
