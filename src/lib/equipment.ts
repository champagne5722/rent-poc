// 設備清單與設備附件的純函式（GLOSSARY.md：設備清單、設備附件；ADR-0008、ADR-0092 決議 9、規格 #461）。
// 設備清單就是放在租賃單位裡、使用中的動產。資料庫讀寫在 movables/，這裡沒有 I/O，畫面與伺服端都能匯入。

import { EQUIPMENT_PROVIDERS, REPAIR_RESPONSIBILITIES } from './types';
import type { EquipmentAnnexRow, EquipmentAnnexSnapshot, EquipmentItem, EquipmentProvider, MovableCategoryNature, RepairResponsibility } from './types';

/** 單一項目的顯示字串：數量 1 只寫名稱，超過 1 才加「 ×N」。 */
export function formatEquipmentItem(item: EquipmentItem): string {
  return item.quantity > 1 ? `${item.name} ×${item.quantity}` : item.name;
}

/** 顯示設備清單要用的動產欄位。 */
export interface UnitEquipment {
  kindName: string;
  nature: MovableCategoryNature;
  quantity: number;
}

/**
 * 動產換成顯示用的設備清單：同一個種類合成一項，數量相加，順序是第一次出現的順序。
 * 性質是服務的沒有數量，一律是 1，所以只顯示名稱。
 */
export function equipmentListOf(movables: readonly UnitEquipment[]): EquipmentItem[] {
  const byKind = new Map<string, EquipmentItem>();
  for (const m of movables) {
    const item = byKind.get(m.kindName);
    if (!item) byKind.set(m.kindName, { name: m.kindName, quantity: m.nature === 'service' ? 1 : m.quantity });
    else if (m.nature !== 'service') item.quantity += m.quantity;
  }
  return [...byKind.values()];
}

// ── 設備附件（ADR-0008）─────────────────────────────────────────────

/** 修繕責任預設出租人（內政部範本第八條）。這是合約層的值，動產不記責任。 */
export const DEFAULT_REPAIR: RepairResponsibility = 'landlord';

/** 能放進設備附件的動產：主辦組織自己的，或產權擁有方放在同一個租賃單位的。 */
export interface AnnexMovable {
  movableId: string;
  provider: EquipmentProvider;
  kindName: string;
  /** 名稱或型號。 */
  model: string | null;
  quantity: number;
  nature: MovableCategoryNature;
}

/** 動產帶入成附件的一列。只複製種類、型號、數量與動產編號。備註預設是型號，使用者能改。 */
export function annexRowOf(movable: AnnexMovable): EquipmentAnnexRow {
  return {
    movableId: movable.movableId,
    provider: movable.provider,
    name: movable.kindName,
    quantity: movable.nature === 'service' ? 1 : movable.quantity,
    repair: DEFAULT_REPAIR,
    note: movable.model ?? '',
  };
}

const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;
export const ANNEX_QUANTITY_MAX = 9999;

/**
 * 解析設備附件的列。每一列必須有動產編號與提供者，同一件動產只列一次。不合格回 null。
 * 規則與資料庫的 org.equipment_annex_ok 相同（合約類型那一條除外）。
 */
export function parseEquipmentAnnex(raw: unknown): EquipmentAnnexRow[] | null {
  if (!Array.isArray(raw)) return null;
  const rows: EquipmentAnnexRow[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if (typeof entry !== 'object' || entry === null) return null;
    const { movableId, provider, name, quantity, repair, note } = entry as Record<string, unknown>;
    if (typeof movableId !== 'string' || !ULID.test(movableId) || seen.has(movableId)) return null;
    if (!(EQUIPMENT_PROVIDERS as readonly unknown[]).includes(provider)) return null;
    if (typeof name !== 'string' || !name.trim()) return null;
    if (typeof quantity !== 'number' || !Number.isInteger(quantity) || quantity < 1 || quantity > ANNEX_QUANTITY_MAX) return null;
    if (!(REPAIR_RESPONSIBILITIES as readonly unknown[]).includes(repair) || typeof note !== 'string') return null;
    seen.add(movableId);
    rows.push({ movableId, provider: provider as EquipmentProvider, name: name.trim(), quantity, repair: repair as RepairResponsibility, note });
  }
  return rows;
}

/**
 * 讀一份合約的設備附件列。沒有附件（委託管理合約、還沒帶入的草稿）是空陣列。
 * 形狀不對就丟錯：附件是合約內容，不得默默少列一項。資料庫的限制保證存得進去的都合格。
 */
export function contractEquipmentAnnex(snapshot: EquipmentAnnexSnapshot): EquipmentAnnexRow[] {
  if (snapshot.equipmentAnnex === undefined) return [];
  const rows = parseEquipmentAnnex(snapshot.equipmentAnnex);
  if (rows === null) throw new Error('設備附件的格式有誤：每一列必須有動產編號與提供者');
  return rows;
}
