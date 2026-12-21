import { describe, expect, it } from 'vitest';
import { addressOfProperty, withAddresses } from './addresses';
import { MOVABLES } from './movables';

// 種子寫入動產的位置說明時，物件代號換成地址。原本在資產列表的示範列的測試裡（#1242）。

describe('withAddresses', () => {
  it('位置說明裡的物件代號換成地址', () => {
    const note = MOVABLES.find((m) => m.code === 'MV-24')!.locationNote!;
    expect(note).toBe('RE-03 公共陽台');
    expect(withAddresses(note)).toBe('臺北市中山區民生東路三段（示範）52 號 4 樓 公共陽台');
  });

  it('沒有物件代號的說明原樣保留', () => {
    expect(withAddresses('客廳')).toBe('客廳');
  });

  it('地址是縣市、行政區加路段門牌', () => {
    expect(addressOfProperty('RE-03')).toBe('臺北市中山區民生東路三段（示範）52 號 4 樓');
  });
});
