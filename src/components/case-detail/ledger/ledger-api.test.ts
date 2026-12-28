// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadLedger, postReceipt } from './ledger-api';

// 帳務區的網路呼叫（#1042）：只用既有 API，錯誤整理成文字，不丟例外。

afterEach(() => vi.unstubAllGlobals());
const stub = (res: Partial<Response> & { json?: () => Promise<unknown> }) => vi.stubGlobal('fetch', vi.fn(async () => res));

describe('loadLedger', () => {
  it('成功：帶回 setup 與收款帳戶（只留啟用的）', async () => {
    const f = vi.fn(async (url: string) =>
      url.endsWith('/ledger')
        ? { ok: true, status: 200, json: async () => ({ data: { canRecordPayment: true, periods: [], receipts: [] } }) }
        : { ok: true, status: 200, json: async () => ({ data: [{ id: 'A', name: 'a', holderKind: 'x', isCash: false, active: true }, { id: 'B', name: 'b', holderKind: 'x', isCash: false, active: false }] }) },
    );
    vi.stubGlobal('fetch', f);
    const r = await loadLedger('C1');
    expect(r.ok && r.data.accounts.map((a) => a.id)).toEqual(['A']);
    expect(f).toHaveBeenCalledWith('/api/cases/C1/ledger');
  });
  it('404：目前無法操作的訊息；網路失敗不丟例外', async () => {
    stub({ ok: false, status: 404, json: async () => ({ error: '找不到' }) });
    expect((await loadLedger('C1')).ok).toBe(false);
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('x'); }));
    const r = await loadLedger('C1');
    expect(r.ok).toBe(false);
  });
  it('收款帳戶讀不到時，仍能顯示帳務，帳戶是空的', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (url.endsWith('/ledger') ? { ok: true, status: 200, json: async () => ({ data: { periods: [], receipts: [] } }) } : { ok: false, status: 403, json: async () => ({}) })));
    const r = await loadLedger('C1');
    expect(r.ok && r.data.accounts).toEqual([]);
  });
});

describe('loadLedger 的格式檢查', () => {
  it('200 但內容不是帳務資料：回無法讀取，不當成空帳務', async () => {
    stub({ ok: true, status: 200, json: async () => ({}) });
    expect((await loadLedger('C1')).ok).toBe(false);
  });
});

describe('postReceipt', () => {
  it('201：回結果', async () => {
    stub({ ok: true, status: 201, json: async () => ({ data: { prepaid: 0, allocations: [], evidenceReused: false } }) });
    const r = await postReceipt('C1', new FormData());
    expect(r).toMatchObject({ ok: true });
  });
  it('409 holder_ack_required：帶回需要確認的說明', async () => {
    stub({ ok: false, status: 409, json: async () => ({ code: 'holder_ack_required', error: 'x', notice: { messageKey: 'deposit_holder.warn.manager_holds_deposit', text: '' } }) });
    const r = await postReceipt('C1', new FormData());
    expect(r).toMatchObject({ ok: false, kind: 'holder_ack' });
    expect(!r.ok && r.kind === 'holder_ack' && r.text).toContain('公告義務');
  });
  it('409 case_ended：帶回說明與續約案件，沒有續約案件時不帶', async () => {
    stub({ ok: false, status: 409, json: async () => ({ code: 'case_ended', error: '這筆錢沒有記進去。', renewalCaseId: 'C2' }) });
    expect(await postReceipt('C1', new FormData())).toEqual({ ok: false, kind: 'error', message: '這筆錢沒有記進去。', renewalCaseId: 'C2' });
    stub({ ok: false, status: 409, json: async () => ({ code: 'case_ended', error: '這筆錢沒有記進去。', renewalCaseId: null }) });
    expect(await postReceipt('C1', new FormData())).toEqual({ ok: false, kind: 'error', message: '這筆錢沒有記進去。' });
  });
  it('422 holder_blocked 與其他錯誤', async () => {
    stub({ ok: false, status: 422, json: async () => ({ code: 'holder_blocked', error: 'x', notice: { messageKey: 'deposit_holder.block.social_housing_manager', text: '' } }) });
    expect(await postReceipt('C1', new FormData())).toMatchObject({ ok: false, kind: 'holder_blocked' });
    stub({ ok: false, status: 400, json: async () => ({ error: '金額不合法' }) });
    expect(await postReceipt('C1', new FormData())).toMatchObject({ ok: false, kind: 'error', message: '金額不合法' });
  });
});
