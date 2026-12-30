// 刊登者記下、改期或取消看屋時間（#869）。時間由刊登者和承租人自己談定，平台只記錄，並寄信給承租人。
// 紀錄與寄件列在同一個組織交易寫入，提交後才寄信。寄信失敗不影響紀錄。
import { dispatchNotificationEmail } from '../notifications/dispatch';
import { notify, NotifyInputError } from '../notifications/notify';
import { withTx } from '../pg/database';
import { unattendedOrg, type OrgTx } from '../pg/with-tx';
import { completeOutbox } from '../signing-module/outbox';
import { MAIL_FROM, VIEWING_MAIL_KIND, type ViewingMailKind } from './notice';
import type { InquiryStatus } from './repository';
import { viewingEditable, viewingTimeLong, type ViewingInput } from './viewing-input';

export type ViewingChange = 'set' | 'changed' | 'cancelled' | 'none';
/** 承租人的信：已寄出、沒有寄出、不需要寄。 */
export type ViewingMail = 'sent' | 'not_sent' | 'none';

export type ViewingOutcome =
  | { kind: 'not_found' }
  /** 已擬約、已結束或聯絡資料已刪除。 */
  | { kind: 'locked' }
  /** 看屋時間已過，不能取消。 */
  | { kind: 'passed' }
  | { kind: 'ok'; change: ViewingChange; outboxId: string | null };

interface Current {
  status: InquiryStatus;
  contact_purged_at: string | null;
  email: string | null;
  title: string;
  viewing: ViewingInput | null;
}

async function lockInquiry(tx: OrgTx, id: string): Promise<Current | null> {
  const { rows } = await tx.query<{
    status: InquiryStatus; contact_purged_at: Date | string | null; email: string | null; title: string; viewing_at: Date | string | null; viewing_place: string | null;
  }>(
    `SELECT i.status, i.contact_purged_at, i.email, l.title, i.viewing_at, i.viewing_place
       FROM org.listing_inquiries i JOIN org.listings l ON l.org_id = i.org_id AND l.id = i.listing_id
      WHERE i.id = $1 FOR UPDATE OF i`,
    [id],
  );
  const r = rows[0];
  if (!r) return null;
  const viewing = r.viewing_at !== null && r.viewing_place !== null ? { viewing_at: new Date(r.viewing_at).toISOString(), viewing_place: r.viewing_place } : null;
  return { status: r.status, contact_purged_at: r.contact_purged_at === null ? null : new Date(r.contact_purged_at).toISOString(), email: r.email, title: r.title, viewing };
}

/** 記下或改期。時間與地點都沒有變時不寫入也不寄信。 */
export async function setInquiryViewing(tx: OrgTx, id: string, input: ViewingInput): Promise<ViewingOutcome> {
  const current = await lockInquiry(tx, id);
  if (!current) return { kind: 'not_found' };
  if (!viewingEditable(current)) return { kind: 'locked' };
  const before = current.viewing;
  if (before && before.viewing_at === input.viewing_at && before.viewing_place === input.viewing_place) return { kind: 'ok', change: 'none', outboxId: null };
  await tx.query(`UPDATE org.listing_inquiries SET viewing_at = $2, viewing_place = $3, status = 'contacted' WHERE id = $1`, [id, input.viewing_at, input.viewing_place]);
  const change = before ? 'changed' : 'set';
  return { kind: 'ok', change, outboxId: await enqueueMail(tx, change, current, input) };
}

/** 取消看屋：清掉時間與地點，狀態不變。本來就沒有看屋時間時什麼都不做。 */
export async function cancelInquiryViewing(tx: OrgTx, id: string, now: Date): Promise<ViewingOutcome> {
  const current = await lockInquiry(tx, id);
  if (!current) return { kind: 'not_found' };
  if (!viewingEditable(current)) return { kind: 'locked' };
  const before = current.viewing;
  if (!before) return { kind: 'ok', change: 'none', outboxId: null };
  if (new Date(before.viewing_at).getTime() <= now.getTime()) return { kind: 'passed' };
  await tx.query('UPDATE org.listing_inquiries SET viewing_at = NULL, viewing_place = NULL WHERE id = $1', [id]);
  return { kind: 'ok', change: 'cancelled', outboxId: await enqueueMail(tx, 'cancelled', current, before) };
}

/**
 * 寄給承租人的信。只放刊登者填的時間與地點，不放承租人填的文字（理由同 submit.ts 的確認信）。
 * 取消的信帶原本的時間與地點，讓承租人知道取消的是哪一次。
 */
function viewingMailText(kind: ViewingMailKind, listingTitle: string, viewing: ViewingInput): { title: string; body: string } {
  const when = viewingTimeLong(viewing.viewing_at);
  const footer = ['', '平台不帶看，也不收定金。', '如果你沒有詢問過這間租屋，請忽略這封信。'];
  if (kind === 'cancelled') {
    return {
      title: '看屋已取消',
      body: [
        `「${listingTitle}」的看屋已取消，你不必前往。`,
        '',
        `取消的時間：${when}（台北時間）`,
        `取消的地點：${viewing.viewing_place}`,
        '',
        '要重新約時間，請直接聯絡刊登者。',
        ...footer,
      ].join('\n'),
    };
  }
  const changed = kind === 'changed';
  return {
    title: changed ? '看屋已改期' : '看屋時間已約定',
    body: [
      changed ? `「${listingTitle}」的看屋已改期。請以這封信為準，先前信裡的時間與地點不再適用。` : `刊登者記下了你們談好的看屋時間，租屋是「${listingTitle}」。`,
      '',
      `時間：${when}（台北時間）`,
      `地點：${viewing.viewing_place}`,
      '',
      '時間不對或要改期，請直接聯絡刊登者。',
      ...footer,
    ].join('\n'),
  };
}

/** 同一個人、同一間租屋還沒寄出的舊看屋信不再寄，否則排程補寄時，承租人會收到已經改掉的時間。 */
async function skipSupersededMails(tx: OrgTx, email: string, listingTitle: string): Promise<void> {
  await tx.query(
    `UPDATE org.outbox o SET status = 'skipped', last_error = '已有較新的看屋信', updated_at = now(), completed_at = now()
       FROM org.notification_emails e
      WHERE o.org_id = e.org_id AND o.subject_id = e.id AND o.action = 'send_email' AND o.status = 'pending'
        AND e.to_email = $1 AND e.kind = ANY($2) AND position($3 IN e.body_text) > 0`,
    [email, Object.values(VIEWING_MAIL_KIND), listingTitle],
  );
}

async function enqueueMail(tx: OrgTx, kind: ViewingMailKind, current: Current, viewing: ViewingInput): Promise<string | null> {
  if (!current.email) return null;
  await skipSupersededMails(tx, current.email, current.title);
  const text = viewingMailText(kind, current.title, viewing);
  // 已擬約的詢問不能再改看屋時間，所以這時還沒有案件
  try {
    const receipt = await notify(tx, {
      kind: VIEWING_MAIL_KIND[kind], title: text.title, body: text.body, inApp: false, email: { to: current.email, from: MAIL_FROM, caseId: null },
    });
    return receipt.outboxId;
  } catch (error) {
    // notify() 在寫入之前就檢查輸入，所以交易還能提交，看屋時間照樣記下
    if (error instanceof NotifyInputError) return null;
    throw error;
  }
}

/** 交易提交後呼叫。沒有寄出時不排自動重試：畫面已請刊登者直接通知承租人，之後補寄會送出過時的時間。 */
export async function sendViewingMail(orgId: string, outcome: Extract<ViewingOutcome, { kind: 'ok' }>): Promise<ViewingMail> {
  if (outcome.change === 'none') return 'none';
  const { outboxId } = outcome;
  if (!outboxId) return 'not_sent';
  try {
    const result = await dispatchNotificationEmail(orgId, outboxId);
    if (result.kind === 'sent') return 'sent';
    if (result.kind === 'failed') await stopRetry(orgId, outboxId);
  } catch (error) {
    console.error(`[inquiries] 寄看屋的信失敗：${error instanceof Error ? error.name : '未知錯誤'}`);
    await stopRetry(orgId, outboxId).catch(() => undefined);
  }
  return 'not_sent';
}

const stopRetry = (orgId: string, outboxId: string) =>
  withTx(unattendedOrg(orgId), (tx) => completeOutbox(tx, outboxId, { status: 'skipped', note: '看屋的信沒有寄出，已請刊登者直接通知承租人' }));
