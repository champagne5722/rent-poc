// 所有權人的動作（#855 丙段，規格 #416 的 #492）：讀取所有角色，建立只有管理員。資料庫函式另外檢查呼叫者是管理員。
import { ALL_ROLES, type ActionRule } from './rules';

export const titleholderActions = {
  'titleholder.read': { scope: 'org', effect: 'read', orgRoles: ALL_ROLES },
  'titleholder.create': { scope: 'org', effect: 'write', orgRoles: ['admin'] },
} as const satisfies Record<string, ActionRule>;
