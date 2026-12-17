import type { CaseCode } from './codes';
import { CASES, type CaseRec } from './cases';

// 建立順序（依賴關係）。之後把示範資料寫進資料庫的程式照這個順序做；每一步只依賴排在它前面的步驟。
// 規格 0 的通則：全部走正式的寫入函式；合約必須先寫內容，再改狀態（#461 確認第 9 點）。

export const BUILD_STEP_KEYS = [
  'platform_operators', // 營運端帳號與部門角色
  'accounts', // 使用者帳號（含代辦帳號）
  'organizations', // 組織；個人型態另記商號
  'memberships', // 組織成員與角色，含唯讀的跨組織帳號
  'practice_credentials', // 業別、證書、任職的核對（含一筆待核對的任職）
  'parties', // 所有權人與關係人（遮罩姓名、法人、信託受託人、外部所有權人）
  'properties', // 登錄申請、謄本；RA-19 停在審核中、RA-20 停在退回補件
  'ownership_review', // 營運者判定，物件才成立；RE-04 的紙本同意書與法定代理證明留在待核對
  'rental_units', // 租賃單位
  'holdings', // 持有關係：單獨、分別共有、公同共有（繼承）、信託、法定代理
  'movable_catalog', // 動產類別與種類（平台預設與組織自訂，含停用）
  'movables', // 動產：拆分、汰換、退場、歸屬待確認
  'requests', // 委託管理與住宅包租申請；代辦申請
  'cases_upstream', // 委託管理、包租、委託租賃案件（租賃與轉租建在它們之下）
  'listings', // 刊登；經紀業者的刊登指定經紀人，資格讀委託租賃案件
  'inquiries', // 詢問
  'cases_downstream', // 租賃與轉租案件（含從詢問擬約、居間）
  'case_links', // 前提關係：managed_under、sublet_under、brokered_under
  'case_consents', // 共有人同意、紙本副流程、法定代理
  'contracts_content', // 合約先寫內容與文件項目
  'contracts_state', // 再改狀態：送簽、簽署、完成、拒簽後複製
  'listing_auto_delist', // 租賃案件送簽、委託租賃到期時的自動下架
  'handovers', // 入住與退租點交
  'repairs', // 修繕紀錄
  'ledger', // 應收期別、代收交付、押金台帳與結算
] as const;
export type BuildStepKey = (typeof BUILD_STEP_KEYS)[number];

export interface BuildStep {
  key: BuildStepKey;
  needs: readonly BuildStepKey[];
}

export const BUILD_ORDER: readonly BuildStep[] = [
  { key: 'platform_operators', needs: [] },
  { key: 'accounts', needs: [] },
  { key: 'organizations', needs: ['accounts'] },
  { key: 'memberships', needs: ['accounts', 'organizations'] },
  { key: 'practice_credentials', needs: ['memberships', 'platform_operators'] },
  { key: 'parties', needs: ['organizations'] },
  { key: 'properties', needs: ['organizations', 'parties'] },
  { key: 'ownership_review', needs: ['properties', 'platform_operators'] },
  { key: 'rental_units', needs: ['ownership_review'] },
  { key: 'holdings', needs: ['rental_units', 'parties'] },
  { key: 'movable_catalog', needs: ['organizations'] },
  { key: 'movables', needs: ['movable_catalog', 'rental_units', 'holdings'] },
  { key: 'requests', needs: ['rental_units', 'practice_credentials'] },
  { key: 'cases_upstream', needs: ['requests', 'rental_units', 'holdings', 'practice_credentials'] },
  { key: 'listings', needs: ['cases_upstream', 'movables'] },
  { key: 'inquiries', needs: ['listings'] },
  { key: 'cases_downstream', needs: ['cases_upstream', 'inquiries'] },
  { key: 'case_links', needs: ['cases_downstream'] },
  { key: 'case_consents', needs: ['cases_downstream', 'holdings'] },
  { key: 'contracts_content', needs: ['case_links', 'movables'] },
  { key: 'contracts_state', needs: ['contracts_content', 'case_consents'] },
  { key: 'listing_auto_delist', needs: ['contracts_state', 'listings'] },
  { key: 'handovers', needs: ['contracts_state'] },
  { key: 'repairs', needs: ['handovers', 'movables'] },
  { key: 'ledger', needs: ['handovers'] },
];

/** 回傳依賴有環或指向不存在步驟時丟例外；否則回傳依 needs 排好的順序。 */
export function resolveBuildOrder(steps: readonly BuildStep[] = BUILD_ORDER): BuildStepKey[] {
  const byKey = new Map(steps.map((step) => [step.key, step] as const));
  const done = new Set<BuildStepKey>();
  const visiting = new Set<BuildStepKey>();
  const out: BuildStepKey[] = [];
  const visit = (key: BuildStepKey): void => {
    if (done.has(key)) return;
    if (visiting.has(key)) throw new Error(`建立順序有環：${key}`);
    const step = byKey.get(key);
    if (!step) throw new Error(`建立順序缺少步驟：${key}`);
    visiting.add(key);
    for (const need of step.needs) visit(need);
    visiting.delete(key);
    done.add(key);
    out.push(key);
  };
  for (const step of steps) visit(step.key);
  return out;
}

/** 案件所屬的建立步驟：租賃與轉租在下游，其餘在上游。 */
export function caseBuildStep(kind: CaseRec['kind']): 'cases_upstream' | 'cases_downstream' {
  return kind === 'lease' || kind === 'sublease' ? 'cases_downstream' : 'cases_upstream';
}

/** 同一步驟內的案件建立順序：前提案件先於被擋住的案件；同層照規格的列序。 */
export function orderCasesForCreation(cases: readonly CaseRec[] = CASES): CaseCode[] {
  const byCode = new Map(cases.map((c) => [c.code, c] as const));
  const done = new Set<CaseCode>();
  const visiting = new Set<CaseCode>();
  const out: CaseCode[] = [];
  const visit = (code: CaseCode): void => {
    if (done.has(code)) return;
    if (visiting.has(code)) throw new Error(`案件前提關係有環：${code}`);
    const c = byCode.get(code);
    if (!c) throw new Error(`案件不存在：${code}`);
    visiting.add(code);
    for (const link of c.links) visit(link.prerequisite);
    visiting.delete(code);
    done.add(code);
    out.push(code);
  };
  for (const c of cases) visit(c.code);
  return out;
}
