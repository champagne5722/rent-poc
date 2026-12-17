// 新環境預設的營運端部門與角色（#397，ADR-0091 決議 8）。
// db/migrations/0010_accounts_and_audit.sql 建立同一份內容，ops-rbac-schema.test.ts 逐格比對兩邊相同。
// ID 固定，讓 migration 重複執行時能認出已存在的預設項目，即使它已被改名。
// 預設項目與自建項目一樣，得改名、改權限，沒有使用時得刪除。
import type { FunctionUnitKey } from './function-units';

export interface DefaultOpsRole {
  id: string;
  name: string;
  functionUnits: readonly FunctionUnitKey[];
}

export interface DefaultOpsDepartment {
  id: string;
  name: string;
  /** 只用來在邀請畫面預先勾選，不決定權限。 */
  defaultRoleId: string;
}

const REVIEWER: readonly FunctionUnitKey[] = ['review.manager.handle', 'review.ownership.handle'];

export const DEFAULT_OPS_ROLES: readonly DefaultOpsRole[] = [
  { id: '00000000000000000000000R01', name: '審核人員', functionUnits: REVIEWER },
  { id: '00000000000000000000000R02', name: '審核主管', functionUnits: [...REVIEWER, 'review.reassign', 'review.reopen'] },
  { id: '00000000000000000000000R03', name: '客服人員', functionUnits: ['support.ticket.handle', 'support.user.view_basic'] },
  {
    id: '00000000000000000000000R04',
    name: '內容維護人員',
    functionUnits: ['content.contract_template.maintain', 'content.optional_clause.maintain', 'content.equipment_vocabulary.maintain'],
  },
  {
    id: '00000000000000000000000R05',
    name: '系統管理員',
    functionUnits: [
      'admin.staff.manage',
      'admin.department.manage',
      'admin.role.manage',
      'admin.audit.view',
      'dev.design_system.use',
      'dev.system_parameter.use',
    ],
  },
  { id: '00000000000000000000000R06', name: '主管', functionUnits: ['overview.view', 'admin.audit.view'] },
];

export const DEFAULT_OPS_DEPARTMENTS: readonly DefaultOpsDepartment[] = [
  { id: '00000000000000000000000D01', name: '審核部', defaultRoleId: '00000000000000000000000R01' },
  { id: '00000000000000000000000D02', name: '客服部', defaultRoleId: '00000000000000000000000R03' },
  { id: '00000000000000000000000D03', name: '營運部', defaultRoleId: '00000000000000000000000R04' },
  { id: '00000000000000000000000D04', name: '資訊部', defaultRoleId: '00000000000000000000000R05' },
  { id: '00000000000000000000000D05', name: '管理部', defaultRoleId: '00000000000000000000000R06' },
];
