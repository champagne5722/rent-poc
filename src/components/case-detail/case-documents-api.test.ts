// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { downloadCaseDocument, sendCaseDocument, voidCaseDocument } from './case-documents-api';

// 附件二重送、不動產說明書送簽與已簽檔下載的請求（#1047）。檢查都在 API，這裡送出並把結果換成給使用者看的一句話。

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const down = async () => {
  throw new TypeError('fetch failed');
};

describe('sendCaseDocument', () => {
  it('附件二打 sublease-consent/send，不動產說明書打 property-disclosure/send', async () => {
    const fetcher = vi.fn(async () => json(200, { data: { id: 'D1' } }));
    expect(await sendCaseDocument('C1', 'sublease_consent', fetcher)).toEqual({ ok: true, message: '附件二已送簽' });
    expect(fetcher).toHaveBeenCalledWith('/api/cases/C1/documents/sublease-consent/send', { method: 'POST' });
    expect(await sendCaseDocument('C1', 'property_disclosure', fetcher)).toEqual({ ok: true, message: '不動產說明書已送簽' });
    expect(fetcher).toHaveBeenLastCalledWith('/api/cases/C1/documents/property-disclosure/send', { method: 'POST' });
  });

  it('被擋下或簽署服務商失敗：API 的原因原文交給畫面；沒有原因與網路中斷各有說明', async () => {
    expect(await sendCaseDocument('C1', 'sublease_consent', async () => json(409, { error: '附件二已完成' }))).toEqual({ ok: false, message: '附件二已完成' });
    expect(await sendCaseDocument('C1', 'property_disclosure', async () => json(502, { error: '不動產說明書送簽失敗' }))).toEqual({ ok: false, message: '不動產說明書送簽失敗' });
    expect(await sendCaseDocument('C1', 'property_disclosure', async () => new Response('x', { status: 500 }))).toEqual({ ok: false, message: '送簽失敗，請再試一次' });
    expect(await sendCaseDocument('C1', 'sublease_consent', down)).toEqual({ ok: false, message: '網路連線失敗，請檢查連線後再試' });
  });
});

describe('downloadCaseDocument', () => {
  it('成功時存檔，檔名取自回應', async () => {
    const save = vi.fn();
    const fetcher = vi.fn(async () => new Response('pdf', { status: 200, headers: { 'Content-Disposition': 'attachment; filename="disclosure.pdf"' } }));
    expect(await downloadCaseDocument('C1', 'D1', fetcher, save)).toEqual({ ok: true });
    expect(fetcher).toHaveBeenCalledWith('/api/cases/C1/documents/D1/file');
    expect(save.mock.calls[0][1]).toBe('disclosure.pdf');
  });

  it('被擋下時回 API 的說明，不存檔', async () => {
    const save = vi.fn();
    expect(await downloadCaseDocument('C1', 'D1', async () => json(502, { error: '簽署服務商暫時無法使用' }), save)).toEqual({ ok: false, message: '簽署服務商暫時無法使用' });
    expect(await downloadCaseDocument('C1', 'D1', down, save)).toEqual({ ok: false, message: '網路連線失敗，請檢查連線後再試' });
    expect(save).not.toHaveBeenCalled();
  });
});

describe('voidCaseDocument（#1084）', () => {
  it('打既有的 documents/[documentId]/void，不帶內容', async () => {
    const fetcher = vi.fn(async () => json(200, { data: { id: 'D1' } }));
    expect(await voidCaseDocument('C1', 'D1', fetcher)).toEqual({ ok: true, message: '已撤回送簽' });
    expect(fetcher).toHaveBeenCalledWith('/api/cases/C1/documents/D1/void', { method: 'POST' });
  });

  it('被擋下或簽署服務商失敗：API 的原因原文交給畫面；沒有原因與網路中斷各有說明', async () => {
    expect(await voidCaseDocument('C1', 'D1', async () => json(409, { error: '僅簽署中的不動產說明書可撤回' }))).toEqual({ ok: false, message: '僅簽署中的不動產說明書可撤回' });
    expect(await voidCaseDocument('C1', 'D1', async () => json(502, { error: '撤回失敗：簽署服務商沒有回應' }))).toEqual({ ok: false, message: '撤回失敗：簽署服務商沒有回應' });
    expect(await voidCaseDocument('C1', 'D1', async () => new Response('x', { status: 500 }))).toEqual({ ok: false, message: '撤回失敗，請再試一次' });
    expect(await voidCaseDocument('C1', 'D1', down)).toEqual({ ok: false, message: '網路連線失敗，請檢查連線後再試' });
  });
});
