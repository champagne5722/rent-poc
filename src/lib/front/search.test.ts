import { describe, expect, it } from 'vitest';
import { emptyHint, parseFrontSearch, searchHeading } from './search';

describe('搜尋條件的解析', () => {
  it('四個條件都解析出來', () => {
    expect(parseFrontSearch({ city: '臺北市', district: '大安區', type: '套房', rent_max: '25000' })).toEqual({
      city: '臺北市',
      district: '大安區',
      propertyType: '套房',
      rentMax: 25000,
      count: 4,
    });
  });
  it('不合法的條件當作沒帶', () => {
    const parsed = parseFrontSearch({ city: '一二三四五六七八九十十一', type: '別墅', rent_max: '-5' });
    expect(parsed).toEqual({ count: 0 });
    expect(parseFrontSearch({ rent_max: 'abc' }).count).toBe(0);
    expect(parseFrontSearch({ rent_max: '1.5' }).count).toBe(0);
  });
  it('同名參數出現多次時取第一個', () => {
    expect(parseFrontSearch({ district: ['大安區', '信義區'] }).district).toBe('大安區');
  });
  it('結果數標題有地區時帶地區', () => {
    expect(searchHeading({ city: '臺北市', district: '大安區' }, 6)).toBe('臺北市大安區有 6 間租屋可以詢問');
    expect(searchHeading({}, 3)).toBe('目前有 3 間租屋可以詢問');
  });
  it('沒有結果時指出可能太窄的條件', () => {
    expect(emptyHint({ rentMax: 10000, district: '大安區' })).toContain('月租上限');
    expect(emptyHint({ district: '大安區' })).toContain('行政區');
    expect(emptyHint({})).toContain('目前沒有');
  });
});
