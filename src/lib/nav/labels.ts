// 選單名稱的單一來源（#249）。選單項目、一級頁面的標題、返回連結、瀏覽器分頁標題都從這裡取字，
// 不在各頁另寫字串。改名只改這裡。純常數，伺服器端與瀏覽器端的元件都能匯入。

export const NAV_LABEL = {
  overview: '資產總覽',
  workbench: '工作台',
  notifications: '通知',
  properties: '物件',
  inquiries: '詢問',
  requests: '申請',
  contracts: '合約',
  cases: '案件',
  practice: '執業主體',
  practitioner: '我的證書',
  members: '成員',
  paymentAccounts: '收款帳戶',
  desk: '審核台',
  design: '設計',
} as const;

/** 中間一群的群組標題。 */
export const NAV_GROUP_LABEL = '租賃業務';

/** 返回連結的文字：「返回」加選單名稱，例如「返回合約」。 */
export function backTo(menuLabel: string): string {
  return `返回${menuLabel}`;
}

/** 瀏覽器分頁的標題：頁面名稱加平台名稱。 */
export function documentTitle(pageName: string): string {
  return `${pageName}｜租房雲端管理平台`;
}
