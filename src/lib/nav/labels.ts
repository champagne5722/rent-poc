// 選單名稱的單一來源（#249）。選單項目、一級頁面的標題、返回連結、瀏覽器分頁標題都從這裡取字，
// 不在各頁另寫字串。改名只改這裡。純常數，伺服器端與瀏覽器端的元件都能匯入。
import { BRAND_NAME } from '../brand-name';

export const NAV_LABEL = {
  overview: '資產總覽',
  // 首頁（#877）：對應 Linear 的 My issues。資料換成跨業務的待辦在 #871
  workbench: '我的待辦',
  notifications: '通知',
  // 不動產的列表（#877）。單一的房子仍稱「物件」（GLOSSARY），按鈕與內文的「物件」不改
  properties: '不動產',
  inquiries: '詢問',
  requests: '申請',
  contracts: '合約',
  cases: '案件',
  practice: '執業主體',
  practitioner: '我的證書',
  members: '成員',
  paymentAccounts: '收款帳戶',
  desk: '審核台',
  // 設定 › 設計系統（#1132）：後台實際使用的顏色、字級與尺寸，平台營運者在這裡調整品牌色
  designSystem: '設計系統',
} as const;

/** 側欄有標題的群組（#877）。「設定」點開才看到項目。 */
export const NAV_GROUP_LABEL = { assets: '資產', business: '業務', settings: '設定' } as const;

/** 返回連結的文字：「返回」加選單名稱，例如「返回合約」。 */
export function backTo(menuLabel: string): string {
  return `返回${menuLabel}`;
}

/** 瀏覽器分頁的標題：頁面名稱加平台名稱。 */
export function documentTitle(pageName: string): string {
  return `${pageName}｜${BRAND_NAME}`;
}
