// 測試用的住宅租賃契約 v7 租賃標的與當事人聯絡資料（#1337）：每一項都填好，送簽前不缺。只給測試引用。
// 地址、建號與電話都是假的。權利範圍由伺服器端建立草稿時帶入，不在這裡。

import { FILLED_PREMISES_MARK, FILLED_PREMISES_TERMS } from '../lease-premises/fixtures';
import { FILLED_LESSEE_CONTACT, FILLED_LESSOR_CONTACT } from '../lease-party-contact/fixtures';
import type { LeaseContractFields } from '../types';

export const FILLED_LEASE_PREMISES_FIELDS: Pick<LeaseContractFields, 'propertyBuildingNo' | 'premises' | 'premisesTerms' | 'partyA' | 'partyB'> = {
  propertyBuildingNo: '01234-000',
  premises: FILLED_PREMISES_MARK,
  premisesTerms: FILLED_PREMISES_TERMS,
  partyA: FILLED_LESSOR_CONTACT,
  partyB: FILLED_LESSEE_CONTACT,
};
