import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { InquiryInput } from './input';

// #856：詢問的收件時間由呼叫端傳入，不由資料庫的 now() 決定。這裡只看送給資料庫函式的參數，資料庫端的規則在 pg/clock-window.test.ts。

const queries: Array<{ sql: string; params: unknown[] }> = [];

vi.mock('../pg/database', () => ({
  withTx: async (_ctx: unknown, fn: (tx: { query: (sql: string, params: unknown[]) => Promise<{ rows: unknown[] }> }) => Promise<unknown>) =>
    fn({
      query: async (sql, params) => {
        queries.push({ sql, params });
        // 刊登不是刊登中：函式回零列，後面的通知不會執行
        return { rows: [] };
      },
    }),
}));

import { submitInquiry } from './submit';

const input: InquiryInput = { name: '王小明', phone: '0912345678', email: 'ask@example.com', viewing_note: '', message: '' };
const LISTING = '01HZZZZZZZZZZZZZZZZZZZZZZZ'.replace(/Z/g, 'A');

beforeEach(() => {
  queries.length = 0;
});

describe('submitInquiry 的收件時間', () => {
  it('傳入的時間原樣交給資料庫函式，種子才能寫過去的收件日', async () => {
    const past = new Date('2026-11-03T05:30:00Z');
    await submitInquiry(LISTING, input, past);
    expect(queries).toHaveLength(1);
    expect(queries[0].sql).toContain('org.submit_listing_inquiry');
    expect(queries[0].params[8]).toBe(past);
  });

  it('沒傳時間時用呼叫當下的時間', async () => {
    const before = Date.now();
    await submitInquiry(LISTING, input);
    const at = queries[0].params[8] as Date;
    expect(at).toBeInstanceOf(Date);
    expect(at.getTime()).toBeGreaterThanOrEqual(before);
    expect(at.getTime()).toBeLessThanOrEqual(Date.now());
  });
});
