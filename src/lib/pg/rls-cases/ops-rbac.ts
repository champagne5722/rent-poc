// 營運端的部門、角色、員工與邀請（control schema，#397，ADR-0091）。這些表不屬於任何組織，不掛 RLS。
import type { ControlTableException, RlsRegistration } from './types';

const controlTables: Record<string, ControlTableException> = {
  'control.ops_roles': {
    reason: '營運端角色。營運平台的這家公司自己的設定，不屬於任何組織。預設六個角色得改名、刪除。#397',
    appRw: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
  },
  'control.ops_role_function_units': {
    reason: '角色與功能單元的對應。function_unit 的值必須是 src/lib/ops-rbac/function-units.ts 的 key。#397',
    appRw: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
  },
  'control.ops_departments': {
    reason: '營運端部門，只用來分類與篩選。default_role_id 只用來在邀請畫面預先勾選。#397',
    appRw: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
  },
  'control.ops_staff': {
    reason: '營運端員工。登入後要先查員工才知道權限，沒有組織脈絡可用。員工不刪除，稽核事件要保留員工 ID，所以沒有 DELETE。#397',
    appRw: ['SELECT', 'INSERT', 'UPDATE'],
  },
  'control.ops_staff_roles': {
    reason: '員工與角色的對應，員工的權限是所有角色功能單元的聯集。#397',
    appRw: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
  },
  'control.ops_invitations': {
    reason: '營運端邀請，被邀請人登入前沒有帳號也沒有脈絡。只存權杖的 SHA-256，記被邀請人的 email 與姓名。#397',
    appRw: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
  },
};

export const opsRbacRls: RlsRegistration = { controlTables };
