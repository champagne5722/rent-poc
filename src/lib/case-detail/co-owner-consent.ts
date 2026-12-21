import { consentRowView, fileProblemText } from '../co-owner-consent/panel-text';
import { statusPresentation } from '../status-presentation';
import type { CoOwnerConsentSummary, CoOwnerConsentView, PropertyOwnershipRoster } from '../types';

// 案件詳情的共有人同意（#1052，規格 #1029，依據 #484、#957、ADR-0031、ADR-0097）。純函式與固定文字，沒有 I/O 與 React。
// 屋主主辦的案件：畫面自己讀 /api/contracts/[id]/co-owner-consents，顯示票數與每位共有人一列（遮罩姓名）。
// 業者主辦的案件：只有「完成了沒有」與原因（registry.case_co_owner_consent_met 的布林）。這裡的型別沒有人數、姓名與列號的欄位，
// 業者端的資料形狀裝不下它們，這是既有的個資限制（#957 2026-12-21 的留言）。
// 文字與規則沿用 lib/co-owner-consent/panel-text.ts，不另寫一份。每句 40 字以內。

/** 沒完成的三種原因。出面的屋主不在所有權部上時，不得請屋主去找共有人簽名。 */
export type CoOwnerGap = 'consent_missing' | 'signer_not_on_roster' | 'source_invalid' | 'unclear';

export const CO_OWNER_GAP_TEXT: Record<CoOwnerGap, string> = {
  consent_missing: '還缺共有人同意。',
  signer_not_on_roster: '出面的屋主不在最新的所有權部上。請屋主向平台確認所有權登記是否已變更。',
  source_invalid: '來源申請已經無效，讀不到共有人同意的狀態。請與屋主確認申請。',
  // 讀取只回布林（業者端、唯讀成員、屋主在業者主辦的案件）：false 可能是兩種原因，不得斷定缺同意書
  unclear: '共有人同意還沒完成。可能還缺共有人同意，或出面的屋主不在最新的所有權部上。',
};

/**
 * 共有人同意沒完成的原因。met 是 `registry.case_co_owner_consent_met` 的答案（true 完成、false 沒完成、null 沒有答案）。
 * summaryStatus 是屋主端的所有權部摘要狀態，只有屋主主辦而且讀得到摘要時才有；沒有（業者端、唯讀成員、屋主在業者主辦的案件）是 null。
 * 只有摘要是 evaluated 才能斷定「還缺共有人同意」；沒有摘要時 false 可能是缺同意，也可能是出面的屋主不在所有權部上，寫成 unclear。
 */
export function coOwnerGapOf(met: boolean | null, summaryStatus: CoOwnerConsentSummary['status'] | null): CoOwnerGap | null {
  if (met === true) return null;
  if (summaryStatus === 'signer_not_on_roster') return 'signer_not_on_roster';
  if (met === null) return 'source_invalid';
  return summaryStatus === 'evaluated' ? 'consent_missing' : 'unclear';
}

/**
 * 這件案件的共有人同意區怎麼顯示。
 * manage：屋主主辦、標的有多位所有權人（或屋主不在所有權部上），屋主在案件詳情處理。
 * status：只顯示完成了沒有與原因（業者主辦、案件還沒有合約）。
 * null：單獨所有或沒有所有權部，不顯示。
 */
export function ownerCaseConsentMode(input: { caseKind: string; hasContract: boolean; summaryStatus: CoOwnerConsentSummary['status'] | null; total?: number }): 'manage' | 'status' | null {
  if (input.caseKind !== 'lease' || !input.hasContract || input.summaryStatus === null) return 'status';
  switch (input.summaryStatus) {
    case 'not_applicable':
      return 'status';
    case 'no_roster':
      return null;
    case 'signer_not_on_roster':
      return 'manage';
    case 'evaluated':
      return (input.total ?? 0) > 1 ? 'manage' : null;
  }
}

export type CoOwnerRowStatus = 'self' | 'verified' | 'pending_review' | 'rejected' | 'ended' | 'none';

/** 屋主端的一列：一位共有人。只有遮罩姓名、應有部分、狀態與原因，沒有任何聯絡資料。 */
export interface CoOwnerRowView {
  rowNo: number;
  holder: string;
  share: string;
  status: CoOwnerRowStatus;
  label: string;
  /** 退回與失效的固定原因。其他狀態是 null。 */
  detail: string | null;
}

export const ROW_SELF_LABEL = '你（簽約人）';
export const ROW_NONE_LABEL = '尚未取得同意';

// 同一列有多份同意書時，顯示最有利的一份：通過、待核對、退回、失效。已撤下的不算。
const PRIORITY: Array<CoOwnerRowStatus & CoOwnerConsentView['status']> = ['verified', 'pending_review', 'rejected', 'ended'];

export function coOwnerRowsOf(roster: Pick<PropertyOwnershipRoster, 'rows'>, consents: readonly CoOwnerConsentView[]): CoOwnerRowView[] {
  return roster.rows.map((row) => {
    const base = { rowNo: row.row_no, holder: row.holder_masked, share: `${row.share_num}/${row.share_den}` };
    if (row.is_mine) return { ...base, status: 'self', label: ROW_SELF_LABEL, detail: null };
    for (const status of PRIORITY) {
      // 同狀態有多份時取最新的一份（序號最大）
      const found = consents.filter((c) => c.status === status && c.covered_row_nos.includes(row.row_no)).sort((a, b) => b.seq - a.seq)[0];
      if (found) return { ...base, status, label: statusPresentation('coOwnerConsent', status).label, detail: consentRowView(found).detail };
    }
    return { ...base, status: 'none', label: ROW_NONE_LABEL, detail: null };
  });
}

/** 案件詳情共有人同意區的固定文字。表態、上傳、撤下的文字沿用 lib/co-owner-consent/panel-text.ts，這裡只放案件詳情才有的句子。 */
export const CASE_CO_OWNER_TEXT = {
  title: '共有人同意',
  metBadge: '已達門檻',
  notMetBadge: '還沒完成',
  metText: '共有人的同意已完成。',
  /** 業者主辦的案件，業者看到的說明。 */
  statusNote: '共有人的同意書由屋主補上。',
  requestCheckLink: '到申請詳情確認',
  /** 屋主在業者主辦的案件看到的說明與連結。 */
  ownerMemberNote: '共有人的同意書在申請詳情上傳與撤下。',
  requestLink: '到申請詳情補同意書',
  requestListLink: '到申請列表',
  /** 合約送簽之後，同意書不能再改。 */
  sentNote: '合約已送簽，同意書不能再上傳或撤下。',
  rowsTitle: '共有人',
  consentsTitle: '已上傳的同意書',
  coveredRequired: '請選這份文件涵蓋的共有人。',
  uploading: '上傳中…',
  withdrawing: '撤下中…',
  cancel: '取消',
  unknownBadge: '無法判斷',
} as const;

export interface UploadErrors {
  file?: string;
  covered?: string;
}

/** 上傳表單的欄位檢查。內容未完成時不得送出：有任何一個錯誤就不送，錯誤文字關聯到欄位。 */
export function uploadErrorsOf(input: { file: { name: string; size?: number } | undefined; covered: readonly number[] }, maxBytes: number): UploadErrors {
  const errors: UploadErrors = {};
  const file = fileProblemText(input.file, maxBytes);
  if (file) errors.file = file;
  if (input.covered.length === 0) errors.covered = CASE_CO_OWNER_TEXT.coveredRequired;
  return errors;
}
