import type { OrgTx } from '../pg/with-tx';

// 對帳：案件的經手方和今天的委託是否一致（#1594，ADR-0124）。條件、起日與通知都在資料庫函式，重複執行不多寫。
// 只看目前組織自己的案件，所以呼叫端必須在業者組織的交易裡。

export interface HandlerReconcileResult {
  /** 漏掉的換手，補交給屋主。 */
  handedOver: number;
  /** 同一家業者的新委託已經開始，換回業者。 */
  takenBack: number;
}

async function reconcile(tx: OrgTx, now: Date, onlyTakeBack: boolean): Promise<HandlerReconcileResult> {
  const { rows } = await tx.query<{ handed_over: number; taken_back: number }>('SELECT handed_over, taken_back FROM registry.reconcile_case_handlers($1, $2)', [now.toISOString(), onlyTakeBack]);
  return { handedOver: rows[0].handed_over, takenBack: rows[0].taken_back };
}

/** 每日排程用：補交漏掉的換手，並換回新委託已經開始的案件。必須在交易寫任何東西之前呼叫。 */
export const reconcileCaseHandlers = (tx: OrgTx, now: Date): Promise<HandlerReconcileResult> => reconcile(tx, now, false);

/** 委託生效的交易用：只換回，不補交。 */
export const takeBackHandledLeases = (tx: OrgTx, now: Date): Promise<HandlerReconcileResult> => reconcile(tx, now, true);
