// 代辦帳號的線上簽署擋（MIL-258 資料段二，條件第 20 條）。送簽預覽（GET /api/contracts/[id]/practitioners）、送簽 route
// 與合約訂閱者的 beforeSend（contract-signing.ts）用同一個函式，原因一致。權威的閘門是 beforeSend，這裡讓原因提早出現在原因清單。
//
// 代辦帳號（屋主不註冊，由業者代辦）的 email 是保留網域（owner-<ulid>@proxy.invalid），永遠收不到簽署邀請。
// 簽署人裡有這種 email 時，線上簽署不能送出，要改用紙本簽署（紙本簽署不受影響）。
// 判斷只用 isReservedEmail，不查 registry.proxy_owners：簽署人的 email 是送出邀請的唯一依據。

import { isReservedEmail } from '../auth/reserved-email';
import { partyOf, type TypedFields } from '../contract-types';
import { SigningRefusal } from '../signing-module/subscriber';
import type { SendBlockReason } from './check';

/** 固定的錯誤碼。畫面與 route 依這個碼判斷，不看訊息。 */
export const PROXY_OWNER_ONLINE_SIGN_CODE = 'proxy_owner_online_sign_unavailable' as const;

/** 固定的訊息。 */
export const PROXY_OWNER_ONLINE_SIGN_MESSAGE = '這位屋主沒有帳號，請改用紙本簽署';

/** 簽署人的 email 裡有保留網域（代辦帳號）。 */
export function hasProxyOwnerEmail(emails: readonly (string | null | undefined)[]): boolean {
  return emails.some((email) => isReservedEmail(email));
}

/** 合約的兩個當事人裡有代辦帳號。合約欄位還沒填完時，缺的 email 不算。 */
export function contractHasProxyOwner(contract: TypedFields): boolean {
  return hasProxyOwnerEmail((['party_a', 'party_b'] as const).map((role) => partyOf(contract, role).email));
}

/**
 * 線上送簽的原因。紙本不擋，呼叫端對紙本不呼叫這個函式。
 * @returns 沒有代辦帳號回空陣列。
 */
export function proxyOwnerSendReasons(contract: TypedFields): SendBlockReason[] {
  return contractHasProxyOwner(contract) ? [{ code: PROXY_OWNER_ONLINE_SIGN_CODE, message: PROXY_OWNER_ONLINE_SIGN_MESSAGE }] : [];
}

/**
 * beforeSend 的拒絕（權威的閘門）。是 SigningRefusal，簽署模組照 409 回應；
 * 多帶固定的錯誤碼，送簽 route 在 catch 時轉成帶碼的回應。合約與點交證明的訂閱者共用。
 */
export class ProxyOwnerSignRefusal extends SigningRefusal {
  readonly code = PROXY_OWNER_ONLINE_SIGN_CODE;
  constructor() {
    super(409, PROXY_OWNER_ONLINE_SIGN_MESSAGE);
  }
}
