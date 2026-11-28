import type { EquipmentItem, PropertyGroupUnit, Registration } from '../types';
import { buildAnchorPayload, type AnchorFormValues } from './anchor-form';

// 物件登錄與編輯表單的純函式（MIL-222 畫面段）。client 與 server 都能匯入，沒有 I/O。
// 物件成立之前不能新增設備，後端回 409 與錯誤碼 property_not_established。表單依階段決定顯示什麼、送什麼：
// - 登錄新物件：不顯示設備欄位，送出的設備是空陣列。
// - 修改登錄申請（stage 是 registration）：不顯示設備欄位，把現有設備原樣送回，不清空也不改變。
// - 編輯物件：顯示設備欄位，行為不變。

export type PropertyEditing = PropertyGroupUnit | Registration | 'new';

export type PropertyEditorMode = 'new' | 'registration' | 'property';

/** 登錄新物件時，取代設備欄位的說明。 */
export const EQUIPMENT_AFTER_ESTABLISHED_NOTE = '設備要等物件成立後才能新增。';

/** 後端沒有回錯誤訊息時的通用文字。 */
export const SAVE_FAILED_MESSAGE = '儲存失敗';

/** 表單的模式。登錄申請用物件自己的 stage 欄位判定，不另寫條件。 */
export function propertyEditorMode(editing: PropertyEditing): PropertyEditorMode {
  if (editing === 'new') return 'new';
  return 'stage' in editing && editing.stage === 'registration' ? 'registration' : 'property';
}

/** 只有編輯已成立的物件才顯示設備欄位。 */
export function showsEquipmentField(mode: PropertyEditorMode): boolean {
  return mode === 'property';
}

/** 送給 `POST /api/properties` 或 `PUT /api/properties/[id]` 的內容。只有登錄時送建號，修改物件或申請不動建號。 */
export function buildPropertyPayload(editing: PropertyEditing, values: Record<string, unknown>): Record<string, unknown> {
  const mode = propertyEditorMode(editing);
  if (mode === 'new') {
    const equipment: EquipmentItem[] = [];
    return { ...values, equipment, anchor: buildAnchorPayload(values.anchor as AnchorFormValues | undefined) };
  }
  if (mode === 'registration') {
    return { ...values, equipment: (editing as Registration).equipment, anchor: undefined };
  }
  return { ...values, anchor: undefined };
}

/**
 * 儲存失敗時顯示的文字。後端擋下設備時（409，property_not_established）回固定訊息，直接顯示它。
 * 其他錯誤也沿用後端的訊息，只有後端沒給訊息時才用通用文字。
 */
export function saveErrorMessage(body: unknown): string {
  const error = typeof body === 'object' && body !== null ? (body as { error?: unknown }).error : undefined;
  return typeof error === 'string' && error !== '' ? error : SAVE_FAILED_MESSAGE;
}
