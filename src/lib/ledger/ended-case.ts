import { TERMINAL_CASE_STATES } from '../access/actions';
import { currentRenewalOf } from '../case-store/renewal';
import type { OrgTx } from '../pg/with-tx';

// 案件已結束、不能再登錄入帳時，告訴使用者這筆錢要記到哪裡（#1781）。登錄的 route 與帳務頁共用同一份說法。
// 平台只記錄款項，不經手款項；結案後沒有重開案件的功能，所以這份租約剩下的款項只能在系統外處理。

export interface EndedCaseNotice {
  message: string;
  /** 續約後還沒結束的那一件案件。畫面用它放連結。 */
  renewalCaseId: string | null;
}

const ENDED = '這件案件已結束，不能再登錄入帳。';
const LEFTOVER = '這份租約還沒結清的款項，請在系統外處理並留存憑證。';

/**
 * 目前的組織經手、而且已經結束的案件才有值。沒有結束、讀不到，或呼叫者只是案件成員（案件在別的組織）時回 null，
 * 呼叫端必須回和案件不存在相同的回應。
 */
export async function endedCaseNotice(tx: OrgTx, caseId: string): Promise<EndedCaseNotice | null> {
  const { rows } = await tx.query<{ state: string }>(`SELECT state FROM org.cases WHERE id = $1 AND org_id = current_setting('app.org_id', true)`, [caseId]);
  if (!(TERMINAL_CASE_STATES as readonly string[]).includes(rows[0]?.state)) return null;
  const renewal = await currentRenewalOf(tx, caseId);
  if (!renewal) return { message: `${ENDED}屬於另一份租約的錢，請到那一件案件登錄；${LEFTOVER}`, renewalCaseId: null };
  const where =
    renewal.state === 'draft' || renewal.state === 'signing'
      ? '續約案件還沒生效，續約後的租金與押金，等它生效後在那裡登錄；'
      : '續約後的租金與押金，請到續約案件登錄；';
  return { message: `${ENDED}${where}${LEFTOVER}`, renewalCaseId: renewal.caseId };
}
