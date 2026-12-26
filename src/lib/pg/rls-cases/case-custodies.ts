// 經手紀錄（#1592，規格 #1584，migration 0530）與案件資料的版本紀錄（#1593，migration 0532）。每件案件從哪天起由哪個組織經手。
// 表掛組織 RLS（org_isolation、handler_read），但 app_rw 沒有任何直接權限：第一筆由 org.cases 的觸發器寫，
// 讀只經 org.handled_case_org（這個組織今天是不是經手方）與同時鎖住那一筆的 org.lock_handled_case（0535）。所以登記 orgDefinerOnlyTables，不登記 orgTables。
// 列的隔離、期間連續與只增不改由 src/lib/case-store/case-custodies-suite.ts 驗證，版本紀錄由 src/lib/case-custody-record/boundary-suite.ts 驗證。
import type { OrgDefinerOnlyTable, RlsRegistration } from './types';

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

export const caseCustodiesRls: RlsRegistration = { orgDefinerOnlyTables };
