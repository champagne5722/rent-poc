import type { CaseEndSource } from '../case-end-source';
import type { CaseKind, CaseState, DocumentStatus, DocumentSubjectFacts, SpineStep } from '../case-model';

// 新版案件列表的一列（#872，規格 docs/ui/list-spec.md 列表 6）。只有型別與狀態類的對照：
// 畫面吃這個形狀，資料來自資料庫。步驟、前提與進度由 case-model 推導，頁面不自己判斷。

/** 狀態類：列表依它分組與預設檢視；看板才用個別狀態。 */
export type CaseStatusClass = 'not_started' | 'in_progress' | 'ended';

export const CASE_STATUS_CLASS: Record<CaseState, CaseStatusClass> = {
  draft: 'not_started',
  signing: 'in_progress',
  active: 'in_progress',
  move_out: 'in_progress',
  settling: 'in_progress',
  closed: 'ended',
  aborted: 'ended',
  terminated: 'ended',
  expired: 'ended',
};

export const CASE_STATUS_CLASS_ORDER: readonly CaseStatusClass[] = ['not_started', 'in_progress', 'ended'];

export const CASE_STATUS_CLASS_LABEL: Record<CaseStatusClass, string> = {
  not_started: '未開始',
  in_progress: '進行中',
  ended: '已結束',
};

/** 文件的簽署狀態：草稿、簽署中（含等承租人、等出租人、等執業人員簽）、已完成、已拒簽、已撤回。文件狀態篩選用它。 */
export type DocumentSignState = DocumentSubjectFacts['state'];

export const DOCUMENT_SIGN_STATE_ORDER: readonly DocumentSignState[] = ['draft', 'signing', 'completed', 'declined', 'voided'];

export const DOCUMENT_SIGN_STATE_LABEL: Record<DocumentSignState, string> = {
  draft: '草稿',
  signing: '簽署中',
  completed: '已完成',
  declined: '已拒簽',
  voided: '已撤回',
};

export interface CaseListFact {
  label: string;
  value: string;
}

export interface CaseListDocument {
  title: string;
  status: DocumentStatus;
  required: boolean;
}

export interface CaseListRow {
  /** 資料庫的案件編號。 */
  id: string;
  /** 資產名稱：物件地址，一個租賃單位時寫到單位（ADR-0113 決議 6）。 */
  title: string;
  /** 物件地址，分組與篩選用。 */
  property: string;
  kind: CaseKind;
  state: CaseState;
  statusClass: CaseStatusClass;
  step: SpineStep;
  /** 擋住這件案件的前提，寫成前提案件的業務名稱。空陣列是沒有被擋住。 */
  blockedBy: string[];
  /** blockedBy 之中已經結束的前提（#1675）。沒有時不帶。 */
  endedPrerequisites?: string[];
  /** 到簽約的進度 n/m。 */
  progress: { done: number; total: number };
  host: string;
  /** 租期或委託期間的起日（台北日期）；沒有時是 null。 */
  termStart: string | null;
  /** 租期或委託期間的迄日；沒有時是 null。排序用。 */
  termEnd: string | null;
  /**
   * 案件裡每份有簽署標的的文件的簽署狀態，含合約與非合約的簽署文件（轉租同意、說明書）。
   * 沒有簽署標的的項目不出現。沒有文件資料的列（別組織主辦的案件）是空陣列。每份文件一個值，可重複。
   */
  documentStates: DocumentSignState[];
  /** 關鍵字搜尋用：案件名稱、對方當事人。 */
  keywords: string;
  facts: CaseListFact[];
  /** 到簽約要完成的文件項目；生效後才做的項目不列。 */
  documents: CaseListDocument[];
  /** 結案後結束的來源（#1556）。只有主辦組織讀得到；還沒結案、沒有紀錄或別的組織主辦時是 null。 */
  endSource?: CaseEndSource | null;
}
