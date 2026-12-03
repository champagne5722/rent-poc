// 營運端的功能單元清單（#397，ADR-0091 決議 7）。這份清單是功能單元的唯一來源。
// 角色與功能單元的對應存在資料庫（control.ops_role_function_units），欄位值必須是這裡的 key。
// 新功能上線時，只在這份清單新增自己的功能單元，不改權限機制。

export const FUNCTION_UNIT_GROUPS = ['營運總覽', '審核中心', '客戶服務', '平台內容', '系統管理', '開發'] as const;
export type FunctionUnitGroup = (typeof FUNCTION_UNIT_GROUPS)[number];

export interface FunctionUnit {
  /** 存進資料庫的值，也是程式判斷權限用的值。上線後不得改名。 */
  key: string;
  group: FunctionUnitGroup;
  /** 畫面顯示的名稱。 */
  label: string;
}

export const FUNCTION_UNITS = [
  { key: 'overview.view', group: '營運總覽', label: '查看營運總覽' },

  { key: 'review.manager.handle', group: '審核中心', label: '處理經理人審核' },
  { key: 'review.ownership.handle', group: '審核中心', label: '處理產權審核' },
  { key: 'review.reassign', group: '審核中心', label: '改派審核項目' },
  { key: 'review.reopen', group: '審核中心', label: '退回重審' },

  { key: 'support.ticket.handle', group: '客戶服務', label: '處理工單' },
  { key: 'support.user.view_basic', group: '客戶服務', label: '查看使用者基本資料' },

  { key: 'content.contract_template.maintain', group: '平台內容', label: '維護合約範本' },
  { key: 'content.optional_clause.maintain', group: '平台內容', label: '維護選用條款' },
  { key: 'content.equipment_vocabulary.maintain', group: '平台內容', label: '維護設備詞彙庫' },

  { key: 'admin.staff.manage', group: '系統管理', label: '員工管理' },
  { key: 'admin.department.manage', group: '系統管理', label: '部門管理' },
  { key: 'admin.role.manage', group: '系統管理', label: '角色與權限管理' },
  { key: 'admin.audit.view', group: '系統管理', label: '查看操作紀錄' },

  { key: 'dev.design_system.use', group: '開發', label: '使用設計系統' },
  { key: 'dev.system_parameter.use', group: '開發', label: '使用系統參數' },
] as const satisfies readonly FunctionUnit[];

export type FunctionUnitKey = (typeof FUNCTION_UNITS)[number]['key'];

export const FUNCTION_UNIT_KEYS: readonly FunctionUnitKey[] = FUNCTION_UNITS.map((u) => u.key);

export function isFunctionUnitKey(value: unknown): value is FunctionUnitKey {
  return typeof value === 'string' && (FUNCTION_UNIT_KEYS as readonly string[]).includes(value);
}
