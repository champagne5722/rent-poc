import { listAllocations } from '../ledger/receipt-reads';
import type { OrgTx } from '../pg/with-tx';
import { allocatedAmount, cancelPeriodsAfter } from '../receivables';
import { listPeriods } from './reads';
import { getTerminationDate, leaseTermBounds, withinTerm } from './terminate';

// 提前終止之後、還沒取消、而且上面已經配了租金的應收期別（#1721）。
//
// 案件結案後不能再取消應收期別。這些期別沒有先取消就結案的話，配在上面的租金會永遠留在租金收入，
// 該退的金額看不到，而且「先取消再結案」與「直接結案」同一組事實會得到兩種帳。
// 所以系統外結算遇到它時先擋下，請使用者先取消應收期別（recordSettlement）。結算不代為取消：取消不能復原，必須由人按。
//
// 只算「上面有有效配置」的期別。終止日之後沒有配置的期別不取消就結案，帳不受影響（期別留著未入帳），不擋：
// 擋了的話，能結案而沒有收租權限的人（委託範圍不含收租的業者）會結不了案。

export interface PendingCancellation {
  /** 案件記下的終止日。 */
  terminationDate: string;
  /** 該取消而還沒取消、上面有有效配置的期別鍵，由舊到新。 */
  periodKeys: string[];
  /** 這些期別上的有效配置合計：取消後會轉成預收租金的金額。 */
  allocated: number;
}

/**
 * 沒有記下終止日（到期結束）、終止日不在租期內（資料有誤，取消應收期別也會拒絕），或沒有這樣的期別時回 null。
 * 只讀。呼叫端要據此擋下寫入時，必須先鎖住案件。
 */
export async function pendingCancellation(tx: OrgTx, caseId: string): Promise<PendingCancellation | null> {
  const terminationDate = await getTerminationDate(tx, caseId);
  if (terminationDate === null || !withinTerm(terminationDate, await leaseTermBounds(tx, caseId))) return null;
  const periods = await listPeriods(tx, caseId);
  const allocations = await listAllocations(tx, caseId);
  const after = cancelPeriodsAfter(periods, terminationDate);
  const pending = periods.filter((p, i) => p.state === 'active' && after[i].state === 'cancelled' && allocatedAmount(p, allocations) > 0);
  if (pending.length === 0) return null;
  return { terminationDate, periodKeys: pending.map((p) => p.periodKey), allocated: pending.reduce((sum, p) => sum + allocatedAmount(p, allocations), 0) };
}
