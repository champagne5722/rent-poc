import { getDepositBalance, listPeriods } from '../case-ledger/reads';
import { listAllocations } from '../ledger/receipt-reads';
import type { OrgTx } from '../pg/with-tx';
import { outstandingAmount } from '../receivables/status';
import type { Allocation, ReceivablePeriod } from '../receivables/types';

// 欠租月數（#1603，規格 #1585：押金抵充後仍達二個月的計算由系統帶出）。只算給人看，不判斷事由成不成立，也不擋登記。

/** 法定事由的門檻：遲付租金的總額達二個月租金。 */
export const ARREARS_MONTHS = 2;

export interface RentArrears {
  /** 到期日已過、還沒收足的租金合計。 */
  overdueAmount: number;
  /** 一個月的租金：應收期別裡最高的金額（租期頭尾不足一個月的期別金額較低）。沒有期別時是 null，月數也是 null。 */
  monthlyRent: number | null;
  depositBalance: number;
  /** 欠租月數，無條件捨去到小數第一位。 */
  months: number | null;
  /** 押金抵充之後的欠租月數。 */
  monthsAfterDeposit: number | null;
  /** 押金抵充之後仍達二個月。用金額比較，不受月數捨去的影響。 */
  reachesTwoMonthsAfterDeposit: boolean;
}

const monthsOf = (amount: number, rent: number): number => Math.floor((amount * 10) / rent) / 10;

export function rentArrears(periods: readonly ReceivablePeriod[], allocations: readonly Allocation[], depositBalance: number, today: string): RentArrears {
  const live = periods.filter((p) => p.state !== 'cancelled');
  const overdueAmount = live.filter((p) => p.dueDate < today).reduce((sum, p) => sum + outstandingAmount(p, allocations), 0);
  const monthlyRent = Math.max(0, ...live.map((p) => p.amount)) || null;
  const rest = Math.max(0, overdueAmount - Math.max(0, depositBalance));
  return {
    overdueAmount,
    monthlyRent,
    depositBalance,
    months: monthlyRent ? monthsOf(overdueAmount, monthlyRent) : null,
    monthsAfterDeposit: monthlyRent ? monthsOf(rest, monthlyRent) : null,
    reachesTwoMonthsAfterDeposit: monthlyRent !== null && rest >= monthlyRent * ARREARS_MONTHS,
  };
}

export async function readRentArrears(tx: OrgTx, caseId: string, today: string): Promise<RentArrears> {
  return rentArrears(await listPeriods(tx, caseId), await listAllocations(tx, caseId), await getDepositBalance(tx, caseId), today);
}
