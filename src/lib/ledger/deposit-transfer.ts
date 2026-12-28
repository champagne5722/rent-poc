// 押金移轉的一邊（#1557）。結束上一件案件與鎖的順序在 case-store/renewal-settlement.ts，這裡只寫帳。
//
// - tx 的組織脈絡必須是這件案件所在的組織。兩件案件在不同組織時，呼叫端換組織各呼叫一次（ADR-0015 決議 9）。
// - 呼叫端必須先鎖住兩件案件與它們的押金台帳（lockDepositLedger）。每一件都是先 lockCase、再鎖押金台帳。
//   這個檔自己不鎖案件：上鎖順序的守門測試（#1781、#1784 的 lock-order.guard.test.ts）併入後，登記成「由呼叫端鎖」，
//   呼叫端是 case-store/renewal-settlement.ts。要改哪裡寫在 README 的「續約的押金移轉：鎖與寫入的順序」。
// - 分錄與 org.deposit_transfers 同一個交易。寫過的一邊再寫時丟錯，整個交易回滾：重複執行在呼叫端就會因為狀態不符而停下，
//   走到這裡代表程式有誤，不得當成成功。

import type { DepositLedgerStatus } from '../case-ledger/types';
import { newUlid } from '../pg/ulid';
import type { OrgTx } from '../pg/with-tx';
import { depositTransferRegistry, type DepositTransferPayload } from './deposit-transfer-events';
import { postJournal } from './post';

export type DepositTransferDirection = 'out' | 'in';

/** 鎖住案件的押金台帳，和 confirmReceipt 同一把鎖：移轉期間同一件案件的入帳排隊。沒有台帳時回 null。 */
export async function lockDepositLedger(tx: OrgTx, caseId: string): Promise<DepositLedgerStatus | null> {
  const { rows } = await tx.query<{ status: DepositLedgerStatus }>(`SELECT status FROM org.deposit_ledgers WHERE case_id = $1 AND org_id = current_setting('app.org_id', true) FOR UPDATE`, [caseId]);
  return rows[0]?.status ?? null;
}

export interface DepositTransferSide {
  caseId: string;
  direction: DepositTransferDirection;
  /** 兩邊共用的編號。 */
  transferId: string;
  accounts: DepositTransferPayload['accounts'];
  /** 生效日：新約起租日。登錄時間仍由資料庫取。 */
  effectiveDate: string;
}

export async function recordDepositTransfer(tx: OrgTx, side: DepositTransferSide): Promise<void> {
  const posted = await postJournal(
    tx,
    {
      eventType: side.direction === 'out' ? 'deposit_transferred_out' : 'deposit_transferred_in',
      eventId: side.caseId,
      caseId: side.caseId,
      effectiveDate: side.effectiveDate,
      payload: { accounts: side.accounts } satisfies DepositTransferPayload,
    },
    depositTransferRegistry,
  );
  if (!posted.ok) throw new Error(`押金移轉的分錄寫不進去：${posted.errors.map((e) => e.message).join('；')}`);
  await tx.query(
    `INSERT INTO org.deposit_transfers (id, org_id, case_id, direction, transfer_id, amount, journal_id)
     VALUES ($1, current_setting('app.org_id', true), $2, $3, $4, $5, $6)`,
    [newUlid(), side.caseId, side.direction, side.transferId, side.accounts.reduce((sum, a) => sum + a.amount, 0), posted.value.journalId],
  );
}

/**
 * 上一件案件的押金台帳結清，和轉出同一個交易，轉入 0 元時也呼叫：之後入帳確認擋下押金（deposit_settled），
 * 不會再把押金登錄到已經結束的案件。這種結清不產出退還證明，因為沒有退還（補充 ADR-0015 決議 10）。
 */
export async function settleDepositLedger(tx: OrgTx, caseId: string): Promise<void> {
  await tx.query(`UPDATE org.deposit_ledgers SET status = 'settled', updated_at = now() WHERE case_id = $1 AND org_id = current_setting('app.org_id', true) AND status = 'open'`, [caseId]);
}
