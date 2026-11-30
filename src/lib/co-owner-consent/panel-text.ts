// 屋主端共有人同意書面板的文字與規則（MIL-227 畫面段乙）。純函式與固定文字，沒有 I/O 與 React，前端與測試都能匯入。
// 面板只顯示 API 回的欄位。錯誤一律用固定文字，不顯示伺服端的訊息。
// 已上傳的清單只顯示「涵蓋 N 位」，不把涵蓋的列對回姓名。承租人與業者的畫面不使用這個檔。
// 每句 40 字以內。範本下載的連結在種類欄的說明處（MIL-269），只有共有人同意書有範本。

import { CONSENT_BASIS, CONSENT_RULE_LINES, fractionLabel } from '../ownership/consent-notice';
import type { CoOwnerConsentKind, CoOwnerConsentList, CoOwnerConsentSummary, CoOwnerConsentView, PropertyOwnershipRoster } from '../types';
import { KIND_LABELS } from './desk-view';
import { END_REASON_LABELS, REJECT_REASON_LABELS, isEndReason, isRejectReason } from './review';
import { COVERED_ROWS_MESSAGES, NO_ID_COPY_NOTE, type CoveredRowsProblem } from './rules';

/** 合約詳情頁的錨點。說明元件的連結指到這裡。 */
export const PANEL_ANCHOR_ID = 'co-owner-consent';

export const PANEL_TITLE = '共有人同意書';
export const PANEL_DESCRIPTION = '出租共有物要先取得共有人的同意。上傳同意書後，由平台營運者核對。';
export const TEMPLATE_HINT = '請使用平台提供的同意書範本。';
export const MANAGEMENT_AGREEMENT_HINT = '管理約定必須明文授權簽約人出租這個租賃單位。';
/** 申請目標（業者主辦的合約，屋主補同意書）才顯示的說明。 */
export const REQUEST_PANEL_INTRO = '這個物件有其他共有人。業者送出合約前，需要其他共有人的同意書或管理約定。請在這裡上傳。';
/** 上傳回 not_open（申請已不是已接受，或合約已送出）時的固定文字。 */
export const REQUEST_NOT_OPEN_TEXT = '這份申請目前不能上傳同意書。請重新整理頁面確認申請的狀態。';
export const PANEL_LOAD_FAILED_TEXT = '讀不到共有人同意書的狀態。請重新讀取。';
export const ROSTER_LOADING_TEXT = '讀取共有人名單中';
export const ROSTER_LOAD_FAILED_TEXT = '讀不到共有人名單。請重新讀取。';
export const RELOAD_LABEL = '重新讀取';
export const NO_COVER_OPTIONS_TEXT = '最新的所有權部沒有其他共有人，沒有可選的對象。';
export const EMPTY_LIST_TEXT = '還沒有上傳任何同意書。';
export const NOTICE_AGREE_LABEL = '同意';
export const NOTICE_OBJECT_LABEL = '不同意';
export const NOTICE_AGREED_TEXT = '你已同意這份告知。可以上傳同意書。';
export const NOTICE_OBJECTED_TEXT = '你選擇不同意。不同意時不能上傳同意書。要上傳時，請改按「同意」。';
export const NOTICE_INTRO = '上傳共有人同意書前，請先閱讀下面的告知並表態。';
export const PENDING_BLOCK_TEXT = '已有一份待核對的同意書。要重新上傳，請先撤下它。';
export const UPLOADED_TEXT = '已上傳。等待平台營運者核對。';
export const WITHDRAWN_TEXT = '已撤下。現在可以重新上傳。';
export const WITHDRAW_TITLE = '確認撤下同意書';
export const WITHDRAW_BODY = '撤下後，這份同意書不計入門檻，平台也不會核對它。要再使用時，必須重新上傳。';
export const WITHDRAW_LABEL = '撤下';
export const UPLOAD_LABEL = '上傳同意書';
export const FILE_FIELD_LABEL = '同意書檔案';
export const KIND_FIELD_LABEL = '文件種類';
export const COVERED_FIELD_LABEL = '這份文件涵蓋的共有人';
export const COVERED_FIELD_EXTRA = '勾選在這份文件上簽名的共有人。你自己那一列不用選。';

export const CONSENT_FILE_ACCEPT = '.pdf,.png,.jpg,.jpeg';
const FILE_EXTENSIONS = CONSENT_FILE_ACCEPT.split(',');

/** 面板顯示的條件：已評估，而且共有人多於一位。單獨所有、沒有所有權部、簽約人不在所有權部與業者持有時隱藏。 */
export function panelVisible(summary: CoOwnerConsentSummary | undefined): boolean {
  return summary?.status === 'evaluated' && typeof summary.total === 'number' && summary.total > 1;
}

/**
 * 面板顯示的條件。能上傳時沿用 panelVisible。唯讀（申請已不是已接受，或合約已送出）時，只要已有同意書就顯示。
 * 唯讀時沒有告知與上傳，沒有同意書的單位沒有東西可看。
 */
export function panelVisibleFor(list: { summary: CoOwnerConsentSummary; consents: readonly unknown[] }, readOnly: boolean): boolean {
  return readOnly ? list.consents.length > 0 : panelVisible(list.summary);
}

export const KIND_OPTIONS: Array<{ value: CoOwnerConsentKind; label: string }> = [
  { value: 'consent_letter', label: KIND_LABELS.consent_letter },
  { value: 'management_agreement', label: KIND_LABELS.management_agreement },
];

/** 下載平台同意書範本的 route（MIL-269）。屋主的租賃合約草稿與申請頁共用同一個面板，連結相同。 */
export const TEMPLATE_DOWNLOAD_PATH = '/api/co-owner-consents/template';
export const TEMPLATE_DOWNLOAD_LABEL = '下載同意書範本';

/** 這個種類的範本下載連結。管理約定是共有人之間既有的約定，沒有平台範本，回 null。 */
export const templateDownload = (kind: CoOwnerConsentKind): { href: string; label: string } | null =>
  kind === 'consent_letter' ? { href: TEMPLATE_DOWNLOAD_PATH, label: TEMPLATE_DOWNLOAD_LABEL } : null;

export const kindHint = (kind: CoOwnerConsentKind): string => (kind === 'management_agreement' ? MANAGEMENT_AGREEMENT_HINT : TEMPLATE_HINT);

// ---------------------------------------------------------------------------
// 人數與應有部分合計

export interface SummaryItem {
  key: string;
  label: string;
  value: string;
}

/** 已評估時的人數與合計。沒有姓名與列號。其他狀態回 null。 */
export function summaryItems(summary: CoOwnerConsentSummary): SummaryItem[] | null {
  if (summary.status !== 'evaluated') return null;
  const { verified_count, agreed_count, total, required_count, agreed_share, met } = summary;
  if (verified_count === undefined || agreed_count === undefined || total === undefined || required_count === undefined || !agreed_share || met === undefined) return null;
  return [
    { key: 'verified', label: '已核對的共有人', value: `${verified_count} 位` },
    { key: 'agreed', label: '同意的人數（含你）', value: `${agreed_count} 位` },
    { key: 'total', label: '全部共有人', value: `${total} 位` },
    { key: 'required', label: '人數至少要', value: `${required_count} 位` },
    { key: 'share', label: '應有部分合計', value: fractionLabel(agreed_share) },
    { key: 'met', label: '是否達標', value: met ? '已達標' : '尚未達標' },
  ];
}

export const summaryHeadline = (met: boolean): string => (met ? '共有人的同意已達門檻' : '共有人的同意還沒達門檻');

/** 規則的文字，沿用說明元件的常數。 */
export const ruleLines = (): string[] => [CONSENT_BASIS, ...CONSENT_RULE_LINES];

/**
 * 已通過的同意書涵蓋的人數，比目前計入的多時的說明。
 * 所有權部換新後對不上的列不計入，所以通過不等於現在計入。沒有差距時回 null。
 */
export function notCountedNote(summary: CoOwnerConsentSummary, consents: readonly CoOwnerConsentView[]): string | null {
  if (summary.status !== 'evaluated' || summary.verified_count === undefined) return null;
  const covered = new Set<number>();
  for (const c of consents) if (c.status === 'verified') for (const n of c.covered_row_nos) covered.add(n);
  if (summary.verified_count >= covered.size) return null;
  return `已通過的同意書涵蓋 ${covered.size} 位，目前計入 ${summary.verified_count} 位。所有權部換新後對不上的共有人不計入。`;
}

// ---------------------------------------------------------------------------
// 上傳表單

const mbOf = (bytes: number): string => String(Math.round((bytes / 1024 / 1024) * 10) / 10);

export const fileRuleText = (maxBytes: number): string => `PDF、PNG 或 JPEG，大小不超過 ${mbOf(maxBytes)} MB。`;

/** 檔案欄位的檢查：必填、副檔名、大小。伺服端另依檔案內容判斷類型。沒有問題回 null。 */
export function fileProblemText(file: { name: string; size?: number } | undefined, maxBytes: number): string | null {
  if (!file) return `請選擇同意書檔案。${NO_ID_COPY_NOTE}`;
  const dot = file.name.lastIndexOf('.');
  const ext = dot < 0 ? '' : file.name.slice(dot).toLowerCase();
  if (!FILE_EXTENSIONS.includes(ext)) return '同意書必須是 PDF、PNG 或 JPEG。請換一個檔案。';
  if ((file.size ?? 0) > maxBytes) return `檔案不得超過 ${mbOf(maxBytes)} MB。請換一個較小的檔案。`;
  return null;
}

export interface CoverOption {
  value: number;
  label: string;
}

/** 涵蓋的共有人選項：遮罩姓名加應有部分，排除簽約人自己那一列。 */
export function coverOptions(roster: Pick<PropertyOwnershipRoster, 'rows'>): CoverOption[] {
  return roster.rows
    .filter((row) => !row.is_mine)
    .map((row) => ({
      value: row.row_no,
      label: `${row.holder_masked}（應有部分 ${row.share_num}/${row.share_den}${row.share_presumed ? '，平台推定均等' : ''}）`,
    }));
}

/** covered_rows 的 JSON：列號加畫面上看到的遮罩姓名。名單裡找不到的列號略過。 */
export function coveredRowsPayload(selected: readonly number[], roster: Pick<PropertyOwnershipRoster, 'rows'>): string {
  const byNo = new Map(roster.rows.map((row) => [row.row_no, row.holder_masked]));
  return JSON.stringify(
    [...selected]
      .sort((a, b) => a - b)
      .filter((n) => byNo.has(n))
      .map((n) => ({ row_no: n, holder_masked: byNo.get(n) })),
  );
}

// ---------------------------------------------------------------------------
// 錯誤

export type UploadField = 'file' | 'covered' | 'kind';

export interface FailureView {
  text: string;
  /** 對到表單欄位時是欄位名，否則 null（顯示在表單上方）。 */
  field: UploadField | null;
  /** 所有權部換新，要重讀名單並清掉已選的列。 */
  rereadRoster: boolean;
  /** 伺服端的狀態已經改變，要重讀清單。 */
  reloadList: boolean;
}

const isCoveredProblem = (code: unknown): code is CoveredRowsProblem => typeof code === 'string' && Object.prototype.hasOwnProperty.call(COVERED_ROWS_MESSAGES, code);

const failure = (text: string, over: Partial<FailureView> = {}): FailureView => ({ text, field: null, rereadRoster: false, reloadList: false, ...over });

export const UPLOAD_FALLBACK_TEXT = '上傳失敗。請檢查連線後再試一次。';

/** 上傳失敗的固定文字。status 是 HTTP 狀態，code 是回應的 code 欄位（沒有就 undefined）。 */
export function uploadFailure(status: number, code: unknown, maxBytes: number, target: 'contract' | 'request' = 'contract'): FailureView {
  if (status === 400) {
    if (isCoveredProblem(code)) {
      const reread = code === 'name_mismatch' || code === 'row_not_on_roster';
      return failure(COVERED_ROWS_MESSAGES[code], { field: 'covered', rereadRoster: reread });
    }
    switch (code) {
      case 'file_empty':
        return failure(`請選擇同意書檔案。${NO_ID_COPY_NOTE}`, { field: 'file' });
      case 'file_too_large':
        return failure(`檔案不得超過 ${mbOf(maxBytes)} MB。請換一個較小的檔案。`, { field: 'file' });
      case 'file_bad_type':
        return failure('同意書必須是 PDF、PNG 或 JPEG。請換一個檔案。', { field: 'file' });
      default:
        return failure('請選擇文件種類與涵蓋的共有人。', { field: 'kind' });
    }
  }
  if (status === 403) {
    return code === 'consent_required' ? failure('請先閱讀並同意個資告知。', { reloadList: true }) : failure('你的身分只能查看，不能上傳同意書。');
  }
  if (status === 404) return failure(target === 'request' ? '找不到這份申請。請回到申請列表。' : '找不到這份合約。請回到合約列表。');
  if (status === 409) {
    switch (code) {
      case 'not_open':
        return failure(REQUEST_NOT_OPEN_TEXT);
      case 'not_draft':
        return failure('合約已送簽，不能再上傳同意書。', { reloadList: true });
      case 'pending_exists':
        return failure('已有一份待核對的同意書。請先撤下，再重新上傳。', { reloadList: true });
      case 'not_owner':
        return failure('這個物件的所有權還沒通過核對，不能上傳同意書。');
      case 'no_roster':
        return failure('這個物件沒有所有權部，沒有可選的共有人。');
      case 'signer_not_on_roster':
        return failure('最新的所有權部找不到你的那一列。請聯絡平台。');
    }
  }
  return failure(UPLOAD_FALLBACK_TEXT);
}

export const WITHDRAW_FALLBACK_TEXT = '撤下失敗。請檢查連線後再試一次。';

export function withdrawFailureText(status: number, code: unknown): string {
  if (status === 409 && code === 'not_pending') return '這份同意書已經不在待核對，不能撤下。';
  if (status === 404) return '找不到這份同意書。請重新整理頁面。';
  if (status === 403) return '你的身分只能查看，不能撤下同意書。';
  return WITHDRAW_FALLBACK_TEXT;
}

export const NOTICE_FALLBACK_TEXT = '網路發生問題。請檢查連線後再按一次。';

export function noticeFailureText(status: number): string {
  return status === 403 ? '你的身分只能查看，不能對這份告知表態。' : NOTICE_FALLBACK_TEXT;
}

// ---------------------------------------------------------------------------
// 已上傳的清單

export interface ConsentRowView {
  id: string;
  seq: number;
  kindLabel: string;
  status: CoOwnerConsentView['status'];
  uploadedAt: string;
  coveredText: string;
  /** 狀態的補充說明。退回與失效是固定的原因文字，沒有原因碼或碼不在清單內時沒有這一行。 */
  detail: string | null;
  canWithdraw: boolean;
}

export const coveredText = (count: number): string => `涵蓋 ${count} 位`;

function detailOf(c: CoOwnerConsentView): string | null {
  switch (c.status) {
    case 'pending_review':
      return '等待平台營運者核對。';
    case 'rejected':
      return isRejectReason(c.reject_reason) ? `退回原因：${REJECT_REASON_LABELS[c.reject_reason]}。` : null;
    case 'ended':
      return isEndReason(c.ended_reason) ? `失效原因：${END_REASON_LABELS[c.ended_reason]}。` : null;
    case 'verified': {
      if (!c.period_start && !c.period_end) return null;
      return `文件期間：${c.period_start ?? '未載明'} 至 ${c.period_end ?? '未載明'}。`;
    }
    default:
      return null;
  }
}

export function consentRowView(c: CoOwnerConsentView): ConsentRowView {
  return {
    id: c.id,
    seq: c.seq,
    kindLabel: KIND_LABELS[c.kind] ?? c.kind,
    status: c.status,
    uploadedAt: c.uploaded_at,
    coveredText: coveredText(c.covered_row_nos.length),
    detail: detailOf(c),
    canWithdraw: c.status === 'pending_review',
  };
}

// ---------------------------------------------------------------------------
// 回應的檢查。形狀不對就當讀取失敗，不猜。

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

/** GET 與 notice POST 的回應（{ data: CoOwnerConsentList }）。形狀不對回 null。 */
export function parseConsentList(json: unknown): CoOwnerConsentList | null {
  const data = isObject(json) ? json.data : null;
  if (!isObject(data) || !Array.isArray(data.consents) || !isObject(data.summary) || !isObject(data.notice)) return null;
  if (typeof data.notice.agreed !== 'boolean' || typeof data.notice.text !== 'string' || typeof data.max_bytes !== 'number') return null;
  return data as unknown as CoOwnerConsentList;
}

/** GET /api/properties/[id]/ownership-roster 的回應。形狀不對回 null。 */
export function parseRoster(json: unknown): PropertyOwnershipRoster | null {
  const data = isObject(json) ? json.data : null;
  if (!isObject(data) || !Array.isArray(data.rows)) return null;
  return data as unknown as PropertyOwnershipRoster;
}
