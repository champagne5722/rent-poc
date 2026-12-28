import { openCaseLedger } from '../case-ledger/open';
import { getContract } from '../contracts';
import { completeRequestForCase } from '../mandate-requests/link-repository';
import type { OrgTx } from '../pg/with-tx';
import { deliverMissingConsents } from '../sublease-consent-delivery/deliver';
import { queueOwnerNoticeOnCompletion } from '../sublease-owner-notice/queue';
import { isLeaseFamilyContract } from '../types';
import { takeBackHandledLeases } from './handler-reconcile';
import { getCase, getCaseSourceRequestId } from './repository';
import type { DispatchResult } from './types';

// 案件生效之後的處理（ADR-0112 決議 4）。必要的文件項目全部完成時案件才生效，最後完成的可能是契約，也可能是附件二或說明書，
// 所以合約與文件的訂閱者都呼叫這裡，和簽署事件同一個交易。

/** 這次轉移讓案件從生效前變成生效中。取消退租（退租中回到生效中）不算。 */
export function justActivated(result: DispatchResult): boolean {
  return result.ok && result.state === 'active' && result.from === 'signing';
}

/**
 * @param processedAt 處理當下的時間，不是簽署事件的時間：事件重送時事件時間可能早 5 分鐘以上，資料庫函式會拒絕（22023）。
 */
export async function onCaseActivated(tx: OrgTx, caseId: string, processedAt: Date = new Date()): Promise<void> {
  // 申請轉成已完成（MIL-239、MIL-212）。住宅包租與委託租賃申請還有單位沒涵蓋時回 units_pending，申請維持已接受（MIL-266）
  const requestId = await getCaseSourceRequestId(tx, caseId);
  if (requestId !== null) {
    await completeRequestForCase(tx, requestId, caseId, processedAt);
    // 委託管理簽完而且期間已經開始：空檔由屋主經手的租賃案件換回同一家業者（#1594）。期間還沒開始的由每日對帳處理。
    // 只在生效的是委託管理案件時做：代管租賃案件也有來源申請，它生效時交易可能是屋主切過來的（接手的草稿簽完）。
    // 只換回這一件委託的標的單位上的案件：它們的經手紀錄在 dispatch() 寫任何東西之前已經鎖住，不會寫到這個交易沒有鎖的案件上
    if ((await getCase(tx, caseId))?.caseKind === 'management') await takeBackHandledLeases(tx, caseId, processedAt);
  }
  // 轉租：排入「通知屋主」的 email（條例第 29 條第 3 項，30 日內）。通知失敗不讓簽完事件回滾（內有 SAVEPOINT）。
  // 包租到期與否不影響完成：送簽之後、簽完之前包租到期，照常完成（法律事實優先）
  await queueOwnerNoticeOnCompletion(tx, caseId, processedAt);
  // 轉租：附件二在送簽時已經交付，這裡只補還沒有有效交付的收件人（條例第 29 條第 2 項，#1053）。同樣不讓簽完事件回滾
  await deliverMissingConsents(tx, caseId, 'case_activated', processedAt);
  await openLedger(tx, caseId);
}

/**
 * 租約案件生效：建立押金台帳與全部應收期別（ADR-0050 決議 4，MIL-123）。委託案件沒有租金與押金，什麼都不做。
 * 合約欄位不足以切期別時，openCaseLedger 會跳過期別並在稽核事件記下，不丟錯，所以不會讓完成事件回滾。
 */
async function openLedger(tx: OrgTx, caseId: string): Promise<void> {
  const contractId = (await getCase(tx, caseId))?.currentContractId ?? null;
  const contract = contractId === null ? null : await getContract(tx, contractId);
  if (!contract || !isLeaseFamilyContract(contract)) return;
  const { deposit, startDate, endDate, payDay, rent } = contract.fields;
  const opened = await openCaseLedger(tx, caseId, { deposit, startDate, endDate, payDay, rent });
  // 期別沒有建立時，原因只留在伺服器 log（稽核事件只記有沒有跳過，不放合約欄位的內容）
  if (opened.opened && opened.periodsSkipped !== null) {
    console.warn(`[case-ledger] 案件 ${caseId} 的應收期別沒有建立：${opened.periodsSkipped}`);
  }
}
