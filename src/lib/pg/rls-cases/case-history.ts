// 租賃單位的履歷（#1038，migration 0401）。案件結束時由觸發器寫入，app_rw 只經 registry.rental_unit_history_for 讀。
import type { DefinerOnlyTable, RegistryFunctionCase, RegistryTableCase, RlsRegistration } from './types';

const PURPOSE = '租賃單位的履歷：每一件結束的案件在每一個租賃單位上的業務、期間與結束原因，含所有組織。只有觸發器 registry.write_back_on_case_end 寫入';

const registryTables: Record<string, RegistryTableCase> = {
  'registry.rental_unit_history': { purpose: PURPOSE },
};

const definerOnlyTables: Record<string, DefinerOnlyTable> = {
  'registry.rental_unit_history': { reason: `${PURPOSE}。app_rw 沒有任何權限，讀取只經 registry.rental_unit_history_for，函式不回別的組織是誰` },
};

const registryFunctions: Record<string, RegistryFunctionCase> = {
  'registry.rental_unit_history_for': {
    probe: (tx, target) => tx.query('SELECT * FROM registry.rental_unit_history_for($1)', [target.unitId]).then((r) => r.rows),
    reason: '只有自己登錄這個單位的組織（屋主）讀得到別的組織的案件。業者因為申請看得到單位時，和無關的組織一樣只回自己主辦的案件，看不出別人有沒有（0513）',
    disclosure: { kind: 'none', reason: '別的組織的案件只回業務、期間、結束日與結束原因，案件編號是空值；原因文字只回屋主是當事人的四種案件，轉租與日後新增的種類不回（0512、0513）。不回組織、當事人與任何個資' },
  },
};

export const caseHistoryRls: RlsRegistration = { registryTables, definerOnlyTables, registryFunctions };
