import type { OrgTx } from '../pg/with-tx';
import { noticeDeliveryOf } from '../sublease-owner-notice/delivery';
import { IN_ORG } from './store';
import { deliveryTargetOf, type DeliveryBlock } from './target';

// 附件二交付的狀態（#1053）。給主辦組織的案件詳情讀（#1051）。

/** 一次交付的結果。cancelled：信還沒寄出就不再寄，因為已有後來的交付，或平台改成不寄信。not_sent：生效時沒有排信。 */
export type ConsentDeliveryResult = 'sent' | 'sending' | 'failed' | 'cancelled' | 'link_issued' | 'not_sent';

/** 整件案件目前的狀態，取自最近一次交付。not_delivered：還沒有交付（含這個功能上線前就生效的案件）。 */
export type ConsentDeliveryState = 'sent' | 'sending' | 'failed' | 'link_issued' | 'not_delivered';

export interface ConsentDeliveryRecord {
  id: string;
  /** case_activated 生效時自動產生，resend 業者重寄，link 業者取得連結轉交。 */
  origin: 'case_activated' | 'resend' | 'link';
  result: ConsentDeliveryResult;
  createdAt: string;
  /** 信寄出的時間。不是 email 的交付是 null。 */
  sentAt: string | null;
  /** 寄送失敗的安全原因（固定句子，sublease-owner-notice/delivery.ts）。其他結果是 null。 */
  failureReason: string | null;
  recipientEmail: string | null;
  linkExpiresAt: string | null;
  /** 這次交付的連結第一次被用來下載的時間。還沒有是 null。 */
  firstDownloadedAt: string | null;
}

export interface ConsentDeliveryStatus {
  /** 轉租案件已生效，才有交付的義務。false 時其他欄位都是空的。 */
  applicable: boolean;
  state: ConsentDeliveryState | null;
  /** 現在不能寄交付信的原因。能寄是 null。 */
  mailBlock: DeliveryBlock | null;
  /** 現在能不能取得連結。沒有已簽的電子檔時是 false，業者要交付紙本。 */
  linkAvailable: boolean;
  /** 次承租人的姓名與 email。沒有可寄的 email 時是 null。 */
  recipient: { name: string; email: string } | null;
  /** 目前有效的連結的期限。沒有有效的連結（還沒產生、已過期）是 null。明碼不在這裡，要轉交時取得新的連結。 */
  linkExpiresAt: string | null;
  /** 次承租人第一次下載的時間，不分哪一次交付。還沒下載是 null。 */
  firstDownloadedAt: string | null;
  /** 新的在前。 */
  deliveries: ConsentDeliveryRecord[];
}

interface Row {
  id: string;
  origin: ConsentDeliveryRecord['origin'];
  recipient_email: string | null;
  link_expires_at: Date | null;
  link_live: boolean;
  first_downloaded_at: Date | null;
  created_at: Date;
  notification_email_id: string | null;
  sent_at: Date | null;
  outbox_status: string | null;
  outbox_error: string | null;
}

const iso = (value: Date | null): string | null => value?.toISOString() ?? null;

function toRecord(row: Row, latest: boolean): ConsentDeliveryRecord {
  const mail = noticeDeliveryOf({ sentAt: row.sent_at, outboxStatus: row.outbox_status, lastError: row.outbox_error });
  const cancelled = mail.delivery !== 'sent' && (row.outbox_status === 'skipped' || (!latest && mail.delivery === 'sending'));
  const result: ConsentDeliveryResult = row.origin === 'link' ? 'link_issued' : row.notification_email_id === null ? 'not_sent' : cancelled ? 'cancelled' : mail.delivery;
  return {
    id: row.id,
    origin: row.origin,
    result,
    createdAt: row.created_at.toISOString(),
    sentAt: iso(row.sent_at),
    failureReason: result === 'failed' ? mail.failureReason : null,
    recipientEmail: row.recipient_email,
    linkExpiresAt: iso(row.link_expires_at),
    firstDownloadedAt: iso(row.first_downloaded_at),
  };
}

function stateOf(latest: ConsentDeliveryRecord | undefined): ConsentDeliveryState {
  if (!latest || latest.result === 'not_sent' || latest.result === 'cancelled') return 'not_delivered';
  return latest.result;
}

/** 誰能呼叫：已在 `inOrgTx` 內，而且先 authorize 過 `sublease_consent_delivery.read`。 */
export async function getConsentDeliveryStatus(tx: OrgTx, caseId: string): Promise<ConsentDeliveryStatus> {
  const target = await deliveryTargetOf(tx, caseId);
  if (!target) {
    return { applicable: false, state: null, mailBlock: null, linkAvailable: false, recipient: null, linkExpiresAt: null, firstDownloadedAt: null, deliveries: [] };
  }
  const { rows } = await tx.query<Row>(
    `SELECT v.id, v.origin, v.recipient_email, v.link_expires_at, v.first_downloaded_at, v.created_at, v.notification_email_id,
            (v.code_hash IS NOT NULL AND v.link_revoked_at IS NULL AND now() < v.link_expires_at) AS link_live,
            e.sent_at, ob.status AS outbox_status, ob.last_error AS outbox_error
       FROM org.sublease_consent_deliveries v
       LEFT JOIN org.notification_emails e ON e.org_id = v.org_id AND e.id = v.notification_email_id
       LEFT JOIN LATERAL (
         SELECT o.status, o.last_error FROM org.outbox o
          WHERE o.org_id = v.org_id AND o.action = 'send_email' AND o.subject_type = 'notification_email' AND o.subject_id = e.id
          ORDER BY o.id DESC LIMIT 1) ob ON true
      WHERE v.case_id = $1 AND v.org_id = ${IN_ORG}
      ORDER BY v.id DESC`,
    [caseId],
  );
  const deliveries = rows.map((row, index) => toRecord(row, index === 0));
  return {
    applicable: true,
    state: stateOf(deliveries[0]),
    mailBlock: target.block,
    linkAvailable: target.documentId !== null,
    recipient: target.recipient && { name: target.recipient.name, email: target.recipient.email },
    linkExpiresAt: iso(rows.find((row) => row.link_live)?.link_expires_at ?? null),
    firstDownloadedAt: deliveries.flatMap((d) => d.firstDownloadedAt ?? []).sort()[0] ?? null,
    deliveries,
  };
}
