import type { PropertyGroupUnit, Registration } from '../types';
import { buildAnchorPayload, type AnchorFormValues } from './anchor-form';

// 物件登錄與編輯表單的純函式（MIL-222 畫面段）。client 與 server 都能匯入，沒有 I/O。
// 設備不在物件的表單裡：它是放在租賃單位裡的動產，從動產登記（#527）。只有登錄新物件時送建號。

export type PropertyEditing = PropertyGroupUnit | Registration | 'new';

export type PropertyEditorMode = 'new' | 'registration' | 'property';

/** 後端沒有回錯誤訊息時的通用文字。 */
export const SAVE_FAILED_MESSAGE = '儲存失敗';

/** 表單的模式。登錄申請用物件自己的 stage 欄位判定，不另寫條件。 */
export function propertyEditorMode(editing: PropertyEditing): PropertyEditorMode {
  if (editing === 'new') return 'new';
  return 'stage' in editing && editing.stage === 'registration' ? 'registration' : 'property';
}

/** 送給 `POST /api/properties` 或 `PUT /api/properties/[id]` 的內容。只有登錄時送建號，修改物件或申請不動建號。 */
export function buildPropertyPayload(editing: PropertyEditing, values: Record<string, unknown>): Record<string, unknown> {
  const mode = propertyEditorMode(editing);
  if (mode === 'new') {
    return { ...values, anchor: buildAnchorPayload(values.anchor as AnchorFormValues | undefined) };
  }
  return { ...values, anchor: undefined };
}

/**
 * 儲存失敗時顯示的文字。後端擋下分租單位時（409，property_not_established）回固定訊息，直接顯示它。
 * 其他錯誤也沿用後端的訊息，只有後端沒給訊息時才用通用文字。
 */
export function saveErrorMessage(body: unknown): string {
  const error = typeof body === 'object' && body !== null ? (body as { error?: unknown }).error : undefined;
  return typeof error === 'string' && error !== '' ? error : SAVE_FAILED_MESSAGE;
}
