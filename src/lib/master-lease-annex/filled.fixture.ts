// 填好的立約日、附件一與附件三。只給測試與示範資料的測試引用（檔名 .fixture.ts）。

import type { MasterLeaseContractFields } from '../types';
import type { ConditionAnnex, OperatorRepairAnnex } from './types';
import { CONDITION_ANNEX_VERSION } from './definition';

export const FILLED_MASTER_ANNEXES: Pick<MasterLeaseContractFields, 'contractDate' | 'conditionAnnex' | 'repairAnnex'> = {
  contractDate: '2026-12-20',
  conditionAnnex: {
    version: CONDITION_ANNEX_VERSION,
    filledOn: '2026-12-18',
    choices: {
      unregistered: 'no',
      partition: 'no',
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
  },
  repairAnnex: { version: 1, entries: { '室外:大門': { quantity: '1', handover: 'as_is', damage: 'lessor', cost: 'lessor' } }, extras: [], contact: 'clause', contactNote: '' },
};

/** 填好的轉租附件一（#1318）：照轉租公告每一項都填，第 9 項選轉租才有的「承租人」。 */
export const FILLED_SUBLEASE_CONDITION_ANNEX: ConditionAnnex = {
  ...FILLED_MASTER_ANNEXES.conditionAnnex!,
  filledOn: '2026-12-24',
  choices: { ...FILLED_MASTER_ANNEXES.conditionAnnex!.choices, water: 'no', waterRepair: 'lessee' },
};

/** 填好的轉租附件三（#1319）：有、無修繕責任各一項，修繕後點交有寫修繕方式，自己加一項設備，聯絡方式同包租業基本資料。 */
export const FILLED_OPERATOR_REPAIR_ANNEX: OperatorRepairAnnex = {
  version: 1,
  entries: {
    '室外:大門': { quantity: '1', handover: 'as_is', repair: 'yes' },
    '客餐廳及臥室:紗門': { quantity: '2', handover: 'after_repair', repair: 'no', note: '更換紗網' },
  },
  extras: [{ item: '熱水器', quantity: '1', handover: 'as_is', repair: 'yes' }],
  contact: 'clause',
  contactNote: '',
};
