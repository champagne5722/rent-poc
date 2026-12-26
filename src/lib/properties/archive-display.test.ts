import { describe, expect, it, vi } from 'vitest';
import { ARCHIVE_FAILED_MESSAGE, requestArchive } from './archive-display';

// 封存請求（MIL-233）。成功與失敗各有固定的結果，網路錯誤不丟例外。

const reply = (ok: boolean, body: unknown): typeof fetch => vi.fn(async () => ({ ok, json: async () => body }) as Response) as unknown as typeof fetch;

describe('requestArchive', () => {
  it('伺服端回成功時回 archived，並對 DELETE /api/properties/[id] 送出請求', async () => {
    const fetcher = reply(true, { data: { id: 'P1', result: 'archived' } });
    expect(await requestArchive('P1', fetcher)).toEqual({ kind: 'archived' });
    expect(fetcher).toHaveBeenCalledWith('/api/properties/P1', { method: 'DELETE' });
  });

  it('交出去的案件還占用這個物件：帶回有人占用，由畫面提醒（#1594）', async () => {
    expect(await requestArchive('P1', reply(true, { data: { id: 'P1', result: 'archived', occupied: true } }))).toEqual({ kind: 'archived', occupied: true });
  });

  it('伺服端回錯誤時，帶回伺服端的訊息', async () => {
    expect(await requestArchive('P1', reply(false, { error: '找不到物件' }))).toEqual({ kind: 'failed', message: '找不到物件' });
  });

  it('伺服端沒有給訊息時，用固定的失敗訊息', async () => {
    expect(await requestArchive('P1', reply(false, {}))).toEqual({ kind: 'failed', message: ARCHIVE_FAILED_MESSAGE });
  });

  it('網路錯誤不丟例外', async () => {
    const fetcher = vi.fn(async () => {
      throw new Error('offline');
    }) as unknown as typeof fetch;
    expect(await requestArchive('P1', fetcher)).toEqual({ kind: 'failed', message: ARCHIVE_FAILED_MESSAGE });
  });
});
