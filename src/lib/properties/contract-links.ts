import type { OrgTx } from '@/lib/pg/with-tx';
import { LEASE_FAMILY_TYPES } from '@/lib/types';

// 物件與合約的接縫（MIL-145，MIL-83 之後的實作）。物件與合約都在 PostgreSQL，
// 所以每個函式用呼叫端的組織交易 `tx` 查，別的組織的不算。
// 前一手讀不到交出去的案件，但單位確實有人占用，物件也不能刪除，所以交出去的經資料庫函式查（0535，#1594），只回真或假。
//
// - 呼叫端：repository 的 removeProperty（刪除或封存）與 createSubletUnit（新增分租單位前的警告）。
// - 封存規則：物件有任何案件就只能封存（ADR-0025 決議 14，租賃案件見 MIL-115）。
//   案件掛在物件上（org.cases.property_id），歷史要保留。
//   執業主體組織建的合約沒有案件（org.contracts.case_id 可為空），合約的外鍵沒有 ON DELETE，
//   所以未掛案件的合約也算，否則刪除會被外鍵擋下。
//
// 刪除物件與同時建立合約的競態（MIL-145 交接提到的孤兒合約）由兩層擋住：
// 1. removeProperty 先 `SELECT ... FOR UPDATE` 鎖住物件列。建合約的交易要對這一列做外鍵檢查，
//    需要共享鎖，會排在刪除之後。
// 2. 合約的複合外鍵 (org_id, property_id) 指向 org.properties。排隊的交易醒來時物件已經不在，
//    INSERT 失敗並回滾。測試見 contract-links.pg.test.ts 與 properties.route.test.ts。

/**
 * 物件有沒有任何案件，不分狀態與類型。有就只能封存，不能刪除（P0-06 AC8）。
 * 沒有案件但有合約（執業主體組織的合約）也算有。
 */
export async function hasCasesForProperty(propertyId: string, tx: OrgTx): Promise<boolean> {
  const { rows } = await tx.query<{ found: boolean }>('SELECT org.property_has_cases($1) AS found', [propertyId]);
  return rows[0].found;
}

/** 台北時間的今天，YYYY-MM-DD。合約日期欄位也是這個格式，字串比較即時間比較。 */
export function taipeiToday(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Taipei' }).format(now);
}

/**
 * 物件有沒有已完成且租期未屆滿的租賃類合約（租賃、包租、轉租，`LEASE_FAMILY_TYPES`）（P0-06 AC4）。租期止日當天仍算未屆滿。
 * 租期止日沒填的已完成合約，無從判斷屆滿，保守視為未屆滿。交給別的組織接手的案件另外判斷，見 isOccupiedAfterHandover。
 */
export async function hasActiveLeaseForProperty(propertyId: string, tx: OrgTx, now: Date = new Date()): Promise<boolean> {
  const today = taipeiToday(now);
  const { rows } = await tx.query<{ end_date: string | null }>(
    `SELECT fields->>'endDate' AS end_date FROM org.contracts
      WHERE property_id = $1 AND status = 'completed' AND contract_type = ANY($2::text[])`,
    [propertyId, [...LEASE_FAMILY_TYPES]],
  );
  return rows.some((row) => !row.end_date || row.end_date >= today) || isOccupiedAfterHandover(propertyId, tx);
}

/**
 * 交給別的組織接手的租賃類案件還占用這個物件：從簽署到結算都算，不看合約進行到哪一步，前一手才看不出接手之後的進度（#1594）。
 * 前一手封存物件時用它提醒「這個單位有人占用」。
 */
export async function isOccupiedAfterHandover(propertyId: string, tx: OrgTx): Promise<boolean> {
  const { rows } = await tx.query<{ occupied: boolean }>('SELECT org.property_occupied_after_handover($1, $2) AS occupied', [propertyId, [...LEASE_FAMILY_TYPES]]);
  return rows[0].occupied;
}
