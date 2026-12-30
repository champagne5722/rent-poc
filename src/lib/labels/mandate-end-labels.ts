// 委託結束的畫面文字（MIL-245、MIL-246 畫面段）：終止委託與結束此案件。純常數與純函式，畫面與測試共用。
// 用詞以 GLOSSARY.md 為準：「結束此案件」是固定名稱。對屋主說話時寫「屋主」，業者指受託的業者。
// 終止原因的規則與隱私提示在 `mandate-terminate-rules.ts`，與伺服器共用，這裡不重寫。
// 文字不含任何個人資料。款項與押金的交付在系統外處理，文字不得暗示平台經手。

import { TERMINATE_CONSEQUENCE_NOTICE } from '../mandate-terminate-rules';

/** 「結束此案件」的名稱只在這裡寫一次。下一步文字與畫面都從這裡取。 */
export const RELEASE_ACTION_LABEL = '結束此案件';

export const MANDATE_TERMINATE_TEXT = {
  title: '終止委託',
  intro: '平台只記錄終止，不判斷終止的事由。終止立刻生效，沒有終止日。',
  reasonLabel: '終止原因',
  reasonCounter: (length: number, max: number) => `${length} / ${max}`,
  submit: '終止委託',
  confirmTitle: '終止委託管理',
  /** 確認視窗寫明後果：立刻生效、業者不能再代操作、底下租賃案件的去向。 */
  confirmBody: `${TERMINATE_CONSEQUENCE_NOTICE}終止不能復原。底下進行中的租賃案件，由屋主到各案件按「${RELEASE_ACTION_LABEL}」，或與同一家業者續約。`,
  confirmOk: '確認終止',
  confirmCancel: '再想一下',
  terminated: '已終止委託。',
} as const;

/** 新版案件詳情概況的「終止委託」與已結束說明（#1044）。操作名稱沿用 MANDATE_TERMINATE_TEXT.submit。 */
export const MANDATE_END_NEXT_TEXT = {
  title: MANDATE_TERMINATE_TEXT.submit,
  /** 生效中的說明。委託租賃另寫刊登。 */
  activeLead: MANDATE_TERMINATE_TEXT.intro,
  activeDelist: '委託租賃終止後，這個租賃單位的刊登立刻下架。',
  reasonLabel: '終止原因（必填）',
  reasonCounter: (length: number, max: number) => `${length} / ${max} 字`,
  /** 確認視窗：寫明立刻生效、不能復原與後續影響。 */
  confirmTitle: (caseName: string) => `終止${caseName}`,
  confirmBody: (delists: boolean) =>
    delists
      ? `${TERMINATE_CONSEQUENCE_NOTICE}這個租賃單位的刊登會立刻下架，屋主會收到通知。終止不能復原；要繼續委託時，雙方另簽新的委託租賃案件。`
      : `${TERMINATE_CONSEQUENCE_NOTICE}屋主會收到通知。終止不能復原；底下進行中的租賃案件，由屋主到各案件按「${RELEASE_ACTION_LABEL}」，或與同一家業者續約。`,
  confirmOk: MANDATE_TERMINATE_TEXT.confirmOk,
  confirmBusy: '終止中…',
  confirmCancel: MANDATE_TERMINATE_TEXT.confirmCancel,
  /** 已結束的說明。 */
  endedTitle: '委託已結束',
  expired: '委託期間已到，案件已轉成已到期，不能再操作。',
  terminated: '委託已終止，案件不能再操作。終止原因記在案件紀錄。',
  endedDelist: '這個租賃單位的刊登已下架。要繼續委託時，雙方另簽新的委託租賃案件。',
  endedKeep: '要繼續委託時，雙方另簽新的委託管理案件。',
} as const;

export const CASE_RELEASE_TEXT = {
  title: RELEASE_ACTION_LABEL,
  /** 屋主頁的說明，三句。 */
  ownerLead: '委託已結束，業者不能再處理這個案件。',
  ownerContinue: '要在平台繼續管理時，結束後從物件建立新的租賃案件。',
  ownerOutside: '款項與押金的交付在系統外處理。',
  /** 主辦組織頁的標題與說明。 */
  hostBadge: '委託已結束，待屋主處理',
  hostLead: `業者不能再處理這個案件。屋主按「${RELEASE_ACTION_LABEL}」後，案件結案。`,
  hostAdmin: '屋主不上線時，管理員也能結束。',
  hostStaff: '只有管理員能代屋主結束。',
  /** 屋主在新版案件頁看到的入口（#1784）：結束此案件與記錄結算在屋主的案件頁。 */
  ownerActionsTitle: '屋主的操作',
  ownerActionsLead: '結束此案件與記錄結算，在屋主的案件頁。',
  ownerActionsLink: '前往屋主的案件頁',
  /** 屋主使用代辦帳號、不能登入（#1784）：不能請屋主按。 */
  hostLeadProxyOwner: '委託已結束。屋主使用代辦帳號，不能登入，由業者的管理員結束這個案件。',
  busy: '結束中',
  /** 包租案件屋主頁的說明與確認視窗（MIL-257）。租期屆滿、沒有進行中的轉租時才能結束，兩個不能結束的原因只寫原因。 */
  masterLeaseReady: '包租合約的租期已經屆滿，這個物件也沒有進行中的轉租案件。你能在這裡記錄案件已經結束。',
  masterLeaseConfirmBody: '結束後案件變成唯讀，不能復原。房屋的返還、款項與押金的交付在系統外處理。',
  masterLeaseTermNotEnded: '包租合約的租期還沒有屆滿。租期最後一天的隔天起才能結束案件。',
  masterLeaseSubleaseInProgress: '這個物件還有進行中的轉租案件。請等業者處理轉租案件後再結束。',
  submit: RELEASE_ACTION_LABEL,
  confirmTitle: RELEASE_ACTION_LABEL,
  /** 確認視窗寫明後果：唯讀、不能復原、點交與款項在系統外。 */
  confirmBody: '結束後案件變成唯讀，不能復原。進行中的點交在系統外完成。款項與押金的交付也在系統外處理。',
  confirmOk: '確認結束',
  confirmCancel: '再想一下',
  released: '案件已結束。',
} as const;

const TERMINATE_FALLBACK = '終止失敗，輸入的原因還在，請稍後再試。';

/**
 * 終止失敗的固定文字。依狀態碼與錯誤碼對照。
 * 400 的伺服器訊息是固定的欄位檢查說明（原因必填、字數上限），可以直接顯示。
 */
export function terminateErrorText(status: number, code: string | null, serverMessage?: string): string {
  if (status === 0) return '網路連線失敗，請檢查連線後再試。輸入的原因還在。';
  if (status === 409 && code === 'wrong_state') return '案件不在生效中，不能終止。請重新整理頁面確認案件狀態。';
  if (status === 404 || status === 403) return '找不到這個案件，或你沒有終止委託的權限。';
  if (status === 400 && serverMessage) return serverMessage;
  return TERMINATE_FALLBACK;
}

const RELEASE_FALLBACK = '結束失敗，請稍後再試。';

/**
 * 結束失敗的文字。route 的 409 有四個碼各有固定文字：
 * `mandate_still_valid`（代管租賃）、`master_lease_term_not_ended` 與 `sublease_in_progress`（包租，MIL-257）、`wrong_state`。
 * 另外兩個碼 `periods_pending_cancellation`、`termination_date_unusable`（#1784）顯示伺服器的訊息：內容依案件不同。
 */
export function releaseErrorText(status: number, code: string | null, serverMessage?: string): string {
  if (status === 0) return '網路連線失敗，請檢查連線後再試。';
  // 待取消的應收期別、終止日用不了（#1784）：伺服器的訊息寫了哪幾期、收了多少、誰可以取消、去哪裡按，直接顯示
  if (status === 409 && (code === 'periods_pending_cancellation' || code === 'termination_date_unusable')) {
    return serverMessage && serverMessage !== '' ? `${serverMessage}。` : '終止日之後還有沒取消的應收期別。請先取消應收期別，再結束此案件。';
  }
  if (status === 409 && code === 'mandate_still_valid') return '委託仍然有效，由業者照常處理。';
  if (status === 409 && code === 'master_lease_term_not_ended') return CASE_RELEASE_TEXT.masterLeaseTermNotEnded;
  if (status === 409 && code === 'sublease_in_progress') return CASE_RELEASE_TEXT.masterLeaseSubleaseInProgress;
  if (status === 409 && code === 'wrong_state') return '案件目前的狀態不能結束。請重新整理頁面確認案件狀態。';
  if (status === 404 || status === 403) return '找不到這個案件，或你沒有結束案件的權限。';
  return RELEASE_FALLBACK;
}
