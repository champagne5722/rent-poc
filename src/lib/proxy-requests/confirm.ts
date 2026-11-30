import { appendAudit } from '../audit';
import { recordConsent } from '../consent';
import type { FileStore } from '../file-store';
import { confirmDraftInTx, forwardTranscript, Rollback, type ConfirmFlowResult, type RegisteredDraft } from '../mandate-requests/flows';
import { withTx } from '../pg/database';
import { newUlid } from '../pg/ulid';
import { AnchorKeyRejectedError } from '../properties';
import { hashProxyCode } from './code';
import { userAgentSha256 } from './public';

// 代辦申請的確認流程（MIL-258，ADR-0033）。公開 route 呼叫，沒有登入，不發 cookie，不建立 session。
//
// 交易邊界（一個交易，任何一步失敗整個交易還原）：
//   開在「新屋主組織」的脈絡：呼叫端先產生新組織、party、user 與成員關係的 ULID，再開 org 交易（同 createOwnerOrg，
//   control 的表不掛組織 RLS，新組織的交易寫得進去）。交易內依序：
//   1. registry.proxy_confirm_begin：碼有效才建代辦帳號（party、user、屋主組織、一位 admin 成員、proxy_owners 的列），
//      綁定申請，記錄告知版本、確認文字版本與使用者代理字串的雜湊，在業者的稽核鏈寫 request.proxy_confirm。碼無效回零列，什麼都不寫。
//   2. 代辦帳號那一條鏈的稽核事件：org.create、member.grant、proxy_owner.create。
//   3. confirmDraftInTx：與屋主登入確認共用同一份。登錄物件（registerProperty）、記錄確認、記錄謄本個資告知的同意、寫稽核事件。
//   4. 記錄「申請送出者資料告知」的同意：補送時（資料段二）要用它。
//   5. 代辦帳號那一條鏈寫 request.proxy_confirm。
// 交易提交之後才轉謄本（讀 FileStore 是外部 I/O，不能放在交易內，ADR-0012 決議 10）。轉謄本失敗不回滾帳號與登錄：
// 回應與一般登錄相同，不透露物件是否已在平台，也不透露謄本有沒有轉成。轉不成時申請停在核對之前，
// 連結失效時間到了，申請自動失效，業者重新建立一個代辦申請。

export interface ProxyConfirmInput {
  noticeVersion: string;
  statementVersion: string;
  userAgent: string | null;
}

export interface ProxyConfirmDeps {
  store: FileStore;
  now: Date;
}

export type ProxyConfirmResult =
  /** 確認成立。回應只有這一個值，與是否已有同建號的登錄、謄本有沒有轉成無關。 */
  | { status: 'confirmed' }
  /** 碼無效、過期、已作廢、已確認、已否認、碼屬於一般申請。route 回同一個 404。 */
  | { status: 'invalid' }
  /** 業者代填的資料不合格。整個交易已還原，連結仍然有效。 */
  | { status: 'draft_invalid' };

class InvalidCode extends Error {
  constructor() {
    super('invalid code');
  }
}

export async function confirmProxyRequest(code: string, input: ProxyConfirmInput, deps: ProxyConfirmDeps): Promise<ProxyConfirmResult> {
  const orgId = newUlid();
  const partyId = newUlid();
  const actor = { orgId, partyId };
  const userId = newUlid();
  const membershipId = newUlid();
  let registered: RegisteredDraft;
  let requestId: string;
  try {
    const done = await withTx({ kind: 'org', orgId, partyId }, async (tx) => {
      const begun = await tx.query<{ request_id: string }>(
        'SELECT * FROM registry.proxy_confirm_begin($1, $2, $3, $4, $5, $6, $7, $8, $9)',
        [hashProxyCode(code), orgId, partyId, userId, membershipId, input.noticeVersion, input.statementVersion, userAgentSha256(input.userAgent), deps.now],
      );
      const id = begun.rows[0]?.request_id;
      if (!id) throw new InvalidCode();

      await appendAudit(tx, { action: 'org.create', object: { type: 'org', id: orgId }, payload: { kind: 'owner', via: 'proxy_request' } });
      await appendAudit(tx, { action: 'member.grant', object: { type: 'membership', id: membershipId }, payload: { role: 'admin', via: 'proxy_request' } });
      await appendAudit(tx, { action: 'proxy_owner.create', object: { type: 'mandate_request', id }, payload: {} });

      const confirmed = await confirmDraftInTx(tx, actor, id, 'agree', deps, 'email_link');
      if (!('done' in confirmed)) throw new Rollback(confirmed);

      await recordConsent(tx, {
        notice: 'request_principal_sharing',
        subject: { partyId },
        decision: 'agree',
        source: 'email_link',
        relatedTo: { type: 'mandate_request', id },
      });
      await appendAudit(tx, {
        action: 'request.proxy_confirm',
        object: { type: 'mandate_request', id },
        payload: { notice_version: input.noticeVersion, statement_version: input.statementVersion },
      });
      return { id, registered: confirmed.done };
    });
    requestId = done.id;
    registered = done.registered;
  } catch (error) {
    if (error instanceof InvalidCode) return { status: 'invalid' };
    if (error instanceof AnchorKeyRejectedError) return { status: 'draft_invalid' };
    if (error instanceof Rollback) return rolledBack(error.result);
    throw error;
  }

  const transcript = await forwardTranscript(actor, registered, 'agree', deps);
  if (transcript !== 'forwarded') {
    console.error(`[proxy-requests] 謄本沒有轉成屋主組織的謄本：申請 ${requestId}，結果 ${transcript}`);
  }
  return { status: 'confirmed' };
}

/** confirmDraftInTx 在確認的當下不是 done：交易已還原。代填資料不合格是業者的問題，其餘代表碼剛好失效。 */
function rolledBack(result: ConfirmFlowResult): ProxyConfirmResult {
  return result.status === 'draft_invalid' ? { status: 'draft_invalid' } : { status: 'invalid' };
}
