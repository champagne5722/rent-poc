// 測試用的租賃標的（#1337）：登記標示與契約自己的項目都填好，送簽前不缺。地址、建號與編號都是假的。

import type { PremisesMark } from '../premises-mark';
import type { LeasePremisesFields, LeasePremisesTerms } from '../types';

/** 沒有車位的登記標示：每個必填項目都填好。 */
export const FILLED_PREMISES_MARK: PremisesMark = {
  landSection: '測試',
  landSubSection: '一',
  landLotNos: '123-4',
  exclusiveArea: 45.67,
  mainFloors: [{ floor: '5', area: 40.12 }],
  mainUse: '住家用',
  hasParking: false,
};

/** 出租全部、無他項權利、無查封。 */
export const FILLED_PREMISES_TERMS: LeasePremisesTerms = {
  scope: 'whole',
  encumbrance: 'no',
  seizure: 'no',
};

/** 契約欄位裡的租賃標的，三種租賃類契約共用：填好之後送簽前不缺。權利範圍由伺服器端建立草稿時帶入，不在這裡。 */
export const FILLED_PREMISES_FIELDS: Pick<LeasePremisesFields, 'propertyBuildingNo' | 'premises' | 'premisesTerms'> = {
  propertyBuildingNo: '01234-000',
  premises: FILLED_PREMISES_MARK,
  premisesTerms: FILLED_PREMISES_TERMS,
};
