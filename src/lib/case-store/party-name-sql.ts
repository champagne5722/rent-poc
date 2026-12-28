// 在一件案件裡，某位當事人顯示成什麼姓名（migration 0611 的 org.case_party_name）。
//
// 順序：這件案件的成員列上填的姓名（最近的一列）→ 當事人有帳號時的帳號名稱 → 空字串。
// 成員列上的姓名是案件所在的組織替這個人填的，只有看得到那一列的人讀得到（主辦組織、本人、出租人、委託人、受託人）。
// 讀案件裡任何人的姓名都經過這裡，不得直接取 control.parties.display_name：那一欄是帳號名稱，而且每個組織都讀得到整張表。
// `src/lib/case-store/party-name.guard.test.ts` 擋下新增的直接讀取。

/** 產生 SQL 片段。參數是 SQL 運算式（欄位名），不是值，不得放使用者輸入。 */
export const CASE_PARTY_NAME_SQL = (caseIdExpr: string, partyIdExpr: string): string => `org.case_party_name(${caseIdExpr}, ${partyIdExpr})`;
