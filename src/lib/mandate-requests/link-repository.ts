import { appendAudit } from '../audit';
import type { OrgTx } from '../pg/with-tx';

// 申請與案件的連結的資料存取（MIL-239）。給 MIL-211（包租合約）與 MIL-212（委託管理合約）的接點。
// 每個資料庫函式的政策（誰能呼叫、回什麼、寫進誰的鏈、為什麼）寫在 migration 0085_request_grants_and_cases 的函式註解。
// 時間由呼叫端傳入，這裡不呼叫 new Date()。資料庫要求時間在它的時間前後 5 分鐘內。
// 稽核事件寫在呼叫者（業者）組織自己的鏈，payload 只放 ID，不放姓名與 email。

/** 委託人：屋主送出申請時的呼叫者。 */
export interface RequestPrincipal {
  partyId: string;
  displayName: string;
  email: string;
}

/**
 * 業者讀委託人的 party ID、姓名與 email（spec「業者看得到的內容」）。只在申請現在有效時回傳。
 * 申請不存在、不是呼叫者組織的、尚未接受、已結束、已失效、屋主賣掉所有房子、舊的申請沒有記錄送出者，一律回 null，彼此不可區分。
 * 只回送出者這一個人的三項，不回屋主組織與組織的其他成員。
 * 有回傳時，同交易寫稽核事件 request.principal_read（payload 是空的）。
 *
 * 建案時的用法：包租案件由 `createLeaseCase` 自己呼叫它，把 `partyId` 記成案件的出租人（MIL-211）。呼叫端不傳屋主的 party。
 * 呼叫這個函式之前，屋主送出申請時必須已經看過告知 `request_principal_sharing`（src/lib/consent/notices.ts）。
 */
export async function readRequestPrincipal(tx: OrgTx, requestId: string): Promise<RequestPrincipal | null> {
  const { rows } = await tx.query<{ party_id: string; display_name: string; email: string }>('SELECT * FROM registry.request_principal($1)', [requestId]);
  const row = rows[0];
  if (!row) return null;
  await appendAudit(tx, { action: 'request.principal_read', object: { type: 'mandate_request', id: requestId }, payload: {} });
  return { partyId: row.party_id, displayName: row.display_name, email: row.email };
}

export type MarkContractSentOutcome =
  | 'marked'
  /** 已經標記過，值沒有改。重複呼叫不是錯誤。 */
  | 'already_marked'
  /** 申請不是呼叫者組織的，或案件不是這份申請連結的、呼叫者組織的案件。與不存在相同。 */
  | 'not_found'
  /** 案件不是申請的主要案件（委託管理申請的委託管理案件、住宅包租申請的包租案件）。 */
  | 'not_primary_case'
  /** 申請現在不是已接受：已失效、已結束、已完成等。已失效的申請不能靠它復活。 */
  | 'not_accepted'
  /** 案件還沒送簽（狀態不是 signing 或 active）。 */
  | 'case_not_sent';

/**
 * 標記申請的合約已送出：寫 contract_sent_at，接受後 30 天沒送約就失效的規則不再適用。只寫第一次。
 * 合約送簽成功之後呼叫（案件已轉成 signing）。成功寫入時，同交易寫稽核事件 request.contract_sent。
 */
export async function markRequestContractSent(tx: OrgTx, requestId: string, caseId: string, now: Date): Promise<MarkContractSentOutcome> {
  const { rows } = await tx.query<{ outcome: MarkContractSentOutcome }>('SELECT * FROM registry.mark_request_contract_sent($1, $2, $3)', [requestId, caseId, now]);
  const outcome = rows[0].outcome;
  if (outcome === 'marked') {
    await appendAudit(tx, { action: 'request.contract_sent', object: { type: 'mandate_request', id: requestId }, payload: { case_id: caseId } });
  }
  return outcome;
}

export type CompleteRequestOutcome =
  | 'completed'
  /** 申請已經是已完成。重複呼叫不是錯誤，什麼都沒改。 */
  | 'already_completed'
  | 'not_found'
  | 'not_primary_case'
  | 'not_accepted'
  /** 住宅包租申請還有租賃單位沒有包租案件涵蓋（MIL-266）。申請維持已接受，那些單位仍然能擬約。不是錯誤。 */
  | 'units_pending'
  /** 案件還不是生效中，或案件目前的合約還沒全員簽完。 */
  | 'contract_not_completed';

/**
 * 完成申請：合約全員簽完、案件生效之後，申請從 accepted 轉成 completed。
 * 住宅包租申請含多個租賃單位時，每個單位都有包租案件涵蓋才完成，否則回 units_pending，申請維持已接受（MIL-266）。
 * 完成之後，業者看得到物件的條件改成「連結的主要案件在進行中」（signing、active、move_out、settling）。
 * 必須在案件轉成 active 之後呼叫（同一個交易，`onContractOutcomeForCase` 的 dispatch 之後）。
 * `now` 用處理當下的時間（`new Date()`），不用簽署事件的時間：事件重送時，事件時間可能比資料庫時間早 5 分鐘以上，函式會拒絕（22023）。
 * 成功時，同交易寫稽核事件 request.complete。
 */
export async function completeRequestForCase(tx: OrgTx, requestId: string, caseId: string, now: Date): Promise<CompleteRequestOutcome> {
  const { rows } = await tx.query<{ outcome: CompleteRequestOutcome }>('SELECT * FROM registry.complete_request_for_case($1, $2, $3)', [requestId, caseId, now]);
  const outcome = rows[0].outcome;
  if (outcome === 'completed') {
    await appendAudit(tx, { action: 'request.complete', object: { type: 'mandate_request', id: requestId }, payload: { case_id: caseId } });
  }
  return outcome;
}

export type RecordPrincipalNoticeOutcome =
  | 'recorded'
  /** 申請不是呼叫者組織的，或不存在。逐位元相同。 */
  | 'not_found'
  /** 申請還沒送出，或已結束、未接受、已收回。 */
  | 'not_submitted'
  /** 申請記錄的送出者不是呼叫者。 */
  | 'not_submitter';

/**
 * 屋主對自己已送出的申請補同意「申請送出者資料告知」（MIL-212，個資法第 8 條第 1 項）。舊的申請（MIL-239 之前送出）靠它補。
 * 寫 `principal_notice_version`（不降版）。申請沒有記錄送出者時（舊的申請），同時記呼叫者為送出者。
 * 成功時，同交易寫稽核事件 request.principal_notice，寫在屋主的鏈。payload 只放版本。
 * 只在屋主組織的成員脈絡內呼叫，呼叫前 route 必須已用 `recordConsent` 記錄同意。
 */
export async function recordRequestPrincipalNotice(tx: OrgTx, requestId: string, version: number, now: Date): Promise<RecordPrincipalNoticeOutcome> {
  const { rows } = await tx.query<{ outcome: RecordPrincipalNoticeOutcome }>('SELECT * FROM registry.record_request_principal_notice($1, $2, $3)', [requestId, version, now]);
  const outcome = rows[0].outcome;
  if (outcome === 'recorded') {
    await appendAudit(tx, { action: 'request.principal_notice', object: { type: 'mandate_request', id: requestId }, payload: { version } });
  }
  return outcome;
}
