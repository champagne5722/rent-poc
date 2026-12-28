// 經手紀錄（#1592，規格 #1584，migration 0530）與案件資料的版本紀錄（#1593，migration 0532）。每件案件從哪天起由哪個組織經手。
// 表掛組織 RLS（org_isolation、handler_read），但 app_rw 沒有任何直接權限：第一筆由 org.cases 的觸發器寫，
// 讀只經 org.handled_case_org（這個組織今天是不是經手方）與同時鎖住那一筆的 org.lock_handled_case（0535）。所以登記 orgDefinerOnlyTables，不登記 orgTables。
// 列的隔離、期間連續與只增不改由 src/lib/case-store/case-custodies-suite.ts 驗證，版本紀錄由 src/lib/case-custody-record/boundary-suite.ts 驗證。
import type { ControlTableException, DefinerOnlyTable, OrgDefinerOnlyTable, RegistryFunctionCase, RegistryTableCase, RlsRegistration } from './types';

const orgDefinerOnlyTables: Record<string, OrgDefinerOnlyTable> = {
  'org.case_custodies': {
    reason:
      '經手紀錄：哪個組織從哪天到哪天經手這件案件（#1592）。app_rw 沒有任何權限。建立案件的觸發器寫第一筆，判斷只經 org.handled_case_org 與 org.lock_handled_case，它們只回答呼叫者自己的組織今天是不是經手方',
  },
  'org.case_record_versions': {
    reason:
      '案件資料的版本紀錄：每一列每次新增、修改、刪除時的內容（#1593）。app_rw 沒有任何權限。只有觸發器 org.capture_case_record 寫，讀只經 org.handled_case_record、org.handed_over_cases 與 org.earlier_record_has_photo（只回是或否），前兩個只回答呼叫者自己的組織經手過、今天不再經手的案件，內容停在迄日',
  },
};

const BASELINE_PURPOSE = '換手上線時已經無效的委託管理案件與上線的時間（#1594，migration 0575）：它們的經手起日是上線當下，不回填到上線之前。只有 migration 寫入';
const MARKS_PURPOSE = '每家業者「今天查過有沒有到期的換手」的記號（#1594，migration 0575）：只有組織編號、日期與交易編號的下限，是省查詢的捷徑，不是事實的來源';
const CHANGES_PURPOSE = '會讓「有沒有到期的換手」改變的事（委託管理案件的狀態或期間改了、換手的開關動過）各記一筆（#1594，migration 0575）：只有組織編號、交易編號與時間';
const registryTables: Record<string, RegistryTableCase> = {
  'registry.handover_baseline': { purpose: BASELINE_PURPOSE },
  'registry.handover_marks': { purpose: MARKS_PURPOSE },
  'registry.handover_changes': { purpose: CHANGES_PURPOSE },
};
const definerOnlyTables: Record<string, DefinerOnlyTable> = {
  'registry.handover_baseline': { reason: `${BASELINE_PURPOSE}。app_rw 沒有任何權限，只經 registry.hand_over_ended_mandate 讀，它只用來算起日，不回傳` },
  'registry.handover_marks': { reason: `${MARKS_PURPOSE}。app_rw 沒有任何權限，只有 registry.settle_org 讀寫，不回傳內容` },
  'registry.handover_changes': { reason: `${CHANGES_PURPOSE}。app_rw 沒有任何權限，只有觸發器寫入、registry.settle_org 讀與清除，不回傳內容` },
};

const NO_OBJECT_ID = '參數不是物件或租賃單位的 ID，沒有「A 組織的物件」可探測。換手的條件與隔離在 src/lib/case-store/handover-*.test.ts 與 src/app/api/cases/mandate-ended-handover.route.test.ts';

/** 委託結束後的換手（#1594，migration 0570，ADR-0124）。 */
const registryFunctions: Record<string, RegistryFunctionCase> = {
  'registry.hand_over_ended_mandate': {
    probe: null,
    reason: `參數是委託管理案件 ID。必須在業者組織的脈絡內呼叫，只處理呼叫者組織自己的、已終止、已到期或期間已過的委託。別的組織的案件與不存在的案件都回 0，什麼都不寫。交給誰由函式從申請判斷，呼叫端不能指定。${NO_OBJECT_ID}`,
    disclosure: {
      kind: 'none',
      reason: '寫入函式。只回換手的件數。對屋主與業者的組織各寫一則站內通知，內容只有起日與件數，不含承租人與地址',
    },
  },
  'registry.settle_handovers': {
    probe: null,
    reason: `不收任何參數。交易開始時由 withTx 呼叫（#1594，0575）：把呼叫者的組織自己放著的、它委託出去的，或呼叫者有成員身分的案件，經手紀錄補到和委託的事實一致。條件全部由資料庫判斷，呼叫端不能指定交給誰。沒有新版程式的記號（app.handover_line）時什麼都不做。${NO_OBJECT_ID}，以及 src/app/api/cases/handover-without-timer.route.test.ts`,
    disclosure: { kind: 'none', reason: '寫入函式。只回換手與換回的件數，不回是哪些案件、哪些組織。通知的內容同 registry.hand_over_ended_mandate' },
  },
  'registry.reconcile_case_handlers': {
    probe: null,
    reason: `參數是時間與委託管理案件 ID（可以是空的），只對帳呼叫者組織自己的案件；帶別的組織的委託案件 ID 時對不到任何標的，什麼都不做。沒有組織脈絡與營運者脈絡 42501。${NO_OBJECT_ID}`,
    disclosure: { kind: 'none', reason: '寫入函式。只回換手與換回的件數。通知的內容同 registry.hand_over_ended_mandate' },
  },
  'registry.case_without_successor': {
    probe: null,
    reason: `參數是案件 ID，只看呼叫者組織自己的代管租賃案件。別的組織的、已交出去的與不存在的案件都回 false。${NO_OBJECT_ID}`,
    disclosure: { kind: 'none', reason: '只回是或否：這件案件的屋主是不是使用代辦帳號（0575 起只剩這一種情況有出口）。不回屋主是誰' },
  },
  'registry.lock_brokered_case': {
    probe: null,
    reason: `參數是租賃案件 ID。不是呼叫者組織居間的草稿租約時什麼都不鎖，也不說原因。${NO_OBJECT_ID}`,
    disclosure: { kind: 'none', reason: '只上鎖，沒有回傳值' },
  },
};

const controlTables: Record<string, ControlTableException> = {
  'control.switches': {
    reason:
      '出事時不必還原程式就能停下的開關（#1594，migration 0570）：handover:mandate_ended 關掉委託結束的換手，timer:<名稱> 關掉一個計時器。' +
      '沒有列就是開著。只有名稱、開關與時間，沒有組織與個人資料。app_rw 只能讀（control.switch_on 與 scan-timers），' +
      '只有資料表擁有者能改（npm run db:handover）',
    appRw: ['SELECT'],
  },
};

export const caseCustodiesRls: RlsRegistration = { orgDefinerOnlyTables, registryTables, definerOnlyTables, registryFunctions, controlTables };
