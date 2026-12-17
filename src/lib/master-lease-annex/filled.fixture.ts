// 填好的立約日、附件一與附件三。只給測試與示範資料的測試引用（檔名 .fixture.ts）。

import type { MasterLeaseContractFields } from '../types';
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
