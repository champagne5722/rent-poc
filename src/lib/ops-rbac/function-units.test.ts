import { describe, expect, it } from 'vitest';
import { DEFAULT_OPS_DEPARTMENTS, DEFAULT_OPS_ROLES } from './defaults';
import { FUNCTION_UNITS, FUNCTION_UNIT_GROUPS, FUNCTION_UNIT_KEYS, isFunctionUnitKey } from './function-units';

describe('功能單元清單（#397）', () => {
  it('有 16 項，key 不重複', () => {
    expect(FUNCTION_UNITS).toHaveLength(16);
    expect(new Set(FUNCTION_UNIT_KEYS).size).toBe(16);
  });

  it('每組的單元與規格逐項相同', () => {
    const byGroup = Object.fromEntries(FUNCTION_UNIT_GROUPS.map((g) => [g, FUNCTION_UNITS.filter((u) => u.group === g).map((u) => u.label)]));
    expect(byGroup).toEqual({
      營運總覽: ['查看營運總覽'],
      審核中心: ['處理經理人審核', '處理產權審核', '改派審核項目', '退回重審'],
      客戶服務: ['處理工單', '查看使用者基本資料'],
      平台內容: ['維護合約範本', '維護選用條款', '維護設備詞彙庫'],
      系統管理: ['員工管理', '部門管理', '角色與權限管理', '查看操作紀錄'],
      開發: ['使用設計系統', '使用系統參數'],
    });
  });

  it('isFunctionUnitKey 只認清單內的 key', () => {
    expect(isFunctionUnitKey('admin.staff.manage')).toBe(true);
    expect(isFunctionUnitKey('admin.nothing')).toBe(false);
    expect(isFunctionUnitKey(undefined)).toBe(false);
  });

  it('預設角色只引用清單內的功能單元', () => {
    for (const role of DEFAULT_OPS_ROLES) {
      for (const unit of role.functionUnits) expect(isFunctionUnitKey(unit), `${role.name}：${unit}`).toBe(true);
    }
  });

  it('預設部門的預設角色存在，審核主管不是任何部門的預設角色', () => {
    const roleIds = new Set(DEFAULT_OPS_ROLES.map((r) => r.id));
    for (const d of DEFAULT_OPS_DEPARTMENTS) expect(roleIds.has(d.defaultRoleId), d.name).toBe(true);
    const lead = DEFAULT_OPS_ROLES.find((r) => r.name === '審核主管')!;
    expect(DEFAULT_OPS_DEPARTMENTS.some((d) => d.defaultRoleId === lead.id)).toBe(false);
  });
});
