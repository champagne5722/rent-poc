// 登錄申請的動作：讀取與收回（MIL-221，ADR-0031）。
// 登錄申請與物件是同一份營運資料（org.properties），角色照物件既有的規則：讀取所有角色，收回 admin 與 staff，viewer 被拒。
// 修改內容、修改建號、上傳謄本仍然用 property.manage。
import { ALL_ROLES, WRITE_ROLES, type ActionRule } from './rules';

export const registrationActions = {
  'registration.read': { scope: 'org', effect: 'read', orgRoles: ALL_ROLES },
  'registration.withdraw': { scope: 'org', effect: 'write', orgRoles: WRITE_ROLES },
} as const satisfies Record<string, ActionRule>;
