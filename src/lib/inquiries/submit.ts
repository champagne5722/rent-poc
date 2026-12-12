// 前台送出詢問（#761，#569 定案）。兩段交易：
// 1. control 交易呼叫定義者函式寫入詢問。前台讀不到組織的資料，也拿不到收件組織。
// 2. 新建時，再開收件組織的交易寫站內通知與 email（notify() 只寫進 tx 的組織）。
// 通知寫入失敗不影響詢問已經送出：詢問已在刊登者的「詢問」列表裡。
import { notify, NotifyInputError } from '../notifications/notify';
import { dispatchNotificationEmail } from '../notifications/dispatch';
import { withTx } from '../pg/database';
import { isUlid, newUlid } from '../pg/ulid';
import type { OrgTx } from '../pg/with-tx';
import type { InquiryInput } from './input';
import { INQUIRY_NOTICE_VERSION } from './notice';

export const INQUIRY_NOTICE_KIND = 'listing.inquiry';
const MAIL_FROM = '不動產資產管理平台';

/** 送出成功時回 true，刊登不是刊登中時回 false。重複送出也回 true（不讓送出的人分辨）。 */
export async function submitInquiry(listingId: string, input: InquiryInput): Promise<boolean> {
  if (!isUlid(listingId)) return false;
  const row = await withTx({ kind: 'control' }, async (tx) => {
    const { rows } = await tx.query<{ inquiry_id: string; org_id: string; listing_title: string; created: boolean }>(
      'SELECT * FROM org.submit_listing_inquiry($1, $2, $3, $4, $5, $6, $7, $8)',
      [newUlid(), listingId, input.name, input.phone, input.email, input.viewing_note, input.message, INQUIRY_NOTICE_VERSION],
    );
    return rows[0] ?? null;
  });
  if (!row) return false;
  if (row.created) await notifyLister(row.org_id, row.inquiry_id, row.listing_title);
  return true;
}

async function adminEmails(tx: OrgTx): Promise<string[]> {
  const { rows } = await tx.query<{ email: string }>(
    `SELECT DISTINCT p.email
       FROM control.org_memberships m JOIN control.users u ON u.id = m.user_id JOIN control.parties p ON p.id = u.party_id
      WHERE m.org_id = current_setting('app.org_id', true) AND m.role = 'admin'
      ORDER BY p.email`,
  );
  return rows.map((r) => r.email);
}

export function inquiryNoticeText(listingTitle: string, origin: string | undefined = process.env.APP_ORIGIN) {
  const title = '收到新的租屋詢問';
  const body = `「${listingTitle}」收到一筆新的詢問。請到「詢問」查看聯絡方式，聯絡對方安排看屋。`;
  const link = (path: string) => (origin ? `\n${origin.replace(/\/+$/, '')}${path}` : '\n登入後到「詢問」查看。');
  return { title, body, emailText: (path: string) => `${body}${link(path)}` };
}

async function notifyLister(orgId: string, inquiryId: string, listingTitle: string): Promise<void> {
  const linkPath = `/inquiries/${inquiryId}`;
  const text = inquiryNoticeText(listingTitle);
  const outboxIds = await withTx({ kind: 'org', orgId }, async (tx) => {
    const ids: string[] = [];
    const recipients = await adminEmails(tx);
    let inApp = true;
    for (const to of recipients) {
      try {
        const r = await notify(tx, { kind: INQUIRY_NOTICE_KIND, title: text.title, body: text.body, linkPath, inApp, email: { to, from: MAIL_FROM, text: text.emailText(linkPath) } });
        inApp = false;
        if (r.outboxId) ids.push(r.outboxId);
      } catch (error) {
        if (!(error instanceof NotifyInputError)) throw error;
      }
    }
    if (inApp) await notify(tx, { kind: INQUIRY_NOTICE_KIND, title: text.title, body: text.body, linkPath });
    return ids;
  });
  for (const id of outboxIds) await dispatchNotificationEmail(orgId, id).catch(() => undefined);
}
