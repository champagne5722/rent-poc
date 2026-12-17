import { appendAudit } from '@/lib/audit';
import type { OrgTx } from '@/lib/pg/with-tx';
import { newUlid, isUlid } from '@/lib/pg/ulid';
import { todayOf, type WriteClock } from './clock';
import { syncPublishedEquipment } from '@/lib/listings/equipment-sync';
import { addDefaultHoldings } from './holdings';
import type { Movable, MovableCategoryNature, MovableRetireReason, MovableStatus } from '@/lib/types';

// 動產的 repository（#509，規格 #461）。所有方法在 withTx 給的 tx 內執行，組織由交易的 app.org_id 決定，RLS 負責隔離。
// 資料庫的觸發器是最後一道守門（種類不得改、單向的使用狀態、不再使用整筆唯讀、不得刪除、性質是服務的數量固定 1）。
// 這裡先檢查一次，回具體的失敗原因，避免觸發器的錯誤中止交易。
// 持有關係在 holdings.ts，拆分、汰換與標記不再使用在 retire.ts，照片在 photos.ts。

export const MOVABLE_TEXT_MAX = 100;
export const MOVABLE_QUANTITY_MAX = 9999;

export interface MovableFields {
  /** 名稱或型號。空白視為沒有填。最長 100 字。 */
  name?: string | null;
  /** 數量。正整數，上限 9999，預設 1。性質是服務的類別沒有數量欄位，傳入的值被忽略，存 1。 */
  quantity?: number;
  /** 狀況，自由文字。空白視為沒有填。最長 100 字。 */
  conditionNote?: string | null;
  /** 取得日期，YYYY-MM-DD，不得晚於今天（台北時間）。 */
  acquiredOn?: string | null;
  /** 放在哪個租賃單位。null 是沒有放在任何租賃單位。必須是目前組織有營運資料的租賃單位。 */
  rentalUnitId?: string | null;
  /** 位置說明。空白視為沒有填。最長 100 字。 */
  locationNote?: string | null;
}

/** 登記動產的輸入。種類是唯一必填。 */
export interface RegisterMovableInput extends MovableFields {
  kindId: string;
}

/** 取代的動產與拆分來源。供拆分與汰換（retire.ts）組合使用。 */
export interface MovableLinks {
  replacesId?: string;
  splitFromId?: string;
}

/** 修改的輸入：只放要改的欄位，沒放的欄位不動。沒有種類欄位，種類建立後不得改。 */
export type UpdateMovableInput = MovableFields;

/** 放不進租賃單位的原因。不存在與別的組織的，都是 unit_not_found。 */
export type MovableUnitFailure = 'unit_not_found' | 'unit_archived' | 'unit_not_established';

export type MovableFailure =
  | 'kind_not_found'
  | 'kind_disabled'
  | 'category_disabled'
  | 'invalid_name'
  | 'invalid_quantity'
  | 'invalid_condition_note'
  | 'invalid_acquired_on'
  | 'acquired_in_future'
  | 'invalid_location_note'
  | MovableUnitFailure
  | 'link_not_found';

export type RegisterMovableResult = { ok: true; movable: Movable } | { ok: false; reason: MovableFailure };

export type UpdateMovableResult =
  | { ok: true; movable: Movable; changed: string[] }
  | { ok: false; reason: MovableFailure | 'not_found' | 'retired' };

interface MovableRow {
  id: string;
  kind_id: string;
  kind_name: string;
  category_id: string;
  category_name: string;
  category_nature: MovableCategoryNature;
  name: string | null;
  quantity: number;
  condition_note: string | null;
  acquired_on: string | null;
  rental_unit_id: string | null;
  location_note: string | null;
  status: MovableStatus;
  retired_reason: MovableRetireReason | null;
  retired_on: string | null;
  replaces_id: string | null;
  split_from_id: string | null;
  created_at: Date;
  updated_at: Date;
  created_by_party_id: string | null;
  updated_by_party_id: string | null;
}

const MOVABLE_SELECT = `SELECT m.id, m.kind_id, v.name AS kind_name, v.category_id, c.name AS category_name, c.nature AS category_nature,
       m.name, m.quantity, m.condition_note, to_char(m.acquired_on, 'YYYY-MM-DD') AS acquired_on, m.rental_unit_id, m.location_note,
       m.status, m.retired_reason, to_char(m.retired_on, 'YYYY-MM-DD') AS retired_on, m.replaces_id, m.split_from_id,
       m.created_at, m.updated_at, m.created_by_party_id, m.updated_by_party_id
  FROM org.movables m
  JOIN org.equipment_vocabulary v ON v.org_id = m.org_id AND v.id = m.kind_id
  JOIN org.movable_categories c ON c.org_id = v.org_id AND c.id = v.category_id`;

function toMovable(row: MovableRow): Movable {
  return {
    id: row.id,
    kind_id: row.kind_id,
    kind_name: row.kind_name,
    category_id: row.category_id,
    category_name: row.category_name,
    category_nature: row.category_nature,
    name: row.name,
    quantity: row.quantity,
    condition_note: row.condition_note,
    acquired_on: row.acquired_on,
    rental_unit_id: row.rental_unit_id,
    location_note: row.location_note,
    status: row.status,
    retired_reason: row.retired_reason,
    retired_on: row.retired_on,
    replaces_id: row.replaces_id,
    split_from_id: row.split_from_id,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
    created_by_party_id: row.created_by_party_id,
    updated_by_party_id: row.updated_by_party_id,
  };
}

/** 讀單筆。別的組織的與不存在的動產都回 null。 */
export async function getMovable(tx: OrgTx, id: string): Promise<Movable | null> {
  if (!isUlid(id)) return null;
  const { rows } = await tx.query<MovableRow>(`${MOVABLE_SELECT} WHERE m.id = $1`, [id]);
  return rows[0] ? toMovable(rows[0]) : null;
}

// ---------------------------------------------------------------------------
// 欄位檢查

type TextResult = { ok: true; value: string | null } | { ok: false };

/** 去頭尾空白，空白視為沒有填，超過 100 字（以字元計）回失敗。 */
function normalizeText(value: string | null | undefined): TextResult {
  if (value === null || value === undefined) return { ok: true, value: null };
  const trimmed = value.trim();
  if (trimmed === '') return { ok: true, value: null };
  return [...trimmed].length > MOVABLE_TEXT_MAX ? { ok: false } : { ok: true, value: trimmed };
}

function isValidQuantity(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= MOVABLE_QUANTITY_MAX;
}

function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

const UNIT_FAILURES: Record<string, MovableUnitFailure> = {
  not_found: 'unit_not_found',
  archived: 'unit_archived',
  not_established: 'unit_not_established',
};

/**
 * 目前組織能不能把動產放進這個租賃單位（#510）。放得進去回 null。
 * 判定只有資料庫的 org.movable_unit_state 一份，位置的閘（觸發器）也呼叫它，所以兩邊不會不同。
 */
export async function movableUnitFailure(tx: OrgTx, rentalUnitId: string): Promise<MovableUnitFailure | null> {
  if (!isUlid(rentalUnitId)) return 'unit_not_found';
  const { rows } = await tx.query<{ state: string }>('SELECT org.movable_unit_state($1) AS state', [rentalUnitId]);
  return rows[0].state === 'ok' ? null : (UNIT_FAILURES[rows[0].state] ?? 'unit_not_established');
}

interface CheckedFields {
  name?: string | null;
  quantity?: number;
  conditionNote?: string | null;
  acquiredOn?: string | null;
  rentalUnitId?: string | null;
  locationNote?: string | null;
}

/** 檢查傳入的欄位。沒傳的欄位（undefined）不出現在結果裡。數量在這裡只檢查格式，服務類別的處理由呼叫端決定。租賃單位在這裡只檢查格式，閘由呼叫端在位置真的改變時檢查。 */
async function checkFields(tx: OrgTx, input: MovableFields, clock: WriteClock): Promise<{ ok: true; fields: CheckedFields } | { ok: false; reason: MovableFailure }> {
  const fields: CheckedFields = {};
  const texts = [
    ['name', 'invalid_name'],
    ['conditionNote', 'invalid_condition_note'],
    ['locationNote', 'invalid_location_note'],
  ] as const;
  for (const [key, reason] of texts) {
    if (input[key] === undefined) continue;
    const checked = normalizeText(input[key]);
    if (!checked.ok) return { ok: false, reason };
    fields[key] = checked.value;
  }
  if (input.quantity !== undefined) {
    if (!isValidQuantity(input.quantity)) return { ok: false, reason: 'invalid_quantity' };
    fields.quantity = input.quantity;
  }
  if (input.acquiredOn !== undefined) {
    if (input.acquiredOn === null || input.acquiredOn === '') {
      fields.acquiredOn = null;
    } else {
      if (!isCalendarDate(input.acquiredOn)) return { ok: false, reason: 'invalid_acquired_on' };
      if (input.acquiredOn > (await todayOf(tx, clock))) return { ok: false, reason: 'acquired_in_future' };
      fields.acquiredOn = input.acquiredOn;
    }
  }
  if (input.rentalUnitId !== undefined) fields.rentalUnitId = input.rentalUnitId === '' ? null : input.rentalUnitId;
  return { ok: true, fields };
}

// ---------------------------------------------------------------------------
// 登記

interface KindRow {
  is_disabled: boolean;
  category_disabled: boolean;
  nature: MovableCategoryNature;
}

/**
 * 內部建立函式：登記一件動產，可帶取代的動產與拆分來源（#512 的拆分與汰換組合使用）。
 * 種類必須是目前組織的，而且種類與所屬類別都沒有停用。別的組織的與不存在的種類結果相同。
 * 帶拆分來源時不檢查停用：拆分是複製既有動產的種類，種類之後才停用不應擋住拆分。
 * 取代的動產與拆分來源必須是目前組織的動產，資料庫的複合外鍵也保證同組織。
 */
export async function createMovable(
  tx: OrgTx,
  input: RegisterMovableInput,
  links: MovableLinks = {},
  clock: WriteClock = {},
): Promise<RegisterMovableResult> {
  if (!isUlid(input.kindId)) return { ok: false, reason: 'kind_not_found' };
  const kind = await tx.query<KindRow>(
    `SELECT v.is_disabled, c.is_disabled AS category_disabled, c.nature
       FROM org.equipment_vocabulary v
       JOIN org.movable_categories c ON c.org_id = v.org_id AND c.id = v.category_id
      WHERE v.id = $1`,
    [input.kindId],
  );
  if (!kind.rows[0]) return { ok: false, reason: 'kind_not_found' };
  if (links.splitFromId === undefined) {
    if (kind.rows[0].is_disabled) return { ok: false, reason: 'kind_disabled' };
    if (kind.rows[0].category_disabled) return { ok: false, reason: 'category_disabled' };
  }

  const checked = await checkFields(tx, input, clock);
  if (!checked.ok) return checked;
  const { fields } = checked;
  if (fields.rentalUnitId) {
    const unit = await movableUnitFailure(tx, fields.rentalUnitId);
    if (unit) return { ok: false, reason: unit };
  }

  for (const linked of [links.replacesId, links.splitFromId]) {
    if (linked === undefined) continue;
    if (!isUlid(linked) || !(await tx.query('SELECT 1 FROM org.movables WHERE id = $1', [linked])).rows[0]) {
      return { ok: false, reason: 'link_not_found' };
    }
  }

  const quantity = kind.rows[0].nature === 'service' ? 1 : (fields.quantity ?? 1);
  const id = newUlid();
  await tx.query(
    `INSERT INTO org.movables
       (id, org_id, kind_id, name, quantity, condition_note, acquired_on, location_note, replaces_id, split_from_id, rental_unit_id)
     VALUES ($1, current_setting('app.org_id', true), $2, $3, $4, $5, $6::date, $7, $8, $9, $10)`,
    [
      id,
      input.kindId,
      fields.name ?? null,
      quantity,
      fields.conditionNote ?? null,
      fields.acquiredOn ?? null,
      fields.locationNote ?? null,
      links.replacesId ?? null,
      links.splitFromId ?? null,
      fields.rentalUnitId ?? null,
    ],
  );
  await appendAudit(tx, {
    action: 'movable.create',
    object: { type: 'movable', id },
    payload: {
      kind_id: input.kindId,
      ...(links.replacesId ? { replaces_id: links.replacesId } : {}),
      ...(links.splitFromId ? { split_from_id: links.splitFromId } : {}),
    },
  });
  await syncPublishedEquipment(tx, [fields.rentalUnitId ?? null]);
  const movable = await getMovable(tx, id);
  if (!movable) throw new Error('剛登記的動產讀不到');
  return { ok: true, movable };
}

/**
 * 登記一件動產（對外）。只必須填種類，其餘選填。不接受取代的動產與拆分來源。
 * 同一個交易寫入預設的持有關係（#511）。沒有所有權人可選時不寫，動產是歸屬待確認，照常使用。
 */
export async function registerMovable(tx: OrgTx, input: RegisterMovableInput, clock: WriteClock = {}): Promise<RegisterMovableResult> {
  const created = await createMovable(tx, { kindId: input.kindId, ...pickFields(input) }, {}, clock);
  if (created.ok) await addDefaultHoldings(tx, created.movable.id, clock);
  return created;
}

function pickFields(input: MovableFields): MovableFields {
  const { name, quantity, conditionNote, acquiredOn, rentalUnitId, locationNote } = input;
  return { name, quantity, conditionNote, acquiredOn, rentalUnitId, locationNote };
}

// ---------------------------------------------------------------------------
// 修改

const COLUMN_OF = {
  name: 'name',
  quantity: 'quantity',
  conditionNote: 'condition_note',
  acquiredOn: 'acquired_on',
  rentalUnitId: 'rental_unit_id',
  locationNote: 'location_note',
} as const satisfies Record<keyof MovableFields, string>;

/**
 * 修改一件動產，只改使用中的。沒有種類參數：種類建立後不得改（選錯時標記不再使用再重新登記）。
 * 只有值真的不同的欄位才更新並計入稽核事件的 fields。沒有任何欄位不同時不寫入，也不寫稽核事件。
 * 性質是服務的類別沒有數量欄位，傳入的數量被忽略。
 */
export async function updateMovable(tx: OrgTx, id: string, input: UpdateMovableInput, clock: WriteClock = {}): Promise<UpdateMovableResult> {
  const current = await getMovable(tx, id);
  if (!current) return { ok: false, reason: 'not_found' };
  if (current.status === 'retired') return { ok: false, reason: 'retired' };

  const checked = await checkFields(tx, input, clock);
  if (!checked.ok) return checked;
  const fields = checked.fields;
  if (current.category_nature === 'service') delete fields.quantity;

  const currentValue: Record<keyof MovableFields, unknown> = {
    name: current.name,
    quantity: current.quantity,
    conditionNote: current.condition_note,
    acquiredOn: current.acquired_on,
    rentalUnitId: current.rental_unit_id,
    locationNote: current.location_note,
  };
  const keys = (Object.keys(fields) as (keyof MovableFields)[]).filter((key) => fields[key] !== currentValue[key]);
  if (keys.length === 0) return { ok: true, movable: current, changed: [] };
  // 移到另一個租賃單位才過閘。清除位置與位置沒變的修改不受限：搬走的東西不得被卡住（#510）
  if (fields.rentalUnitId && keys.includes('rentalUnitId')) {
    const unit = await movableUnitFailure(tx, fields.rentalUnitId);
    if (unit) return { ok: false, reason: unit };
  }

  const sets = keys.map((key, i) => `${COLUMN_OF[key]} = $${i + 2}${key === 'acquiredOn' ? '::date' : ''}`);
  const done = await tx.query(`UPDATE org.movables SET ${sets.join(', ')} WHERE id = $1 AND status = 'in_use' RETURNING id`, [
    id,
    ...keys.map((key) => fields[key] ?? null),
  ]);
  if (done.rows.length === 0) return { ok: false, reason: 'retired' };
  const changed = keys.map((key) => COLUMN_OF[key]);
  await appendAudit(tx, { action: 'movable.update', object: { type: 'movable', id }, payload: { fields: changed } });
  const movable = await getMovable(tx, id);
  if (!movable) throw new Error('剛修改的動產讀不到');
  if (changed.includes('rental_unit_id') || changed.includes('quantity')) await syncPublishedEquipment(tx, [current.rental_unit_id, movable.rental_unit_id]);
  return { ok: true, movable, changed };
}
