// 經手紀錄（#1592，規格 #1584，migration 0530）。每件案件從哪天起由哪個組織經手。
// 表掛組織 RLS（org_isolation、handler_read），但 app_rw 沒有任何直接權限：第一筆由 org.cases 的觸發器寫，
// 讀只經 org.handled_case_org（這個組織今天是不是經手方）。所以登記 orgDefinerOnlyTables，不登記 orgTables。
// 列的隔離、期間連續與只增不改由 src/lib/case-store/case-custodies-suite.ts 驗證。
import type { OrgDefinerOnlyTable, RlsRegistration } from './types';

const orgDefinerOnlyTables: Record<string, OrgDefinerOnlyTable> = {
  'org.case_custodies': {
    reason:
      '經手紀錄：哪個組織從哪天到哪天經手這件案件（#1592）。app_rw 沒有任何權限。建立案件的觸發器寫第一筆，判斷只經 org.handled_case_org，它只回答呼叫者自己的組織今天是不是經手方',
  },
};

export const caseCustodiesRls: RlsRegistration = { orgDefinerOnlyTables };
