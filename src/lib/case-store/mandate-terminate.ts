import { appendAudit } from '../audit';
import type { OrgTx } from '../pg/with-tx';
import { dispatch } from './dispatch';

// 終止委託管理的資料函式（MIL-245，事實檔 3.1 到 3.3）。主辦組織的管理員與委託人共用同一個函式，差別只在交易：
// 管理員走 `inOrgTxAs`，委託人走 `withCaseMemberTx`（委託人是屋主組織的成員，寫的是業者組織的案件）。
//
// 規則：
// - 終止沿用 `dispatch(terminate_mandate)`，收尾由 `dispatch` 在同一個交易呼叫 `endMandate`：
//   關閉受託人在連結案件的成員有效期，通知屋主。這裡不另寫一套收尾。
// - 終止立刻生效，沒有終止日。平台只記錄終止，不判斷終止的事由合不合法。
// - 原因（`reason`）會寫進案件事件而且刪不掉，route 限 1 到 200 字。稽核事件不放原因。
//   欄位規則在純檔 `src/lib/mandate-terminate-rules.ts`，畫面段的表單共用。
// - 呼叫端必須先通過 `mandate.terminate` 的授權。委託人的交易（`CaseMemberTx`）寫入的組織脈絡是案件所在的組織，
//   所以呼叫端必須傳 `tx.caseId`，不接受別的案件 ID。

/** 誰終止的：受託人的管理員（`host_org`）或委託人（`mandator`）。只進稽核事件。 */
export type TerminatedBy = 'host_org' | 'mandator';

export type TerminateMandateResult =
  | { ok: true; state: 'terminated'; stateVersion: number }
  /** 案件不在生效中，或同時有人先終止了（版本衝突之外的拒絕）。 */
  | { ok: false; reason: 'wrong_state' }
  /** 不是這個組織的委託管理案件。授權通過後不會發生，保留給防禦。 */
  | { ok: false; reason: 'not_found' };

export async function terminateMandate(
  tx: OrgTx,
  caseId: string,
  input: { reason: string; actorPartyId: string; by: TerminatedBy },
  now: Date = new Date(),
): Promise<TerminateMandateResult> {
  // 只認目前組織自己的委託管理或委託租賃案件。委託人的交易能看到整個案件組織，所以這裡再檢查一次
  const { rows } = await tx.query<{ state: string }>(
    `SELECT state FROM org.cases WHERE id = $1 AND case_kind IN ('management', 'letting_mandate') AND org_id = current_setting('app.org_id', true)`,
    [caseId],
  );
  if (rows.length === 0) return { ok: false, reason: 'not_found' };
  // 不在生效中：不寫 input_rejected 事件，案件什麼都不變
  if (rows[0].state !== 'active') return { ok: false, reason: 'wrong_state' };

  const result = await dispatch(tx, caseId, { type: 'terminate_mandate', reason: input.reason }, { now, actor: { partyId: input.actorPartyId } });
  if (!result.ok) return { ok: false, reason: 'wrong_state' };

  // payload 只放案件 ID 與終止方。原因文字是使用者輸入，canonical 刪不掉（ADR-0019 決議 5）
  await appendAudit(tx, {
    action: 'case.mandate_terminate',
    object: { type: 'case', id: caseId },
    payload: { by: input.by },
  });
  return { ok: true, state: 'terminated', stateVersion: result.stateVersion };
}
