import { CONDITION_ANNEX_VERSION } from '@/lib/master-lease-annex';
import type { ConditionAnnex, RepairAnnex } from '@/lib/master-lease-annex/types';
import { ANNEX_LOCKED_REASON, ANNEX_META, type AnnexKind, type ContractAnnexView } from '@/lib/contract-annex/view';
import { unreviewedNotice, currentTemplate } from '@/lib/template-registry';

// 附件頁元件測試用的資料（#986）：測試自己的資料，不依賴示範資料或資料庫。
// 形狀與正式畫面相同（ContractAnnexView）。資料庫的合約換成這個形狀，在 src/lib/contract-annex/from-contract.test.ts 檢查。

/** 送簽之後的包租合約：附件一與附件三都填完整。 */
const SIGNED_CONDITION: Omit<ConditionAnnex, 'filledOn'> = {
  version: CONDITION_ANNEX_VERSION,
  choices: {
    unregistered: 'no', partition: 'yes', smokeAlarm: 'yes', fireEquipment: 'no', fireInspection: 'no', leak: 'no',
    radiationTest: 'no', chlorideTest: 'no', deathDuring: 'no', deathBefore: 'none', water: 'yes', bylaws: 'yes',
    bylawsAttached: 'yes', committee: 'yes', managementFee: 'monthly', arrears: 'no', 'equipment:冷氣': 'on', 'equipment:冰箱': 'on', 'equipment:洗衣機': 'on',
  },
  values: {
    buildingType: '華廈', rooms: '3', halls: '1', baths: '2', managementFeeMonthly: '1,800',
    'equipment:冷氣': '3', 'equipment:冰箱': '1', 'equipment:洗衣機': '1',
  },
};

const SIGNED_REPAIR: RepairAnnex = {
  version: 1,
  entries: {
    '室外:大門': { quantity: '1', handover: 'as_is', damage: 'lessor', cost: 'lessor' },
    '室外:門鎖': { quantity: '1', handover: 'as_is', damage: 'operator', cost: 'operator' },
    '客餐廳及臥室:玻璃窗': { handover: 'after_repair', damage: 'lessor', cost: 'lessor', note: '更換破裂的玻璃後點交' },
    '廚房及衛浴設備等:水龍頭': { quantity: '2', handover: 'as_is', damage: 'other', damageOther: '依損壞原因判定', cost: 'operator' },
  },
  extras: [],
  contact: 'clause',
  contactNote: '',
};

/** 草稿：填了一部分，畫面要列出還差哪些。 */
const DRAFT_CONDITION: Omit<ConditionAnnex, 'filledOn'> = {
  version: CONDITION_ANNEX_VERSION,
  choices: { unregistered: 'no', partition: 'yes', smokeAlarm: 'yes', 'equipment:冷氣': 'on' },
  values: { buildingType: '華廈', rooms: '3', 'equipment:冷氣': '2' },
};

const DRAFT_REPAIR: RepairAnnex = {
  version: 1,
  entries: { '室外:大門': { quantity: '1', handover: 'as_is', damage: 'lessor', cost: 'lessor' } },
  extras: [],
  contact: null,
  contactNote: '',
};


export type AnnexFixtureState = 'draft' | 'signing' | 'completed';

/** 包租契約書的附件頁：草稿可以填（只填了一部分），送簽之後內容固定。 */
export function annexView(kind: AnnexKind, state: AnnexFixtureState = 'draft', over: Partial<ContractAnnexView> = {}): ContractAnnexView {
  const editable = state === 'draft';
  const statusLabel = editable ? '草稿' : state === 'completed' ? '已完成' : '簽署中';
  const meta = ANNEX_META[kind];
  const id = '01JABCDEFGHJKMNPQRSTVWANNX';
  return {
    id,
    caseId: '01JABCDEFGHJKMNPQRSTVWCASE',
    caseTitle: '臺北市測試區測試路 1 號 4 樓',
    documentName: '住宅包租契約書',
    kind,
    ...meta,
    statusLabel,
    signingMethod: 'online',
    host: '乙包租公司',
    lessorName: '好居投資股份有限公司',
    operatorName: '乙包租公司',
    contractDate: editable ? null : '2026-12-01',
    contractDatePrint: null,
    editable,
    lockedReason: editable ? null : ANNEX_LOCKED_REASON,
    legalNotice: unreviewedNotice(currentTemplate('master_lease')),
    conditionAnnex: editable ? { ...DRAFT_CONDITION, filledOn: '' } : { ...SIGNED_CONDITION, filledOn: '2026-12-01' },
    repairAnnex: editable ? DRAFT_REPAIR : SIGNED_REPAIR,
    facts: [
      { label: '狀態', value: statusLabel },
      { label: '合約', value: '住宅包租契約書' },
      { label: '出租人', value: '好居投資股份有限公司' },
      { label: '包租業', value: '乙包租公司' },
      { label: '簽章', value: meta.signers.join('、') },
    ],
    ...over,
  };
}
