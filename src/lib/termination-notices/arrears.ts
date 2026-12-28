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
  /**
   * 一個月的租金：案件記的契約月租（org.cases.monthly_rent）。
   * 不用應收期別的金額推：租期頭尾不足一個月的期別金額較低，短租兩期都不足月時會把月租低估，門檻就算錯。
   * 案件沒有記月租時是 null，月數與有沒有達二個月都是 null：算不出來就明說，不猜。
   */
  monthlyRent: number | null;
  depositBalance: number;
  /** 欠租月數，無條件捨去到小數第一位。 */
  months: number | null;
  /** 押金抵充之後的欠租月數。 */
  monthsAfterDeposit: number | null;
  /** 押金抵充之後仍達二個月。用金額比較，不受月數捨去的影響。沒有月租時是 null（無法計算）。 */
  reachesTwoMonthsAfterDeposit: boolean | null;
}

const monthsOf = (amount: number, rent: number): number => Math.floor((amount * 10) / rent) / 10;

export function rentArrears(periods: readonly ReceivablePeriod[], allocations: readonly Allocation[], depositBalance: number, contractMonthlyRent: number | null, today: string): RentArrears {
  const live = periods.filter((p) => p.state !== 'cancelled');
  const overdueAmount = live.filter((p) => p.dueDate < today).reduce((sum, p) => sum + outstandingAmount(p, allocations), 0);
  const monthlyRent = contractMonthlyRent !== null && contractMonthlyRent > 0 ? contractMonthlyRent : null;
  const rest = Math.max(0, overdueAmount - Math.max(0, depositBalance));
  return {
    overdueAmount,
    monthlyRent,
    depositBalance,
    months: monthlyRent ? monthsOf(overdueAmount, monthlyRent) : null,
    monthsAfterDeposit: monthlyRent ? monthsOf(rest, monthlyRent) : null,
    reachesTwoMonthsAfterDeposit: monthlyRent === null ? null : rest >= monthlyRent * ARREARS_MONTHS,
  };
}

export async function readRentArrears(tx: OrgTx, caseId: string, monthlyRent: number | null, today: string): Promise<RentArrears> {
  return rentArrears(await listPeriods(tx, caseId), await listAllocations(tx, caseId), await getDepositBalance(tx, caseId), monthlyRent, today);
}
