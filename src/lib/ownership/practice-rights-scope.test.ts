import { describe, expect, it } from 'vitest';
import type { OrgTx } from '../pg/with-tx';
import { practiceRightsScopeOf } from './consent-facts';

// 業者代管：業者讀不到屋主的所有權部時，權利範圍用委託管理申請的值（#1337 第二段 B4）。
// 資料庫那一端（registry.request_unit_marks 只回委託人自己的應有部分）的行為在 contracts.managed-lessor-contact.route.test.ts；
// 這裡只測 TypeScript 一側怎麼選申請與換算，替身只替換兩個查詢。

type Mark = { rental_unit_id: string; building_no: string | null; rights_kind: 'whole' | 'share' | 'unknown'; share_num: string | null; share_den: string | null };

function fakeTx(grants: Array<{ request_id: string; kind: string }>, marks: Record<string, Mark[]>): { tx: OrgTx; asked: string[] } {
  const asked: string[] = [];
  const tx = {
    query: async (sql: string, params: unknown[] = []) => {
      if (sql.includes('caller_unit_grants')) return { rows: grants };
      if (sql.includes('request_unit_marks')) {
        asked.push(String(params[0]));
        return { rows: marks[String(params[0])] ?? [] };
      }
      throw new Error(`沒有預期的查詢：${sql}`);
    },
  } as unknown as OrgTx;
  return { tx, asked };
}
const mark = (kind: Mark['rights_kind'], num: string | null = null, den: string | null = null, unit = 'u1'): Mark => ({ rental_unit_id: unit, building_no: '1234-000', rights_kind: kind, share_num: num, share_den: den });

describe('practiceRightsScopeOf', () => {
  it('單獨所有是全部；共有是約分後的應有部分（和委託管理契約同一個換算）', async () => {
    expect(await practiceRightsScopeOf(fakeTx([{ request_id: 'r1', kind: 'management' }], { r1: [mark('whole')] }).tx, 'u1')).toEqual({ kind: 'whole' });
    expect(await practiceRightsScopeOf(fakeTx([{ request_id: 'r1', kind: 'management' }], { r1: [mark('share', '2', '4')] }).tx, 'u1')).toEqual({ kind: 'share', num: 1, den: 2 });
    expect(await practiceRightsScopeOf(fakeTx([{ request_id: 'r1', kind: 'management' }], { r1: [mark('share', '4', '4')] }).tx, 'u1')).toEqual({ kind: 'whole' });
  });

  it('沒有所有權部（unknown）、沒有這個單位的列、沒有有效的申請：回 undefined，契約留空', async () => {
    expect(await practiceRightsScopeOf(fakeTx([{ request_id: 'r1', kind: 'management' }], { r1: [mark('unknown')] }).tx, 'u1')).toBeUndefined();
    expect(await practiceRightsScopeOf(fakeTx([{ request_id: 'r1', kind: 'management' }], { r1: [mark('whole', null, null, 'other')] }).tx, 'u1')).toBeUndefined();
    expect(await practiceRightsScopeOf(fakeTx([], {}).tx, 'u1')).toBeUndefined();
  });

  it('只看委託管理申請：包租與委託租賃的申請不是出租人本人的權利，不呼叫它們', async () => {
    const { tx, asked } = fakeTx(
      [
        { request_id: 'ml', kind: 'master_lease' },
        { request_id: 'lm', kind: 'letting_mandate' },
        { request_id: 'mg', kind: 'management' },
      ],
      { ml: [mark('whole')], lm: [mark('whole')], mg: [mark('share', '1', '3')] },
    );
    expect(await practiceRightsScopeOf(tx, 'u1')).toEqual({ kind: 'share', num: 1, den: 3 });
    expect(asked).toEqual(['mg']);
  });

  it('多份有效的委託管理申請：第一個算得出來的為準，前面算不出來的跳過', async () => {
    const { tx, asked } = fakeTx(
      [
        { request_id: 'a', kind: 'management' },
        { request_id: 'b', kind: 'management' },
      ],
      { a: [mark('unknown')], b: [mark('whole')] },
    );
    expect(await practiceRightsScopeOf(tx, 'u1')).toEqual({ kind: 'whole' });
    expect(asked).toEqual(['a', 'b']);
  });
});
