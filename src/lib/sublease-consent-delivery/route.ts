import { jsonError, readJson } from '../http';
import { PUBLIC_HEADERS } from '../paper-signing/route-support';
import { isUlid } from '../pg/ulid';
import { CONSENT_RESEND_LIMIT, type DeliveryRefusal } from './deliver';
import { DELIVERY_LINK_INVALID_MESSAGE } from './texts';

// 附件二交付的 route 共用部分（#1053）。

const REFUSALS: Record<DeliveryRefusal, string> = {
  not_applicable: '轉租契約書送簽之後，才能交付轉租同意確認書',
  recipient_not_found: '這個人不是這件案件現在的承租人或共同承租人',
  no_file: '轉租同意確認書沒有電子檔，請交付紙本給這位收件人',
  no_email: '這位收件人沒有可寄的 email，請取得連結後轉交',
  mail_off: '平台目前不寄信，請取得連結後轉交',
  rate_limited: `同一位收件人 24 小時內最多重寄 ${CONSENT_RESEND_LIMIT} 次，請稍後再試，或取得連結後轉交`,
};

const STATUS: Partial<Record<DeliveryRefusal, number>> = { rate_limited: 429, recipient_not_found: 404 };

export const deliveryRefused = (reason: DeliveryRefusal): Response => jsonError(STATUS[reason] ?? 409, REFUSALS[reason], `sublease_consent_${reason}`);

/** 請求本文指定的收件人：`{ "recipient_party_id": string | null }`。null 是契約上沒有 email 的承租人。沒帶或格式不對時回 400。 */
export async function readRecipient(request: Request): Promise<{ partyId: string | null } | Response> {
  const body = await readJson(request);
  const value = typeof body === 'object' && body !== null ? (body as { recipient_party_id?: unknown }).recipient_party_id : undefined;
  return value === null || isUlid(value) ? { partyId: value } : jsonError(400, '請指定收件人', 'sublease_consent_recipient_required');
}

/** 公開入口的標頭與其他連結相同：碼在網址裡，不快取、不送 Referer、不讓搜尋引擎收錄。 */
export { PUBLIC_HEADERS };

/** 所有無效的連結回同一個 404，狀態碼、本文與標頭都相同。 */
export const invalidDeliveryLink = (): Response => jsonError(404, DELIVERY_LINK_INVALID_MESSAGE, { headers: PUBLIC_HEADERS });
