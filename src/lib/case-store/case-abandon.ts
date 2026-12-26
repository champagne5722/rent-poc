import { appendAudit } from '../audit';
import type { OrgTx } from '../pg/with-tx';
import { abandonBlocker } from '../cases';
import { dispatch, loadCaseSnapshot } from './dispatch';
import { getCase } from './repository';

// 放棄草稿或簽署中案件的資料函式（MIL-253，事實檔 2.2、G3）。案件轉成已放棄（`aborted`）。
//
// 規則：
// - 轉移重用既有的 `abandon`。案件的任何一份合約或附件二在簽署中時不能放棄，要先撤回；不只看案件目前的那一份（#1664、#1667）。
//   沒有合約或附件二在簽署中時，草稿能放棄。簽署中的案件，沒有文件在簽而且必要項目沒有全部完成時也能放棄（#855）：
//   例如包租契約書已完成，附件二被出租人拒簽。條件在純函式 `abandonBlocker`。
// - 案件有任何一份契約已由雙方簽完時（草稿的案件也一樣，#1276），放棄前業者必須確認雙方已同意終止這份契約，並寫原因。平台只記錄，不判斷法律效果：
//   已成立的契約不因平台的操作失效（民法第 153 條第 1 項），終止要由雙方合意或依契約約定。
// - 案件下的合約不刪除，也不改狀態：草稿合約仍是草稿，撤回或拒簽留下的合約仍是已撤回或已拒簽。
//   案件進入終態之後，所有寫入動作都回 `case_closed_read_only`，所以這些合約不能再編輯、送簽或刪除。
//   共有人同意書與檔案的保存與清除是別的票。
// - 呼叫端必須先通過 `case.abandon` 的授權。函式不判斷委託是否有效：放棄在委託無效後仍然要能做。
// - 鎖住案件列：同一個案件的兩個併發請求依序進來，第二個讀到已放棄，回 `wrong_state`。

export type AbandonCaseResult =
  | { ok: true; state: 'aborted'; stateVersion: number }
  /** 案件不在草稿或簽署中，例如同時有人先放棄了。`state` 是目前的狀態，讓呼叫端選說明文字。 */
  | { ok: false; reason: 'wrong_state'; state: string }
  /** 還有文件在簽署中，要先撤回。 */
  | { ok: false; reason: 'document_in_signing' }
  /** 契約已簽完，要確認雙方已同意終止並寫原因。 */
  | { ok: false; reason: 'completed_contract_needs_agreement' }
  /** 不是這個組織的案件。授權通過後不會發生，保留給防禦。 */
  | { ok: false; reason: 'not_found' };

export async function abandonCase(
  tx: OrgTx,
  caseId: string,
  input: { actorPartyId: string; reason?: string | null; contractEndedByAgreement?: boolean },
  now: Date = new Date(),
): Promise<AbandonCaseResult> {
  const { rows } = await tx.query<{ state: string; state_version: number }>(
    `SELECT state, state_version FROM org.cases
      WHERE id = $1 AND org_id = current_setting('app.org_id', true)
      FOR UPDATE`,
    [caseId],
  );
  if (rows.length === 0) return { ok: false, reason: 'not_found' };
  const choice = { reason: input.reason ?? null, contractEndedByAgreement: input.contractEndedByAgreement === true };
  const blocker = abandonBlocker(await loadCaseSnapshot(tx, (await getCase(tx, caseId))!), choice);
  if (blocker === 'wrong_state') return { ok: false, reason: blocker, state: rows[0].state };
  if (blocker !== null) return { ok: false, reason: blocker };

  const result = await dispatch(tx, caseId, { type: 'abandon', ...choice }, { now, actor: { partyId: input.actorPartyId }, expectedVersion: rows[0].state_version });
  // 條件已檢查，純函式不會拒絕。拒絕代表程式有誤：丟錯讓整個交易回滾
  if (!result.ok) throw new Error(`案件 ${caseId} 符合條件卻不接受放棄`);

  // payload 不放原因：原因是使用者輸入，canonical 刪不掉（ADR-0019 決議 5），只在案件事件
  await appendAudit(tx, { action: 'case.abandon', object: { type: 'case', id: caseId }, payload: { from_state: rows[0].state, contract_ended_by_agreement: choice.contractEndedByAgreement } });
  return { ok: true, state: 'aborted', stateVersion: result.stateVersion };
}
