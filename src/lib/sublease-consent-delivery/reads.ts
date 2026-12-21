import type { TenantRelation } from '../cases';
import type { OrgTx } from '../pg/with-tx';
import { noticeDeliveryOf } from '../sublease-owner-notice/delivery';
import { IN_ORG } from './store';
import { deliveryTargetOf, type DeliveryBlock, type DeliveryTarget } from './target';

// 附件二交付的狀態（#1053）。給主辦組織的案件詳情讀（#1051）。每位承租人與共同承租人各自一份。

/** 系統自動產生的四種時機：送簽時、生效時補漏、送簽後加入共同承租人、更正 email。 */
export type AutoDeliveryOrigin = 'contract_sent' | 'case_activated' | 'member_added' | 'member_replaced';

/** 一次交付的結果。cancelled：信還沒寄出就不再寄，因為已有後來的交付、收件人或契約已更換，或平台改成不寄信。not_sent：系統產生時沒有排信。 */
export type ConsentDeliveryResult = 'sent' | 'sending' | 'failed' | 'cancelled' | 'link_issued' | 'not_sent';

/**
 * 一位收件人目前的狀態，取自他在這份契約最近一次的交付。
 * not_delivered：系統處理過，但沒有寄信，業者還沒取得連結。
 * delivery_error：系統產生交付時出錯，沒有留下交付。業者要重寄或取得連結。
 * no_record：系統沒有處理過。只有這個功能上線前就送簽的案件會這樣。
 */
export type ConsentDeliveryState = 'sent' | 'sending' | 'failed' | 'link_issued' | 'not_delivered' | 'delivery_error' | 'no_record';

export interface ConsentDeliveryRecord {
  id: string;
  /** 自動產生的時機；resend 業者重寄；link 業者取得連結轉交。 */
  origin: AutoDeliveryOrigin | 'resend' | 'link';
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

export interface ConsentRecipientStatus {
  /** 重寄與取得連結時用它指定收件人。null 是契約上沒有 email 的承租人。 */
  partyId: string | null;
  relation: TenantRelation;
  name: string;
  /** 可寄的 email。沒有時是 null。 */
  email: string | null;
  state: ConsentDeliveryState;
  /** 現在不能寄交付信的原因。能寄是 null。 */
  mailBlock: DeliveryBlock | null;
  /** 收件人手上有效的連結的期限。沒有有效的連結（還沒產生、已過期）是 null。明碼不在這裡，要轉交時取得新的連結。 */
  linkExpiresAt: string | null;
  /** 這位收件人第一次下載的時間，不分這份契約的哪一次交付。還沒下載是 null。 */
  firstDownloadedAt: string | null;
  /** 這份契約對這位收件人的交付，新的在前。 */
  deliveries: ConsentDeliveryRecord[];
}

export interface ConsentDeliveryStatus {
  /** 轉租契約書已送簽（簽署中或已生效），才有交付的義務。還沒送簽、被拒簽、撤回或案件已放棄是 false。 */
  applicable: boolean;
  /** 現在能不能取得連結。沒有已簽的電子檔時是 false，業者要交付紙本。 */
  linkAvailable: boolean;
  /** 承租人在前，共同承租人在後。 */
  recipients: ConsentRecipientStatus[];
  /** 不算數的交付：給更正前的 email 的，或屬於被拒簽、撤回的契約的。新的在前。連結都已失效。 */
  formerDeliveries: ConsentDeliveryRecord[];
}

interface Row {
  id: string;
  contract_id: string;
  recipient_party_id: string | null;
  origin: ConsentDeliveryRecord['origin'];
  recipient_email: string | null;
  link_expires_at: Date | null;
  link_live: boolean;
  valid: boolean;
  latest: boolean;
  first_downloaded_at: Date | null;
  created_at: Date;
  notification_email_id: string | null;
  sent_at: Date | null;
  outbox_status: string | null;
  outbox_error: string | null;
}

const iso = (value: Date | null): string | null => value?.toISOString() ?? null;

function toRecord(row: Row): ConsentDeliveryRecord {
  const mail = noticeDeliveryOf({ sentAt: row.sent_at, outboxStatus: row.outbox_status, lastError: row.outbox_error });
  const cancelled = mail.delivery !== 'sent' && (row.outbox_status === 'skipped' || (!(row.latest && row.valid) && mail.delivery === 'sending'));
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

/** 誰能呼叫：已在 `inOrgTx` 內，而且先 authorize 過 `sublease_consent_delivery.read`。 */
export async function getConsentDeliveryStatus(tx: OrgTx, caseId: string): Promise<ConsentDeliveryStatus> {
  return readDeliveries(tx, caseId, await deliveryTargetOf(tx, caseId));
}

/** 用已經讀好的收件人組出狀態。自動交付判斷誰還沒有交付時也用它。 */
export async function readDeliveries(tx: OrgTx, caseId: string, target: DeliveryTarget | null): Promise<ConsentDeliveryStatus> {
  // latest：同一位收件人最近的一次。link_live：收件人手上能用的連結，所以信裡的連結要寄出之後才算
  const { rows } = await tx.query<Row>(
    `SELECT v.id, v.contract_id, v.recipient_party_id, v.origin, v.recipient_email, v.link_expires_at, v.first_downloaded_at, v.created_at, v.notification_email_id,
            (v.code_hash IS NOT NULL AND v.link_revoked_at IS NULL AND now() < v.link_expires_at AND (v.origin = 'link' OR e.sent_at IS NOT NULL)) AS link_live,
            org.sublease_consent_delivery_valid(v.org_id, v.id) AS valid,
            v.id = max(v.id) OVER (PARTITION BY v.recipient_party_id) AS latest,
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
  if (!target) return { applicable: false, linkAvailable: false, recipients: [], formerDeliveries: rows.map(toRecord) };

  // 事件不記是哪一位：沒有交付的收件人，在這份契約出過錯就當成出錯
  const { rows: errors } = await tx.query(
    `SELECT 1 FROM org.case_events
      WHERE case_id = $1 AND org_id = ${IN_ORG} AND type = 'sublease_consent_delivery' AND payload ->> 'status' = 'failed' AND payload ->> 'contractId' = $2 LIMIT 1`,
    [caseId, target.contract.id],
  );
  const known = new Set(target.recipients.map((r) => r.partyId));
  const current = rows.filter((row) => row.valid && known.has(row.recipient_party_id));
  return {
    applicable: true,
    linkAvailable: target.documentId !== null,
    recipients: target.recipients.map((recipient) => {
      const mine = current.filter((row) => row.recipient_party_id === recipient.partyId);
      const deliveries = mine.map(toRecord);
      const latest = deliveries[0]?.result;
      return {
        partyId: recipient.partyId,
        relation: recipient.relation,
        name: recipient.name,
        email: recipient.email,
        state: latest === undefined ? (errors.length > 0 ? 'delivery_error' : 'no_record') : latest === 'not_sent' || latest === 'cancelled' ? 'not_delivered' : latest,
        mailBlock: recipient.block,
        linkExpiresAt: iso(mine.find((row) => row.link_live)?.link_expires_at ?? null),
        firstDownloadedAt: deliveries.flatMap((d) => d.firstDownloadedAt ?? []).sort()[0] ?? null,
        deliveries,
      };
    }),
    formerDeliveries: rows.filter((row) => !current.includes(row)).map(toRecord),
  };
}
