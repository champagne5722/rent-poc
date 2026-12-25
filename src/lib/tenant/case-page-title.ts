// 承租人案件頁的 <title>（MIL-263 段一）。格式與後台頁相同：「頁面主題｜站名」，主題是案件名稱。
// 這個檔案只放純函式，頁面的 generateMetadata 用它組字串，測試直接驗。

import { documentTitle } from '../nav/labels';

/** 查不到案件時的固定標題：別人的案件、不存在的案件、格式錯誤的編號、沒有權限，標題都一樣，不比 notFound() 多洩漏。 */
export const TENANT_CASE_FALLBACK_TITLE = documentTitle('案件詳情');

/** 案件沒有名稱時，用與頁面標題相同的字。 */
export const TENANT_CASE_UNNAMED = '（未命名案件）';

/** 承租人案件頁的 <title>。案件名稱來自頁面本來就會顯示的 `detail.title`，不含其他資料。 */
export function tenantCaseDocumentTitle(caseTitle: string | null | undefined): string {
  const name = caseTitle?.trim() || TENANT_CASE_UNNAMED;
  return documentTitle(name);
}
