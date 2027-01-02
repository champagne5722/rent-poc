import { appendAudit } from '../audit';
import { findActiveMemberIdentity, getCase, getOrgName } from '../case-store/repository';
import { getContract } from '../contracts';
import { printedPartyName, signatoryNameOf } from '../contract-types/signatory';
import { taipeiToday } from '../jobs/dates';
import { assertValidMessage } from '../mailer/types';
import { notify } from '../notifications/notify';
import { leaseScopeOf, premisesPlaceOf } from '../lease-premises/scope';
import { newUlid } from '../pg/ulid';
import type { OrgTx } from '../pg/with-tx';
import { buildSubleaseOwnerNotice, SUBLEASE_OWNER_NOTICE_KIND } from './content';
import { isMailableOwnerEmail } from './recipient';

// 排入「轉租簽約後通知屋主」的 email（MIL-211 資料段二甲，條例第 29 條第 3 項）。
//
// 誰能呼叫：已在 `inOrgTx` 內的程式碼。兩個入口：轉租合約簽完時的訂閱者（系統），與業者在案件頁補寄的 route（先 authorize）。
// 介面的規則：
// - 收件人只由伺服器端決定：案件現在有效、而且算數的 `owner` 成員的帳號 email（離開組織的人不算，migration 0610）。
//   函式沒有收件人參數，資料庫的觸發器再檢查一次，寄出之前（notifications/dispatch.ts）又檢查一次。
// - 內文只含轉租標的範圍、租賃期間、次承租人的姓名與通訊地址（content.ts）。內文取自合約欄位，呼叫端不能傳入。
// - 與呼叫端的業務資料同一個交易提交或回滾。email 與 outbox 列由 notify() 寫入，提交後由 drainNotificationEmails 派送。
//   函式不寄信，也不呼叫外部 API（ADR-0012 決議 10）。
// - 站內通知只寫進主辦組織，只寫「已通知屋主」與日期，不放次承租人的任何資料。

export type QueueResult =
  | { kind: 'queued'; noticeId: string; emailId: string; outboxId: string }
  /** 不是轉租案件、合約還沒簽完，或不是目前的合約。沒有通知的義務。 */
  | { kind: 'not_applicable' }
  /**
   * 案件沒有現在有效而且算數的 owner 成員（舊資料：包租案件沒有來源申請，或記的是已經離開組織的人）、屋主的帳號沒有可寄的 email（recipient.ts），
   * 或內文、地址不合 Mailer 的格式。沒有地方可以寄，系統不寄 email，只提醒業者去通知。業者另以書面通知後，用記錄系統外的書面通知完成這個節點。
   */
  | { kind: 'no_recipient' };

export type QueueOrigin = 'contract_completed' | 'resend';

export interface QueueOptions {
  origin: QueueOrigin;
  /** 補寄時是按下按鈕的人（control.parties.id）。自動排入不傳。 */
  requestedByPartyId?: string;
}

/** 站內通知「已通知屋主」的標題與本文。只有結果與日期，沒有次承租人的資料。 */
export function ownerNotifiedNotice(today: string): { title: string; body: string } {
  return { title: '已通知屋主', body: `轉租合約已簽完。已在 ${today} 排入通知屋主的 email。` };
}

export function ownerNotNotifiedNotice(): { title: string; body: string } {
  return {
    title: '尚未通知屋主',
    body: '轉租合約已簽完，但這個案件沒有能收到 email 的屋主。法定期限是簽約後 30 日。請另以書面通知屋主，再到案件頁記錄。',
  };
}

const str = (value: unknown): string => (typeof value === 'string' ? value : '');

export async function queueSubleaseOwnerNotice(tx: OrgTx, caseId: string, options: QueueOptions): Promise<QueueResult> {
  const record = await getCase(tx, caseId);
  if (!record || record.caseKind !== 'sublease' || record.currentContractId === null) return { kind: 'not_applicable' };
  const contract = await getContract(tx, record.currentContractId);
  if (!contract || contract.contract_type !== 'sublease' || contract.status !== 'completed') return { kind: 'not_applicable' };

  const owner = await findActiveMemberIdentity(tx, caseId, 'owner');
  // 屋主的帳號沒有可寄的 email（例如保留網域 .invalid）：不寄，只提醒業者去通知
  if (!owner || !isMailableOwnerEmail(owner.email)) return { kind: 'no_recipient' };

  const fields = contract.fields;
  // 業者的名稱與契約相同：公司的登記名稱（#1287）。#1287 之前存的合約（沒有簽署人姓名）甲方欄位是簽署人的名字，沿用組織名稱
  const printed = signatoryNameOf(contract, 'party_a') === undefined ? '' : printedPartyName(contract, 'party_a').trim();
  const operatorName = (printed || ((await getOrgName(tx, record.orgId)) ?? '包租業者')).slice(0, 100);
  const partyB = fields.terms?.partyB;
  // 租賃範圍：轉租契約書 v5 起讀租賃標的（#1317），v4 以下讀 terms
  const range = leaseScopeOf('sublease', fields);
  // 標的、範圍與通訊地址的取值規則，屋主讀四項的定義者函式有同一份：db/migrations/0525_owner_sublease_notice_no_doorplate.sql。兩處必須一起改
  const notice = buildSubleaseOwnerNotice({
    operatorName,
    propertyAddress: str(premisesPlaceOf('sublease', fields)),
    scope: range.scope,
    scopeNote: range.note,
    startDate: str(fields.startDate),
    endDate: str(fields.endDate),
    tenantName: str(fields.tenantName),
    tenantAddress: str(partyB?.mailingAddress) || str(partyB?.registeredAddress),
  });
  try {
    assertValidMessage({ kind: SUBLEASE_OWNER_NOTICE_KIND, to: owner.email, from: operatorName, subject: notice.subject, text: notice.text });
  } catch {
    return { kind: 'no_recipient' };
  }

  // 站內通知不寫：這封通知的內文有次承租人的資料，只在 email 與下面的留存表。業者的站內通知由呼叫端另寫，只有結果與日期
  const receipt = await notify(tx, {
    kind: SUBLEASE_OWNER_NOTICE_KIND,
    title: notice.subject,
    body: notice.text,
    inApp: false,
    email: { to: owner.email, from: operatorName, subject: notice.subject, text: notice.text, caseId },
  });
  const noticeId = newUlid();
  await tx.query(
    `INSERT INTO org.sublease_owner_notices
       (id, org_id, case_id, master_case_id, contract_id, owner_party_id, recipient_email, subject, body_text,
        notification_email_id, origin, requested_by_party_id)
     VALUES ($1, current_setting('app.org_id', true), $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [
      noticeId,
      caseId,
      record.linkedMasterLeaseCaseId,
      contract.id,
      owner.partyId,
      owner.email,
      notice.subject,
      notice.text,
      receipt.emailId,
      options.origin,
      options.requestedByPartyId ?? null,
    ],
  );
  // payload 只放 ID 與來源，不放收件地址與內文：canonical 寫入後刪不掉（ADR-0019 決議 5）
  await appendAudit(tx, {
    action: 'sublease_owner_notice.queue',
    object: { type: 'case', id: caseId },
    payload: { notice_id: noticeId, contract_id: contract.id, origin: options.origin },
  });
  return { kind: 'queued', noticeId, emailId: receipt.emailId!, outboxId: receipt.outboxId! };
}

/** 把排入結果寫成主辦組織的站內通知：只有「已通知屋主」或「尚未通知屋主」與日期。 */
export async function notifyHostOfOwnerNotice(tx: OrgTx, caseId: string, result: QueueResult, now: Date): Promise<void> {
  if (result.kind === 'not_applicable') return;
  const text = result.kind === 'queued' ? ownerNotifiedNotice(taipeiToday(now)) : ownerNotNotifiedNotice();
  await notify(tx, { kind: 'sublease.owner_notified', ...text, linkPath: `/cases/${caseId}` });
}

/**
 * 轉租合約簽完時自動排入（訂閱者呼叫）。通知失敗不得讓簽署事件回滾：簽完是法律事實，優先於通知（contract-subscription.ts 的原則）。
 * 所以整段包在 SAVEPOINT 內，任何錯誤只回滾通知的寫入，簽署事件照常提交，並寫伺服器 log。補救靠 20 日與 30 日的提醒與補寄入口。
 */
export async function queueOwnerNoticeOnCompletion(tx: OrgTx, caseId: string, now: Date = new Date()): Promise<void> {
  const record = await getCase(tx, caseId);
  if (!record || record.caseKind !== 'sublease') return;
  await tx.query('SAVEPOINT sublease_owner_notice');
  try {
    const result = await queueSubleaseOwnerNotice(tx, caseId, { origin: 'contract_completed' });
    await notifyHostOfOwnerNotice(tx, caseId, result, now);
    await tx.query('RELEASE SAVEPOINT sublease_owner_notice');
  } catch (e) {
    await tx.query('ROLLBACK TO SAVEPOINT sublease_owner_notice');
    console.error(`[sublease-owner-notice] 案件 ${caseId} 排入通知屋主失敗：${e instanceof Error ? e.message : String(e)}`);
  }
}
