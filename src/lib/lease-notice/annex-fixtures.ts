// 測試用的住宅租賃契約 v7 附件一與附件三（#1338）：每一項都填好，送簽前不缺。只給測試引用。

import type { ConditionAnnex } from '../master-lease-annex/types';
import type { TenantRepairAnnex } from './repair-annex-types';

/** 附件一：每一項都填，沒有車位。 */
export const FILLED_LEASE_CONDITION_ANNEX: ConditionAnnex = {
  version: 1,
  filledOn: '2026-12-24',
  choices: {
    unregistered: 'no',
    partition: 'no',
    parking: 'no',
    smokeAlarm: 'yes',
    fireEquipment: 'no',
    fireInspection: 'no',
    leak: 'no',
    radiationTest: 'no',
    chlorideTest: 'no',
    deathDuring: 'no',
    deathBefore: 'none',
    water: 'yes',
    bylaws: 'no',
    committee: 'no',
    arrears: 'no',
  },
  values: { buildingType: '公寓', rooms: '2', halls: '1', baths: '1' },
};

/** 附件三：沒有由承租人修繕的項目，修繕聯絡方式同契約的出租人基本資料。 */
export const FILLED_TENANT_REPAIR_ANNEX: TenantRepairAnnex = {
  version: 1,
  filledOn: '',
  rows: [],
  equipmentZones: {},
  contact: 'lessor_basic',
  manager: { name: '', address: '', phone: '', email: '' },
  contactOther: '',
};
