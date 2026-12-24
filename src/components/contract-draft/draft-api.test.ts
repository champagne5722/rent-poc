// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { fetchPractitioners, savePractitioners, fetchDraftReadback, fetchSendCheck, recordReviewDelivery, saveDraftFields, saveMandateScopes, saveSignatureFields, saveSigningMethod, remindMandator } from './draft-api';

// 草稿續編打既有 API 的請求（#949）。檢查全在 API，這裡只確認送出的內容與錯誤換成一句話。

const ok = (body: unknown = {}) => ({ ok: true, json: async () => body }) as Response;
const fail = (error: string) => ({ ok: false, json: async () => ({ error }) }) as Response;

describe('saveDraftFields', () => {
  it('PUT /api/contracts/[id]，body 是 { fields }', async () => {
    const fetcher = vi.fn().mockResolvedValue(ok());
    expect(await saveDraftFields('C1', { rent: 25000 }, fetcher)).toEqual({
      ok: true,
    });
    expect(fetcher).toHaveBeenCalledWith(
      '/api/contracts/C1',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ fields: { rent: 25000 } }),
      }),
    );
  });
  it('被擋下時回 API 的原因', async () => {
    expect(await saveDraftFields('C1', {}, vi.fn().mockResolvedValue(fail('僅草稿可編輯；已送簽的合約請先撤回')))).toEqual({ ok: false, message: '僅草稿可編輯；已送簽的合約請先撤回' });
  });
  it('頁面開著時不動產說明書才送簽：寫出原因並提示重新整理，不寫成一般的儲存失敗', async () => {
    const fetcher = vi.fn().mockResolvedValue({ ok: false, json: async () => ({ error: '不動產說明書還在簽署中，不能改出租人與承租人。請先撤回不動產說明書', code: 'disclosure_locked' }) } as Response);
    const result = await saveDraftFields('C1', { tenantName: 'x' }, fetcher);
    expect(result.ok).toBe(false);
    const message = !result.ok ? result.message : '';
    expect(message).toContain('不動產說明書還在簽署中');
    expect(message).toContain('重新整理');
    expect(message).not.toContain('儲存失敗');
  });
  it('網路失敗時說明可以再試', async () => {
    const result = await saveDraftFields('C1', {}, vi.fn().mockRejectedValue(new Error('x')));
    expect(result).toEqual({
      ok: false,
      message: '網路連線失敗，變更還沒有存下來',
    });
  });
});

describe('saveMandateScopes', () => {
  it('PUT mandate-items，只送租賃單位編號與範圍', async () => {
    const fetcher = vi.fn().mockResolvedValue(ok());
    await saveMandateScopes('C1', [{ propertyId: 'P1', scopes: ['repair'] }], fetcher);
    expect(fetcher).toHaveBeenCalledWith(
      '/api/contracts/C1/mandate-items',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({
          items: [{ propertyId: 'P1', scopes: ['repair'] }],
        }),
      }),
    );
  });
});

describe('recordReviewDelivery', () => {
  it('POST review-delivery，body 是 { delivered_on }，回可簽日', async () => {
    const fetcher = vi.fn().mockResolvedValue(
      ok({
        data: {
          review_delivered_on: '2026-12-10',
          review_delivered_at: '2026-12-11T02:00:00.000Z',
          review_signable_on: '2026-12-14',
        },
      }),
    );
    expect(await recordReviewDelivery('C1', '2026-12-10', fetcher)).toEqual({
      ok: true,
      deliveredOn: '2026-12-10',
      deliveredAt: '2026-12-11T02:00:00.000Z',
      signableOn: '2026-12-14',
    });
  });
});

describe('saveSignatureFields', () => {
  const field = { id: 'a', signer: 'party_a', page: 0, x: 0.1, y: 0.2, w: 0.2, h: 0.05 } as never;
  it('PUT /api/contracts/[id]，body 只有 { signature_fields }，不動欄位', async () => {
    const fetcher = vi.fn().mockResolvedValue(ok());
    expect(await saveSignatureFields('C1', [field], fetcher)).toEqual({ ok: true });
    expect(fetcher).toHaveBeenCalledWith('/api/contracts/C1', expect.objectContaining({ method: 'PUT', body: JSON.stringify({ signature_fields: [field] }) }));
  });
  it('被擋下時回 API 的原因', async () => {
    expect(await saveSignatureFields('C1', [], vi.fn().mockResolvedValue(fail('僅草稿可編輯；已送簽的合約請先撤回')))).toEqual({ ok: false, message: '僅草稿可編輯；已送簽的合約請先撤回' });
  });
  it('網路失敗時說明簽名框還沒有存下來', async () => {
    expect(await saveSignatureFields('C1', [], vi.fn().mockRejectedValue(new Error('x')))).toEqual({ ok: false, message: '網路連線失敗，簽名框還沒有存下來' });
  });
});

describe('saveSigningMethod（#951）', () => {
  it('PUT /api/contracts/[id]，body 只有 { signing_method }，不動欄位與簽名框', async () => {
    const fetcher = vi.fn().mockResolvedValue(ok());
    expect(await saveSigningMethod('C1', 'paper', fetcher)).toEqual({ ok: true });
    expect(fetcher).toHaveBeenCalledWith('/api/contracts/C1', expect.objectContaining({ method: 'PUT', body: JSON.stringify({ signing_method: 'paper' }) }));
  });
  it('被擋下時回 API 的原因；網路失敗說明還沒存下來', async () => {
    expect(await saveSigningMethod('C1', 'online', vi.fn().mockResolvedValue(fail('僅草稿可編輯；已送簽的合約請先撤回')))).toEqual({ ok: false, message: '僅草稿可編輯；已送簽的合約請先撤回' });
    const out = await saveSigningMethod('C1', 'online', vi.fn().mockRejectedValue(new Error('x')));
    expect(out).toEqual({ ok: false, message: '網路連線失敗，簽署方式還沒有存下來' });
  });
});

describe('fetchSendCheck（#1167）', () => {
  it('GET send-check，帶簽署方式，回可以送簽與全部原因', async () => {
    const fetcher = vi.fn().mockResolvedValue(ok({ data: { sendable: false, method: 'paper', reasons: [{ code: 'term_overlap', message: '期間重疊' }], notices: [] } }));
    expect(await fetchSendCheck('C1', 'paper', fetcher)).toEqual({ sendable: false, method: 'paper', reasons: [{ code: 'term_overlap', message: '期間重疊' }] });
    expect(fetcher).toHaveBeenCalledWith('/api/contracts/C1/send-check?method=paper');
  });
  it('還沒選簽署方式：不帶 method，由 API 照草稿判斷（#1137）', async () => {
    const reasons = [{ code: 'signing_method_required', message: '選簽署方式' }];
    const fetcher = vi.fn().mockResolvedValue(ok({ data: { sendable: false, method: null, reasons, notices: [] } }));
    expect(await fetchSendCheck('C1', null, fetcher)).toEqual({ sendable: false, method: null, reasons });
    expect(fetcher).toHaveBeenCalledWith('/api/contracts/C1/send-check');
  });
  it('API 失敗或網路失敗：回 null，畫面不說可以送簽', async () => {
    expect(await fetchSendCheck('C1', 'online', vi.fn().mockResolvedValue(fail('x')))).toBeNull();
    expect(await fetchSendCheck('C1', 'online', vi.fn().mockRejectedValue(new Error('x')))).toBeNull();
    expect(await fetchSendCheck('C1', 'online', vi.fn().mockResolvedValue(ok({ data: {} })))).toBeNull();
  });
});

describe('fetchDraftReadback', () => {
  it('讀回交付日與承租人 Email（後端可能換成案件更正後的）', async () => {
    const fetcher = vi.fn().mockResolvedValue(ok({ data: { review_delivered_on: '2026-12-01', changed_after_delivery_on: '2026-12-02', fields: { tenantEmail: 'fixed@x.com' } } }));
    expect(await fetchDraftReadback('C1', fetcher)).toEqual(expect.objectContaining({ reviewDeliveredOn: '2026-12-01', changedAfterDeliveryOn: '2026-12-02', tenantEmail: 'fixed@x.com' }));
    expect(fetcher).toHaveBeenCalledWith('/api/contracts/C1');
  });
  it('沒有交付日、沒有承租人欄位：交付日 null、Email undefined', async () => {
    expect(await fetchDraftReadback('C1', vi.fn().mockResolvedValue(ok({ data: { fields: {} } })))).toEqual({ reviewDeliveredOn: null, changedAfterDeliveryOn: null, tenantEmail: undefined, fields: {} });
  });
  it('讀不到回 undefined', async () => {
    expect(await fetchDraftReadback('C1', vi.fn().mockResolvedValue(fail('x')))).toBeUndefined();
    expect(await fetchDraftReadback('C1', vi.fn().mockRejectedValue(new Error('x')))).toBeUndefined();
  });
});

describe('執業人員的指派（#1282）', () => {
  const list = [{ slot: 's1', entityId: 'E1', practitionerId: 'P1', partySignerId: 'S1' }];

  it('PUT /api/contracts/[id]/practitioners，body 是 { assignments }', async () => {
    const fetcher = vi.fn().mockResolvedValue(ok());
    expect(await savePractitioners('C1', list, fetcher)).toEqual({ ok: true });
    expect(fetcher).toHaveBeenCalledWith('/api/contracts/C1/practitioners', expect.objectContaining({ method: 'PUT', body: JSON.stringify({ assignments: list }) }));
  });

  it('被擋下時回 API 的原因；網路失敗說明沒存下來', async () => {
    expect(await savePractitioners('C1', list, vi.fn().mockResolvedValue(fail('所選的執業人員不在這個席位的候選清單內')))).toEqual({ ok: false, message: '所選的執業人員不在這個席位的候選清單內' });
    expect(await savePractitioners('C1', list, vi.fn().mockRejectedValue(new Error('x')))).toEqual({ ok: false, message: '網路連線失敗，執業人員的指派還沒有存下來' });
  });

  it('讀選項與目前的指派：回 data；讀不到回 null', async () => {
    const data = { options: { available: true, registryKind: 'live', seats: [] }, assignments: [], printed: {}, evaluation: { ok: true, reasons: [], notices: [], merges: [] } };
    const fetcher = vi.fn().mockResolvedValue(ok({ data }));
    expect(await fetchPractitioners('C1', fetcher)).toEqual({ ok: true, payload: data });
    expect(fetcher).toHaveBeenCalledWith('/api/contracts/C1/practitioners');
    expect(await fetchPractitioners('C1', vi.fn().mockResolvedValue(fail('找不到合約')))).toEqual({ ok: false, message: '找不到合約' });
    expect(await fetchPractitioners('C1', vi.fn().mockRejectedValue(new Error('x')))).toEqual({ ok: false, message: '網路連線失敗，讀不到執業人員的候選清單' });
  });

  it('指派之後讀回合約欄位與交付日（同一支讀回）', async () => {
    const readback = await fetchDraftReadback('C1', vi.fn().mockResolvedValue(ok({ data: { review_delivered_on: null, fields: { landlordName: '王' } } })));
    expect(readback).toEqual({ reviewDeliveredOn: null, changedAfterDeliveryOn: null, tenantEmail: undefined, fields: { landlordName: '王' } });
  });
});

describe('remindMandator（#1321）', () => {
  it('POST /api/contracts/[id]/mandator-reminder，結果換成給業者看的一句話', async () => {
    const fetcher = vi.fn().mockResolvedValue(ok({ data: { outcome: 'notified' } }));
    expect(await remindMandator('C1', fetcher)).toEqual({ ok: true, message: '已通知委託人' });
    expect(fetcher).toHaveBeenCalledWith('/api/contracts/C1/mandator-reminder', expect.objectContaining({ method: 'POST' }));
    expect(await remindMandator('C1', vi.fn().mockResolvedValue(ok({ data: { outcome: 'already_notified' } })))).toEqual({ ok: true, message: '委託人還沒讀上一則通知，這次不重複通知' });
    expect(await remindMandator('C1', vi.fn().mockResolvedValue(ok({ data: { outcome: 'not_needed' } })))).toEqual({ ok: true, message: '委託人已經處理完，不用再通知' });
  });
  it('代辦帳號：說明收不到；不認得的結果或沒有結果：當失敗，不說已通知', async () => {
    expect(await remindMandator('C1', vi.fn().mockResolvedValue(ok({ data: { outcome: 'proxy_owner' } })))).toEqual({ ok: true, message: '委託人是代辦帳號，收不到平台的通知' });
    for (const data of [{ outcome: 'something_new' }, { outcome: 'not_found' }, {}, undefined]) {
      expect(await remindMandator('C1', vi.fn().mockResolvedValue(ok({ data })))).toEqual({ ok: false, message: '不確定有沒有通知到委託人，請重新整理頁面後再試' });
    }
  });
  it('失敗與網路失敗：說明沒有通知', async () => {
    expect(await remindMandator('C1', vi.fn().mockResolvedValue(fail('合約不存在')))).toEqual({ ok: false, message: '合約不存在' });
    expect(await remindMandator('C1', vi.fn().mockRejectedValue(new Error('x')))).toEqual({ ok: false, message: '網路連線失敗，還沒有通知委託人' });
  });
});
