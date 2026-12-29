// 系統外結算紀錄的型別（MIL-243）。業者在系統外結算與返還押金，回系統記一筆紀錄，案件就結案。
// 這是結算節點的第一種完成方式。之後金流接同一個節點時，在 SETTLEMENT_METHODS 加一個值，不另開第二張表。
import type { PeriodsCloseBlocker } from '../case-ledger/pending-cancellation';

export const SETTLEMENT_METHODS = ['external'] as const;
export type SettlementMethod = (typeof SETTLEMENT_METHODS)[number];

/** 備註的字數上限（字元，與資料庫 char_length 一致）。 */
export const SETTLEMENT_NOTE_MAX = 500;

/** 未結原因的字數上限（字元）。 */
export const UNSETTLED_REASON_MAX = 200;

/**
 * 畫面在未結原因欄旁邊必須顯示的提示。未結原因寫進案件事件，事件寫入後刪不掉（ADR-0019 決議 5），
 * 所以不要填個人資料。備註只存在 org.case_settlements，不進事件。
 */
export const UNSETTLED_REASON_PRIVACY_HINT = '未結原因會寫進案件紀錄，寫入後無法刪除。請不要填姓名、電話、地址或證號等個人資料。';

/** 已寫入的紀錄。給畫面用，不含證明檔的 key 與雜湊。 */
export interface SettlementRecord {
  id: string;
  caseId: string;
  method: SettlementMethod;
  /** 結算日，台北日期 YYYY-MM-DD。 */
  settledOn: string;
  note: string;
  hasEvidence: boolean;
  evidenceName: string | null;
  evidenceContentType: string | null;
  /** 記錄的時間，ISO 8601。 */
  recordedAt: string;
}

/** 證明檔在 FileStore 的位置與雜湊。寫入前由 route 在交易外寫好檔再傳進來。 */
export interface SettlementEvidenceInput {
  objectKey: string;
  sha256: string;
  fileName: string;
  contentType: string;
}

export interface RecordSettlementInput {
  caseId: string;
  method: SettlementMethod;
  /** YYYY-MM-DD，必須是存在的日期。 */
  settledOn: string;
  note: string;
  /**
   * 未結原因（R2，ADR-0016 決議 6，#1038）。押金餘額不是 0 時必填，寫進結案事件並寫 `case.unsettled_close` 稽核；
   * 沒有填回 `unsettled_reason_required`，什麼都不寫。押金餘額是 0 時不使用。
   */
  unsettledReason?: string | null;
  evidence: SettlementEvidenceInput | null;
  /** 記錄的人，必須等於目前請求的使用者（資料庫觸發器再檢查一次）。 */
  actorPartyId: string;
  /**
   * 這次寫入走哪條路徑（MIL-246）。`host_org` 是主辦組織的人員，`case_member` 是屋主（`lessor` 關係，寫別的組織的案件）。
   * 屋主只在委託已無效時能結案：資料函式在案件所在的組織內判定，委託仍然有效回 `mandate_still_valid`，什麼都不寫。
   */
  path: SettlementPath;
  /** 記錄與結案的時間，預設是現在。 */
  now?: Date;
}

export type SettlementPath = 'host_org' | 'case_member';

export type SettlementFailure =
  /** 案件不存在，或看不到。 */
  | { reason: 'not_found' }
  /** 委託管理案件沒有結算。 */
  | { reason: 'not_applicable' }
  /** 案件不在結算中。 */
  | { reason: 'wrong_state' }
  | { reason: 'settled_on_in_future' }
  /**
   * 提前終止之後還有該取消而沒取消的應收期別，或案件記的終止日用不了（#1784）。不看是誰按的，一律擋下，什麼都不寫。
   * 欄位與說明見 src/lib/case-ledger/pending-cancellation.ts 的 PeriodsCloseBlocker：哪幾期、收了多少、誰可以取消。
   */
  | PeriodsCloseBlocker
  /** 押金餘額不是 0，沒有填未結原因（R2）。 */
  | { reason: 'unsettled_reason_required' }
  /** 屋主結案時委託仍然有效（MIL-246）：案件由業者處理。 */
  | { reason: 'mandate_still_valid' }
  /** 包租案件底下有未結束的轉租案件。ID 都是主辦組織自己的案件，最多列 100 筆，total 是全部的筆數。 */
  | { reason: 'open_subleases'; subleaseCaseIds: string[]; total: number };

export type RecordSettlementResult =
  | { ok: true; record: SettlementRecord; unsettledDeposit: boolean }
  | { ok: false; failure: SettlementFailure };
