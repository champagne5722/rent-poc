import { describe, expect, it } from 'vitest';
import { splitPeriods } from '../receivables/periods';
import type { Allocation, ReceivablePeriod } from '../receivables/types';
import { rentArrears } from './arrears';

// 欠租月數（#1603）。純函式。月租用案件記的契約月租，不從應收期別的金額推。

const period = (id: string, dueDate: string, amount = 20000, state: 'active' | 'cancelled' = 'active') => ({ id, dueDate, amount, state }) as unknown as ReceivablePeriod;
const paid = (periodId: string, amount: number) => ({ id: periodId, periodId, amount, active: true, source: 'receipt', sourceId: 'r', kind: 'rent' }) as Allocation;
const PERIODS = [period('a', '2026-01-05'), period('b', '2026-02-05'), period('c', '2026-03-05'), period('d', '2026-04-05')];

describe('rentArrears', () => {
  it('只算到期日已過而且沒收足的；押金抵充前後各算一次', () => {
    expect(rentArrears(PERIODS, [paid('a', 5000)], 40000, 20000, '2026-03-06')).toEqual({
      overdueAmount: 55000,
      monthlyRent: 20000,
      depositBalance: 40000,
      months: 2.7,
      monthsAfterDeposit: 0.7,
      reachesTwoMonthsAfterDeposit: false,
    });
  });

  it('到期日當天還沒逾期', () => {
    expect(rentArrears(PERIODS, [], 0, 20000, '2026-03-05')).toMatchObject({ overdueAmount: 40000, months: 2, reachesTwoMonthsAfterDeposit: true });
  });

  it('差一元就不算達二個月，不受月數捨去影響', () => {
    expect(rentArrears(PERIODS, [paid('a', 1)], 0, 20000, '2026-03-05')).toMatchObject({ months: 1.9, reachesTwoMonthsAfterDeposit: false });
  });

  it('已取消的期別不算；期別的金額比月租高或低，都用契約月租', () => {
    expect(rentArrears([period('x', '2026-01-05', 8000), ...PERIODS, period('z', '2026-01-06', 90000, 'cancelled')], [], 0, 20000, '2026-01-20')).toMatchObject({ overdueAmount: 28000, monthlyRent: 20000, months: 1.4 });
  });

  it('短租兩期都不足月（07-16 到 08-16，月租 31,000，實際產生的期別）：欠 32,000 沒有達二個月', () => {
    const drafts = splitPeriods({ startDate: '2026-07-16', endDate: '2026-08-16', monthlyRent: 31000, paymentDay: 16 });
    expect(drafts.map((d) => d.amount)).toEqual([16000, 16000]);
    const periods = drafts.map((d, i) => period(String(i), d.dueDate, d.amount));
    expect(rentArrears(periods, [], 0, 31000, '2026-09-01')).toMatchObject({ overdueAmount: 32000, monthlyRent: 31000, months: 1, monthsAfterDeposit: 1, reachesTwoMonthsAfterDeposit: false });
  });

  it.each([null, 0])('案件沒有記月租（%s）：月數與有沒有達二個月都是空值，不從期別猜', (monthlyRent) => {
    expect(rentArrears(PERIODS, [], 0, monthlyRent, '2026-03-06')).toMatchObject({ overdueAmount: 60000, monthlyRent: null, months: null, monthsAfterDeposit: null, reachesTwoMonthsAfterDeposit: null });
  });
});
