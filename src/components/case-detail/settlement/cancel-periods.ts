// 新版案件詳情「結算」頁籤的「取消終止日之後的應收期別」（#1043，規格 #1028 R14，API 在 #1037、#1038）。純函式，沒有 I/O。
// 提前終止的案件進入結算中之後，業者得取消終止日之後才開始的應收期別。取消不能復原，所以畫面必須二次確認。
// 顯示與送出的終止日都取自 GET /api/cases/[id]/settlement 的 meta（#1196，後端在 #1182），不另外讀案件事件。

/** 結算讀取結果裡，跟取消應收期別有關的兩個欄位。 */
export interface CancelPeriodsMeta {
  canCancelPeriods?: boolean;
  terminationDate?: string | null;
}

/** 要顯示取消應收期別時回終止日，否則回 null。必須兩個欄位一起判斷：到期的案件可能能取消（true）但沒有終止日（null）。 */
export function cancelPeriodsTerminationDate(meta: CancelPeriodsMeta): string | null {
  if (meta.canCancelPeriods !== true) return null;
  return typeof meta.terminationDate === 'string' && meta.terminationDate !== '' ? meta.terminationDate : null;
}

/** GET /api/cases/[id]/ledger/cancel-periods 的讀取結果（#1784）：現在能不能取消、案件的終止日、還沒取消的期別。 */
export interface CancelPeriodsStatus {
  canCancel?: boolean;
  /** 業者的管理員代使用代辦帳號、不能登入的屋主取消。 */
  forOwner?: boolean;
  terminationDate?: string | null;
  pending?: { periodKeys: string[]; allocated: number } | null;
}

/**
 * 案件頁沒有結算頁籤時，要不要顯示取消應收期別（#1784）：呼叫者現在能取消、案件有終止日，而且還有沒取消的期別時回終止日，否則回 null。
 * 用在屋主頁，以及主辦組織在退租中的案件頁（代不能登入的屋主取消）。這兩個畫面沒有結算頁籤可看，所以用這個讀取結果，不用結算的 meta。
 */
export function ownerCancelPeriodsDate(status: CancelPeriodsStatus | null): string | null {
  if (!status || status.canCancel !== true || !status.pending || status.pending.periodKeys.length === 0) return null;
  return typeof status.terminationDate === 'string' && status.terminationDate !== '' ? status.terminationDate : null;
}

export const CANCEL_PERIODS_TEXT = {
  title: '取消終止日之後的應收期別',
  detail: (terminationDate: string) => `這個案件提前終止，終止日是 ${terminationDate}。終止日之後才開始的應收期別可以取消，終止日所在的期別不調整金額。`,
  /** 屋主使用代辦帳號，由業者的管理員代為取消時，加在說明的後面。 */
  forOwner: '屋主使用代辦帳號，不能登入，由業者的管理員代屋主取消。',
  button: '取消應收期別',
  confirmTitle: '取消終止日之後的應收期別',
  /** 取消期別之後，取消退租會被擋下（cancelMoveOut），所以一併寫明。forOwner 是代不能登入的屋主取消。 */
  confirmBody: (terminationDate: string, forOwner = false) =>
    `終止日 ${terminationDate} 之後才開始的應收期別會取消。取消後不能復原，這個案件也不能再取消退租。${forOwner ? '屋主使用代辦帳號，不能登入，這次由你代屋主取消，系統會留下紀錄。' : ''}`,
  confirmOk: '確認取消',
  confirmBack: '先不要',
  busy: '取消中…',
  /** released 是這些期別上已收的租金，同一個動作轉成預收租金（#1784）。0 時不寫。 */
  done: (periods: readonly string[], released = 0) =>
    periods.length > 0
      ? `已取消 ${periods.length} 期應收期別：${periods.join('、')}${released > 0 ? `。這幾期已收的 ${released.toLocaleString('zh-TW')} 元租金轉成預收租金，帳務看得到這筆金額` : ''}`
      : '終止日之後沒有需要取消的應收期別',
  genericError: '目前無法取消應收期別，請稍後再試。',
} as const;

/** 失敗時的文字。out_of_term 寫出租期起訖；其他用伺服器的訊息。 */
export function cancelPeriodsErrorText(code: string | null, serverMessage: string | undefined, term: { termStart?: string | null; termEnd?: string | null }): string {
  if (code === 'out_of_term') {
    const range = term.termStart && term.termEnd ? `租期是 ${term.termStart} 至 ${term.termEnd}。` : '';
    return `終止日不在租期內。${range}`.trim();
  }
  return serverMessage && serverMessage !== '' ? serverMessage : CANCEL_PERIODS_TEXT.genericError;
}
