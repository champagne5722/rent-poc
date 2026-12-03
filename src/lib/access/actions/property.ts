// 物件的動作：讀取與管理。
import { ALL_ROLES, WRITE_ROLES, type ActionRule } from './rules';

export const propertyActions = {
  // 物件在組織層，沒有案件：讀取所有角色，寫入 admin 與 staff，viewer 被拒。
  'property.read': { scope: 'org', effect: 'read', orgRoles: ALL_ROLES },
  'property.manage': { scope: 'org', effect: 'write', orgRoles: WRITE_ROLES },
  // 動產的類別與種類（#508，規格 #461）：新增種類是 admin 與 staff，新增類別與停用只有 admin。讀取沿用 property.read。
  'movable.kind.add': { scope: 'org', effect: 'write', orgRoles: WRITE_ROLES },
  'movable.category.add': { scope: 'org', effect: 'write', orgRoles: ['admin'] },
  'movable.category.disable': { scope: 'org', effect: 'write', orgRoles: ['admin'] },
  'movable.kind.disable': { scope: 'org', effect: 'write', orgRoles: ['admin'] },
} as const satisfies Record<string, ActionRule>;
