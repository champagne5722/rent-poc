// 記錄系統外的書面通知的型別與常數（MIL-259，條例第 29 條第 3 項）。沒有 I/O，畫面與伺服器共用。
//
// 法律依據：條文只寫「書面通知」，沒有限定紙本或電子。平台只記錄業者說的事實，不判斷通知是否送達。
// 「30 日以發出日還是到達日為準」是查過仍沒有答案的法律題，提醒的期限沿用既有的算法。

/** 通知方式。固定四種，資料庫的 CHECK 用同一份清單。 */
export const NOTICE_METHODS = ['registered_mail', 'certified_letter', 'hand_delivery_signed', 'other'] as const;
export type NoticeMethod = (typeof NOTICE_METHODS)[number];

export function isNoticeMethod(value: unknown): value is NoticeMethod {
  return typeof value === 'string' && (NOTICE_METHODS as readonly string[]).includes(value);
}

/** 備註的字數上限（字元，與資料庫 char_length 一致）。 */
export const NOTICE_RECORD_NOTE_MAX = 200;

/** 憑證大小上限。只收 PDF。 */
export const NOTICE_RECORD_EVIDENCE_MAX_BYTES = 10 * 1024 * 1024;

/** 已寫入的紀錄全文。只給主辦組織的 route 用。屋主只看到通知日期（ownerNoticeRecordedOn）。 */
export interface ExternalNoticeRecord {
  id: string;
  /** 業者說的通知日期，台北日期 YYYY-MM-DD。 */
  notifiedOn: string;
  method: NoticeMethod;
  note: string | null;
  hasEvidence: boolean;
  evidenceName: string | null;
  /** 記錄的時間，ISO 8601。 */
  recordedAt: string;
}

/** 憑證在 FileStore 的位置與雜湊。寫入前由 route 在交易外寫好檔再傳進來。 */
export interface NoticeEvidenceInput {
  objectKey: string;
  sha256: string;
  fileName: string;
  contentType: string;
}

export interface RecordExternalNoticeInput {
  caseId: string;
  /** YYYY-MM-DD，必須是存在的日期，不得晚於台北日期的今天。 */
  notifiedOn: string;
  method: NoticeMethod;
  note: string | null;
  evidence: NoticeEvidenceInput | null;
  /** 記錄的人，必須等於目前請求的使用者（資料庫觸發器再檢查一次）。 */
  actorPartyId: string;
}

export type ExternalNoticeFailure =
  /** 案件不存在，或看不到。 */
  | { reason: 'case_not_found' }
  /** 不是轉租案件，或轉租合約還沒有簽完。沒有通知的義務。 */
  | { reason: 'not_applicable' }
  /** 這份轉租合約已經記錄過。 */
  | { reason: 'already_recorded' }
  | { reason: 'notified_on_in_future' };

export type ExternalNoticeFailureReason = ExternalNoticeFailure['reason'];

export type RecordExternalNoticeResult = { ok: true; record: ExternalNoticeRecord } | { ok: false; failure: ExternalNoticeFailure };
