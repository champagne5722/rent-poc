// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { mockSign } from './mock-sign';

// 「模擬目前的簽署人簽署」的請求與回饋（#969）。打的是既有的 POST /api/cases/[id]/documents/[documentId]/advance。

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('mockSign', () => {
  it('送 signed 事件到文件的 advance API，成功時回報已簽署', async () => {
    const fetcher = vi.fn(async () => json(200, { data: { id: 'D1', status: 'completed' } }));
    const result = await mockSign('C1', 'D1', fetcher);
    expect(fetcher).toHaveBeenCalledWith('/api/cases/C1/documents/D1/advance', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ event: 'signed' }) });
    expect(result).toEqual({ ok: true, message: '已模擬簽署，這份文件的簽署已完成' });
  });

  it('文件還有別的簽署人時，回報目前的簽署人已簽、等下一位', async () => {
    const result = await mockSign('C1', 'D1', async () => json(200, { data: { id: 'D1', status: 'signing' } }));
    expect(result).toEqual({ ok: true, message: '已模擬簽署，換下一位簽署人' });
  });

  it('API 回錯誤時，把 API 的原因交給畫面', async () => {
    const result = await mockSign('C1', 'D1', async () => json(409, { error: '文件不在簽署中' }));
    expect(result).toEqual({ ok: false, message: '文件不在簽署中' });
  });

  it('API 回錯誤但沒有原因時，寫通用說明', async () => {
    const result = await mockSign('C1', 'D1', async () => new Response('x', { status: 500 }));
    expect(result).toEqual({ ok: false, message: '模擬簽署失敗，請再試一次' });
  });

  it('網路中斷時，寫連線失敗', async () => {
    const result = await mockSign('C1', 'D1', async () => {
      throw new TypeError('fetch failed');
    });
    expect(result).toEqual({ ok: false, message: '網路連線失敗，請檢查連線後再試' });
  });
});
