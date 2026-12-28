import { describe, expect, it } from 'vitest';
import type { Allocation, ReceivablePeriod } from '../receivables/types';
import { rentArrears } from './arrears';

// 欠租月數（#1603）。純函式。

const period = (id: string, dueDate: string, amount = 20000, state: 'active' | 'cancelled' = 'active') => ({ id, dueDate, amount, state }) as unknown as ReceivablePeriod;
const paid = (periodId: string, amount: number) => ({ id: periodId, periodId, amount, active: true, source: 'receipt', sourceId: 'r', kind: 'rent' }) as Allocation;
const PERIODS = [period('a', '2026-01-05'), period('b', '2026-02-05'), period('c', '2026-03-05'), period('d', '2026-04-05')];

describe('rentArrears', () => {
  it('只算到期日已過而且沒收足的；押金抵充前後各算一次', () => {
    expect(rentArrears(PERIODS, [paid('a', 5000)], 40000, '2026-03-06')).toEqual({
      overdueAmount: 55000,
      monthlyRent: 20000,
      depositBalance: 40000,
      months: 2.7,
      monthsAfterDeposit: 0.7,
      reachesTwoMonthsAfterDeposit: false,
    });
  });

  it('到期日當天還沒逾期', () => {
    expect(rentArrears(PERIODS, [], 0, '2026-03-05')).toMatchObject({ overdueAmount: 40000, months: 2, reachesTwoMonthsAfterDeposit: true });
  });

  it('差一元就不算達二個月，不受月數捨去影響', () => {
    expect(rentArrears(PERIODS, [paid('a', 1)], 0, '2026-03-05')).toMatchObject({ months: 1.9, reachesTwoMonthsAfterDeposit: false });
  });

  it('一個月的租金不取頭尾不足月的期別；已取消的期別不算', () => {
    expect(rentArrears([period('x', '2026-01-05', 8000), ...PERIODS, period('z', '2026-01-06', 90000, 'cancelled')], [], 0, '2026-01-20')).toMatchObject({ overdueAmount: 28000, monthlyRent: 20000, months: 1.4 });
  });

  it('沒有應收期別：月數是空值，不猜', () => {
    expect(rentArrears([], [], 0, '2026-01-20')).toMatchObject({ overdueAmount: 0, monthlyRent: null, months: null, monthsAfterDeposit: null, reachesTwoMonthsAfterDeposit: false });
  });
});
