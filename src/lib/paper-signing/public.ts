import { createHash } from 'node:crypto';
import { hashConfirmationCode } from './code';
import { keepFileReadAudit } from '../audit/file-read';
import { AUDIT_EVENT_TABLES, keepTxWrites, type ControlTx } from '../pg/with-tx';

// 公開的確認入口的資料層（MIL-248，migration 0050_signing）。沒有登入、沒有組織脈絡，只用 control 交易。
// 全部經 org schema 的定義者函式，函式依碼的雜湊找出組織，無效的原因一律回零列（這裡回 null）。
// 呼叫端（route）對 null 一律回同一個 404。

export interface ConfirmationView {
  practiceName: string;
  documentName: string;
  partyATitle: string;
  partyAName: string;
  partyBTitle: string;
  partyBName: string;
  propertyAddress: string;
  /** 業者說的簽署日，YYYY-MM-DD。 */
  signedOn: string;
  /** 這個連結的席位的稱謂。 */
  seatTitle: string;
}

/** 確認頁的資料。碼無效、過期、已作廢、已有結果、任務已結束都回 null。 */
export async function viewConfirmation(tx: ControlTx, code: string): Promise<ConfirmationView | null> {
  const { rows } = await tx.query<{
    practice_name: string;
    document_name: string;
    party_a_title: string;
    party_a_name: string;
    party_b_title: string;
    party_b_name: string;
    property_address: string;
    signed_on: string;
    seat_title: string;
  }>(`SELECT practice_name, document_name, party_a_title, party_a_name, party_b_title, party_b_name,
             property_address, signed_on::text AS signed_on, seat_title
        FROM org.paper_confirmation_view($1)`, [hashConfirmationCode(code)]);
  const r = rows[0];
  if (!r) return null;
  return {
    practiceName: r.practice_name,
    documentName: r.document_name,
    partyATitle: r.party_a_title,
    partyAName: r.party_a_name,
    partyBTitle: r.party_b_title,
    partyBName: r.party_b_name,
    propertyAddress: r.property_address,
    signedOn: r.signed_on,
    seatTitle: r.seat_title,
  };
}

export type PaperEventType = 'completed' | 'declined';

export interface AnswerResult {
  confirmationId: string;
  outcome: 'confirmed' | 'declined';
  /** 簽署任務編號，送事件給簽署模組用。 */
  taskRef: string;
  /** 要送給簽署模組的事件。還在等別的對方確認時是 null。 */
  eventType: PaperEventType | null;
  /** 事件的去重鍵：確認紀錄的編號加動作。 */
  eventKey: string | null;
  /** 這次回答的時間。 */
  occurredAt: Date;
}

export interface AnswerInput {
  answer: 'confirmed' | 'declined';
  /** 對方讀過的個資告知版本。必填。 */
  noticeVersion: string;
  /** 確認時帶確認文字的版本。否認時不帶。 */
  statementVersion?: string;
  /** 否認的選填原因，200 字內。 */
  reason?: string;
  /** 使用者代理字串。只存 SHA-256，不存原文。 */
  userAgent: string | null;
}

/** 使用者代理字串的 SHA-256。沒有標頭時雜湊空字串。只取前 512 個字元。 */
export function userAgentSha256(userAgent: string | null): string {
  return createHash('sha256').update((userAgent ?? '').slice(0, 512), 'utf8').digest('hex');
}

/**
 * 對方確認或否認。碼無效、過期、已作廢、答案與先前不同、任務已結束回 null。
 * 同一個碼用相同的答案再送一次是冪等：不新增資料，回與第一次相同的結果，呼叫端能補送事件。
 * 輸入格式不對時資料庫丟 22023，route 在呼叫之前已驗證過，不會走到。
 */
export async function answerConfirmation(tx: ControlTx, code: string, input: AnswerInput): Promise<AnswerResult | null> {
  const { rows } = await tx.query<{
    confirmation_id: string;
    outcome: 'confirmed' | 'declined';
    task_ref: string;
    event_type: PaperEventType | null;
    event_key: string | null;
    occurred_at: Date | string;
  }>(
    `SELECT confirmation_id, outcome, task_ref, event_type, event_key, occurred_at
       FROM org.answer_paper_confirmation($1, $2, $3, $4, $5, $6)`,
    [
      hashConfirmationCode(code),
      input.answer,
      input.noticeVersion,
      input.answer === 'confirmed' ? (input.statementVersion ?? null) : null,
      input.answer === 'declined' ? (input.reason ?? null) : null,
      userAgentSha256(input.userAgent),
    ],
  );
  const r = rows[0];
  if (!r) return null;
  // 保留寫入（#1720）：答案先記下來，交易提交後才送事件給簽署模組。送事件失敗時請求回 500
  keepTxWrites('對方的確認或否認是已經發生的事實。送事件給簽署模組失敗而回 500 時答案必須留下，對方再按一次會補送同一個事件（冪等）', ['org.paper_confirmations', ...AUDIT_EVENT_TABLES]);
  return {
    confirmationId: r.confirmation_id,
    outcome: r.outcome,
    taskRef: r.task_ref,
    eventType: r.event_type,
    eventKey: r.event_key,
    occurredAt: new Date(r.occurred_at),
  };
}

export interface ScanLocation {
  objectKey: string;
  sha256: string;
  byteSize: number;
}

/**
 * 對方讀掃描檔的位置。函式在同交易寫稽核事件（vault.read），所以呼叫一次就留一筆紀錄。
 * 碼無效、過期、已作廢、已有結果、任務已結束回 null，不寫稽核事件。
 */
export async function readScanLocation(tx: ControlTx, code: string): Promise<ScanLocation | null> {
  const { rows } = await tx.query<{ object_key: string; sha256: string; byte_size: string | number }>(
    'SELECT object_key, sha256, byte_size FROM org.read_paper_scan($1)',
    [hashConfirmationCode(code)],
  );
  const r = rows[0];
  if (r) {
    keepFileReadAudit();
    // 同一個函式也在確認列記下對方讀過掃描檔。之後檔案遺失或內容不符而回 404 時，這個紀錄和稽核事件一樣要留下
    keepTxWrites('對方讀過掃描檔的紀錄和讀檔的稽核事件同時寫入，檔案遺失或內容不符而回 404 時一樣留下', ['org.paper_confirmations']);
  }
  return r ? { objectKey: r.object_key, sha256: r.sha256, byteSize: Number(r.byte_size) } : null;
}
