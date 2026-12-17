import { MOVABLE_QUANTITY_MAX, MOVABLE_TEXT_MAX } from './repository';
import type { MovableFailure, MovableFields } from './repository';
import { HOLDING_MODES, JOINT_BASES, type HoldingFailure, type HoldingInput, type HoldingMode, type JointBasis, type Share } from './holdings';
import { MAX_PHOTOS_PER_MOVABLE, type MovablePhotoFailure } from './photos';
import type { ReplaceFailure, RetireFailure } from './retire';

// 動產 API 的請求本文解析與失敗訊息（#509）。只檢查型別。長度、範圍、日期的規則在 repository 與資料庫。

export type MovableBodyResult<T> = { ok: true; value: T } | { ok: false; error: string };

const TEXT_KEYS = [
  ['name', 'name', '名稱或型號'],
  ['condition_note', 'conditionNote', '狀況'],
  ['location_note', 'locationNote', '位置說明'],
  ['rental_unit_id', 'rentalUnitId', '租賃單位'],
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

/** 汰換與標記不再使用的請求本文。只檢查型別。 */
export function parseQuantity(record: Record<string, unknown>): MovableBodyResult<number | undefined> {
  if (record.quantity === undefined) return { ok: true, value: undefined };
  return typeof record.quantity === 'number' ? { ok: true, value: record.quantity } : { ok: false, error: '件數必須是數字' };
}

const isShare = (value: unknown): value is Share =>
  typeof value === 'object' && value !== null && typeof (value as Share).num === 'number' && typeof (value as Share).den === 'number';

/** 修改持有的請求本文：holdings 是全部的持有關係，空陣列是改回歸屬待確認。只檢查型別，規則在資料庫。 */
export function parseHoldings(value: unknown): MovableBodyResult<HoldingInput[]> {
  const bad = { ok: false as const, error: '持有關係的格式有誤' };
  if (!Array.isArray(value)) return bad;
  const holdings: HoldingInput[] = [];
  for (const raw of value) {
    const h = asRecord(raw);
    if (typeof h.titleholder_id !== 'string' || !(HOLDING_MODES as readonly unknown[]).includes(h.mode)) return bad;
    if (h.share != null && !isShare(h.share)) return bad;
    if (h.potential_share != null && !isShare(h.potential_share)) return bad;
    if (h.basis != null && !(JOINT_BASES as readonly unknown[]).includes(h.basis)) return bad;
    if (h.basis_note != null && typeof h.basis_note !== 'string') return bad;
    holdings.push({
      titleholderId: h.titleholder_id,
      mode: h.mode as HoldingMode,
      ...(h.share ? { share: h.share as Share } : {}),
      ...(h.potential_share ? { potentialShare: h.potential_share as Share } : {}),
      presumed: h.presumed === true,
      ...(h.basis ? { basis: h.basis as JointBasis } : {}),
      ...(typeof h.basis_note === 'string' ? { basisNote: h.basis_note } : {}),
    });
  }
  return { ok: true, value: holdings };
}

const HOLDING_RULE_MESSAGES: Record<Exclude<HoldingFailure, 'not_found' | 'retired' | 'holder_not_found' | 'declaration_required'>, string> = {
  mode_invalid: '持有的方式只能是單獨所有、分別共有、公同共有或信託',
  mixed_mode: '同一件動產只能有一種持有的方式',
  sole_rule: '單獨所有只能有一位所有權人，應有部分是全部',
  common_count: '分別共有至少要兩位所有權人',
  joint_count: '公同共有至少要兩位所有權人',
  share_invalid: '應有部分必須是正整數，分子不大於分母，分母不超過六位數',
  share_not_allowed: '公同共有沒有應有部分',
  potential_invalid: '只有公同共有要填潛在應有部分，而且必填',
  share_total: '應有部分的合計必須等於全部',
  basis_required: '公同共有必須選公同關係的依據，每一位相同',
  basis_not_allowed: '只有公同共有能選公同關係的依據',
  basis_note_invalid: '依據是其他法律或習慣時，必須附一句說明，最長 200 字',
  starts_before_current: '日期不得早於目前持有關係的起日',
};

/** 修改持有的失敗原因對應的 HTTP 狀態與訊息。 */
export function holdingFailure(reason: HoldingFailure): { status: number; message: string } {
  if (reason === 'not_found' || reason === 'retired') return movableFailure(reason);
  if (reason === 'holder_not_found') return { status: 404, message: '找不到這位所有權人' };
  if (reason === 'declaration_required') return { status: 409, message: '這位所有權人還沒有第三人資料的聲明' };
  return { status: 400, message: HOLDING_RULE_MESSAGES[reason] };
}

/** 失敗原因對應的 HTTP 狀態與訊息。 */
export function movableFailure(reason: MovableFailure | RetireFailure | ReplaceFailure | 'not_found' | 'retired'): { status: number; message: string } {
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
    case 'unit_not_found':
      return { status: 404, message: '找不到這個租賃單位' };
    case 'unit_archived':
      return { status: 409, message: '這個租賃單位已封存，不能放進動產' };
    case 'unit_not_established':
      return { status: 409, message: '物件尚未成立，或所有權已變更，不能把動產放進這個租賃單位' };
    case 'invalid_reason':
      return { status: 400, message: '請選擇不再使用的原因' };
    case 'confirmation_required':
      return { status: 400, message: '標記登錄錯誤無法復原，請先勾選確認' };
    case 'quantity_exceeds':
      return { status: 400, message: '件數不得大於目前的數量' };
    case 'replacement_not_found':
      return { status: 404, message: '找不到要換上的動產，或它已不再使用' };
    case 'replacement_taken':
      return { status: 409, message: '這件動產已經取代過別的動產' };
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
