import { isReservedEmail } from '../auth/reserved-email';
import { BRAND_NAME } from '../brand-name';
import { CASE_PARTY_NAME_SQL } from '../case-store/party-name-sql';
import { getOrgName } from '../case-store/repository';
import { isMockMailerMode } from '../mailer';
import { MEMBER_NAME_HIDDEN } from '../member-name-text';
import { notify, NotifyInputError, type NotifyReceipt } from '../notifications/notify';
import { newUlid } from '../pg/ulid';
import type { OrgTx } from '../pg/with-tx';
import { FAILURE_REASON_MAILBOX, noticeDeliveryOf } from '../sublease-owner-notice/delivery';
import { CANCELLATION_MAIL_KINDS, cancellationMail, UNDELIVERED_ADVICE, UNDELIVERED_TEXT, type NoticeEvent, type UndeliveredReason } from './notice-text';
import { cancellationTenants, type CancellationTenant } from './read';

// 起租前解除通知每一位承租人（#1561，ADR-0125 決議 11，主控定）。
// 送出與完成時各寄一封。沒辦法寄的也留一列，並列給出租人看：站內通知、我的待辦與 GET 的 undelivered。
// 通知不到不擋解除：沒有 Email 的承租人也得用紙本走完（ADR-0100 決議 4）。

const IN_ORG = `org_id = current_setting('app.org_id', true)`;

export interface UndeliveredTenant {
  partyId: string;
  name: string;
  event: NoticeEvent;
  reason: UndeliveredReason;
  /** 固定句子。 */
  reasonText: string;
}

const undeliveredOf = (tenant: { partyId: string; name: string }, event: NoticeEvent, reason: UndeliveredReason): UndeliveredTenant => ({
  partyId: tenant.partyId, name: tenant.name, event, reason, reasonText: UNDELIVERED_TEXT[reason],
});

/** 站內通知主辦組織：哪幾位沒有收到。姓名只給主辦組織看。 */
async function reportUndelivered(tx: OrgTx, caseId: string, event: NoticeEvent, people: readonly UndeliveredTenant[]): Promise<void> {
  if (people.length === 0) return;
  await notify(tx, {
    kind: 'before_start_cancellation.undelivered',
    title: event === 'proposed' ? '有承租人沒有收到起租前解除的通知' : '有承租人沒有收到租約已解除的通知',
    body: `${people.map((p) => `${p.name}（${p.reasonText}）`).join('、')}。${UNDELIVERED_ADVICE[event]}`,
    linkPath: `/cases/${caseId}`,
  });
}

/** 通知每一位承租人，並把沒辦法寄的列給主辦組織。回傳排進寄件匣的信，由 route 在提交後派送。 */
export async function notifyTenants(
  tx: OrgTx,
  input: { caseId: string; cancellationId: string; event: NoticeEvent; termStart: string; expiresOn: string; tenants: readonly CancellationTenant[] },
): Promise<NotifyReceipt[]> {
  const { caseId, cancellationId, event } = input;
  const { rows } = await tx.query<{ org_id: string }>(`SELECT current_setting('app.org_id', true) AS org_id`);
  const from = ((await getOrgName(tx, rows[0].org_id)) ?? BRAND_NAME).slice(0, 100);
  const { subject, text } = cancellationMail(event, input);
  const queued: NotifyReceipt[] = [];
  const undelivered: UndeliveredTenant[] = [];
  for (const tenant of input.tenants) {
    let receipt: NotifyReceipt | null = null;
    let reason: 'no_email' | 'mail_off' | null = isReservedEmail(tenant.email) ? 'no_email' : isMockMailerMode() ? 'mail_off' : null;
    if (reason === null) {
      try {
        receipt = await notify(tx, { kind: CANCELLATION_MAIL_KINDS[event], title: subject, body: text, inApp: false, email: { to: tenant.email, from, caseId } });
      } catch (error) {
        if (!(error instanceof NotifyInputError)) throw error;
        reason = 'no_email';
      }
    }
    await tx.query(
      `INSERT INTO org.before_start_cancellation_notices (id, org_id, case_id, cancellation_id, party_id, event, notification_email_id, not_queued_reason)
       VALUES ($1, current_setting('app.org_id', true), $2, $3, $4, $5, $6, $7)`,
      [newUlid(), caseId, cancellationId, tenant.partyId, event, receipt?.emailId ?? null, reason],
    );
    if (receipt) queued.push(receipt);
    if (reason) undelivered.push(undeliveredOf(tenant, event, reason));
  }
  await reportUndelivered(tx, caseId, event, undelivered);
  return queued;
}

interface NoticeRow {
  party_id: string;
  display_name: string;
  event: NoticeEvent;
  not_queued_reason: 'no_email' | 'mail_off' | null;
  sent_at: Date | null;
  outbox_status: string | null;
  last_error: string | null;
}

/**
 * 姓名是主辦組織自己填的，只給主辦組織看（#1783）。案件換手之後，寄信的系統工作仍讀得到，
 * 但站內通知寫給現在的經手方（notify 看 app.actor_org_id），所以兩者不同組織時不帶姓名。
 */
const NOTICE_NAME_SQL = `CASE WHEN coalesce(nullif(current_setting('app.actor_org_id', true), ''), n.org_id) = n.org_id
                 THEN ${CASE_PARTY_NAME_SQL('n.case_id', 'n.party_id', { at: 'n.created_at' })} ELSE '${MEMBER_NAME_HIDDEN}' END`;

async function noticeRows(tx: OrgTx, column: 'cancellation_id' | 'notification_email_id', id: string): Promise<NoticeRow[]> {
  const { rows } = await tx.query<NoticeRow>(
    `SELECT n.party_id, ${NOTICE_NAME_SQL} AS display_name, n.event, n.not_queued_reason, e.sent_at, ob.status AS outbox_status, ob.last_error
       FROM org.before_start_cancellation_notices n
       LEFT JOIN org.notification_emails e ON e.org_id = n.org_id AND e.id = n.notification_email_id
       LEFT JOIN LATERAL (
         SELECT o.status, o.last_error FROM org.outbox o
          WHERE o.org_id = n.org_id AND o.action = 'send_email' AND o.subject_type = 'notification_email' AND o.subject_id = e.id
          ORDER BY o.id DESC LIMIT 1) ob ON true
      WHERE n.org_id = current_setting('app.org_id', true) AND n.${column} = $1 ORDER BY n.id`,
    [id],
  );
  return rows;
}

/** 這一封沒有到的原因。已寄出，或剛排進寄件匣還沒試過，回 null。 */
function undeliveredReason(row: NoticeRow): UndeliveredReason | null {
  if (row.not_queued_reason) return row.not_queued_reason;
  const { delivery, failureReason } = noticeDeliveryOf({ sentAt: row.sent_at, outboxStatus: row.outbox_status, lastError: row.last_error });
  if (delivery === 'sent') return null;
  if (delivery === 'failed') return failureReason === FAILURE_REASON_MAILBOX ? 'mailbox_rejected' : 'service_failed';
  return row.last_error === null ? null : 'retrying';
}

/**
 * 這一份解除有哪幾位承租人沒有收到通知。等同意時看現在的每一位承租人（送出之後才加入的也算沒收到），
 * 已完成時看完成的那一封。其他結果契約不變，不必補通知，回空陣列。
 */
export async function undeliveredTenants(tx: OrgTx, cancellation: { id: string; caseId: string; status: string }): Promise<UndeliveredTenant[]> {
  if (cancellation.status !== 'pending' && cancellation.status !== 'agreed') return [];
  const event: NoticeEvent = cancellation.status === 'pending' ? 'proposed' : 'agreed';
  const rows = (await noticeRows(tx, 'cancellation_id', cancellation.id)).filter((r) => r.event === event);
  if (event === 'agreed') {
    return rows.flatMap((r) => {
      const reason = undeliveredReason(r);
      return reason ? [undeliveredOf({ partyId: r.party_id, name: r.display_name }, event, reason)] : [];
    });
  }
  return (await cancellationTenants(tx, cancellation.caseId)).flatMap((tenant) => {
    const row = rows.find((r) => r.party_id === tenant.partyId);
    const reason = row ? undeliveredReason(row) : 'joined_later';
    return reason ? [undeliveredOf(tenant, event, reason)] : [];
  });
}

/** 一封信寄送失敗、系統不再重試之後：站內通知主辦組織是哪一位沒收到。由 notifications/dispatch.ts 呼叫，和標成失敗同一個交易。 */
export async function reportFailedMail(tx: OrgTx, caseId: string, emailId: string): Promise<void> {
  for (const row of await noticeRows(tx, 'notification_email_id', emailId)) {
    const reason = undeliveredReason(row);
    if (reason) await reportUndelivered(tx, caseId, row.event, [undeliveredOf({ partyId: row.party_id, name: row.display_name }, row.event, reason)]);
  }
}

/** 我的待辦：主辦組織自己經手、有承租人沒收到通知的解除。完成的只列結案後 30 天內，之後從案件的解除紀錄看。 */
export const AGREED_TODO_DAYS = 30;

export interface UndeliveredCase {
  caseId: string;
  place: string;
  event: NoticeEvent;
  /** 等同意的最後一天；已完成是 null。 */
  expiresOn: string | null;
  people: UndeliveredTenant[];
}

/** 承辦人是自己或還沒有承辦人的案件，和轉租通知出租人的待辦同一個範圍。權限由呼叫端逐案檢查。 */
export async function undeliveredCases(tx: OrgTx, partyId: string): Promise<UndeliveredCase[]> {
  const { rows } = await tx.query<{ id: string; case_id: string; title: string; status: 'pending' | 'agreed'; expires_on: string }>(
    `SELECT s.id, s.case_id, k.title, s.status, to_char(s.expires_on, 'YYYY-MM-DD') AS expires_on
       FROM org.before_start_cancellations s JOIN org.cases k ON k.org_id = s.org_id AND k.id = s.case_id
      WHERE s.${IN_ORG}
        AND ((s.status = 'pending' AND s.expires_on >= org.inspection_today()) OR (s.status = 'agreed' AND s.ended_at > now() - $2::int * interval '1 day'))
        AND (k.assignee_member_id IS NULL
             OR k.assignee_member_id = (SELECT om.id FROM control.org_memberships om JOIN control.users u ON u.id = om.user_id
                                         WHERE om.org_id = k.org_id AND u.party_id = $1 LIMIT 1))
      ORDER BY s.id`,
    [partyId, AGREED_TODO_DAYS],
  );
  const cases: UndeliveredCase[] = [];
  for (const row of rows) {
    const people = await undeliveredTenants(tx, { id: row.id, caseId: row.case_id, status: row.status });
    if (people.length === 0) continue;
    cases.push({ caseId: row.case_id, place: row.title, event: row.status === 'pending' ? 'proposed' : 'agreed', expiresOn: row.status === 'pending' ? row.expires_on : null, people });
  }
  return cases;
}
