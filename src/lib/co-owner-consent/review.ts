// 共有人同意書的營運者核對規則（MIL-227 資料段二甲）。純函式與常數，沒有 I/O，前端與伺服器端都能 import。
// 與資料庫的對應：registry.decide_co_owner_consent 與 registry.end_co_owner_consent（migration 0100_co_owner_consents）。
// 原因碼是固定選項，不收自由文字（自由文字可能寫進姓名或身分證字號）。資料庫的 CHECK 與這裡的清單必須一致，review.test.ts 比對 migration。

/**
 * 平台提供的同意書範本版本。範本的內容與 PDF 在 template.ts 與 template-pdf.ts（MIL-269），範本上印的版本取自這個清單。
 * 營運者核對時填文件上印的版本，必須是這個清單裡的值。新範本上線時加一個值並在 template.ts 加新版的內容，舊版本留著（舊版文件仍可通過核對）。
 */
export const CONSENT_TEMPLATE_VERSIONS = ['v1', 'v2'] as const;
export type ConsentTemplateVersion = (typeof CONSENT_TEMPLATE_VERSIONS)[number];
/** 目前的版本。核對表單預設帶這個值。紙本下載用它。v2 是電子簽署版，由系統預填，不是紙本下載的版本。 */
export const CURRENT_CONSENT_TEMPLATE_VERSION: ConsentTemplateVersion = 'v1';

export const isTemplateVersion = (value: unknown): value is ConsentTemplateVersion => (CONSENT_TEMPLATE_VERSIONS as readonly unknown[]).includes(value);

/** 退回原因。順序就是核對表單的選項順序。 */
export const REJECT_REASONS = [
  'not_platform_template',
  'missing_lease_signature',
  'missing_pii_signature',
  'contains_id_number_or_copy',
  'address_mismatch',
  'covered_rows_mismatch',
  'unreadable',
  'management_no_lease_grant',
] as const;
export type RejectReason = (typeof REJECT_REASONS)[number];

export const REJECT_REASON_LABELS: Record<RejectReason, string> = {
  not_platform_template: '不是平台範本',
  missing_lease_signature: '缺同意出租的簽名',
  missing_pii_signature: '缺同意平台處理個人資料的簽名',
  contains_id_number_or_copy: '含身分證字號或影本，請遮蔽後重傳',
  address_mismatch: '房屋門牌不符',
  covered_rows_mismatch: '涵蓋的列不符',
  unreadable: '無法辨識',
  management_no_lease_grant: '管理約定沒有明文授權簽約人出租',
};

export const isRejectReason = (value: unknown): value is RejectReason => (REJECT_REASONS as readonly unknown[]).includes(value);

/** 撤回同意的原因。lease：共有人撤回出租同意。pii：共有人撤回個資處理的同意，停止用這份同意書做新的門檻核對。 */
export const END_REASONS = ['lease_consent_withdrawn', 'pii_consent_withdrawn'] as const;
export type EndReason = (typeof END_REASONS)[number];

export const END_REASON_LABELS: Record<EndReason, string> = {
  lease_consent_withdrawn: '共有人撤回出租同意',
  pii_consent_withdrawn: '共有人撤回個人資料處理的同意',
};

export const isEndReason = (value: unknown): value is EndReason => (END_REASONS as readonly unknown[]).includes(value);

/** 核對通過的條件沒滿足時，資料庫回的 detail。 */
export const CHECK_FAILED_MESSAGES: Record<string, string> = {
  template_version: '必須填文件上印的範本版本',
  not_template: '不是平台範本不能通過，請退回',
  sign_lease: '同意出租處沒有共有人本人的簽名不能通過，請退回。未成年人、受監護宣告人、受輔助宣告人，以及法定代理人或輔助人代簽，因為還沒有核對過的代理關係，一律退回',
  sign_pii: '同意平台處理個人資料處沒有簽名不能通過，請退回',
  id_number: '文件含身分證字號或影本不能通過，請退回',
  no_lease_grant: '管理約定沒有明文授權簽約人出租這個租賃單位不能通過，請退回',
  period: '期間的日期不正確',
  note: '範圍備註不得空白、超過 200 字或含身分證字號的格式',
};

/** 重驗不過時，資料庫回的 outcome。營運者只能退回。 */
export const RECHECK_MESSAGES: Record<string, string> = {
  contract_not_draft: '合約已送簽，同意書不能再通過',
  request_not_open: '申請已不是已接受，或合約已送出，同意書不能再通過',
  not_owner: '簽約的組織不是這個物件已核對的所有權人',
  no_roster: '物件沒有所有權部',
  signer_not_on_roster: '最新的所有權部沒有簽約人的對應',
  rows_unmapped: '涵蓋的列有對不上最新所有權部的：所有權部已換新，或同名同次序的列無法分辨',
  signer_row: '涵蓋的列包含簽約人自己那一列',
};

export interface DecisionForm {
  verdict: 'verify' | 'reject';
  rejectReason: RejectReason | null;
  isTemplate: boolean | null;
  signLease: boolean | null;
  signPii: boolean | null;
  noIdNumber: boolean | null;
  grantsLease: boolean | null;
  templateVersion: ConsentTemplateVersion | null;
  periodStart: string | null;
  periodEnd: string | null;
  scopeNote: string | null;
}

export type DecisionFormError = { field: string; message: string };

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
/** 與資料庫的 scope_note 檢查相同：身分證字號的格式（一個英文字母、1 或 2、八位數字）。 */
const ID_NUMBER_PATTERN = /[A-Za-z][12][0-9]{8}/;
export const SCOPE_NOTE_MAX = 200;

/** 不存在的日期（2 月 30 日）與格式不對的字串回 false。 */
export function isIsoDate(value: unknown): value is string {
  if (typeof value !== 'string' || !DATE_PATTERN.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

const asBoolean = (value: unknown): boolean | null | undefined => (value === undefined || value === null ? null : typeof value === 'boolean' ? value : undefined);

/**
 * 核對表單的驗證。退回只收原因碼，其他欄位出現就拒絕（資料庫也會拒絕）。
 * 通過時各項必須是布林值或不填。哪些項必須是 true 由資料庫判斷（依同意書的種類不同）。
 */
export function validateDecisionForm(raw: Record<string, unknown>): { ok: true; value: DecisionForm } | { ok: false; error: DecisionFormError } {
  const verdict = raw.verdict;
  // copy-ok: 訊息含英文欄位名稱，畫面一律改用固定訊息（desk-view.ts 的 READABLE 與 FIELD_FALLBACK），使用者看不到
  if (verdict !== 'verify' && verdict !== 'reject') return { ok: false, error: { field: 'verdict', message: 'verdict 必須是 verify 或 reject' } };
  const empty: DecisionForm = {
    verdict,
    rejectReason: null,
    isTemplate: null,
    signLease: null,
    signPii: null,
    noIdNumber: null,
    grantsLease: null,
    templateVersion: null,
    periodStart: null,
    periodEnd: null,
    scopeNote: null,
  };
  const extra = ['is_template', 'sign_lease', 'sign_pii', 'no_id_number', 'grants_lease', 'template_version', 'period_start', 'period_end', 'scope_note'];
  if (verdict === 'reject') {
    // copy-ok: 訊息含英文欄位名稱，畫面一律改用固定訊息（desk-view.ts 的 READABLE 與 FIELD_FALLBACK），使用者看不到
    if (!isRejectReason(raw.reject_reason)) return { ok: false, error: { field: 'reject_reason', message: `reject_reason 必須是 ${REJECT_REASONS.join('、')} 之一` } };
    const stray = extra.find((k) => raw[k] !== undefined && raw[k] !== null);
    if (stray) return { ok: false, error: { field: stray, message: '退回只收原因碼，不收核對結果、期間與範圍備註' } };
    return { ok: true, value: { ...empty, rejectReason: raw.reject_reason } };
  }
  if (raw.reject_reason !== undefined && raw.reject_reason !== null) return { ok: false, error: { field: 'reject_reason', message: '通過不帶退回原因' } };
  const flags: Record<'is_template' | 'sign_lease' | 'sign_pii' | 'no_id_number' | 'grants_lease', boolean | null> = {
    is_template: null,
    sign_lease: null,
    sign_pii: null,
    no_id_number: null,
    grants_lease: null,
  };
  for (const key of Object.keys(flags) as Array<keyof typeof flags>) {
    const value = asBoolean(raw[key]);
    // copy-ok: 訊息含英文欄位名稱，畫面一律改用固定訊息（desk-view.ts 的 READABLE 與 FIELD_FALLBACK），使用者看不到
    if (value === undefined) return { ok: false, error: { field: key, message: `${key} 必須是布林值` } };
    flags[key] = value;
  }
  let templateVersion: ConsentTemplateVersion | null = null;
  if (raw.template_version !== undefined && raw.template_version !== null) {
    // copy-ok: 訊息含英文欄位名稱，畫面一律改用固定訊息（desk-view.ts 的 READABLE 與 FIELD_FALLBACK），使用者看不到
    if (!isTemplateVersion(raw.template_version)) return { ok: false, error: { field: 'template_version', message: `template_version 必須是 ${CONSENT_TEMPLATE_VERSIONS.join('、')} 之一` } };
    templateVersion = raw.template_version;
  }
  const dates: Record<'period_start' | 'period_end', string | null> = { period_start: null, period_end: null };
  for (const key of Object.keys(dates) as Array<keyof typeof dates>) {
    const value = raw[key];
    if (value === undefined || value === null || value === '') continue;
    // copy-ok: 訊息含英文欄位名稱，畫面一律改用固定訊息（desk-view.ts 的 READABLE 與 FIELD_FALLBACK），使用者看不到
    if (!isIsoDate(value)) return { ok: false, error: { field: key, message: `${key} 必須是 YYYY-MM-DD` } };
    dates[key] = value;
  }
  if (dates.period_start && dates.period_end && dates.period_start > dates.period_end) return { ok: false, error: { field: 'period_end', message: '期間的結束日不得早於開始日' } };
  let scopeNote: string | null = null;
  if (raw.scope_note !== undefined && raw.scope_note !== null) {
    // copy-ok: 訊息含英文欄位名稱，畫面一律改用固定訊息（desk-view.ts 的 READABLE 與 FIELD_FALLBACK），使用者看不到
    if (typeof raw.scope_note !== 'string') return { ok: false, error: { field: 'scope_note', message: 'scope_note 必須是文字' } };
    const trimmed = raw.scope_note.trim();
    if (trimmed.length > SCOPE_NOTE_MAX) return { ok: false, error: { field: 'scope_note', message: `範圍備註不得超過 ${SCOPE_NOTE_MAX} 字` } };
    if (ID_NUMBER_PATTERN.test(trimmed)) return { ok: false, error: { field: 'scope_note', message: '範圍備註不得含身分證字號的格式' } };
    scopeNote = trimmed === '' ? null : trimmed;
  }
  return {
    ok: true,
    value: {
      ...empty,
      isTemplate: flags.is_template,
      signLease: flags.sign_lease,
      signPii: flags.sign_pii,
      noIdNumber: flags.no_id_number,
      grantsLease: flags.grants_lease,
      templateVersion,
      periodStart: dates.period_start,
      periodEnd: dates.period_end,
      scopeNote,
    },
  };
}

export interface EndForm {
  reason: EndReason;
  requestedOn: string;
}

/** 撤回同意的表單。請求日期不得晚於今天（臺北時間），資料庫也會檢查。 */
export function validateEndForm(raw: Record<string, unknown>, today: string): { ok: true; value: EndForm } | { ok: false; error: DecisionFormError } {
  // copy-ok: 訊息含英文欄位名稱，畫面一律改用固定訊息（desk-view.ts 的 READABLE 與 FIELD_FALLBACK），使用者看不到
  if (!isEndReason(raw.reason)) return { ok: false, error: { field: 'reason', message: `reason 必須是 ${END_REASONS.join('、')} 之一` } };
  // copy-ok: 訊息含英文欄位名稱，畫面一律改用固定訊息（desk-view.ts 的 READABLE 與 FIELD_FALLBACK），使用者看不到
  if (!isIsoDate(raw.requested_on)) return { ok: false, error: { field: 'requested_on', message: 'requested_on 必須是 YYYY-MM-DD' } };
  if (raw.requested_on < '2000-01-01') return { ok: false, error: { field: 'requested_on', message: '請求日期不正確' } };
  if (raw.requested_on > today) return { ok: false, error: { field: 'requested_on', message: '請求日期不得晚於今天' } };
  return { ok: true, value: { reason: raw.reason, requestedOn: raw.requested_on } };
}
