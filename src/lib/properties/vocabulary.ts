import { appendAudit } from '@/lib/audit';
import type { OrgTx } from '@/lib/pg/with-tx';
import { newUlid } from '@/lib/pg/ulid';
import { EQUIPMENT_OPTIONS, MOVABLE_CATEGORY_NATURES } from '@/lib/types';
import type { EquipmentVocabularyItem, MovableCategory, MovableCategoryNature } from '@/lib/types';

// 設備詞彙庫（動產的種類）與動產類別的 repository（ADR-0008，#508，規格 #461）。
// 所有方法在 withTx 給的 tx 內執行，組織由交易的 app.org_id 決定，RLS 負責隔離。
// 平台預設在前、自訂在後，各自依新增順序。ULID 在同一程序內單調遞增，所以 ORDER BY id 就是新增順序。
// 類別與種類都不得刪除，只能停用（資料庫觸發器擋下刪除）。

/** 平台預設的六個類別，依顯示順序。性質建立後不得改。 */
export const DEFAULT_MOVABLE_CATEGORIES: readonly { name: string; nature: MovableCategoryNature }[] = [
  { name: '家電', nature: 'physical' },
  { name: '家具', nature: 'physical' },
  { name: '車輛', nature: 'physical' },
  { name: '藝術品與收藏', nature: 'physical' },
  { name: '其他', nature: 'physical' },
  { name: '服務', nature: 'service' },
];

/** 現有 10 個預設種類的歸屬。順序同 EQUIPMENT_OPTIONS。第一版不新增預設種類。 */
const DEFAULT_ITEM_CATEGORY: Record<(typeof EQUIPMENT_OPTIONS)[number], string> = {
  冷氣: '家電',
  洗衣機: '家電',
  冰箱: '家電',
  熱水器: '家電',
  床: '家具',
  衣櫃: '家具',
  書桌: '家具',
  網路: '服務',
  第四台: '服務',
  瓦斯爐: '家電',
};

/** 存物件時補進詞彙庫的新設備（舊的設備欄位流程）沒有類別可選，歸在這個預設類別。 */
const FALLBACK_CATEGORY = '其他';

interface CategoryRow {
  id: string;
  name: string;
  nature: MovableCategoryNature;
  is_custom: boolean;
  is_disabled: boolean;
  created_at: Date;
}

interface ItemRow {
  id: string;
  name: string;
  is_custom: boolean;
  created_at: Date;
  category_id: string;
  category_name: string;
  category_nature: MovableCategoryNature;
  is_disabled: boolean;
}

const CATEGORY_COLUMNS = 'id, name, nature, is_custom, is_disabled, created_at';
const ITEM_SELECT = `SELECT v.id, v.name, v.is_custom, v.created_at, v.category_id,
       c.name AS category_name, c.nature AS category_nature, v.is_disabled
  FROM org.equipment_vocabulary v
  JOIN org.movable_categories c ON c.org_id = v.org_id AND c.id = v.category_id`;

function toCategory(row: CategoryRow): MovableCategory {
  return {
    id: row.id,
    name: row.name,
    nature: row.nature,
    is_custom: row.is_custom,
    is_disabled: row.is_disabled,
    created_at: row.created_at.toISOString(),
  };
}

function toItem(row: ItemRow): EquipmentVocabularyItem {
  return {
    id: row.id,
    name: row.name,
    is_custom: row.is_custom,
    created_at: row.created_at.toISOString(),
    category_id: row.category_id,
    category_name: row.category_name,
    category_nature: row.category_nature,
    is_disabled: row.is_disabled,
  };
}

/**
 * 補齊目前組織的平台預設類別與種類。已經齊全時只花一次查詢。
 * 每次寫入之前都要先呼叫：先有自訂的「冷氣」或「家電」再補預設，那筆預設會被當成撞名略過，永遠變成自訂。
 * 已存在的列一律 DO NOTHING：不把已停用的預設改回啟用，也不改名稱與性質。
 */
async function ensureDefaults(tx: OrgTx): Promise<void> {
  const { rows } = await tx.query<{ c: string; v: string }>(
    `SELECT (SELECT count(*) FROM org.movable_categories WHERE NOT is_custom) AS c,
            (SELECT count(*) FROM org.equipment_vocabulary WHERE NOT is_custom) AS v`,
  );
  if (Number(rows[0].c) >= DEFAULT_MOVABLE_CATEGORIES.length && Number(rows[0].v) >= EQUIPMENT_OPTIONS.length) return;
  await tx.query(
    `INSERT INTO org.movable_categories (id, org_id, name, nature, is_custom)
     SELECT u.id, current_setting('app.org_id', true), u.name, u.nature, false
       FROM unnest($1::text[], $2::text[], $3::text[]) AS u(id, name, nature)
     ON CONFLICT (org_id, name) DO NOTHING`,
    [
      DEFAULT_MOVABLE_CATEGORIES.map(() => newUlid()),
      DEFAULT_MOVABLE_CATEGORIES.map((c) => c.name),
      DEFAULT_MOVABLE_CATEGORIES.map((c) => c.nature),
    ],
  );
  await tx.query(
    `INSERT INTO org.equipment_vocabulary (id, org_id, name, is_custom, category_id)
     SELECT u.id, current_setting('app.org_id', true), u.name, false, c.id
       FROM unnest($1::text[], $2::text[], $3::text[]) AS u(id, name, category_name)
       JOIN org.movable_categories c ON c.name = u.category_name AND NOT c.is_custom
     ON CONFLICT (org_id, name) DO NOTHING`,
    [EQUIPMENT_OPTIONS.map(() => newUlid()), [...EQUIPMENT_OPTIONS], EQUIPMENT_OPTIONS.map((n) => DEFAULT_ITEM_CATEGORY[n])],
  );
}

export interface ListOptions {
  /** 預設只列新登記時能選的項目。管理畫面要看停用的，傳 true。 */
  includeDisabled?: boolean;
}

// 注意：這是「讀」，但組織第一次使用時會寫入預設項目，所以呼叫端的交易必須允許寫入。
export async function listCategories(tx: OrgTx, options: ListOptions = {}): Promise<MovableCategory[]> {
  await ensureDefaults(tx);
  const { rows } = await tx.query<CategoryRow>(
    `SELECT ${CATEGORY_COLUMNS} FROM org.movable_categories
      WHERE ($1::boolean OR NOT is_disabled) ORDER BY is_custom ASC, id ASC`,
    [options.includeDisabled === true],
  );
  return rows.map(toCategory);
}

// 同上，第一次使用時會寫入。預設不含停用的種類，也不含停用類別底下的種類（種類自己的停用欄位不因此改變）。
export async function listVocabulary(tx: OrgTx, options: ListOptions = {}): Promise<EquipmentVocabularyItem[]> {
  await ensureDefaults(tx);
  const { rows } = await tx.query<ItemRow>(
    `${ITEM_SELECT}
      WHERE ($1::boolean OR (NOT v.is_disabled AND NOT c.is_disabled))
      ORDER BY v.is_custom ASC, v.id ASC`,
    [options.includeDisabled === true],
  );
  return rows.map(toItem);
}

export type AddCategoryResult =
  | { ok: true; category: MovableCategory }
  | { ok: false; reason: 'empty_name' | 'invalid_nature' | 'duplicate' };

/** 新增組織自訂的類別，必須選性質。名稱空白、性質不是實體或服務、與既有類別（含平台預設）同名時回失敗。 */
export async function addCategory(tx: OrgTx, input: { name: string; nature: MovableCategoryNature }): Promise<AddCategoryResult> {
  const name = input.name.trim();
  if (!name) return { ok: false, reason: 'empty_name' };
  if (!(MOVABLE_CATEGORY_NATURES as readonly unknown[]).includes(input.nature)) return { ok: false, reason: 'invalid_nature' };
  await ensureDefaults(tx);
  const { rows } = await tx.query<CategoryRow>(
    `INSERT INTO org.movable_categories (id, org_id, name, nature, is_custom)
     VALUES ($1, current_setting('app.org_id', true), $2, $3, true)
     ON CONFLICT (org_id, name) DO NOTHING
     RETURNING ${CATEGORY_COLUMNS}`,
    [newUlid(), name, input.nature],
  );
  if (!rows[0]) return { ok: false, reason: 'duplicate' };
  await appendAudit(tx, {
    action: 'movable_category.create',
    object: { type: 'movable_category', id: rows[0].id },
    payload: { nature: rows[0].nature },
  });
  return { ok: true, category: toCategory(rows[0]) };
}

export type AddItemResult =
  | { ok: true; item: EquipmentVocabularyItem }
  | { ok: false; reason: 'empty_name' | 'duplicate' | 'category_not_found' | 'category_disabled' };

/**
 * 新增一個自訂種類，必須選類別。類別必須是目前組織的、而且沒有停用。
 * 名稱空白，或與既有種類（含平台預設）同名時回失敗。別的組織的類別與不存在的類別，結果相同。
 */
export async function addCustomItem(tx: OrgTx, name: string, categoryId: string): Promise<AddItemResult> {
  const trimmed = name.trim();
  if (!trimmed) return { ok: false, reason: 'empty_name' };
  await ensureDefaults(tx);
  const category = await tx.query<{ is_disabled: boolean }>('SELECT is_disabled FROM org.movable_categories WHERE id = $1', [categoryId]);
  if (!category.rows[0]) return { ok: false, reason: 'category_not_found' };
  if (category.rows[0].is_disabled) return { ok: false, reason: 'category_disabled' };
  const id = newUlid();
  const inserted = await tx.query<{ id: string }>(
    `INSERT INTO org.equipment_vocabulary (id, org_id, name, is_custom, category_id)
     VALUES ($1, current_setting('app.org_id', true), $2, true, $3)
     ON CONFLICT (org_id, name) DO NOTHING
     RETURNING id`,
    [id, trimmed, categoryId],
  );
  if (!inserted.rows[0]) return { ok: false, reason: 'duplicate' };
  await appendAudit(tx, { action: 'movable_kind.create', object: { type: 'movable_kind', id }, payload: { category_id: categoryId } });
  const { rows } = await tx.query<ItemRow>(`${ITEM_SELECT} WHERE v.id = $1`, [id]);
  return { ok: true, item: toItem(rows[0]) };
}

export type DisableResult = 'disabled' | 'already_disabled' | 'not_found';

async function disable(tx: OrgTx, table: 'org.movable_categories' | 'org.equipment_vocabulary', id: string): Promise<DisableResult> {
  const done = await tx.query<{ id: string }>(`UPDATE ${table} SET is_disabled = true WHERE id = $1 AND NOT is_disabled RETURNING id`, [id]);
  if (done.rows[0]) return 'disabled';
  const exists = await tx.query(`SELECT 1 FROM ${table} WHERE id = $1`, [id]);
  return exists.rows.length > 0 ? 'already_disabled' : 'not_found';
}

/** 停用類別。底下的種類不改欄位，新登記時一併不出現。已停用與找不到（含別的組織的）不寫稽核事件。 */
export async function disableCategory(tx: OrgTx, id: string): Promise<DisableResult> {
  const result = await disable(tx, 'org.movable_categories', id);
  if (result === 'disabled') {
    await appendAudit(tx, { action: 'movable_category.disable', object: { type: 'movable_category', id }, payload: { fields: ['is_disabled'] } });
  }
  return result;
}

/** 停用種類。已停用與找不到（含別的組織的）不寫稽核事件。 */
export async function disableItem(tx: OrgTx, id: string): Promise<DisableResult> {
  const result = await disable(tx, 'org.equipment_vocabulary', id);
  if (result === 'disabled') {
    await appendAudit(tx, { action: 'movable_kind.disable', object: { type: 'movable_kind', id }, payload: { fields: ['is_disabled'] } });
  }
  return result;
}

/**
 * 存物件時呼叫（舊的設備欄位流程）：清單裡詞彙庫還沒有的名稱補成自訂種類，讓同組織的其他物件也選得到。
 * 這條路徑沒有類別可選，新種類一律歸在預設類別「其他」。登記動產的畫面（#523）才讓使用者選類別。
 */
export async function ensureNames(tx: OrgTx, names: string[]): Promise<void> {
  const unique = [...new Set(names.map((n) => n.trim()).filter(Boolean))];
  if (unique.length === 0) return;
  await ensureDefaults(tx);
  const inserted = await tx.query<{ id: string; category_id: string }>(
    `INSERT INTO org.equipment_vocabulary (id, org_id, name, is_custom, category_id)
     SELECT u.id, current_setting('app.org_id', true), u.name, true, c.id
       FROM unnest($1::text[], $2::text[]) AS u(id, name)
       CROSS JOIN (SELECT id FROM org.movable_categories WHERE name = $3 AND NOT is_custom) c
     ON CONFLICT (org_id, name) DO NOTHING
     RETURNING id, category_id`,
    [unique.map(() => newUlid()), unique, FALLBACK_CATEGORY],
  );
  for (const row of inserted.rows) {
    await appendAudit(tx, { action: 'movable_kind.create', object: { type: 'movable_kind', id: row.id }, payload: { category_id: row.category_id } });
  }
}
