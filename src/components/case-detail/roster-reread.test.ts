// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import type { PropertyOwnershipRoster } from '@/lib/types';
import { createRosterReader, rosterRereadEffect, rosterChanged } from './roster-reread';

// 共有人同意區的「重新讀取」（#1216）：所有權部換新、重讀又失敗後，畫面還留著舊名單，按「重新讀取」必須真的再讀一次；
// 名單內容有變時清掉勾選（姓名依列號配，舊勾選會掛到另一位共有人），沒變時保留；較晚回來的舊結果不得蓋掉新的。

const row = (n: number, name: string, mine = false) => ({ row_no: n, holder_masked: name, share_num: 1, share_den: 3, share_presumed: false, is_mine: mine });
const rosterOf = (...rows: ReturnType<typeof row>[]) => ({ ownership_type: 'common', printed_on: '2026-11-01', recorded: true, row_count: rows.length, rows }) as unknown as PropertyOwnershipRoster;
const old = rosterOf(row(1, '王○明', true), row(2, '李○華'), row(3, '張○美'));
const same = rosterOf(row(1, '王○明', true), row(2, '李○華'), row(3, '張○美'));
const swapped = rosterOf(row(1, '王○明', true), row(2, '陳○生'), row(3, '張○美'));

describe('rosterChanged', () => {
  it('列號、姓名、應有部分、是不是自己任一不同就算有變；內容相同沒變', () => {
    expect(rosterChanged(old, same)).toBe(false);
    expect(rosterChanged(old, swapped)).toBe(true);
    expect(rosterChanged(old, rosterOf(row(1, '王○明', true), row(2, '李○華')))).toBe(true);
  });
});

describe('createRosterReader', () => {
  it('畫面還留著舊名單時，重新讀取仍會讀；內容相同回 same，不同回 changed，讀不到回 failed', async () => {
    const load = vi.fn<(id: string) => Promise<PropertyOwnershipRoster | null>>();
    const reader = createRosterReader(load);
    load.mockResolvedValueOnce(same);
    expect(await reader.reread('P1', old)).toEqual({ kind: 'same', roster: same });
    load.mockResolvedValueOnce(swapped);
    expect(await reader.reread('P1', old)).toEqual({ kind: 'changed', roster: swapped });
    load.mockResolvedValueOnce(null);
    expect(await reader.reread('P1', old)).toEqual({ kind: 'failed' });
    expect(load).toHaveBeenCalledTimes(3);
    expect(load).toHaveBeenCalledWith('P1');
  });

  it('先後順序：較晚回來的舊結果不得蓋掉新的', async () => {
    const pending: Array<(r: PropertyOwnershipRoster | null) => void> = [];
    const reader = createRosterReader(() => new Promise((resolve) => pending.push(resolve)));
    const first = reader.reread('P1', old);
    const second = reader.reread('P1', old);
    // 第二次先回來並套用，第一次較晚回來（內容較舊）
    pending[1]!(swapped);
    expect(await second).toEqual({ kind: 'changed', roster: swapped });
    pending[0]!(same);
    expect(await first).toEqual({ kind: 'stale' });
  });

  it('較晚的失敗也不得蓋掉較新的成功', async () => {
    const pending: Array<(r: PropertyOwnershipRoster | null) => void> = [];
    const reader = createRosterReader(() => new Promise((resolve) => pending.push(resolve)));
    const first = reader.reread('P1', old);
    const second = reader.reread('P1', old);
    pending[1]!(same);
    await second;
    pending[0]!(null);
    expect(await first).toEqual({ kind: 'stale' });
  });
});

describe('rosterRereadEffect：讀完之後畫面的變化', () => {
  it('名單有變：換成新名單、清掉勾選、提示重新勾選；檔案與種類不歸這裡管', () => {
    const effect = rosterRereadEffect({ kind: 'changed', roster: swapped }, [2, 3], 0);
    expect(effect).toMatchObject({ roster: swapped, covered: [], failed: false });
    expect(effect?.notice).toMatch(/重新勾選/);
  });

  it('名單沒變：勾選保留，沒有提示', () => {
    expect(rosterRereadEffect({ kind: 'same', roster: same }, [2, 3], 0)).toEqual({ roster: same, covered: [2, 3], failed: false, notice: null, attempts: 0 });
  });

  it('讀不到：留著舊名單與勾選，標記失敗，並累計重試次數讓使用者看得出重試過', () => {
    expect(rosterRereadEffect({ kind: 'failed' }, [2], 0)).toEqual({ roster: undefined, covered: [2], failed: true, notice: null, attempts: 1 });
    expect(rosterRereadEffect({ kind: 'failed' }, [2], 1)?.attempts).toBe(2);
  });

  it('較晚回來的舊結果：不改任何東西', () => {
    expect(rosterRereadEffect({ kind: 'stale' }, [2], 0)).toBeNull();
  });
});
