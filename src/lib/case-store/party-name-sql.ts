import { MEMBER_NAME_HIDDEN, MEMBER_NAME_MISSING } from '../member-name-text';

// 案件裡的人顯示成什麼姓名。規則只寫在資料庫的 org.case_member_name（migration 0611），這裡只產生呼叫它的 SQL。
//
// - 主辦組織自己的交易：自己替這一列填的姓名（另存在主辦組織自己的姓名表，只有它自己開的交易讀得到）；
//   沒有填的，取同一件案件合約上那一方的姓名（更正過 email 的沿更正紀錄找回去）；
//   承租人與共同承租人都沒有時是空字串，畫面顯示「未填姓名」。其他關係沒有時是帳號名稱。
// - 別的組織、承租人端（withCaseMemberTx）與接手的組織：自己那一列是自己的帳號名稱；看別人，只有自己簽過、已經完成的合約上
//   寫的姓名，其他情況（含處理修繕、補充點交的工作人員）資料庫回空值，這裡換成「沒有權限看姓名」。主辦組織填的姓名不在他們讀得到的任何一張表，不靠這裡遮。
// - 每一列成員各自回答，所以同一個人有兩種關係時不互相蓋過。手上有成員列時用 CASE_MEMBER_NAME_SQL；
//   只有當事人編號（點交確認、報修、記錄的人）時用 CASE_PARTY_NAME_SQL，有當時的關係與時間就一起給。
// - 印在點交證明上的姓名用 DOCUMENT_MEMBER_NAME_SQL：簽署文件上的姓名簽的人都看得到，來源另有規則。
//
// 讀案件裡任何人的姓名都經過這裡，不得直接取 control.parties.display_name（帳號名稱）。
// `src/lib/case-store/party-name.guard.test.ts` 擋下新增的直接讀取。
// 下面的參數都是 SQL 運算式（欄位名），不是值，不得放使用者輸入。

/** 看得到的姓名，看不到時是空值。只給需要分辨「看不到」的地方用（列表的搜尋與彙總）。 */
export const VISIBLE_MEMBER_NAME_SQL = (memberIdExpr: string): string => `org.case_member_name(${memberIdExpr})`;

/** 一列成員的姓名，看不到時是「沒有權限看姓名」。 */
export const CASE_MEMBER_NAME_SQL = (memberIdExpr: string): string => `coalesce(${VISIBLE_MEMBER_NAME_SQL(memberIdExpr)}, '${MEMBER_NAME_HIDDEN}')`;

/**
 * 印在點交證明上的姓名（org.case_member_document_name）：有已經完成的合約用合約上的，沒有的用主辦組織填的，都沒有是空字串。
 * 只在主辦組織自己的交易有值；簽署文件上的姓名簽的人都看得到，所以只有送簽與它的預覽能用。
 */
export const DOCUMENT_MEMBER_NAME_SQL = (memberIdExpr: string): string => `coalesce(org.case_member_document_name(${memberIdExpr}), '')`;

/** 一筆紀錄上的當事人（確認、報修、記錄的人）的姓名，只給顯示用：看不到時是「沒有權限看姓名」，還沒填時是「未填姓名」。relation 與 at 是這筆紀錄當時的關係與時間。 */
export const CASE_PARTY_NAME_SQL = (caseIdExpr: string, partyIdExpr: string, when: { relation?: string; at?: string } = {}): string =>
  `coalesce(nullif(coalesce(org.case_party_name(${caseIdExpr}, ${partyIdExpr}, ${when.relation ?? 'NULL'}, ${when.at ?? 'NULL'}), '${MEMBER_NAME_HIDDEN}'), ''), '${MEMBER_NAME_MISSING}')`;

/**
 * 登錄入帳的人，一律是他的帳號名稱：登錄者是有帳號的人，案件的出租人讀到的入帳要和主辦組織逐筆相同（#1591）。
 * 只給入帳的登錄者用，不得拿來顯示案件成員。
 */
export const RECORDER_NAME_SQL = (partyIdExpr: string): string => `(SELECT a.display_name FROM control.parties a WHERE a.id = ${partyIdExpr})`;

/**
 * 幾列成員的姓名用「、」串起，依加入順序。沒有填姓名的不列；有看不到的，最後加一次「沒有權限看姓名」。沒有任何可列的是空值。
 * where 是選哪幾列成員的條件，成員列的別名是 m。
 */
export const MEMBER_NAMES_SQL = (where: string): string =>
  `(SELECT nullif(concat_ws('、', string_agg(nullif(x.name, ''), '、' ORDER BY x.id), CASE WHEN bool_or(x.name IS NULL) THEN '${MEMBER_NAME_HIDDEN}' END), '')
      FROM (SELECT m.id, ${VISIBLE_MEMBER_NAME_SQL('m.id')} AS name FROM org.case_members m WHERE ${where}) x)`;
