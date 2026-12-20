import { deriveSubleaseNotice, type SubleaseNotice } from '../case-model';
import type { OrgTx } from '../pg/with-tx';
import { taipeiDateOf } from '../review-period';
import { noticeDeliveryOf, type NoticeDelivery } from './delivery';
import { getExternalNoticeRecord } from './external-record';
import type { ExternalNoticeRecord } from './external-record-types';
import { isMailableOwnerEmail } from './recipient';

// 轉租簽約後通知屋主的狀態（MIL-211 資料段二甲）。給主辦組織的案件頁用，屋主與承租人讀不到這張表（org_isolation，沒有 member_read）。

/** 補寄的上限：同一個案件 24 小時內最多 3 次。防止人員反覆寄信給屋主。 */
export const OWNER_NOTICE_RESEND_LIMIT = 3;

/** 這個案件最近 24 小時補寄了幾次。只算目前組織的列。 */
export async function countRecentResends(tx: OrgTx, caseId: string): Promise<number> {
  const { rows } = await tx.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM org.sublease_owner_notices
      WHERE case_id = $1 AND org_id = current_setting('app.org_id', true) AND origin = 'resend' AND created_at > now() - interval '24 hours'`,
    [caseId],
  );
  return rows[0]?.n ?? 0;
}

export interface SubleaseOwnerNoticeRecord {
  id: string;
  origin: 'contract_completed' | 'resend';
  /** 排入寄送的時間。 */
  queuedAt: string;
  /** 寄出的時間，取自那一封信。還沒寄出或寄送失敗是 null。 */
  sentAt: string | null;
  /** 這封信的寄送結果：sent 已寄出、sending 寄送中（含等重試）、failed 寄送失敗（重試用完或收件人沒有信箱）。 */
  delivery: NoticeDelivery;
  /** 寄送失敗的安全原因（固定句子，不含收件人、主機名稱與錯誤原文，delivery.ts）。其他結果是 null。 */
  failureReason: string | null;
  recipientEmail: string;
  subject: string;
  bodyText: string;
}

export interface SubleaseOwnerNoticeStatus {
  /** 轉租案件的目前合約已簽完，才有通知的義務。 */
  applicable: boolean;
  /** 簽完的日期（台北，YYYY-MM-DD）。取自案件的 `contract_completed` 事件。不適用時是 null。 */
  completedOn: string | null;
  /** 通知期限的最後一天（簽完日加 30 日）。 */
  dueOn: string | null;
  /** pending 還在期限內，overdue 已過期限，done 已通知。不適用時是 null。 */
  state: SubleaseNotice['state'] | null;
  /** electronic 由平台寄 email，paper 由業者以書面通知後記錄。 */
  channel: SubleaseNotice['channel'] | null;
  /** 通知屋主的節點已完成：至少有一封已經寄出，或業者已記錄系統外的書面通知。 */
  notified: boolean;
  /** 案件現在有沒有有效的 owner 成員。 */
  hasOwner: boolean;
  /**
   * 屋主的帳號有沒有可寄的 email（recipient.ts）。沒有時系統不寄 email，只提醒業者去通知，補寄按鈕不出現。
   * 代辦帳號（MIL-258）的 email 是保留網域，isMailableOwnerEmail 回 false，所以代辦帳號的屋主走系統外的書面通知。
   */
  ownerCanReceiveEmail: boolean;
  /**
   * 重寄時信會寄到的地址：目前屋主的 email。只給主辦組織。沒有現在有效的屋主或屋主沒有可寄的 email 時是 null（與 ownerCanReceiveEmail 一致）。
   * 這是現在的屋主，不是某一封舊信的 `recipientEmail`（屋主可能換過人）。
   */
  resendRecipient: string | null;
  /** 業者記錄的系統外書面通知。沒有記錄是 null。含備註與憑證名稱，只給主辦組織。 */
  externalRecord: ExternalNoticeRecord | null;
  /** 新的在前。 */
  notices: SubleaseOwnerNoticeRecord[];
}

interface NoticeRow {
  id: string;
  origin: SubleaseOwnerNoticeRecord['origin'];
  created_at: Date;
  sent_at: Date | null;
  outbox_status: string | null;
  outbox_error: string | null;
  recipient_email: string;
  subject: string;
  body_text: string;
}

/**
 * 誰能呼叫：已在 `inOrgTx` 內，而且先 authorize 過 `sublease_owner_notice.read`。
 * 查詢限定案件屬於目前組織。不是轉租案件、別的組織的案件、不存在，一律回 `applicable: false` 與空陣列。
 */
export async function getSubleaseOwnerNoticeStatus(tx: OrgTx, caseId: string, now: Date = new Date()): Promise<SubleaseOwnerNoticeStatus> {
  const { rows } = await tx.query<{ completed_on: string | null; has_owner: boolean; owner_email: string | null }>(
    `SELECT to_char(d.completed_on, 'YYYY-MM-DD') AS completed_on,
            EXISTS (SELECT 1 FROM org.case_members m WHERE m.org_id = k.org_id AND m.case_id = k.id AND m.relation = 'owner' AND m.valid_period @> now()) AS has_owner,
            (SELECT p.email FROM org.case_members m JOIN control.parties p ON p.id = m.party_id
              WHERE m.org_id = k.org_id AND m.case_id = k.id AND m.relation = 'owner' AND upper_inf(m.valid_period)
              ORDER BY m.id LIMIT 1) AS owner_email
       FROM org.cases k
       JOIN org.contracts c ON c.id = org.case_contract_id(k.org_id, k.id) AND c.org_id = k.org_id AND c.case_id = k.id
                           AND c.contract_type = 'sublease' AND c.status = 'completed'
       LEFT JOIN LATERAL (
         SELECT (e.occurred_at AT TIME ZONE 'Asia/Taipei')::date AS completed_on
           FROM org.case_events e
          WHERE e.org_id = k.org_id AND e.case_id = k.id AND e.type = 'contract_completed'
          ORDER BY e.id DESC LIMIT 1) d ON true
      WHERE k.id = $1 AND k.case_kind = 'sublease' AND k.org_id = current_setting('app.org_id', true)`,
    [caseId],
  );
  const head = rows[0];
  if (!head) {
    return { applicable: false, completedOn: null, dueOn: null, state: null, channel: null, notified: false, hasOwner: false, ownerCanReceiveEmail: false, resendRecipient: null, externalRecord: null, notices: [] };
  }
  const { rows: noticeRows } = await tx.query<NoticeRow>(
    `SELECT n.id, n.origin, n.created_at, e.sent_at, ob.status AS outbox_status, ob.last_error AS outbox_error, n.recipient_email, n.subject, n.body_text
       FROM org.sublease_owner_notices n
       JOIN org.notification_emails e ON e.org_id = n.org_id AND e.id = n.notification_email_id
       LEFT JOIN LATERAL (
         SELECT o.status, o.last_error FROM org.outbox o
          WHERE o.org_id = n.org_id AND o.action = 'send_email' AND o.subject_type = 'notification_email' AND o.subject_id = e.id
          ORDER BY o.id DESC LIMIT 1) ob ON true
      WHERE n.case_id = $1 AND n.org_id = current_setting('app.org_id', true)
      ORDER BY n.id DESC`,
    [caseId],
  );
  const notices = noticeRows.map(
    (r): SubleaseOwnerNoticeRecord => ({
      id: r.id,
      origin: r.origin,
      queuedAt: r.created_at.toISOString(),
      sentAt: r.sent_at ? r.sent_at.toISOString() : null,
      ...noticeDeliveryOf({ sentAt: r.sent_at, outboxStatus: r.outbox_status, lastError: r.outbox_error }),
      recipientEmail: r.recipient_email,
      subject: r.subject,
      bodyText: r.body_text,
    }),
  );
  const externalRecord = await getExternalNoticeRecord(tx, caseId);
  const sentOn = notices.flatMap((n) => (n.sentAt ? [taipeiDateOf(new Date(n.sentAt))] : [])).sort()[0];
  const ownerCanReceiveEmail = head.has_owner && isMailableOwnerEmail(head.owner_email);
  // 包租契約書寫明雙方同意以契約所載的電子郵件信箱通知，所以屋主收得到 email 時就能用電子方式（電子簽章法第 5 條）
  const duty = deriveSubleaseNotice(
    { effectiveOn: head.completed_on, notifiedOn: externalRecord?.notifiedOn ?? sentOn ?? null, lessorAcceptsElectronic: ownerCanReceiveEmail },
    now,
  );
  return {
    applicable: true,
    completedOn: head.completed_on,
    // 期限與方式由案件模型推導（src/lib/case-model 的 deriveSubleaseNotice）
    dueOn: duty?.dueOn ?? null,
    state: duty?.state ?? null,
    channel: duty?.channel ?? null,
    notified: duty?.state === 'done',
    hasOwner: head.has_owner,
    ownerCanReceiveEmail,
    resendRecipient: ownerCanReceiveEmail ? head.owner_email!.trim() : null,
    externalRecord,
    notices,
  };
}
