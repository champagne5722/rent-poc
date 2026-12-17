import { taiwanDate } from '../cases';
import { masterLeaseTermEnded } from '../master-lease-validity/rules';
import type { OrgTx } from '../pg/with-tx';

// 屋主記錄包租案件結束的判斷（MIL-257）。`releaseCase` 與案件詳情的載入旗標共用這一個函式，畫面與 route 的規則不會分岔。
//
// 條件（全部成立才放行）：
// 1. 案件是這個組織的包租案件，狀態在生效中、退租中或結算中。
// 2. 案件來自已接受的申請（`source_request_id` 不是空值）。沒有來源申請的舊案件，`lessor` 是業者自己的人員，不是屋主。
// 3. 包租租期的最後一天（`org.cases.term_end`）已經過了。沒填租期視為未過。台北日期由傳入的 `now` 算出，不用資料庫的 `now()`。
// 4. 這個物件沒有進行中的轉租案件。
//
// 呼叫端必須在已切到案件所在組織的交易內呼叫（組織交易，或 `withCaseMemberTx` 的 fn 內）。授權前的 party 脈絡讀不到
// 舊的轉租案件（沒有 owner 成員），會讓判斷變成放行。查詢一律限定 `org_id`，只回原因碼，不回轉租案件的任何資料。
// 判斷依據在業者自己的表：業者改它只會讓屋主多一道擋，或讓屋主結束自己的案件，屋主不會因此取得別人的資料。

/** 包租案件允許屋主記錄結束的狀態。 */
export const MASTER_LEASE_RELEASE_STATES = ['active', 'move_out', 'settling'] as const;

/** 判斷結果。`ok` 是放行，其他是擋下的原因碼。 */
export type MasterLeaseReleaseCheck =
  | 'ok'
  /** 不是這個組織的包租案件。 */
  | 'not_found'
  /** 案件不在生效中、退租中、結算中。 */
  | 'wrong_state'
  /** 沒有來源申請的舊案件：`lessor` 不是屋主。對外與案件不存在相同。 */
  | 'no_source_request'
  /** 租期還沒過，或沒填租期。 */
  | 'term_not_ended'
  /** 這個物件有進行中的轉租案件。 */
  | 'sublease_in_progress';

/**
 * 這個物件有沒有進行中的轉租案件。進行中是「不是已結案、不是已放棄」的轉租案件：
 * 連到這個包租案件的轉租案件，加上沒有連到任何包租案件、同一個租賃單位的舊轉租案件（保守，算進行中）。
 * 只回有或沒有，不回案件 ID 與數量。要改「進行中」的定義時只改這一處。
 */
export async function hasSubleaseInProgress(tx: OrgTx, masterLeaseCaseId: string): Promise<boolean> {
  const { rows } = await tx.query(
    `SELECT 1 FROM org.cases s
      WHERE s.org_id = current_setting('app.org_id', true)
        AND s.case_kind = 'sublease'
        AND s.state NOT IN ('closed', 'aborted')
        AND (org.case_prerequisite_id(s.org_id, s.id, 'sublet_under') = $1
             OR (org.case_prerequisite_id(s.org_id, s.id, 'sublet_under') IS NULL
                 AND s.rental_unit_id IS NOT DISTINCT FROM
                     (SELECT m.rental_unit_id FROM org.cases m WHERE m.id = $1 AND m.org_id = current_setting('app.org_id', true))))
      LIMIT 1`,
    [masterLeaseCaseId],
  );
  return rows.length > 0;
}

export async function masterLeaseReleasable(tx: OrgTx, caseId: string, now: Date): Promise<MasterLeaseReleaseCheck> {
  const { rows } = await tx.query<{ state: string; has_source_request: boolean; term_end: string | null }>(
    `SELECT state, source_request_id IS NOT NULL AS has_source_request, to_char(term_end, 'YYYY-MM-DD') AS term_end
       FROM org.cases
      WHERE id = $1 AND org_id = current_setting('app.org_id', true)
        AND case_kind = 'master_lease'`,
    [caseId],
  );
  const row = rows[0];
  if (!row) return 'not_found';
  if (!(MASTER_LEASE_RELEASE_STATES as readonly string[]).includes(row.state)) return 'wrong_state';
  if (!row.has_source_request) return 'no_source_request';
  if (!masterLeaseTermEnded(row.term_end, taiwanDate(now))) return 'term_not_ended';
  if (await hasSubleaseInProgress(tx, caseId)) return 'sublease_in_progress';
  return 'ok';
}
