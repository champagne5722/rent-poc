import { evidenceAttachment, evidenceOfMail, isCancellationMail } from '../before-start-cancellation/mail';
import { reportFailedMail } from '../before-start-cancellation/notices';
import { CONSENT_DELIVERY_KIND } from '../sublease-consent-delivery/content';
import { composeConsentMail, recordConsentMailSent } from '../sublease-consent-delivery/mail';
import { SUBLEASE_OWNER_NOTICE_KIND } from '../sublease-owner-notice/content';
import { RECIPIENT_NOT_OWNER_NOTE } from '../sublease-owner-notice/delivery';
import { ownerNoticeStillDeliverable, recordLessorNotifiedByEmail } from '../sublease-owner-notice/event';
import { isReservedEmail } from '../auth/reserved-email';
import { actForCurrentHandler } from '../case-store/acting-handler';
import { getMailer, type Mailer } from '../mailer';
import { MailDeliveryError } from '../mailer/types';
import { withTx } from '../pg/database';
import { systemWork, type OrgTx } from '../pg/with-tx';
import {
  claimOutbox,
  completeOutbox,
  failOutbox,
  getOutbox,
  listDueOutbox,
  recoverStaleOutbox,
  type OutboxRow,
  type OutboxStatus,
} from '../signing-module/outbox';
import { EMAIL_OUTBOX_ACTION, EMAIL_SUBJECT_TYPE } from './notify';

// 提交後派送通知 email（ADR-0020 決議 5、6，MIL-120）。流程拆成「交易、寄信、交易」，交易內沒有外部呼叫（ADR-0012 決議 10）：
//   交易一：認領 outbox 列（pending 轉 sending），讀 email 列。
//   寄信：  Mailer.send。
//   交易二：成功＝email 列記寄出時間、outbox 轉 done。失敗＝依 A 線的重試規則回 pending，用完轉 dead。
// 排程重試用 drainNotificationEmails。呼叫它的 worker route 屬 MIL-86，還沒建，在那之前失敗的列只能等手動重派。
// 至少一次：寄出後交易二失敗時，列停在 sending，超過 OUTBOX_STALE_MS 被視為中斷、回 pending 後會再寄一次。

export type DispatchResult =
  | { kind: 'sent'; mailId: string }
  | { kind: 'failed'; error: string; status: OutboxStatus }
  /** 不是通知 email 的列、別的組織的列、已經派送過、別的程序正在派送。什麼都沒做。 */
  | { kind: 'skipped' };

export interface DispatchDeps {
  /** 取得 Mailer 的函式，預設 getMailer()。測試傳 Mock。 */
  mailer?: () => Mailer;
}

interface EmailRow {
  id: string;
  kind: string;
  to_email: string;
  from_name: string;
  subject: string;
  body_text: string;
  case_id: string | null;
}

const errorMessage = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** 有分類代碼的寄信失敗，在 outbox.last_error 開頭記 `[代碼] `（#1086）；其他錯誤維持原文。 */
const failureNote = (e: unknown) => (e instanceof MailDeliveryError ? `[${e.code}] ${e.message}` : errorMessage(e));

export async function dispatchNotificationEmail(
  orgId: string,
  outboxId: string | null,
  deps: DispatchDeps = {},
): Promise<DispatchResult> {
  if (outboxId === null) return { kind: 'skipped' };
  const ctx = systemWork(orgId);

  const claimed = await withTx(ctx, async (tx) => {
    const existing = await getOutbox(tx, outboxId);
    if (!existing || existing.action !== EMAIL_OUTBOX_ACTION) return null;
    const row = await claimOutbox(tx, outboxId);
    if (!row) return null;
    const email = await loadEmail(tx, row);
    if (!email) {
      await failOutbox(tx, row, '找不到通知 email 的內容');
      return null;
    }
    // 保留網域（代辦帳號的 email，MIL-258）沒有信箱：不寄，outbox 標成略過，不重試
    if (isReservedEmail(email.to_email)) {
      await completeOutbox(tx, row.id, { status: 'skipped', note: '收件人是保留網域，沒有信箱' });
      return null;
    }
    // 轉租通知的內文有次承租人的姓名與地址：收件人現在不是屋主了就不寄（含排入之後才離開組織、重試時才離開），不重試（#1783）
    if (email.kind === SUBLEASE_OWNER_NOTICE_KIND && !(await ownerNoticeStillDeliverable(tx, email.id))) {
      await completeOutbox(tx, row.id, { status: 'skipped', note: RECIPIENT_NOT_OWNER_NOTE });
      return null;
    }
    // 附件二的交付信：連結的明碼不進資料庫，寄出前才產生並換進內文（#1053）
    if (email.kind === CONSENT_DELIVERY_KIND) {
      const text = await composeConsentMail(tx, email.id, email.body_text);
      if (text === null) {
        await completeOutbox(tx, row.id, { status: 'skipped', note: '已有新的交付、收件人或合約已更換，或平台不寄信，這封信不再寄' });
        return null;
      }
      return { row, email: { ...email, body_text: text }, evidence: null };
    }
    // 起租前解除的完成信附簽名的掃描檔。這裡只讀位置，檔案在交易外讀；找不到時和其他寄送失敗走同一條路（#1561）
    return { row, email, evidence: await evidenceOfMail(tx, email) };
  });
  if (!claimed) return { kind: 'skipped' };
  const { row, email, evidence } = claimed;

  let mailId: string;
  try {
    const mailer = (deps.mailer ?? getMailer)();
    const attachments = evidence ? [await evidenceAttachment(evidence)] : undefined;
    ({ id: mailId } = await mailer.send({
      to: email.to_email,
      from: email.from_name,
      subject: email.subject,
      text: email.body_text,
      kind: email.kind,
      ...(attachments ? { attachments } : {}),
    }));
  } catch (e) {
    const error = failureNote(e);
    const status = await withTx(ctx, async (tx) => {
      const caseId = isCancellationMail(email.kind) ? email.case_id : null;
      if (caseId) await actForCurrentHandler(tx, { kind: 'case', id: caseId }); // 理由同寄出之後
      const next = await failOutbox(tx, row, error);
      // 起租前解除：不再重試時，站內通知主辦組織是哪一位承租人沒收到，不得靜默略過（#1561）
      if (caseId && next === 'dead') await reportFailedMail(tx, caseId, email.id);
      return next;
    });
    return { kind: 'failed', error, status };
  }

  await withTx(ctx, async (tx) => {
    // 先切到案件現在的經手方並取鎖，再寫任何東西：上鎖的順序固定（#1594），寄信途中換手時，之後的稽核記在接手的組織
    if (email.case_id) await actForCurrentHandler(tx, { kind: 'case', id: email.case_id });
    await tx.query(`UPDATE org.notification_emails SET sent_at = now(), mailer_message_id = $2 WHERE id = $1`, [email.id, mailId]);
    // 轉租通知出租人的 email：寄出寫進案件事件（ADR-0112 決議 7）
    if (email.kind === SUBLEASE_OWNER_NOTICE_KIND) await recordLessorNotifiedByEmail(tx, email.id);
    if (email.kind === CONSENT_DELIVERY_KIND) await recordConsentMailSent(tx, email.id);
    await completeOutbox(tx, row.id, { status: 'done' });
  });
  return { kind: 'sent', mailId };
}

/** 排程重試：處理一個組織到期的通知 email。一列失敗不影響其他列。組織清單由呼叫端（MIL-86 的 worker）提供。 */
export async function drainNotificationEmails(orgId: string, limit: number, deps: DispatchDeps = {}): Promise<DispatchResult[]> {
  const ctx = systemWork(orgId);
  const due = await withTx(ctx, async (tx) => {
    await recoverStaleOutbox(tx);
    return listDueOutbox(tx, limit, [EMAIL_OUTBOX_ACTION]);
  });
  const results: DispatchResult[] = [];
  for (const row of due) {
    try {
      results.push(await dispatchNotificationEmail(orgId, row.id, deps));
    } catch (e) {
      console.error(`[notifications] 派送 outbox ${row.id} 失敗：${errorMessage(e)}`);
    }
  }
  return results;
}

async function loadEmail(tx: OrgTx, row: OutboxRow): Promise<EmailRow | null> {
  // 簽署模組把 subject.type 標成簽署標的型別。send_email 列的值是 EMAIL_SUBJECT_TYPE，所以先放寬成 string 再比對
  const subjectType: string = row.subject.type;
  if (subjectType !== EMAIL_SUBJECT_TYPE) return null;
  const { rows } = await tx.query<EmailRow>(
    `SELECT id, kind, to_email, from_name, subject, body_text, case_id FROM org.notification_emails WHERE id = $1`,
    [row.subject.id],
  );
  return rows[0] ?? null;
}
