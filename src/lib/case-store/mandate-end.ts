import { appendAudit } from '../audit';
import type { OrgTx } from '../pg/with-tx';
import { newUlid } from '../pg/ulid';
import { closeMemberPeriod } from './repository';

// 委託管理案件終止或到期後的收尾（MIL-212 資料段二，ADR-0023 決議 4，P0-11 AC5）。
// 案件模組的純函式在案件轉 `terminated` 或 `expired` 時回 outbox 任務：`close_mandatary_valid_period` 與 `notify_mandator_handover`。
// `dispatch()` 在同一個交易呼叫這裡處理它們，所以不論是屋主終止、計時器到期還是移交生效，收尾都只有一個入口。
//
// 做兩件事：
//   1. 關閉受託人在連結的租賃案件的成員有效期（`mandatary` 關係）。連結是 `org.case_links` 的 `managed_under`。
//      受託人之後的代操作也被擋下：委託管理案件不在生效中，`registry.on_behalf_mandate` 回零列，authorize() 回 `no_mandate_link`。
//   2. 站內通知屋主「委託管理已結束」，本文指向「結束此案件」。由資料庫函式 `registry.notify_mandate_ended` 寫進屋主組織，
//      同一個案件只通知一次。沒有來源申請的案件（紙本核對，MIL-207）沒有屋主組織可通知，回 `not_found`，略過。
// 不做移交包。

export interface MandateEndResult {
  closedMembers: number;
  notified: 'notified' | 'already_notified' | 'skipped';
}

/** 關閉受託人（`mandatary`）在連結的租賃案件的成員有效期。回關閉的列數。只看目前組織自己的案件。 */
export async function closeMandataryMembers(tx: OrgTx, mandateCaseId: string): Promise<number> {
  const { rows } = await tx.query<{ id: string }>(
    `SELECT m.id FROM org.case_members m
       JOIN org.cases k ON k.org_id = m.org_id AND k.id = m.case_id
      WHERE k.org_id = current_setting('app.org_id', true)
        AND k.case_kind <> 'management' AND org.case_prerequisite_id(k.org_id, k.id, 'managed_under') = $1
        AND m.relation = 'mandatary' AND upper_inf(m.valid_period)
      ORDER BY m.id`,
    [mandateCaseId],
  );
  for (const row of rows) await closeMemberPeriod(tx, row.id);
  return rows.length;
}

/** 通知屋主委託管理已結束。案件必須已是 terminated 或 expired（鏡像）。 */
async function notifyMandator(tx: OrgTx, mandateCaseId: string): Promise<MandateEndResult['notified']> {
  const { rows } = await tx.query<{ outcome: string }>('SELECT outcome FROM registry.notify_mandate_ended($1, $2)', [mandateCaseId, newUlid()]);
  const outcome = rows[0]?.outcome;
  if (outcome === 'notified' || outcome === 'already_notified') return outcome;
  return 'skipped';
}

/**
 * 委託管理案件結束的收尾。呼叫端是 `dispatch()`，案件狀態已在同一個交易轉成 terminated 或 expired。
 * @param notifyMandator 是否通知屋主。移交生效時屋主已在移交中，不再提示。
 */
export async function endMandate(tx: OrgTx, mandateCaseId: string, options: { notifyMandator: boolean }): Promise<MandateEndResult> {
  const closedMembers = await closeMandataryMembers(tx, mandateCaseId);
  const notified = options.notifyMandator ? await notifyMandator(tx, mandateCaseId) : 'skipped';
  // payload 只放案件 ID、數量與結果，不放姓名與內容
  await appendAudit(tx, {
    action: 'case.mandate_end',
    object: { type: 'case', id: mandateCaseId },
    payload: { closedMembers, notified },
  });
  return { closedMembers, notified };
}
