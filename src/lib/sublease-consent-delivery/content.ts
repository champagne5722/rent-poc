// 附件二的交付信（#1053，條例第 29 條第 2 項、ADR-0100 決議 5）。純函式，沒有 I/O。
// 送簽時就寄，之後也會重寄，所以內文不寫合約有沒有生效。
// 信裡只有業者名稱、租賃標的地址與連結，不放次承租人與出租人的姓名、租金與合約的其他內容。

import { SUBLEASE_CONSENT_TEMPLATE } from '../clause-library';

export const CONSENT_DELIVERY_KIND = 'sublease.consent_delivery';

/**
 * 連結在排入寄送的內文裡的代號。內文存在 org.notification_emails，連結的明碼不得進資料庫（ADR-0096 決議 2、ADR-0100 決議 7），
 * 所以派送當下才換成真正的網址（mail.ts）。
 */
export const LINK_PLACEHOLDER = '{{合約交付連結}}';

const oneLine = (value: string, max: number): string => value.replace(/\s+/g, ' ').trim().slice(0, max);

/** 信裡的「7 天」必須等於資料庫給連結的期限（db/migrations/0420 的 interval '7 days'）。delivery-suite.ts 有比對的測試，改天數兩處一起改。 */
export function buildConsentDeliveryMail(input: { operatorName: string; propertyAddress: string }): { subject: string; text: string } {
  const operator = oneLine(input.operatorName, 100) || '包租業者';
  const address = oneLine(input.propertyAddress, 150) || '合約尚未載明';
  return {
    subject: `轉租同意確認書：${address}`,
    text: [
      '您好。',
      `${operator}與您簽訂住宅轉租契約書，依法把出租人（屋主）同意轉租的書面文件交給您。`,
      '',
      `文件：${SUBLEASE_CONSENT_TEMPLATE.name}`,
      `租賃標的：${address}`,
      '',
      '請在 7 天內開啟這個連結下載文件，不必註冊或登入：',
      LINK_PLACEHOLDER,
      '',
      `連結打不開或已過期時，請向${operator}索取新的連結。`,
    ].join('\n'),
  };
}
