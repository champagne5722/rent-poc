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

export const CANCEL_PERIODS_TEXT = {
  title: '取消終止日之後的應收期別',
  detail: (terminationDate: string) => `這個案件提前終止，終止日是 ${terminationDate}。終止日之後才開始的應收期別可以取消，終止日所在的期別不調整金額。`,
  button: '取消應收期別',
  confirmTitle: '取消終止日之後的應收期別',
  confirmBody: (terminationDate: string) => `終止日 ${terminationDate} 之後才開始的應收期別會取消。取消後不能復原。`,
  confirmOk: '確認取消',
  confirmBack: '先不要',
  busy: '取消中…',
  done: (periods: readonly string[]) => (periods.length > 0 ? `已取消 ${periods.length} 期應收期別：${periods.join('、')}` : '終止日之後沒有需要取消的應收期別'),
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
