// 物件的登記標示（#1480，規格 #1478，ADR-0120，migration 0490_premises_marks）。
// 登記標示是地政機關公開登記的資料，不含執業人員個資。仍然只給持有這個物件的組織讀，理由是不洩漏別人的物件存在（ADR-0028）。
import type { DefinerOnlyTable, RegistryFunctionCase, RegistryTableCase, RlsRegistration } from './types';

const registryTables: Record<string, RegistryTableCase> = {
  'registry.premises_marks': { purpose: '物件的登記標示，一個錨點一列。登錄申請掛在申請自己的錨點（#1480）' },
};

const registryFunctions: Record<string, RegistryFunctionCase> = {
  'registry.get_premises_mark': {
    probe: async (tx, { unitId }) => (await tx.query('SELECT * FROM registry.get_premises_mark($1)', [unitId])).rows,
    reason: '以單位 ID 讀登記標示。呼叫者組織沒有持有這個單位（registry.org_holds_unit）時回零列，與單位不存在相同',
    disclosure: {
      kind: 'none',
      reason:
        '回傳登記標示的內容、版本、來源、最後修改時間與呼叫者能不能改。不回錨點、組織或使用者的 ID。登記標示是公開登記的物件事實，不含執業人員資料，隔離由上面的 probe 驗證',
    },
  },
  'registry.put_premises_mark': {
    probe: async (tx, { unitId }) =>
      (await tx.query('SELECT result FROM registry.put_premises_mark($1, $2::jsonb, 1, NULL)', [unitId, JSON.stringify({ landSection: '探測段' })])).rows,
    reason: '以單位 ID 整份取代登記標示。呼叫者組織沒有持有這個單位時回 not_found，不寫任何列，與單位不存在相同',
    disclosure: {
      kind: 'none',
      reason: '寫入函式，只回結果代碼與修改時間。結果只取決於呼叫者自己的物件列與所有權節點，不因別的組織的申請而不同（ADR-0028 決議 1）。不含執業人員資料',
    },
  },
};

const definerOnlyTables: Record<string, DefinerOnlyTable> = {
  'registry.premises_marks': { reason: '物件的登記標示，全域一份。經 registry.get_premises_mark 與 registry.put_premises_mark 存取（#1480）' },
};

export const premisesMarksRls: RlsRegistration = { registryTables, registryFunctions, definerOnlyTables };
