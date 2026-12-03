import { MOVABLE_QUANTITY_MAX, MOVABLE_TEXT_MAX } from './repository';
import type { MovableFailure, MovableFields } from './repository';
import { MAX_PHOTOS_PER_MOVABLE, type MovablePhotoFailure } from './photos';

// 動產 API 的請求本文解析與失敗訊息（#509）。只檢查型別。長度、範圍、日期的規則在 repository 與資料庫。

export type MovableBodyResult<T> = { ok: true; value: T } | { ok: false; error: string };

const TEXT_KEYS = [
  ['name', 'name', '名稱或型號'],
  ['condition_note', 'conditionNote', '狀況'],
  ['location_note', 'locationNote', '位置說明'],
  ['acquired_on', 'acquiredOn', '取得日期'],
] as const;

/** 解析登記與修改共用的欄位。沒有出現在本文的欄位不放進結果。字串欄位可以是 null（清空）。 */
export function parseMovableFields(record: Record<string, unknown>): MovableBodyResult<MovableFields> {
  const fields: MovableFields = {};
  for (const [apiKey, key, label] of TEXT_KEYS) {
    const raw = record[apiKey];
    if (raw === undefined) continue;
    if (raw !== null && typeof raw !== 'string') return { ok: false, error: `${label}必須是文字` };
    fields[key] = raw;
  }
  if (record.quantity !== undefined) {
    if (typeof record.quantity !== 'number') return { ok: false, error: '數量必須是數字' };
    fields.quantity = record.quantity;
  }
  return { ok: true, value: fields };
}

export function asRecord(body: unknown): Record<string, unknown> {
  return typeof body === 'object' && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
}

/** 失敗原因對應的 HTTP 狀態與訊息。 */
export function movableFailure(reason: MovableFailure | 'not_found' | 'retired'): { status: number; message: string } {
  switch (reason) {
    case 'kind_not_found':
      return { status: 404, message: '找不到這個種類' };
    case 'kind_disabled':
      return { status: 409, message: '這個種類已停用，不能再登記' };
    case 'category_disabled':
      return { status: 409, message: '這個種類所屬的類別已停用，不能再登記' };
    case 'invalid_name':
      return { status: 400, message: `名稱或型號不得超過 ${MOVABLE_TEXT_MAX} 字` };
    case 'invalid_condition_note':
      return { status: 400, message: `狀況不得超過 ${MOVABLE_TEXT_MAX} 字` };
    case 'invalid_location_note':
      return { status: 400, message: `位置說明不得超過 ${MOVABLE_TEXT_MAX} 字` };
    case 'invalid_quantity':
      return { status: 400, message: `數量必須是 1 到 ${MOVABLE_QUANTITY_MAX} 的整數` };
    case 'invalid_acquired_on':
      return { status: 400, message: '取得日期的格式必須是 YYYY-MM-DD' };
    case 'acquired_in_future':
      return { status: 400, message: '取得日期不得晚於今天' };
    case 'link_not_found':
      return { status: 404, message: '找不到對應的動產' };
    case 'not_found':
      return { status: 404, message: '找不到這件動產' };
    case 'retired':
      return { status: 409, message: '不再使用的動產不能修改' };
  }
}

/** 照片失敗原因對應的 HTTP 狀態與訊息。別的組織的與不存在的動產是同一個 not_found。 */
export function movablePhotoFailure(reason: MovablePhotoFailure): { status: number; message: string } {
  switch (reason) {
    case 'not_found':
      return movableFailure('not_found');
    case 'retired':
      return { status: 409, message: '不再使用的動產不能新增或移除照片' };
    case 'too_many':
      return { status: 409, message: `每件動產最多 ${MAX_PHOTOS_PER_MOVABLE} 張照片` };
    case 'bad_object_key':
      return { status: 400, message: '照片的物件鍵不屬於這件動產' };
  }
}
