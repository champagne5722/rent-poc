// 案件成員列「現在算不算數」的 SQL 片段（migration 0610）。
//
// 靠在職身分才有的成員列（自管租賃與轉租的出租人、受託人、包租案件的承租人、簽章席位、沒有來源申請的包租案件的出租人），
// 當事人離開所靠的組織之後不算數。規則只在資料庫的 org.case_member_staff_org 一處，讀取政策與應用程式都經 org.case_member_live 問它。
// 應用程式查「某個人在這件案件是什麼關係」時不得只看期間，必須帶上這個條件，否則和讀取政策的判斷會不一致
// （例如同一個人另有一種還有效的關係、或交易已經切到案件所在的組織時，不算數的列仍讀得到）。
// src/lib/case-store/member-relations.guard.test.ts 會擋下沒有帶條件的查詢。

/**
 * 這一列成員資格現在算不算數。`alias` 是 org.case_members 在查詢裡的別名。
 * 預設握住靠到的成員資格到交易結束。`hold: false` 只問不握，給已經鎖了案件或稽核鏈的交易用（成員資格的鎖排在最前面，之後再等可能互等）；
 * 不握時，回答之後移除仍可能成立，所以呼叫端必須在真正把資料交出去之前再問一次。
 */
export const memberLiveSql = (alias: string, options: { hold?: boolean } = {}): string =>
  `org.case_member_live(${alias}.org_id, ${alias}.id${options.hold === false ? ', false' : ''})`;

/**
 * 一個當事人在一件案件現在有效、而且算數的關係。參數：$1 案件、$2 當事人。
 * 時間用資料庫的 now()，與讀取政策同一個時鐘。讀得到哪些列仍由交易的讀取政策決定。
 */
export const LIVE_RELATIONS_OF_PARTY_SQL = `SELECT DISTINCT m.relation
  FROM org.case_members m
 WHERE m.case_id = $1 AND m.party_id = $2 AND m.valid_period @> now() AND ${memberLiveSql('m')}`;

/**
 * 目前身分（交易的 app.party_id）在一件案件現在有效、而且算數的關係，一列一種。參數：$1 案件。
 * 就是讀取政策用的 org.case_relations_of_current_party。看不到的案件、不是成員、交易沒有帶當事人時是零列。
 */
export const LIVE_RELATIONS_OF_CURRENT_PARTY_SQL = `SELECT unnest(org.case_relations_of_current_party($1)) AS relation`;
