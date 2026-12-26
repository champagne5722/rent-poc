// 詢問表單的個資告知（個資法第 8 條第 1 項）。文字改了就換版本，詢問記下小林看到的版本（#569 定案）。
import { BRAND_NAME } from '../brand-name';

export const INQUIRY_NOTICE_VERSION = 'inquiry-2026-12-18-2';

export const INQUIRY_NOTICE_TEXT = [
  '蒐集者：本平台，以及這筆租屋的刊登者。',
  '目的：把你的詢問轉交給刊登者，寄確認信給你，通知你談好的看屋時間，讓刊登者聯絡你、安排看屋與擬約。',
  '類別：姓名、手機、Email、方便看屋的時間與留言。',
  '期間與對象：只交給這筆租屋的刊登者。沒有擬約時，刊登下架後 90 天刪除聯絡資料。',
  '權利：你得向刊登者請求查詢、更正或刪除你的資料。',
  '不提供的影響：姓名、手機、Email 沒有填，無法送出詢問。',
].join('\n');

/** 寄給承租人的確認信的種類（#867）。刪除詢問的聯絡資料時，用它找出要一起刪的寄件紀錄。 */
export const INQUIRY_RECEIPT_KIND = 'inquiry.received';

export type ViewingMailKind = 'set' | 'changed' | 'cancelled';

/** 寄給承租人的看屋信的種類（#869）。 */
export const VIEWING_MAIL_KIND: Record<ViewingMailKind, string> = {
  set: 'inquiry.viewing_set',
  changed: 'inquiry.viewing_changed',
  cancelled: 'inquiry.viewing_cancelled',
};

/** 寄給承租人的每一種信。刪除聯絡資料時一起刪除寄件紀錄。 */
export const INQUIRY_TENANT_MAIL_KINDS: readonly string[] = [INQUIRY_RECEIPT_KIND, ...Object.values(VIEWING_MAIL_KIND)];

/** 寄給刊登者與承租人的信的寄件名義。 */
export const MAIL_FROM = BRAND_NAME;
