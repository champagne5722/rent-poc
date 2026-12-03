// 動產的動作：讀取、登記、修改、照片上傳與移除（#509、#513，規格 #461）。
import { ALL_ROLES, WRITE_ROLES, type ActionRule } from './rules';

export const movableActions = {
  // 動產在組織層，沒有案件：讀取所有角色，登記與修改 admin 與 staff，viewer 被拒。承租人沒有組織脈絡，進不來。
  'movable.read': { scope: 'org', effect: 'read', orgRoles: ALL_ROLES },
  'movable.register': { scope: 'org', effect: 'write', orgRoles: WRITE_ROLES },
  'movable.update': { scope: 'org', effect: 'write', orgRoles: WRITE_ROLES },
  // 照片（#513）：上傳與移除 admin 與 staff，viewer 被拒。讀取用 movable.read
  'movable.photo.add': { scope: 'org', effect: 'write', orgRoles: WRITE_ROLES },
  'movable.photo.remove': { scope: 'org', effect: 'write', orgRoles: WRITE_ROLES },
} as const satisfies Record<string, ActionRule>;
