import { describe, expect, it, vi } from 'vitest';
import {
  REKEY_ALREADY_RESOLVED_MESSAGE,
  REKEY_FORBIDDEN_MESSAGE,
  REKEY_NETWORK_MESSAGE,
  REKEY_NOT_FOUND_MESSAGE,
  REKEY_OUTCOME_MESSAGES,
} from './rekey-display';
import { classifyRekeyFailure, classifyTranscriptFailure, rekeyDecisionUrl, rekeyTranscriptUrl, sendConsent, sendRekeyDecision, sendRekeyTranscript } from './rekey-flow';

// 修正建號的呼叫流程（MIL-219 畫面段）：決定的 body 與網址、409 的三種 code、補傳謄本的各種回應。

const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const fakeFetch = (res: Response | Error) => vi.fn<typeof fetch>(async () => {
  if (res instanceof Error) throw res;
  return res;
});

describe('sendRekeyDecision：送出的內容', () => {
  it('核准：POST 到 rekey-decision，body 帶兩項比對', async () => {
    const fetcher = fakeFetch(reply(200, { data: { outcome: 'approved' } }));
    const result = await sendRekeyDecision(fetcher, 'ITEM 1', { verdict: 'approve', key_match: true, holder_match: true });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0];
    expect(url).toBe(rekeyDecisionUrl('ITEM 1'));
    expect(url).toBe('/api/desk/ownership/ITEM%201/rekey-decision');
    expect(init?.method).toBe('POST');
    expect(JSON.parse(String(init?.body))).toEqual({ verdict: 'approve', key_match: true, holder_match: true });
    expect(result).toEqual({ kind: 'done', outcome: 'approved', message: REKEY_OUTCOME_MESSAGES.approved });
  });

  it('駁回：body 帶原因', async () => {
    const fetcher = fakeFetch(reply(200, { data: { outcome: 'rejected' } }));
    const result = await sendRekeyDecision(fetcher, 'I1', { verdict: 'reject', reason: '請確認謄本' });
    expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body))).toEqual({ verdict: 'reject', reason: '請確認謄本' });
    expect(result).toEqual({ kind: 'done', outcome: 'rejected', message: REKEY_OUTCOME_MESSAGES.rejected });
  });

  it('申請的建號與現在相同：unchanged', async () => {
    const result = await sendRekeyDecision(fakeFetch(reply(200, { data: { outcome: 'unchanged' } })), 'I1', { verdict: 'approve', key_match: true, holder_match: true });
    expect(result).toMatchObject({ kind: 'done', outcome: 'unchanged' });
  });

  it('回應的結果無法辨識：當成狀態已變，重新讀取', async () => {
    const result = await sendRekeyDecision(fakeFetch(reply(200, { data: { outcome: 'weird' } })), 'I1', { verdict: 'reject', reason: 'x' });
    expect(result).toMatchObject({ kind: 'failure', failure: { kind: 'already_resolved' } });
  });

  it('網路錯誤', async () => {
    const result = await sendRekeyDecision(fakeFetch(new Error('offline')), 'I1', { verdict: 'reject', reason: 'x' });
    expect(result).toEqual({ kind: 'failure', failure: { kind: 'other', message: REKEY_NETWORK_MESSAGE } });
  });
});

describe('classifyRekeyFailure：409 的三種 code 與其他回應', () => {
  it('blocked：帶 API 給營運者的說明', () => {
    expect(classifyRekeyFailure(409, { code: 'blocked', reason: 'in_use', error: '這個物件有進行中的簽署，結束後才能核准' })).toEqual({
      kind: 'blocked',
      message: '這個物件有進行中的簽署，結束後才能核准',
    });
  });

  it('checks_failed：field 指出哪一項', () => {
    expect(classifyRekeyFailure(409, { code: 'checks_failed', field: 'holder_match', error: '兩項比對都必須相符才能核准，不符時請駁回' })).toMatchObject({
      kind: 'checks_failed',
      field: 'holder_match',
    });
    expect(classifyRekeyFailure(409, { code: 'checks_failed', field: 'key_match' })).toMatchObject({ kind: 'checks_failed', field: 'key_match' });
  });

  it('already_resolved：用固定文字，畫面要重新讀取', () => {
    expect(classifyRekeyFailure(409, { code: 'already_resolved', error: '這個項目已經決定過' })).toEqual({ kind: 'already_resolved', message: REKEY_ALREADY_RESOLVED_MESSAGE });
  });

  it('沒有 code 的 409：顯示 API 的文字，不猜是哪一種', () => {
    const failure = classifyRekeyFailure(409, { error: '某個說明' });
    expect(failure.kind).toBe('other');
    expect(failure.message).toContain('某個說明');
  });

  it('400：欄位有誤，field 指出哪一欄', () => {
    expect(classifyRekeyFailure(400, { field: 'reason', error: '原因不得超過 200 字' })).toEqual({ kind: 'field', field: 'reason', message: '原因不得超過 200 字' });
  });

  it('400 但沒有認得的欄位：other', () => {
    expect(classifyRekeyFailure(400, { field: 'unknown', error: '壞了' }).kind).toBe('other');
  });

  it('401 與 403：只有營運者能決定', () => {
    expect(classifyRekeyFailure(401, {})).toEqual({ kind: 'forbidden', message: REKEY_FORBIDDEN_MESSAGE });
    expect(classifyRekeyFailure(403, {})).toEqual({ kind: 'forbidden', message: REKEY_FORBIDDEN_MESSAGE });
  });

  it('404：找不到項目', () => {
    expect(classifyRekeyFailure(404, { error: '審核項目不存在' })).toEqual({ kind: 'not_found', message: REKEY_NOT_FOUND_MESSAGE });
  });

  it('500：顯示 API 的文字加上重試說明', () => {
    expect(classifyRekeyFailure(500, { error: '伺服器錯誤' }).message).toContain('伺服器錯誤');
  });
});

describe('sendRekeyTranscript：補傳新謄本', () => {
  const file = new Blob(['x'], { type: 'application/pdf' });

  it('成功：multipart，欄位是 file', async () => {
    const fetcher = fakeFetch(reply(201, { data: { id: 'P1', transcript_id: 'T1' } }));
    const result = await sendRekeyTranscript(fetcher, 'P 1', file);
    const [url, init] = fetcher.mock.calls[0];
    expect(url).toBe(rekeyTranscriptUrl('P 1'));
    expect(url).toBe('/api/properties/P%201/anchor-key/transcript');
    expect(init?.method).toBe('POST');
    expect(init?.body).toBeInstanceOf(FormData);
    expect((init?.body as FormData).get('file')).toBeTruthy();
    expect(result).toEqual({ kind: 'attached' });
  });

  it('網路錯誤', async () => {
    expect(await sendRekeyTranscript(fakeFetch(new Error('offline')), 'P1', file)).toEqual({ kind: 'failure', failure: { kind: 'other', message: REKEY_NETWORK_MESSAGE } });
  });

  it('失敗的回應依 API 的 code 分類', async () => {
    const cases: Array<[number, Record<string, unknown>, string]> = [
      [403, { code: 'consent_required', error: '請先閱讀並同意謄本與身分證件個資告知' }, 'consent_required'],
      [409, { code: 'no_open_request', error: '沒有等待審核的修正建號' }, 'no_open_request'],
      [409, { code: 'not_verified', error: '物件目前不能修正建號' }, 'not_verified'],
      [409, { code: 'archived', error: '物件已封存' }, 'archived'],
      [400, { field: 'file', error: '謄本必須是 PDF、PNG 或 JPG' }, 'file'],
      [404, { error: '找不到物件' }, 'other'],
    ];
    for (const [status, body, kind] of cases) {
      const result = await sendRekeyTranscript(fakeFetch(reply(status, body)), 'P1', file);
      expect(result).toMatchObject({ kind: 'failure', failure: { kind } });
    }
  });

  it('403 但不是 consent_required：不當成還沒同意', () => {
    expect(classifyTranscriptFailure(403, { error: '沒有權限' }).kind).toBe('other');
  });

  it('文字用 API 給的說明', () => {
    expect(classifyTranscriptFailure(409, { code: 'no_open_request', error: '這個物件沒有等待審核的修正建號，請先送出修正' }).message).toBe('這個物件沒有等待審核的修正建號，請先送出修正');
  });
});

describe('sendConsent：個資告知', () => {
  it('同意：POST decision 與 version，回傳 agreed', async () => {
    const fetcher = fakeFetch(reply(200, { data: { consent: { agreed: true } } }));
    const result = await sendConsent(fetcher, 'P 1', 'agree', 3);
    expect(fetcher.mock.calls[0][0]).toBe('/api/properties/P%201/ownership/consent');
    expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body))).toEqual({ decision: 'agree', version: 3 });
    expect(result).toEqual({ kind: 'recorded', agreed: true });
  });

  it('反對：本文同樣帶 version，agreed 是 false', async () => {
    const fetcher = fakeFetch(reply(200, { data: { consent: { agreed: false } } }));
    expect(await sendConsent(fetcher, 'P1', 'object', 2)).toEqual({ kind: 'recorded', agreed: false });
    expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body))).toEqual({ decision: 'object', version: 2 });
  });

  it('409 加 notice_stale：回傳 stale，讓畫面重新載入告知', async () => {
    expect(await sendConsent(fakeFetch(reply(409, { error: '個資告知已更新', code: 'notice_stale' })), 'P1', 'agree', 1)).toEqual({ kind: 'stale' });
  });

  it('其他 409 不算過期', async () => {
    expect(await sendConsent(fakeFetch(reply(409, { error: '別的狀態', code: 'archived' })), 'P1', 'agree', 1)).toMatchObject({ kind: 'failure' });
  });

  it('失敗：回傳說明', async () => {
    expect(await sendConsent(fakeFetch(reply(500, { error: '記錄失敗' })), 'P1', 'agree', 1)).toMatchObject({ kind: 'failure' });
    expect(await sendConsent(fakeFetch(new Error('offline')), 'P1', 'agree', 1)).toEqual({ kind: 'failure', message: REKEY_NETWORK_MESSAGE });
  });
});
