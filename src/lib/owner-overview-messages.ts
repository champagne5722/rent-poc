// 屋主資產總覽的固定文字（MIL-99）。畫面與狀態呈現表都從這裡取，不各自寫死。

/**
 * 單位上沒有屋主自己的案件時，租約欄的顯示。共有人看不到別人的案件，所以不寫「空置」：
 * 那會把「沒有你的案件」說成「沒有人在租」，是錯誤的保證（P1，ADR-0031）。
 */
export const NO_OWN_CASE_LABEL = '沒有你的案件';

/** 頁首統計中，沒有屋主自己案件的單位數。 */
export const NO_OWN_CASE_STAT_LABEL = '無案件';

/** 資料來源還不存在的欄位。顯示它，不顯示 0。 */
export const NO_DATA_LABEL = '尚無資料';

/** 物件是共有時，單位的列上的標示。 */
export const CO_OWNED_LABEL = '共有';

/** 共有標示的說明。只說明總覽的範圍，不透露其他共有人是否使用平台。 */
export const CO_OWNED_NOTE = '這裡只列出你自己的案件與申請。其他共有人的案件不會顯示。';

/** 單位上屋主沒有送出進行中的申請。 */
export const NO_REQUEST_LABEL = '沒有申請';

/** 申請種類的名稱，顯示在申請的狀態旁。 */
export const REQUEST_KIND_LABEL = {
  management: '委託管理申請',
  master_lease: '住宅包租申請',
  letting_mandate: '委託租賃申請',
} as const;

/** 前往屋主的申請頁的連結文字。 */
export const REQUEST_LINK_LABEL = '查看申請';

/** 前往屋主的案件頁的連結文字。 */
export const CASE_LINK_LABEL = '查看案件';

/** 屋主還沒有任何物件時的空狀態。 */
export const EMPTY_OVERVIEW_TITLE = '還沒有任何物件';
export const EMPTY_OVERVIEW_DESCRIPTION = '登錄物件並通過核對後，物件、你的案件與你送出的申請都會列在這裡。';

/** 空狀態的入口，與物件列表的按鈕同名。 */
export const REGISTER_PROPERTY_LABEL = '登錄物件';
export const REGISTER_PROPERTY_HREF = '/properties';

/** 屋主的申請頁。 */
export function requestHref(requestId: string): string {
  return `/requests/${requestId}`;
}

/** 屋主的案件頁（唯讀）。屋主是別組織主辦案件的成員時也是這個頁面。 */
export function ownerCaseHref(caseId: string): string {
  return `/owner/cases/${caseId}`;
}

/** 委託管理區塊（MIL-252）。屋主是委託人的案件列在這裡。 */
export const MANDATOR_SECTION_TITLE = '委託管理';

/** 草稿而且委託人還沒填三個欄位的案件標示。 */
export const MANDATOR_PENDING_FILL_LABEL = '待填寫資料';

/** 受託業者的名稱讀不到時的顯示（案件沒有屋主自己送出的來源申請）。 */
export const MANDATOR_NO_PRACTICE_LABEL = '受託業者尚無資料';

/** 委託期間迄日的顯示。 */
export function mandatorPeriodEndText(validUntil: string | null): string {
  return validUntil === null ? '委託期間迄日尚未確定' : `委託期間到 ${validUntil}`;
}

/** 已終止與已到期的案件的收合標題。 */
export function mandatorClosedSummary(count: number): string {
  return `已終止與已到期的案件（${count}）`;
}

/** 屋主的申請頁在業者建立案件後的案件連結文字。 */
export const REQUEST_CASE_LINK_LABEL = '前往案件';
