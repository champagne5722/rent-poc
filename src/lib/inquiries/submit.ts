// 前台送出詢問（#761，#569 定案）。兩段交易：
// 1. control 交易呼叫定義者函式寫入詢問。前台讀不到組織的資料，也拿不到收件組織。
// 2. 新建時，再開收件組織的交易寫站內通知與 email（notify() 只寫進 tx 的組織）。
// 3. 新建時，另開一個收件組織的交易寄確認信給承租人（#867）。重複送出不寄。
// 兩種通知各自處理，失敗不影響另一種，也不影響詢問已經送出：詢問已在刊登者的「詢問」列表裡。
import { notify, NotifyInputError } from '../notifications/notify';
import { dispatchNotificationEmail } from '../notifications/dispatch';
import { withTx } from '../pg/database';
import { isUlid, newUlid } from '../pg/ulid';
import { unattendedOrg, type OrgTx } from '../pg/with-tx';
import type { InquiryInput } from './input';
import { INQUIRY_NOTICE_VERSION, INQUIRY_RECEIPT_KIND, MAIL_FROM } from './notice';

export const INQUIRY_NOTICE_KIND = 'listing.inquiry';

/**
 * 送出成功時回 true，刊登不是刊登中時回 false。重複送出也回 true（不讓送出的人分辨）。
 * now 是收件時間，由呼叫端傳入（#856）：網站傳處理當下的時間，資料庫只收它前後 5 分鐘內的值，只有種子的身分能傳過去的時間。
 * 24 小時內重複送出的判斷也以它為準。時間不得來自請求內容。
 */
export async function submitInquiry(listingId: string, input: InquiryInput, now: Date = new Date()): Promise<boolean> {
  if (!isUlid(listingId)) return false;
  const row = await withTx({ kind: 'control' }, async (tx) => {
    const { rows } = await tx.query<{ inquiry_id: string; org_id: string; listing_title: string; created: boolean }>(
      'SELECT * FROM org.submit_listing_inquiry($1, $2, $3, $4, $5, $6, $7, $8, $9)',
      [newUlid(), listingId, input.name, input.phone, input.email, input.viewing_note, input.message, INQUIRY_NOTICE_VERSION, now],
    );
    return rows[0] ?? null;
  });
  if (!row) return false;
  if (row.created) {
    await keepInquiry('通知刊登者', () => notifyLister(row.org_id, row.inquiry_id, row.listing_title));
    await keepInquiry('寄確認信給承租人', () => sendReceipt(row.org_id, listingId, row.listing_title, input.email));
  }
  return true;
}

/** 詢問已經寫入，後面的通知失敗只記錄，不讓承租人看到送出失敗。紀錄不放個資。 */
async function keepInquiry(step: string, run: () => Promise<void>): Promise<void> {
  try {
    await run();
  } catch (error) {
    console.error(`[inquiries] ${step}失敗：${error instanceof Error ? error.name : '未知錯誤'}`);
  }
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

const absoluteUrl = (origin: string, path: string) => `${origin.replace(/\/+$/, '')}${path}`;

export function inquiryNoticeText(listingTitle: string, origin: string | undefined = process.env.APP_ORIGIN) {
  const title = '收到新的租屋詢問';
  const body = `「${listingTitle}」收到一筆新的詢問。請到「詢問」查看聯絡方式，聯絡對方安排看屋。`;
  const link = (path: string) => (origin ? `\n${absoluteUrl(origin, path)}` : '\n登入後到「詢問」查看。');
  return { title, body, emailText: (path: string) => `${body}${link(path)}` };
}

async function notifyLister(orgId: string, inquiryId: string, listingTitle: string): Promise<void> {
  const linkPath = `/inquiries/${inquiryId}`;
  const text = inquiryNoticeText(listingTitle);
  const outboxIds = await withTx(unattendedOrg(orgId), async (tx) => {
    const ids: string[] = [];
    const recipients = await adminEmails(tx);
    let inApp = true;
    for (const to of recipients) {
      try {
        const r = await notify(tx, { kind: INQUIRY_NOTICE_KIND, title: text.title, body: text.body, linkPath, inApp, email: { to, from: MAIL_FROM, text: text.emailText(linkPath), caseId: null } });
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

/**
 * 寄給承租人的確認信。任何人都能填別人的 Email，所以信裡不放送出者填的任何文字（姓名、手機、留言、方便看屋的時間），
 * 否則平台會變成替陌生人傳話的管道。
 */
export function inquiryReceiptText(listingId: string, listingTitle: string, origin: string | undefined = process.env.APP_ORIGIN) {
  const body = [
    `你對「${listingTitle}」的詢問已送達刊登者。`,
    ...(origin ? [absoluteUrl(origin, `/rent/listings/${listingId}`)] : []),
    '',
    '接下來：',
    '1. 刊登者會用你填的手機或 Email 聯絡你。',
    '2. 看屋的時間與地點，由你和刊登者約定。',
    '3. 決定承租後，簽約由刊登者發起，你會收到簽署服務的信。',
    '',
    '平台不帶看，也不收定金。',
    '如果這筆詢問不是你送出的，請忽略這封信。',
  ].join('\n');
  return { title: '你的租屋詢問已送達', body };
}

async function sendReceipt(orgId: string, listingId: string, listingTitle: string, to: string): Promise<void> {
  const text = inquiryReceiptText(listingId, listingTitle);
  const { outboxId } = await withTx(unattendedOrg(orgId), (tx) =>
    notify(tx, { kind: INQUIRY_RECEIPT_KIND, title: text.title, body: text.body, inApp: false, email: { to, from: MAIL_FROM, caseId: null } }),
  );
  await dispatchNotificationEmail(orgId, outboxId);
}
