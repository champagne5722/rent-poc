// 測試用的當事人聯絡資料（#1337）：每一項都填好，送簽前不缺。地址與電話都是假的。

import type { LeaseFamilyTerms, LeasePartyContact } from '../types';

export const FILLED_LESSOR_CONTACT: LeasePartyContact = {
  registeredAddress: '臺北市（示範）大安區測試路 10 號',
  mailingAddress: '臺北市（示範）大安區測試路 10 號 3 樓',
  phone: '0912-000-111',
};

export const FILLED_LESSEE_CONTACT: LeasePartyContact = {
  registeredAddress: '新北市（示範）板橋區測試街 20 號',
  mailingAddress: '新北市（示範）板橋區測試街 20 號 5 樓',
  phone: '0922-000-222',
};

const FILLED_OPERATOR: LeasePartyContact = { representative: '王代表', registeredAddress: '臺北市（示範）中正區測試路 30 號', phone: '02-0000-3333' };
const FILLED_MANAGER = { mailingAddress: '臺北市（示範）中正區測試路 30 號 2 樓', phone: '0933-000-444', email: 'manager@example.com' };

/** 包租契約書 v6 的當事人與管理人員資料（#1317）：甲方是出租人，乙方是包租業。平台帶入的鍵（公司名稱、證書字號等）不在這裡。 */
export const FILLED_MASTER_LEASE_CONTACTS: LeaseFamilyTerms = { partyA: FILLED_LESSOR_CONTACT, partyB: FILLED_OPERATOR, manager: FILLED_MANAGER };
/** 轉租契約書 v5 的同一組：甲方是包租業，乙方是承租人。 */
export const FILLED_SUBLEASE_CONTACTS: LeaseFamilyTerms = { partyA: FILLED_OPERATOR, partyB: FILLED_LESSEE_CONTACT, manager: FILLED_MANAGER };
