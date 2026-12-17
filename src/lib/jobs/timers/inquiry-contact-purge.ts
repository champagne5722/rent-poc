import { INQUIRY_TENANT_MAIL_KINDS } from '../../inquiries/notice';
import type { OrgTx } from '../../pg/with-tx';
import type { OrgTimer, TimerFire } from './registry';

// 未擬約詢問的聯絡資料刪除（#765，#569 定案第 6 項）。組織層級：scan 與 fire 只看得到該組織的資料。
//
// 依據：個資法第 11 條第 3 項，特定目的消失時應主動刪除。法律沒有明文期限，定案選刊登下架後 90 天。
// 條件：詢問沒有擬約、聯絡資料還在、刊登已下架滿 90 天（重新發布的刊登 unlisted_at 是空的，不會列入）。
// 刪除的欄位：姓名、手機、Email、方便看屋的時間、留言、看屋時間與會合地點。保留筆數、狀態與時間供統計。
// 寄給承租人的信（詢問已送達、看屋時間）的寄件紀錄含 Email，一起刪除（#867、#869）。同一個 Email 在這個組織還有未刪除的詢問時，留到最後一筆才刪。
// 冪等：主體是詢問 ID，事件是 inquiry_contact_purge。刪除後不再符合條件，之後的掃描不會再列它。

export const INQUIRY_CONTACT_PURGE_TIMER = 'inquiry_contact_purge';
export const INQUIRY_CONTACT_PURGE_EVENT = 'inquiry_contact_purge';
export const INQUIRY_RETENTION_DAYS = 90;

const CONDITION = `i.status <> 'drafted' AND i.contact_purged_at IS NULL
  AND l.status = 'unlisted' AND l.unlisted_at <= now() - make_interval(days => ${INQUIRY_RETENTION_DAYS})`;

export const inquiryContactPurgeTimer: OrgTimer = {
  name: INQUIRY_CONTACT_PURGE_TIMER,
  scope: 'org',

  async scan(tx: OrgTx, today: string): Promise<TimerFire[]> {
    const { rows } = await tx.query<{ id: string }>(
      `SELECT i.id FROM org.listing_inquiries i JOIN org.listings l ON l.org_id = i.org_id AND l.id = i.listing_id WHERE ${CONDITION} ORDER BY i.id`,
    );
    return rows.map((r): TimerFire => ({ subjectId: r.id, event: INQUIRY_CONTACT_PURGE_EVENT, date: today }));
  },

  async fire(tx: OrgTx, fire: TimerFire): Promise<void> {
    // 重新核對條件：掃描後刊登可能又發布、詢問可能已擬約
    const { rows } = await tx.query<{ email: string | null }>('SELECT email FROM org.listing_inquiries WHERE id = $1', [fire.subjectId]);
    await tx.query(
      `UPDATE org.listing_inquiries i
          SET contact_purged_at = now(), name = NULL, phone = NULL, email = NULL, viewing_note = NULL, message = NULL,
              viewing_at = NULL, viewing_place = NULL
         FROM org.listings l
        WHERE i.id = $1 AND l.org_id = i.org_id AND l.id = i.listing_id AND ${CONDITION}`,
      [fire.subjectId],
    );
    // 上面沒有刪除聯絡資料時，這筆詢問自己就是「還有未刪除的詢問」，所以寄件紀錄也不會刪
    await tx.query(
      `DELETE FROM org.notification_emails e
        WHERE e.kind = ANY($1) AND e.to_email = $2
          AND NOT EXISTS (SELECT 1 FROM org.listing_inquiries i WHERE i.org_id = e.org_id AND i.email = e.to_email AND i.contact_purged_at IS NULL)`,
      [INQUIRY_TENANT_MAIL_KINDS, rows[0]?.email ?? null],
    );
  },
};
