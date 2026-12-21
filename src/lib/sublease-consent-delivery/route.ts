import { jsonError } from '../http';
import { PUBLIC_HEADERS } from '../paper-signing/route-support';
import { CONSENT_RESEND_LIMIT, type DeliveryRefusal } from './deliver';
import { DELIVERY_LINK_INVALID_MESSAGE } from './texts';

// 附件二交付的 route 共用部分（#1053）。

const REFUSALS: Record<DeliveryRefusal, string> = {
  not_applicable: '轉租案件生效之後，才能交付轉租同意確認書',
  no_file: '轉租同意確認書沒有電子檔，請交付紙本給次承租人',
  no_email: '次承租人沒有可寄的 email，請取得連結後轉交',
  mail_off: '平台目前不寄信，請取得連結後轉交',
  rate_limited: `24 小時內最多重寄 ${CONSENT_RESEND_LIMIT} 次，請稍後再試，或取得連結後轉交`,
};

export const deliveryRefused = (reason: DeliveryRefusal): Response => jsonError(reason === 'rate_limited' ? 429 : 409, REFUSALS[reason], `sublease_consent_${reason}`);

/** 公開入口的標頭與其他連結相同：碼在網址裡，不快取、不送 Referer、不讓搜尋引擎收錄。 */
export { PUBLIC_HEADERS };

/** 所有無效的連結回同一個 404，狀態碼、本文與標頭都相同。 */
export const invalidDeliveryLink = (): Response => jsonError(404, DELIVERY_LINK_INVALID_MESSAGE, { headers: PUBLIC_HEADERS });
