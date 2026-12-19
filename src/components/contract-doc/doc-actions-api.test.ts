// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { copyContract, voidContract } from './doc-actions-api';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('voidContract', () => {
  it('送去除前後空白的原因到撤回 API，成功時寫下一步', async () => {
    const fetcher = vi.fn(async () => json(200, { data: { id: 'C1' } }));
    const result = await voidContract('C1', '  金額打錯 ', fetcher);
    expect(fetcher).toHaveBeenCalledWith('/api/contracts/C1/void', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reason: '金額打錯' }) });
    expect(result).toEqual({ ok: true, message: '合約已撤回。要修改內容，請複製為新草稿' });
  });
  it('API 擋下或簽署服務商失敗時，原文交給畫面；沒有原文寫通用說明；網路中斷寫連線失敗', async () => {
    expect(await voidContract('C1', 'x', async () => json(502, { error: '撤回合約失敗：點點簽暫時無法連線。已排入重試' }))).toEqual({ ok: false, message: '撤回合約失敗：點點簽暫時無法連線。已排入重試' });
    expect(await voidContract('C1', 'x', async () => new Response('x', { status: 500 }))).toEqual({ ok: false, message: '撤回失敗，請再試一次' });
    expect(await voidContract('C1', 'x', async () => { throw new TypeError('fetch failed'); })).toEqual({ ok: false, message: '網路連線失敗，請檢查連線後再試' });
  });
});

describe('copyContract', () => {
  it('成功時回新草稿的 ID', async () => {
    const fetcher = vi.fn(async () => json(201, { data: { id: 'N1' } }));
    expect(await copyContract('C1', fetcher)).toEqual({ ok: true, message: '已複製為新草稿', newId: 'N1' });
    expect(fetcher).toHaveBeenCalledWith('/api/contracts/C1/copy', { method: 'POST' });
  });
  it('409 與網路中斷', async () => {
    expect(await copyContract('C1', async () => json(409, { error: '僅已撤回或已拒簽的合約可複製為新草稿', code: 'contract_not_copyable' }))).toEqual({ ok: false, message: '僅已撤回或已拒簽的合約可複製為新草稿' });
    expect(await copyContract('C1', async () => { throw new TypeError('x'); })).toEqual({ ok: false, message: '網路連線失敗，請檢查連線後再試' });
  });
});
