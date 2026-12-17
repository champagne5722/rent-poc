// 第三人資料的聲明紀錄（GitHub #464，規格 #416，migration 0120_titleholders_and_org_form）。
// registry.third_party_declarations 只增不改，app_rw 沒有任何直接權限，讀寫只經定義者函式。
// 表屬於組織私有資料，卻放在 registry，所以隔離只靠函式內的檢查：只認 app.org_id 組織的聲明，不收組織參數。
// 行為測試（含兩個組織的跨組織讀取）在 third-party-declarations.test.ts。
import type { DefinerOnlyTable, RegistryFunctionCase, RegistryTableCase, RlsRegistration } from './types';

const registryTables: Record<string, RegistryTableCase> = {
  'registry.third_party_declarations': {
    purpose:
      '登記沒有帳號的第三人之前的聲明：聲明者、日期、依據種類（已取得同意或法定依據）、法定依據的說明、對象種類與對象編號、所屬組織。同一個對象可有多筆。只增不改',
  },
};

const definerOnlyTables: Record<string, DefinerOnlyTable> = {
  'registry.third_party_declarations': {
    reason:
      '第三人資料的聲明紀錄（#464）。只經 registry.record_third_party_declaration 寫入（管理員與業務人員，同交易寫稽核事件），經 registry.has_third_party_declaration 查詢，只查得到自己組織的聲明。法定依據的說明只存在這張表，不進稽核事件。觸發器擋 UPDATE、DELETE、TRUNCATE，app_rw 沒有任何權限',
  },
};

const registryFunctions: Record<string, RegistryFunctionCase> = {
  'registry.record_third_party_declaration': {
    probe: null,
    reason:
      '寫入函式：呼叫者必須是 app.org_id 組織的 admin 或 staff（有 app.party_id、沒有 app.operator_id），唯讀成員、營運者脈絡與非成員被拒（42501）。不收組織參數，聲明所屬的組織一律是 app.org_id。聲明編號是呼叫端產生的 ULID，不可猜，沒有可探測的別人的 ID（#464）',
    disclosure: {
      kind: 'none',
      reason:
        '寫入函式，只回 outcome 與值不合規的原因碼，不回任何聲明的資料。稽核事件 third_party_declaration.record 的 payload 只放聲明編號、對象種類、對象編號與依據種類，不放法定依據的說明',
    },
  },
  'registry.has_third_party_declaration': {
    probe: (tx, { unitId }) => tx.query('SELECT registry.has_third_party_declaration($1, $2) AS r', ['titleholder', unitId]),
    reason:
      '讀取函式：呼叫者是 app.org_id 組織的成員（任一角色），營運者脈絡與非成員被拒（42501）。只查 app.org_id 組織的聲明，別的組織的聲明、不存在的對象與不合規的對象種類，結果都是 false，逐位元相同（#464）。探測傳租賃單位 ID（不是對象編號），結果與別人的編號相同',
    disclosure: {
      kind: 'none',
      reason: '只回 boolean：自己組織對這個對象有沒有聲明。不回聲明者、日期、依據種類、說明與任何組織的資料',
    },
  },
};

export const thirdPartyDeclarationsRls: RlsRegistration = { registryTables, definerOnlyTables, registryFunctions };
