// 點交證明在系統外完成的型別（MIL-254）。退租點交確認後，線上的證明簽不成時的出口：
// 業者在系統外完成了證明，回平台記一筆，案件進入結算中，與證明線上簽完的效果相同。
// 平台只記錄業者說的事實，不判斷證明的效力。「承租人拒簽時，專任管理人員單方簽章是否足夠」待法務確認。

/** 備註的字數上限（字元，與資料庫 char_length 一致）。 */
export const EXTERNAL_COMPLETION_NOTE_MAX = 200;

/** 掃描檔大小上限。只收 PDF。 */
export const EXTERNAL_COMPLETION_SCAN_MAX_BYTES = 10 * 1024 * 1024;

/** 已寫入的紀錄全文。只給主辦組織的 route 用，承租人與出租人只看 InspectionView 的 certificateExternalCompletion。 */
export interface ExternalCompletionRecord {
  id: string;
  caseId: string;
  inspectionId: string;
  /** 業者說的完成日期，台北日期 YYYY-MM-DD。 */
  completedOn: string;
  note: string;
  hasScan: boolean;
  scanName: string | null;
  scanContentType: string | null;
  /** 記錄的時間，ISO 8601。 */
  recordedAt: string;
}

/** 掃描檔在 FileStore 的位置與雜湊。寫入前由 route 在交易外寫好檔再傳進來。 */
export interface ExternalCompletionScanInput {
  objectKey: string;
  sha256: string;
  fileName: string;
  contentType: string;
}

export interface RecordExternalCompletionInput {
  caseId: string;
  inspectionId: string;
  /** YYYY-MM-DD，必須是存在的日期，不得晚於台北日期的今天。 */
  completedOn: string;
  note: string;
  scan: ExternalCompletionScanInput | null;
  /** 記錄的人，必須等於目前請求的使用者（資料庫觸發器再檢查一次）。 */
  actorPartyId: string;
  /** 記錄與案件轉移的時間，預設是現在。 */
  now?: Date;
}

export type ExternalCompletionFailure =
  /** 案件不存在，或看不到。 */
  | { reason: 'case_not_found' }
  /** 租賃自管與委託管理案件沒有點交證明。 */
  | { reason: 'not_applicable' }
  /** 案件不在退租中。 */
  | { reason: 'wrong_state' }
  /** 點交紀錄不存在，或不是這個案件的。 */
  | { reason: 'inspection_not_found' }
  /** 只有退租點交能記錄。 */
  | { reason: 'not_move_out' }
  /** 退租點交還沒有確認。 */
  | { reason: 'inspection_not_confirmed' }
  /** 線上的證明簽署中，要先撤回。 */
  | { reason: 'certificate_signing' }
  /** 線上的證明已經簽完，案件由它推進，不需要記錄。 */
  | { reason: 'certificate_completed' }
  /** 這筆點交紀錄已經記錄過。 */
  | { reason: 'already_recorded' }
  | { reason: 'completed_on_in_future' };

export type ExternalCompletionFailureReason = ExternalCompletionFailure['reason'];

export type RecordExternalCompletionResult =
  | { ok: true; record: ExternalCompletionRecord }
  | { ok: false; failure: ExternalCompletionFailure };
