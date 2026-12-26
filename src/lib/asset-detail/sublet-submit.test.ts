import { describe, expect, it, vi } from 'vitest';
import { SUBLET_FAILED_MESSAGE, subletFormIssue, submitSubletUnit } from './sublet-submit';

// 從資產詳情新增分租單位（#1123 第 4 項）。請求打 POST /api/properties/[id]/sublet-units，與舊畫面相同。

const reply = (status: number, body: unknown): typeof fetch => vi.fn(async () => ({ ok: status >= 200 && status < 300, status, json: async () => body }) as Response) as unknown as typeof fetch;
const VALUES = { label: ' 301 ', floor: '3F', name: '', type: '套房' } as const;

describe('subletFormIssue', () => {
  it('房號必填，空白不算', () => {
    expect(subletFormIssue({ ...VALUES, label: '   ' })).toBe('請輸入房號');
  });
  it('房號、樓層、名稱超過上限時寫出上限', () => {
    expect(subletFormIssue({ ...VALUES, label: 'x'.repeat(41) })).toBe('房號不得超過 40 個字');
    expect(subletFormIssue({ ...VALUES, floor: 'x'.repeat(21) })).toBe('樓層不得超過 20 個字');
    expect(subletFormIssue({ ...VALUES, name: 'x'.repeat(101) })).toBe('物件名稱不得超過 100 個字');
  });
  it('合法的值沒有問題', () => {
    expect(subletFormIssue(VALUES)).toBeNull();
  });
});

describe('submitSubletUnit', () => {
  it('送出前去掉空白，空的樓層與名稱不送；帶 confirmed', async () => {
    const fetcher = reply(201, { data: { id: 'P2', suffix: '0002' } });
    expect(await submitSubletUnit('P1', VALUES, false, fetcher)).toEqual({ kind: 'created', suffix: '0002' });
    expect(fetcher).toHaveBeenCalledWith('/api/properties/P1/sublet-units', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ label: '301', floor: '3F', type: '套房', confirmed: false }),
    });
  });

  it('整戶仍在租期內（409 whole_unit_active_lease）要使用者確認', async () => {
    expect(await submitSubletUnit('P1', VALUES, false, reply(409, { code: 'whole_unit_active_lease', error: 'x' }))).toEqual({ kind: 'needs_confirmation' });
  });

  it('整戶有人占用（409 whole_unit_occupied）也要使用者確認，並帶回是有人占用，畫面不寫租期（#1594）', async () => {
    expect(await submitSubletUnit('P1', VALUES, false, reply(409, { code: 'whole_unit_occupied', error: 'x' }))).toEqual({ kind: 'needs_confirmation', occupied: true });
  });

  it('其他錯誤帶回伺服端訊息；沒有訊息用固定文字；網路錯誤不丟例外', async () => {
    expect(await submitSubletUnit('P1', VALUES, true, reply(409, { error: '物件已封存，不能新增分租單位' }))).toEqual({ kind: 'failed', message: '物件已封存，不能新增分租單位' });
    expect(await submitSubletUnit('P1', VALUES, true, reply(500, {}))).toEqual({ kind: 'failed', message: SUBLET_FAILED_MESSAGE });
    const down = vi.fn(async () => {
      throw new Error('offline');
    }) as unknown as typeof fetch;
    expect(await submitSubletUnit('P1', VALUES, true, down)).toEqual({ kind: 'failed', message: SUBLET_FAILED_MESSAGE });
  });
});
