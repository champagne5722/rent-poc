import { signerRoleTitle } from '../labels';
import type { OrgTx } from '../pg/with-tx';
import type { SignTaskStatus } from '../signing-module/sign-task-store';
import type { PaperContext } from './host';
import { listSeatConfirmations, type SeatConfirmation } from './repository';
import type { AnswerResult } from './public';

// 業者端讀紙本簽署的狀態（MIL-249）：每位對方席位的確認狀態，以及補送卡住的事件。組織交易內呼叫，route 先 authorize。

/** 事件的去重鍵規則必須與 org.answer_paper_confirmation 相同（migration 0050_signing 的註解）：declined 是「連結 ID:declined」，
 *  completed 是「最後一位確認的連結 ID:completed」（確認時間最晚者，同時間取 ID 大者）。 */
export interface PendingPaperEvent {
  /** 補送時要用的事件，形狀與公開確認入口的回答結果相同，所以走同一個 dispatchPaperEvent。 */
  result: AnswerResult;
}

/**
 * 確認紀錄已經足以完成或已有否認，但任務還在簽署中：事件沒有送進簽署模組。
 * 發生在對方確認、資料庫已提交之後，送事件之前請求中斷（程序被收掉、簽署模組暫時失敗，而且對方不再按第二次）。
 * 這時任務會停在簽署中，沒有任何人能推進。業者端讀狀態時補送，去重鍵與公開入口相同，簽署模組只處理一次。
 *
 * - 有任何一位對方否認（連結未作廢）：補送 declined，去重鍵取最早否認的那個連結。
 * - 否則全部對方席位都有未作廢而且已確認的連結：補送 completed，去重鍵取最後確認的連結。
 * - 其他情況（還在等對方、沒有連結）不補送。
 * 只在任務是紙本、在簽署中、已有紙本簽署登記時有值。
 */
export async function findPendingPaperEvent(tx: OrgTx, context: PaperContext): Promise<PendingPaperEvent | null> {
  if (context.task.status !== 'in_progress' || !context.signing) return null;
  const signingId = context.signing.id;
  const { rows } = await tx.query<{
    declined_id: string | null;
    declined_at: Date | string | null;
    all_confirmed: boolean;
    last_id: string | null;
    last_at: Date | string | null;
  }>(
    `SELECT
       (SELECT c.id FROM org.paper_confirmations c
         WHERE c.org_id = ps.org_id AND c.paper_signing_id = ps.id AND c.revoked_at IS NULL AND c.outcome = 'declined'
         ORDER BY c.outcome_at ASC, c.id ASC LIMIT 1) AS declined_id,
       (SELECT c.outcome_at FROM org.paper_confirmations c
         WHERE c.org_id = ps.org_id AND c.paper_signing_id = ps.id AND c.revoked_at IS NULL AND c.outcome = 'declined'
         ORDER BY c.outcome_at ASC, c.id ASC LIMIT 1) AS declined_at,
       -- 與 org.answer_paper_confirmation 判斷「全部確認」的條件相同
       (EXISTS (SELECT 1 FROM org.signers s WHERE s.org_id = ps.org_id AND s.sign_task_id = ps.sign_task_id
                  AND s.role IN ('party_a', 'party_b') AND s.role IS DISTINCT FROM ps.host_role)
        AND NOT EXISTS (
          SELECT 1 FROM org.signers s
           WHERE s.org_id = ps.org_id AND s.sign_task_id = ps.sign_task_id
             AND s.role IN ('party_a', 'party_b') AND s.role IS DISTINCT FROM ps.host_role
             AND NOT EXISTS (SELECT 1 FROM org.paper_confirmations c
                              WHERE c.org_id = ps.org_id AND c.paper_signing_id = ps.id AND c.signer_id = s.id
                                AND c.revoked_at IS NULL AND c.outcome = 'confirmed'))) AS all_confirmed,
       (SELECT c.id FROM org.paper_confirmations c
         WHERE c.org_id = ps.org_id AND c.paper_signing_id = ps.id AND c.revoked_at IS NULL AND c.outcome = 'confirmed'
         ORDER BY c.outcome_at DESC, c.id DESC LIMIT 1) AS last_id,
       (SELECT c.outcome_at FROM org.paper_confirmations c
         WHERE c.org_id = ps.org_id AND c.paper_signing_id = ps.id AND c.revoked_at IS NULL AND c.outcome = 'confirmed'
         ORDER BY c.outcome_at DESC, c.id DESC LIMIT 1) AS last_at
       FROM org.paper_signings ps
      WHERE ps.org_id = current_setting('app.org_id', true) AND ps.id = $1`,
    [signingId],
  );
  const r = rows[0];
  if (!r) return null;
  if (r.declined_id !== null && r.declined_at !== null) {
    return {
      result: {
        confirmationId: r.declined_id,
        outcome: 'declined',
        taskRef: context.task.taskRef,
        eventType: 'declined',
        eventKey: `${r.declined_id}:declined`,
        occurredAt: new Date(r.declined_at),
      },
    };
  }
  if (r.all_confirmed && r.last_id !== null && r.last_at !== null) {
    return {
      result: {
        confirmationId: r.last_id,
        outcome: 'confirmed',
        taskRef: context.task.taskRef,
        eventType: 'completed',
        eventKey: `${r.last_id}:completed`,
        occurredAt: new Date(r.last_at),
      },
    };
  }
  return null;
}

/**
 * 業者端畫面的階段，由任務與確認狀態算出：
 * - awaiting_scan：任務在簽署中，還沒有上傳掃描檔。
 * - awaiting_confirmation：已上傳，還在等對方確認。
 * - completed、declined、voided：任務已結束（全部對方確認、有人否認、業者撤回）。
 */
export type PaperStage = 'awaiting_scan' | 'awaiting_confirmation' | 'completed' | 'declined' | 'voided';

export function paperStageOf(taskStatus: SignTaskStatus, hasSigning: boolean): PaperStage {
  if (taskStatus === 'completed') return 'completed';
  if (taskStatus === 'declined') return 'declined';
  if (taskStatus === 'voided') return 'voided';
  return hasSigning ? 'awaiting_confirmation' : 'awaiting_scan';
}

export interface PaperStatusSeat extends SeatConfirmation {
  /** 這個席位的法定稱謂，例如「承租人」。 */
  roleTitle: string;
}

export interface PaperStatus {
  contractId: string;
  taskStatus: SignTaskStatus;
  stage: PaperStage;
  signing: null | {
    id: string;
    signedOn: string;
    scanByteSize: number;
    scanSha256: string;
    declarationVersion: string;
    uploadedAt: Date;
  };
  seats: PaperStatusSeat[];
}

/** 業者端要的狀態。沒有紙本簽署登記時 seats 是空的。 */
export async function readPaperStatus(tx: OrgTx, context: PaperContext): Promise<PaperStatus> {
  const seats = context.signing ? await listSeatConfirmations(tx, context.signing.id) : [];
  return {
    contractId: context.contract.id,
    taskStatus: context.task.status,
    stage: paperStageOf(context.task.status, context.signing !== null),
    signing: context.signing
      ? {
          id: context.signing.id,
          signedOn: context.signing.signedOn,
          scanByteSize: context.signing.scanByteSize,
          scanSha256: context.signing.scanSha256,
          declarationVersion: context.signing.declarationVersion,
          uploadedAt: context.signing.uploadedAt,
        }
      : null,
    seats: seats.map((seat) => ({ ...seat, roleTitle: signerRoleTitle(seat.role, context.contract.contract_type) })),
  };
}
