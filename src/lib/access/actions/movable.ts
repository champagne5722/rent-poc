// 動產的動作：讀取、登記、修改、汰換與標記不再使用、修改持有、照片上傳與移除（#509 到 #513，規格 #461）。
import { ALL_ROLES, WRITE_ROLES, type ActionRule } from './rules';

export const movableActions = {
  // 動產在組織層，沒有案件：讀取所有角色，登記與修改 admin 與 staff，viewer 被拒。承租人沒有組織脈絡，進不來。
  'movable.read': { scope: 'org', effect: 'read', orgRoles: ALL_ROLES },
  'movable.register': { scope: 'org', effect: 'write', orgRoles: WRITE_ROLES },
  'movable.update': { scope: 'org', effect: 'write', orgRoles: WRITE_ROLES },
  // 拆分、汰換、標記不再使用（#512）與修改持有（#511）：admin 與 staff，viewer 被拒。持有只能選組織已有的所有權人，新增所有權人仍限 admin
  'movable.retire': { scope: 'org', effect: 'write', orgRoles: WRITE_ROLES },
  'movable.holding.update': { scope: 'org', effect: 'write', orgRoles: WRITE_ROLES },
  // 照片（#513）：上傳與移除 admin 與 staff，viewer 被拒。讀取用 movable.read
  'movable.photo.add': { scope: 'org', effect: 'write', orgRoles: WRITE_ROLES },
  'movable.photo.remove': { scope: 'org', effect: 'write', orgRoles: WRITE_ROLES },
} as const satisfies Record<string, ActionRule>;
