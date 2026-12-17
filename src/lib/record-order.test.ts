import { describe, expect, it } from 'vitest';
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
