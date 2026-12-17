import { describe, expect, it } from 'vitest';
import { addDays, daysBetween, isSpecDate, offsetForRunDate, shiftDate, shiftDeep, SPEC_BASE_DATE, type SpecDate } from './dates';

describe('日期平移', () => {
  it('基準日是 2026-12-17，執行日當天位移為 0', () => {
    expect(SPEC_BASE_DATE).toBe('2026-12-17');
    expect(offsetForRunDate('2026-12-17')).toBe(0);
  });

  it('位移天數 = 執行日 − 基準日', () => {
    expect(offsetForRunDate('2026-12-18')).toBe(1);
    expect(offsetForRunDate('2027-01-16')).toBe(30);
    expect(offsetForRunDate('2026-11-17')).toBe(-30);
  });

  it('跨月、跨年、閏年都正確', () => {
    expect(shiftDate('2026-12-17', 15)).toBe('2027-01-01');
    expect(shiftDate('2027-03-01', -1)).toBe('2027-02-28');
    expect(shiftDate('2028-03-01', -1)).toBe('2028-02-29');
    expect(shiftDate('2026-01-01', -1)).toBe('2025-12-31');
  });

  it('先平移再反向平移回到原值', () => {
    const d: SpecDate = '2026-08-31';
    for (const n of [-1000, -31, -1, 0, 1, 59, 366, 4000]) expect(shiftDate(shiftDate(d, n), -n)).toBe(d);
  });

  it('daysBetween 與 addDays 互為反運算', () => {
    expect(daysBetween('2026-11-01', '2026-12-17')).toBe(46);
    expect(daysBetween('2026-10-01', '2026-12-17')).toBe(77);
    expect(addDays('2026-11-01', 46)).toBe('2026-12-17');
    expect(daysBetween('2026-12-17', '2026-11-01')).toBe(-46);
  });

  it('不是有效日期的字串被拒絕', () => {
    expect(isSpecDate('2026-02-30')).toBe(false);
    expect(isSpecDate('2026-2-3')).toBe(false);
    expect(isSpecDate('2026-12-17T00:00:00Z')).toBe(false);
    expect(() => addDays('2026-02-30' as SpecDate, 1)).toThrow();
  });

  it('shiftDeep 只平移整串是日期的字串，其餘原樣保留', () => {
    const input = { on: '2026-12-17', list: ['2026-12-18', '2026-12-17 到期', '示範資料'], nested: { n: 5, d: '2027-01-01', flag: true, none: null } };
    expect(shiftDeep(input, 10)).toEqual({
      on: '2026-12-27',
      list: ['2026-12-28', '2026-12-17 到期', '示範資料'],
      nested: { n: 5, d: '2027-01-11', flag: true, none: null },
    });
  });

  it('shiftDeep 不改動輸入物件', () => {
    const input = { on: '2026-12-17' };
    shiftDeep(input, 3);
    expect(input.on).toBe('2026-12-17');
  });
});
