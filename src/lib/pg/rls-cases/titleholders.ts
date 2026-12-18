// 所有權人（GitHub #463，規格 #416，migration 0120_titleholders_and_org_form，ADR-0095 決議 2）。
// 四張 registry 表（核心、版本、認領、併入）只增不改，app_rw 沒有任何直接權限，讀寫只經定義者函式。
// 組織來源的所有權人是組織私有資料，卻放在沒有組織隔離的 registry，所以隔離只靠函式內的檢查：
// 只認 app.org_id 組織的認領，不收組織參數。行為測試（含兩個組織與平台營運者的跨組織讀取）在 titleholders.test.ts。
import type { DefinerOnlyTable, RegistryFunctionCase, RegistryTableCase, RlsRegistration } from './types';

const registryTables: Record<string, RegistryTableCase> = {
  'registry.titleholders': {
    purpose: '所有權人的核心：編號、來源（謄本或組織）、建立時間。永遠不變。只增不改',
  },
  'registry.titleholder_versions': {
    purpose: '所有權人的版本：種類、名稱、統一編號、代表人（遮罩姓名）、版本號、修改者、修改時間。目前的值是版本號最大的一筆。只增不改',
  },
  'registry.titleholder_claims': {
    purpose: '哪個組織認領這位所有權人。每位至多一筆，認領不給同意權。只增不改',
  },
  'registry.titleholder_relations': {
    purpose: '組織建立所有權人時記下這位是組織自己的或外人（#855 丙段）。外人不當動產的預設持有人。只增不改',
  },
  'registry.titleholder_merges': {
    purpose: '這位所有權人併入另一位。每位至多一筆，讀取時先跟著併入走，觸發器擋下形成環。只增不改',
  },
};

const definerOnlyTables: Record<string, DefinerOnlyTable> = {
  'registry.titleholders': {
    reason:
      '所有權人的核心（#463）。組織來源只經 registry.create_titleholder 寫入。謄本來源由後續票的核對函式寫入。觸發器擋 UPDATE、DELETE、TRUNCATE，app_rw 沒有任何權限。延遲的約束觸發器要求每位都有第一版，組織來源必須有認領',
  },
  'registry.titleholder_versions': {
    reason:
      '所有權人的版本（#463）。只經 registry.create_titleholder、registry.update_titleholder 與核對函式專用的 registry.append_titleholder_version 寫入，經 registry.list_titleholders、registry.get_titleholder 讀取。版本號由觸發器擋下跳號與重號，值的規則由表的 CHECK 擋下（自然人只存遮罩姓名）。觸發器擋 UPDATE、DELETE、TRUNCATE，app_rw 沒有任何權限',
  },
  'registry.titleholder_claims': {
    reason:
      '所有權人的認領（#463）。組織來源在 registry.create_titleholder 的同一交易寫入，認領的組織是 app.org_id，沒有參數可以指定。經 registry.list_titleholders、registry.get_titleholder 讀取，只讀得到自己組織的認領。觸發器擋 UPDATE、DELETE、TRUNCATE，app_rw 沒有任何權限',
  },
  'registry.titleholder_relations': {
    reason:
      '組織自己的或外人（#855 丙段，0325）。只在 registry.create_titleholder 的同一交易寫入，組織一律是 app.org_id。經 registry.titleholder_is_own（動產的預設持有人）與 registry.my_titleholder_relations（只讀自己組織的列）讀。觸發器擋 UPDATE、DELETE、TRUNCATE，app_rw 沒有任何權限',
  },
  'registry.titleholder_merges': {
    reason:
      '所有權人的併入（#463）。這張票只建表與觸發器，沒有寫入的函式，後續票新增。經 registry.list_titleholders、registry.get_titleholder 讀取時先跟著併入走。觸發器擋 UPDATE、DELETE、TRUNCATE 與形成環，app_rw 沒有任何權限',
  },
};

const WRITER_REASON =
  '寫入函式：呼叫者必須是 app.org_id 組織的 admin（有 app.party_id、沒有 app.operator_id），營運者脈絡與非成員被拒（42501）。不收組織參數，認領的組織一律是 app.org_id';

const READER_REASON =
  '讀取函式：呼叫者是 app.org_id 組織的成員（任一角色）或平台營運者，其他被拒（42501）。成員只讀得到自己組織認領的所有權人，別的組織認領的、沒有人認領的與不存在的，結果都是 0 列，逐位元相同';

const registryFunctions: Record<string, RegistryFunctionCase> = {
  'registry.create_titleholder': {
    probe: null,
    reason: WRITER_REASON + '。編號是呼叫端產生的 ULID，不可猜，沒有可探測的別人的 ID（#463）',
    disclosure: {
      kind: 'none',
      reason: '寫入函式，只回 outcome 與值不合規的原因碼，不回任何所有權人的資料。稽核事件 titleholder.create 的 payload 只放所有權人編號、欄位名稱與組織自己或外人，不放姓名、統一編號與代表人',
    },
  },
  'registry.my_titleholder_relations': {
    probe: null,
    reason: '讀取函式：呼叫者是 app.org_id 組織的成員（任一角色），營運者脈絡與非成員被拒（42501）。沒有參數，只回 app.org_id 認領的列（#855 丙段）',
    disclosure: { kind: 'none', reason: '只回自己組織認領的所有權人編號與組織自己或外人，不回姓名、統一編號與代表人' },
  },
  'registry.update_titleholder': {
    probe: (tx, { unitId }) =>
      tx.query('SELECT * FROM registry.update_titleholder($1, $2, $3, $4, $5)', [unitId, 'natural_person', '探測', null, null]),
    reason:
      WRITER_REASON +
      '。不是呼叫者組織認領的、沒有人認領的與不存在的編號，一律回 not_found，三者逐位元相同，所以別的組織探不出某位所有權人存不存在（#463）。探測傳租賃單位 ID（不是所有權人編號），結果與別人的編號相同',
    disclosure: {
      kind: 'none',
      reason: '寫入函式，只回 outcome 與值不合規的原因碼，不回任何所有權人的資料。稽核事件 titleholder.update 的 payload 只放所有權人編號與被修改的欄位名稱，不放姓名、統一編號與代表人',
    },
  },
  'registry.list_titleholders': {
    probe: null,
    reason: READER_REASON + '。清單只取 app.org_id 組織的認領，沒有接收別人能猜的 ID（#463）',
    disclosure: {
      kind: 'none',
      reason:
        '回自己組織認領的所有權人：編號、來源、種類、名稱、統一編號（法人與其他才有）、代表人遮罩姓名、版本號。自然人只有遮罩姓名。不回認領的組織、修改者、時間與併入的紀錄。這裡的統一編號是所有權人的，不是執業主體的，不屬於個資揭露矩陣的統編欄位（執業主體的統編）。不含證號、email 與核對紀錄 ID',
    },
  },
  'registry.get_titleholder': {
    probe: (tx, { unitId }) => tx.query('SELECT * FROM registry.get_titleholder($1)', [unitId]),
    reason: READER_REASON + '。探測傳租賃單位 ID（不是所有權人編號），結果與別人的編號相同（#463）',
    disclosure: {
      kind: 'none',
      reason:
        '回一位所有權人，欄位與 registry.list_titleholders 相同。只有認領它的組織的成員與平台營運者讀得到。這裡的統一編號是所有權人的，不是執業主體的，不屬於個資揭露矩陣的統編欄位。不含證號、email 與核對紀錄 ID',
    },
  },
};

export const titleholdersRls: RlsRegistration = { registryTables, definerOnlyTables, registryFunctions };
