import { describe, expect, it } from 'vitest';
import { addDays, daysBetween, isSpecDate, offsetForRunDate, SPEC_BASE_DATE } from './dates';
import { MOCK_DATA, shiftMockData } from './index';
import { isDeliveryOverdue, isReceivableOverdue } from './views';
import type { ReceivableRec } from './ledger';

function leaves(value: unknown, path = ''): [string, unknown][] {
  if (Array.isArray(value)) return value.flatMap((v, i) => leaves(v, `${path}[${i}]`));
  if (value && typeof value === 'object') return Object.entries(value).flatMap(([k, v]) => leaves(v, `${path}.${k}`));
  return [[path, value]];
}

describe('全部資料平移', () => {
  const originals = leaves(MOCK_DATA);

  it('位移 0 天時完全不變', () => {
    expect(shiftMockData(MOCK_DATA, 0)).toEqual(MOCK_DATA);
  });

  it.each([1, 30, -400, 1234])('位移 %i 天：每個日期恰好平移，其他值不變，結構不變', (offset) => {
    const shifted = leaves(shiftMockData(MOCK_DATA, offset));
    expect(shifted).toHaveLength(originals.length);
    let dates = 0;
    originals.forEach(([path, value], i) => {
      expect(shifted[i]![0]).toBe(path);
      if (isSpecDate(value)) {
        dates += 1;
        expect(shifted[i]![1]).toBe(addDays(value, offset));
      } else expect(shifted[i]![1]).toEqual(value);
    });
    expect(dates).toBeGreaterThan(300);
  });

  it('平移後日期之間的天數不變，所以「已逾期」「將到期」「空置天數」在任何一天執行都成立', () => {
    const offset = offsetForRunDate('2031-07-09');
    const shifted = shiftMockData(MOCK_DATA, offset);
    const today = addDays(SPEC_BASE_DATE, offset);
    const overdue = (rows: readonly ReceivableRec[], t: typeof today) => rows.filter((r) => isReceivableOverdue(r, t)).map((r) => `${r.case}|${r.index}`);
    expect(overdue(shifted.receivables, today)).toEqual(overdue(MOCK_DATA.receivables, SPEC_BASE_DATE));
    expect(overdue(shifted.receivables, today)).toEqual(['L-05e|9']);
    expect(shifted.receivables.filter((r) => isDeliveryOverdue(r, today))).toHaveLength(1);
    const space = (s: typeof MOCK_DATA, t: typeof today) => daysBetween(s.properties.find((p) => p.code === 'RE-02')!.units[0]!.vacantSince!, t);
    expect(space(shifted, today)).toBe(46);
    expect(shifted.cases.find((c) => c.code === 'L-05b')!.termEnd && daysBetween(today, shifted.cases.find((c) => c.code === 'L-05b')!.termEnd!)).toBe(45);
  });

  it('不改動原資料', () => {
    shiftMockData(MOCK_DATA, 99);
    expect(MOCK_DATA.cases.find((c) => c.code === 'L-05b')!.termEnd).toBe('2027-01-31');
  });
});
