import { describe, expect, it } from 'vitest';
import { areaAndRoad, formatAvailableFrom, formatDeposit, formatManagementFee, formatRent, metaLine } from './format';
import { sampleListing } from './test-kit';

describe('租金、押金、管理費、可入住日的寫法', () => {
  it('租金寫成「NT$ 18,000 / 月」', () => {
    expect(formatRent(18000)).toBe('NT$ 18,000 / 月');
  });
  it('押金除得盡時寫月數與金額，除不盡時只寫金額', () => {
    expect(formatDeposit(36000, 18000)).toBe('2 個月（NT$ 36,000）');
    expect(formatDeposit(30000, 18000)).toBe('NT$ 30,000');
    expect(formatDeposit(0, 18000)).toBe('無押金');
  });
  it('管理費 0 寫「無管理費」', () => {
    expect(formatManagementFee(0)).toBe('無管理費');
    expect(formatManagementFee(1200)).toBe('管理費 NT$ 1,200 / 月');
  });
  it('沒有日期或已過寫「即可入住」，其他寫「12 月 20 日起」', () => {
    expect(formatAvailableFrom(null, '2026-12-12')).toBe('即可入住');
    expect(formatAvailableFrom('2026-12-01', '2026-12-12')).toBe('即可入住');
    expect(formatAvailableFrom('2026-12-20', '2026-12-12')).toBe('12 月 20 日起');
  });
});

describe('地址與卡片第三行', () => {
  it('地址去掉縣市', () => {
    expect(areaAndRoad(sampleListing)).toBe('大安區和平東路二段');
  });
  it('第三行是類型、坪數、行政區與路段；沒有坪數就不寫', () => {
    expect(metaLine(sampleListing)).toBe('整層住家・22.5 坪・大安區和平東路二段');
    expect(metaLine({ ...sampleListing, size: null })).toBe('整層住家・大安區和平東路二段');
  });
});
