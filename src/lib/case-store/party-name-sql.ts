// 在一件案件裡，某位當事人顯示成什麼姓名（migration 0611 的 org.case_party_name）。
//
// 順序：這件案件的成員列上填的姓名（最近的一列）。沒有時：
// - 承租人與共同承租人：同一件案件合約欄位裡乙方 email 相同的那一份乙方姓名，再沒有就是空字串。不回帳號名稱：
//   被組織用 email 加進來的人有沒有帳號，不得從姓名看出來。畫面把空字串顯示成「未填姓名」，由主辦組織重新填。
// - 其他人（建約的人、屋主、受託人、執業人員、記錄的人）：帳號名稱。
// 成員列上的姓名是主辦組織替這個人填的，只有讀得到那一列的人讀得到（主辦組織、本人、出租人、委託人、受託人）。
// 讀案件裡任何人的姓名都經過這裡，不得直接取 control.parties.display_name：那一欄是帳號名稱（一律由 email 推導）。
// `src/lib/case-store/party-name.guard.test.ts` 擋下新增的直接讀取。

/** 產生 SQL 片段。參數是 SQL 運算式（欄位名），不是值，不得放使用者輸入。 */
export const CASE_PARTY_NAME_SQL = (caseIdExpr: string, partyIdExpr: string): string => `org.case_party_name(${caseIdExpr}, ${partyIdExpr})`;
