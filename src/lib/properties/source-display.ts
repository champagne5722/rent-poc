// 物件列與租賃單位列的「來源」標示（MIL-210 畫面段）。純函式與固定文字，沒有 I/O。
// 業者因為屋主的申請持有的物件，標籤只寫申請的法定名稱：「來自委託管理申請」「來自住宅包租申請」。
// 不寫「來自屋主」，不顯示屋主的名稱與組織名（不洩漏）。有來源的列唯讀：業者不能修改、不能封存。

import { KIND_LABEL } from '../mandate-requests/messages';
import type { PropertySource } from '../types';

/** 有來源的列旁邊的說明。與伺服端 `PROPERTY_READ_ONLY_MESSAGE` 同一個意思，畫面先說明，不等到按下去才被拒絕。 */
export const SOURCE_LOCKED_NOTE = '這是業者因屋主的申請持有的物件，不能修改';
/** 側欄「物件屬性」的欄位名稱。 */
export const SOURCE_FIELD_LABEL = '來源';

/** 標籤文字。自己登錄的物件沒有來源，回 null。 */
export function sourceTagText(source: PropertySource | null): string | null {
  return source ? `來自${KIND_LABEL[source.kind]}` : null;
}

/** 標籤連到的申請詳情。 */
export function sourceHref(source: PropertySource): string {
  return `/requests/${source.request_id}`;
}

/** 有來源的列：隱藏「編輯」與「封存」。 */
export const isSourceLocked = (source: PropertySource | null): boolean => source !== null;

/** 這一列建包租案件時要帶的來源申請 ID。只有包租申請的列需要。 */
export function masterLeaseRequestId(source: PropertySource | null): string | undefined {
  return source?.kind === 'master_lease' ? source.request_id : undefined;
}
