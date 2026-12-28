import { appendAudit } from '../audit';
import { recordConsent } from '../consent';
import { parseObjectKey, sha256Hex, type FileStore } from '../file-store';
import { confirmDraftInTx, forwardTranscript, Rollback, type ConfirmFlowResult, type RegisteredDraft } from '../mandate-requests/flows';
import { withTx } from '../pg/database';
import { joiningOrg, settledWork } from '../pg/with-tx';
import { newUlid } from '../pg/ulid';
import type { MandatorContact } from '../mandator-contact-rules';
import { AnchorKeyRejectedError } from '../properties';
import { hashProxyCode } from './code';
import { peekTranscript, userAgentSha256 } from './public';

// 代辦申請的確認流程（MIL-258，ADR-0033）。公開 route 呼叫，沒有登入，不發 cookie，不建立 session。
//
// 交易邊界（一個交易，任何一步失敗整個交易還原）：
//   開在「新屋主組織」的脈絡：呼叫端先產生新組織、party、user 與成員關係的 ULID，再開 org 交易（同 createOwnerOrg，
//   control 的表不掛組織 RLS，新組織的交易寫得進去）。交易內依序：
//   1. registry.proxy_confirm_begin：碼有效才建代辦帳號（party、user、屋主組織、一位 admin 成員、proxy_owners 的列），
//      綁定申請，記錄告知版本、確認文字版本與使用者代理字串的雜湊，在業者的稽核鏈寫 request.proxy_confirm。碼無效回零列，什麼都不寫。
//   1.1 registry.proxy_record_owner_contact：屋主填的戶籍地址、通訊地址與聯絡電話（MIL-265）。業者擬約時由平台帶入合約草稿。
//   2. 代辦帳號那一條鏈的稽核事件：org.create、member.grant、proxy_owner.create。
//   3. confirmDraftInTx：與屋主登入確認共用同一份。登錄物件（registerProperty）、記錄確認、記錄謄本個資告知的同意、寫稽核事件。
//   4. 記錄「申請送出者資料告知」的同意：補送時（資料段二）要用它。
//   5. 代辦帳號那一條鏈寫 request.proxy_confirm。
// 讀 FileStore 是外部 I/O，不能放在交易內（ADR-0012 決議 10），所以拆成兩段：
// 1. 開交易之前：registry.proxy_confirm_peek 取代傳謄本的位置（碼無效回 404），把謄本讀進記憶體並核對雜湊。
//    讀不到或雜湊不符回 store_unavailable（route 回 503），什麼都不建立，連結仍然有效，屋主能再按一次。
// 2. 交易提交之後：用記憶體裡的謄本轉成屋主組織的謄本（forwardTranscript）。轉不成不回滾帳號與登錄，
//    改在申請上記 proxy_forward_failed_at（registry.proxy_record_forward_failure，只能在該代辦帳號的組織脈絡呼叫）。
//    業者讀進度時，這種申請算成核對未通過，出口是重新建立一個代辦申請。
// 公開的回應仍然只有 confirmed：不透露物件是否已在平台，也不透露謄本有沒有轉成。

export interface ProxyConfirmInput {
  noticeVersion: string;
  statementVersion: string;
  /** 屋主讀過的謄本個資告知版本（transcript_id_pii）。呼叫端已核對是現行版本。 */
  transcriptNoticeVersion: number;
  /** 屋主讀過的申請送出者資料告知版本（request_principal_sharing）。呼叫端已核對是現行版本。 */
  principalNoticeVersion: number;
  /** 屋主填的戶籍地址、通訊地址與聯絡電話。呼叫端已用 parseMandatorContact 檢查過（MIL-265）。委託管理申請必填，其他種類不蒐集。 */
  mandatorContact: MandatorContact | null;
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
  | { status: 'draft_invalid' }
  /** 委託管理申請沒有帶屋主的戶籍地址、通訊地址與聯絡電話（MIL-265）。整個交易已還原，連結仍然有效。 */
  | { status: 'contact_required' }
  /** 確認之前讀不到代傳的謄本。什麼都沒有建立，連結仍然有效。route 回 503。 */
  | { status: 'store_unavailable' };

class InvalidCode extends Error {
  constructor() {
    super('invalid code');
  }
}

class ContactRequired extends Error {
  constructor() {
    super('contact required');
  }
}

export async function confirmProxyRequest(code: string, input: ProxyConfirmInput, deps: ProxyConfirmDeps): Promise<ProxyConfirmResult> {
  // 開交易之前先把謄本讀進記憶體。碼無效在這裡就回 invalid，不讀檔
  const location = await withTx({ kind: 'control' }, (tx) => peekTranscript(tx, code, deps.now));
  if (!location) return { status: 'invalid' };
  const bytes = await readTranscript(deps.store, location);
  if (!bytes) return { status: 'store_unavailable' };

  const orgId = newUlid();
  const partyId = newUlid();
  // 確認之後他是新組織的第一位管理員
  const actor = { orgId, partyId, role: 'admin' as const };
  const userId = newUlid();
  const membershipId = newUlid();
  let registered: RegisteredDraft;
  let requestId: string;
  try {
    const done = await withTx(joiningOrg(orgId, partyId), async (tx) => {
      const begun = await tx.query<{ request_id: string }>(
        'SELECT * FROM registry.proxy_confirm_begin($1, $2, $3, $4, $5, $6, $7, $8, $9)',
        [hashProxyCode(code), orgId, partyId, userId, membershipId, input.noticeVersion, input.statementVersion, userAgentSha256(input.userAgent), deps.now],
      );
      const id = begun.rows[0]?.request_id;
      if (!id) throw new InvalidCode();

      // 屋主填的三項：與確認同一個交易，確認成立的申請一定有這三項（MIL-265）
      const recorded = await tx.query<{ outcome: 'recorded' | 'required' | 'not_needed' }>(
        'SELECT outcome FROM registry.proxy_record_owner_contact($1, $2::jsonb, $3)',
        [id, input.mandatorContact === null ? null : JSON.stringify(input.mandatorContact), deps.now],
      );
      if (recorded.rows.length === 0) throw new Error('屋主的聯絡資料沒有寫入：申請不在待確認的狀態');
      if (recorded.rows[0].outcome === 'required') throw new ContactRequired();

      await appendAudit(tx, { action: 'org.create', object: { type: 'org', id: orgId }, payload: { kind: 'owner', via: 'proxy_request' } });
      await appendAudit(tx, { action: 'member.grant', object: { type: 'membership', id: membershipId }, payload: { role: 'admin', via: 'proxy_request' } });
      await appendAudit(tx, { action: 'proxy_owner.create', object: { type: 'mandate_request', id }, payload: {} });

      const confirmed = await confirmDraftInTx(tx, actor, id, 'agree', deps, 'email_link', input.transcriptNoticeVersion);
      if (!('done' in confirmed)) throw new Rollback(confirmed);

      await recordConsent(tx, {
        notice: 'request_principal_sharing',
        subject: { partyId },
        decision: 'agree',
        source: 'email_link',
        version: input.principalNoticeVersion,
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
    if (error instanceof ContactRequired) return { status: 'contact_required' };
    if (error instanceof AnchorKeyRejectedError) return { status: 'draft_invalid' };
    if (error instanceof Rollback) return rolledBack(error.result);
    throw error;
  }

  let transcript = 'error';
  try {
    transcript = await forwardTranscript(actor, registered, 'agree', deps, bytes);
  } catch (error) {
    console.error(`[proxy-requests] 轉謄本時發生錯誤：申請 ${requestId}`, error);
  }
  if (transcript !== 'forwarded') {
    console.error(`[proxy-requests] 謄本沒有轉成屋主組織的謄本：申請 ${requestId}，結果 ${transcript}`);
    // 確認已經成立，這裡只是把結果記回來
    await withTx(settledWork(actor), (tx) =>
      tx.query('SELECT * FROM registry.proxy_record_forward_failure($1, $2)', [requestId, deps.now]),
    );
  }
  return { status: 'confirmed' };
}

/** 把代傳的謄本讀進記憶體並核對雜湊。讀不到或雜湊不符回 null。 */
async function readTranscript(store: FileStore, location: { objectKey: string; sha256: string }): Promise<Uint8Array | null> {
  try {
    const bytes = await store.read(parseObjectKey(location.objectKey));
    return bytes && sha256Hex(bytes) === location.sha256 ? bytes : null;
  } catch {
    return null;
  }
}

/** confirmDraftInTx 在確認的當下不是 done：交易已還原。代填資料不合格是業者的問題，其餘代表碼剛好失效。 */
function rolledBack(result: ConfirmFlowResult): ProxyConfirmResult {
  return result.status === 'draft_invalid' ? { status: 'draft_invalid' } : { status: 'invalid' };
}
