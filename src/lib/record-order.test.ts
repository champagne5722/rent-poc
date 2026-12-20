import { describe, expect, it, vi } from 'vitest';
import { parseOrder, positionIn } from './record-order';

describe('positionIn（這一筆在清單的第幾筆）', () => {
  const ids = ['a', 'b', 'c'];
  it('中間的一筆有上一筆與下一筆', () => {
    expect(positionIn(ids, 'b')).toEqual({ index: 2, total: 3, prev: 'a', next: 'c' });
  });
  it('第一筆沒有上一筆，最後一筆沒有下一筆', () => {
    expect(positionIn(ids, 'a')).toEqual({ index: 1, total: 3, prev: null, next: 'b' });
    expect(positionIn(ids, 'c')).toEqual({ index: 3, total: 3, prev: 'b', next: null });
  });
  it('不在清單裡，或清單是空的：沒有位置', () => {
    expect(positionIn(ids, 'x')).toBeNull();
    expect(positionIn([], 'a')).toBeNull();
  });
});

describe('parseOrder（讀回瀏覽器存的順序）', () => {
  it('認得字串陣列；壞掉或型別不對時當作沒有', () => {
    expect(parseOrder('["a","b"]')).toEqual(['a', 'b']);
    for (const raw of [null, '', '{oops', '{"a":1}', '[1,2]']) expect(parseOrder(raw)).toEqual([]);
  });
});

// 列表版型（#1131）：列表存的是每一列的詳情網址，詳情頁用自己的網址找位置。上一筆、下一筆直接是網址，
// 所以同一個列表裡混了不同種類的詳情頁（例如審核台）也能連看。
describe('rememberListOrder 與 recallListPosition（列表版型存的順序）', () => {
  const store = new Map<string, string>();
  const fakeStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };

  it('從列表存的順序找得到這一筆；上一筆、下一筆是網址', async () => {
    vi.stubGlobal('sessionStorage', fakeStorage);
    const { rememberListOrder, recallListPosition, markOpenedFromList } = await import('./record-order');
    rememberListOrder('/desk', ['/desk/items/a', '/desk/co-owner-consents/b', '/desk/ownership/c']);
    markOpenedFromList('/desk', '/desk/co-owner-consents/b');
    expect(recallListPosition('/desk', '/desk/co-owner-consents/b')).toEqual({ index: 2, total: 3, prev: '/desk/items/a', next: '/desk/ownership/c' });
    vi.unstubAllGlobals();
  });

  it('沒有從這個列表打開（沒有存過、或不在清單裡）：沒有位置', async () => {
    store.clear();
    vi.stubGlobal('sessionStorage', fakeStorage);
    const { rememberListOrder, recallListPosition } = await import('./record-order');
    expect(recallListPosition('/desk', '/desk/items/a')).toBeNull();
    rememberListOrder('/cases', ['/desk/items/a']);
    expect(recallListPosition('/desk', '/desk/items/a')).toBeNull();
    vi.unstubAllGlobals();
  });

  it('列表上沒有點這一筆（回到列表後直接打網址）：沒有位置', async () => {
    store.clear();
    vi.stubGlobal('sessionStorage', fakeStorage);
    const { rememberListOrder, recallListPosition, markOpenedFromList } = await import('./record-order');
    rememberListOrder('/desk', ['/desk/items/a', '/desk/items/b']);
    markOpenedFromList('/desk', '/desk/items/a');
    expect(recallListPosition('/desk', '/desk/items/a')).not.toBeNull();
    // 回到列表：列表重存順序並清掉「從列表打開」的標記
    rememberListOrder('/desk', ['/desk/items/a', '/desk/items/b']);
    expect(recallListPosition('/desk', '/desk/items/a')).toBeNull();
    // 點上一筆、下一筆換一筆時也標記
    markOpenedFromList('/desk', '/desk/items/b');
    expect(recallListPosition('/desk', '/desk/items/b')).toMatchObject({ index: 2, prev: '/desk/items/a' });
    vi.unstubAllGlobals();
  });

  it('瀏覽器停用儲存時當作沒有位置，不拋出例外', async () => {
    vi.stubGlobal('sessionStorage', { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } });
    const { rememberListOrder, recallListPosition, markOpenedFromList } = await import('./record-order');
    expect(() => rememberListOrder('/desk', ['/x'])).not.toThrow();
    expect(() => markOpenedFromList('/desk', '/x')).not.toThrow();
    expect(recallListPosition('/desk', '/x')).toBeNull();
    vi.unstubAllGlobals();
  });
});
