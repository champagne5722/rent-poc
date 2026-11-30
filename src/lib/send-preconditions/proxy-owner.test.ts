import { describe, expect, it } from 'vitest';
import { proxyAccountEmail } from '../auth/reserved-email';
import type { ContractType } from '../labels';
import type { TypedFields } from '../contract-types';
import { contractHasProxyOwner, hasProxyOwnerEmail, PROXY_OWNER_ONLINE_SIGN_CODE, PROXY_OWNER_ONLINE_SIGN_MESSAGE, proxyOwnerSendReasons } from './proxy-owner';

// 代辦帳號的線上簽署擋（MIL-258 資料段二，第 20 條）：簽署人的 email 是保留網域時，線上簽署送不出去。
// 四種契約都適用：委託管理（委託人在甲方）、代管的租賃與包租（出租人在甲方）。轉租沒有屋主席位。

const PROXY_EMAIL = proxyAccountEmail('01ARZ3NDEKTSV4RRFFQ69G5FAV');

/** 租賃家族（租賃、包租、轉租）的欄位：甲方是出租人，乙方是承租人。 */
const leaseFamily = (type: ContractType, landlordEmail: string, tenantEmail = 'tenant@example.com'): TypedFields =>
  ({ contract_type: type, fields: { landlordName: '林屋主', landlordEmail, tenantName: '王租客', tenantEmail } }) as unknown as TypedFields;

const management = (mandatorEmail: string, mandataryEmail = 'agent@example.com'): TypedFields =>
  ({ contract_type: 'management', fields: { mandatorName: '林屋主', mandatorEmail, mandataryName: '安心代管', mandataryEmail } }) as unknown as TypedFields;

describe('固定的錯誤碼與訊息', () => {
  it('碼與訊息不變，畫面依碼判斷', () => {
    expect(PROXY_OWNER_ONLINE_SIGN_CODE).toBe('proxy_owner_online_sign_unavailable');
    expect(PROXY_OWNER_ONLINE_SIGN_MESSAGE).toBe('這位屋主沒有帳號，請改用紙本簽署');
  });
});

describe('proxyOwnerSendReasons：四種契約', () => {
  it.each([
    ['委託管理：委託人是代辦帳號', management(PROXY_EMAIL)],
    ['代管的租賃：出租人是代辦帳號', leaseFamily('lease', PROXY_EMAIL)],
    ['包租：出租人是代辦帳號', leaseFamily('master_lease', PROXY_EMAIL)],
  ])('%s：線上送簽擋下，原因是固定的碼與訊息', (_name, contract) => {
    expect(proxyOwnerSendReasons(contract)).toEqual([{ code: PROXY_OWNER_ONLINE_SIGN_CODE, message: PROXY_OWNER_ONLINE_SIGN_MESSAGE }]);
    expect(contractHasProxyOwner(contract)).toBe(true);
  });

  it.each([
    ['委託管理', management('owner@example.com')],
    ['租賃', leaseFamily('lease', 'owner@example.com')],
    ['包租', leaseFamily('master_lease', 'owner@example.com')],
    ['轉租（沒有屋主席位）', leaseFamily('sublease', 'operator@example.com')],
  ])('%s：簽署人都是真的 email，不擋', (_name, contract) => {
    expect(proxyOwnerSendReasons(contract)).toEqual([]);
  });

  it('不分大小寫與結尾的點：保留網域一律算', () => {
    expect(contractHasProxyOwner(leaseFamily('lease', 'Owner-X@PROXY.Invalid.'))).toBe(true);
  });

  it('網域只是含有 invalid 字樣，不算保留網域', () => {
    expect(contractHasProxyOwner(leaseFamily('lease', 'owner@invalidation.example.com'))).toBe(false);
  });

  it('欄位還沒填完（email 是空字串或缺漏）：不算代辦帳號', () => {
    expect(contractHasProxyOwner(leaseFamily('lease', ''))).toBe(false);
    expect(contractHasProxyOwner({ contract_type: 'lease', fields: {} } as unknown as TypedFields)).toBe(false);
  });
});

describe('hasProxyOwnerEmail', () => {
  it('簽署人清單裡任一個是保留網域就是真', () => {
    expect(hasProxyOwnerEmail(['a@example.com', PROXY_EMAIL])).toBe(true);
    expect(hasProxyOwnerEmail(['a@example.com', null, undefined, ''])).toBe(false);
    expect(hasProxyOwnerEmail([])).toBe(false);
  });
});
