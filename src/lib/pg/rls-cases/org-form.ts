// 組織型態與管理方能力函式（GitHub #466，規格 #416，migration 0120_titleholders_and_org_form）。
// 沒有新表：型態是 control.orgs 的一個欄位，app_rw 對 control.orgs 仍只有 SELECT 與 INSERT（見 control-core.ts）。
// 對外的函式只認 app.org_id 組織，不收組織參數，也沒有別人能猜的 ID。行為測試在 org-form.test.ts。
import type { RegistryFunctionCase, RlsRegistration } from './types';

const readerReason = (what: string) =>
  `讀取函式：呼叫者是 app.org_id 組織的成員（任一角色），營運者脈絡與非成員被拒（42501）。只回自己組織的${what}，不收組織參數，沒有可探測的別人的 ID（#466）`;

const registryFunctions: Record<string, RegistryFunctionCase> = {
  'registry.assign_org_form': {
    probe: null,
    reason:
      '寫入函式：呼叫者必須是 app.org_id 組織的 admin，其他角色、營運者脈絡與非成員被拒（42501）。不收組織參數，型態一律寫在 app.org_id 組織。沒有可探測的別人的 ID（#466）',
    disclosure: {
      kind: 'none',
      reason: '寫入函式，只回 outcome 與原因碼。稽核事件 org_form.assign 的 payload 只放型態的列舉值',
    },
  },
  'registry.convert_org_form': {
    probe: null,
    reason:
      '寫入函式：呼叫者必須是 app.org_id 組織的 admin，其他角色、營運者脈絡與非成員被拒（42501）。不收組織參數，只改 app.org_id 組織。沒有可探測的別人的 ID（#466）',
    disclosure: {
      kind: 'none',
      reason: '寫入函式，只回 outcome 與原因碼。稽核事件 org_form.convert 的 payload 只放原型態、新型態與是否改名，不放名稱',
    },
  },
  'registry.org_form': {
    probe: null,
    reason: readerReason('型態'),
    disclosure: { kind: 'none', reason: '只回型態的列舉值，不回任何其他組織的資料' },
  },
  'registry.manager_capability': {
    probe: null,
    reason: readerReason('管理方能力'),
    disclosure: { kind: 'none', reason: '只回 boolean：自己組織有沒有已驗證的業別。不回統編、證號與核對紀錄' },
  },
  'registry.manager_scope': {
    probe: null,
    reason: readerReason('動作範圍'),
    disclosure: { kind: 'none', reason: '只回已驗證的業別名稱陣列，不回統編、證號與核對紀錄' },
  },
};

export const orgFormRls: RlsRegistration = { registryFunctions };
