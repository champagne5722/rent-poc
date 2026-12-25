// 測試用的當事人聯絡資料（#1337）：每一項都填好，送簽前不缺。地址與電話都是假的。

import type { LeasePartyContact } from '../types';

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
