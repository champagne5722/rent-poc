import { appendAudit } from '../audit';
import type { OrgTx } from '../pg/with-tx';
import { dispatch } from './dispatch';

// 放棄草稿案件的資料函式（MIL-253，事實檔 2.2、G3）。草稿的案件轉成已中止（`aborted`）。
//
// 規則：
// - 轉移重用既有的 `abandon`，不新增轉移。只有草稿能放棄，簽署中要先撤回送簽。
// - 案件下的合約不刪除，也不改狀態：草稿合約仍是草稿，撤回或拒簽留下的合約仍是已撤回或已拒簽。
//   案件進入終態之後，所有寫入動作都回 `case_closed_read_only`，所以這些合約不能再編輯、送簽或刪除。
//   共有人同意書與檔案的保存與清除是別的票。
// - 呼叫端必須先通過 `case.abandon` 的授權。函式不判斷委託是否有效：放棄在委託無效後仍然要能做。
// - 鎖住案件列：同一個案件的兩個併發請求依序進來，第二個讀到已中止，回 `wrong_state`。

export type AbandonCaseResult =
  | { ok: true; state: 'aborted'; stateVersion: number }
  /** 案件不在草稿，或同時有人先放棄了。`state` 是目前的狀態，讓呼叫端選說明文字。 */
  | { ok: false; reason: 'wrong_state'; state: string }
  /** 不是這個組織的案件。授權通過後不會發生，保留給防禦。 */
  | { ok: false; reason: 'not_found' };

export async function abandonCase(
  tx: OrgTx,
  caseId: string,
  input: { actorPartyId: string },
  now: Date = new Date(),
): Promise<AbandonCaseResult> {
  const { rows } = await tx.query<{ state: string; state_version: number }>(
    `SELECT state, state_version FROM org.cases
      WHERE id = $1 AND org_id = current_setting('app.org_id', true)
      FOR UPDATE`,
    [caseId],
  );
  if (rows.length === 0) return { ok: false, reason: 'not_found' };
  if (rows[0].state !== 'draft') return { ok: false, reason: 'wrong_state', state: rows[0].state };

  const result = await dispatch(tx, caseId, { type: 'abandon' }, { now, actor: { partyId: input.actorPartyId }, expectedVersion: rows[0].state_version });
  // 案件在草稿，純函式不會拒絕。拒絕代表程式有誤：丟錯讓整個交易回滾
  if (!result.ok) throw new Error(`案件 ${caseId} 在草稿卻不接受放棄`);

  // payload 只放案件 ID，放棄不收原因，事件裡沒有使用者輸入
  await appendAudit(tx, { action: 'case.abandon', object: { type: 'case', id: caseId }, payload: {} });
  return { ok: true, state: 'aborted', stateVersion: result.stateVersion };
}
