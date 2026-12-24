// 委託管理合約送簽前缺漏欄位的分組（MIL-212 畫面段甲）。純函式，沒有 I/O，client 端的 wizard 也能引用。
//
// 委託人的戶籍地址、通訊地址與聯絡電話只由委託人自己填，業者填不了。
// 電子通知的同意也只由委託人本人選（#1321）。缺漏清單把這幾項分開，確認頁提示業者「請委託人到平台填寫」，不叫業者去補。

import { MANDATOR_PENDING_LABELS } from './management-notice-fields';
import type { ManagementContractFields } from './types';

/** 送簽 route 因為委託人的資料沒填而回 400 時帶的原因碼（`POST /api/contracts/[id]/send`）。 */
export const MANDATOR_CONTACT_REQUIRED_CODE = 'mandator_contact_required';

/** 送簽前缺漏的欄位，分成業者要處理的與要請委託人處理的。 */
export function splitSendMissing(missing: readonly string[]): { practice: string[]; mandator: string[] } {
  return {
    practice: missing.filter((label) => !MANDATOR_PENDING_LABELS.includes(label)),
    mandator: missing.filter((label) => MANDATOR_PENDING_LABELS.includes(label)),
  };
}

/** 委託人填的三個值是否都已填。 */
export function mandatorContactFilled(fields: Pick<ManagementContractFields, 'mandatorContact'>): boolean {
  const c = fields.mandatorContact;
  return [c?.registeredAddress, c?.mailingAddress, c?.phone].every((v) => !!v && v.trim() !== '');
}
