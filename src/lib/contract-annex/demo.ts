import { detailAccountsFor } from '../demo-seed/mock-data/case-detail';
import { CASES, contractNameOf } from '../demo-seed/mock-data/cases';
import type { AccountEmail } from '../demo-seed/mock-data/codes';
import { CONTRACTS } from '../demo-seed/mock-data/contracts';
import { offsetForRunDate, shiftDate, type SpecDate } from '../demo-seed/mock-data/dates';
import { orgName, personName, unitsPlace } from '../demo-seed/mock-data/my-todo-rows';
import { CONDITION_ANNEX_VERSION } from '../master-lease-annex';
import type { ConditionAnnex, RepairAnnex } from '../master-lease-annex/types';
import { currentTemplate, unreviewedNotice } from '../template-registry';
import type { ContractDocView } from '../contract-doc/view';
import { ANNEX_LINKS, ANNEX_LOCKED_REASON, ANNEX_META, type AnnexKind, type ContractAnnexView } from './view';

// 附件頁的示範資料（#862）：把示範資料的包租案件換成畫面要的形狀。只有純函式，不連資料庫。
// 看得到哪些案件由案件詳情決定，附件頁跟著案件走。文字不得出現示範資料的內部代號。
// 示範資料的簽署方式固定是電子簽署。
// 進到契約階段的包租案件才有附件：已排定租期（termStart）的包租案件。示範資料裡的這類案件只有草稿、簽署中、生效中與已結案。草稿可以填，送簽之後內容固定。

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

/** 有附件頁的案件代號：進到契約階段的包租案件。 */
export const ANNEX_CASES: readonly string[] = CASES.filter((c) => c.kind === 'master_lease' && 'termStart' in c).map((c) => c.code);

/** 文件頁「附件」區段的示範資料：有附件頁的案件代號回兩份附件，其他回 null。 */
export function demoAnnexLinks(code: string): ContractDocView['attachments'] {
  return ANNEX_CASES.includes(code) ? ANNEX_LINKS.map((link) => ({ ...link })) : null;
}

/** 看得到這份附件的示範帳號，跟著案件走。 */
export function annexAccountsFor(code: string) {
  return ANNEX_CASES.includes(code) ? detailAccountsFor(code) : [];
}

/** 一個示範帳號看一份附件；這個帳號看不到那件案件、或案件沒有附件時回 null。日期平移到 today。 */
export function demoContractAnnex(email: AccountEmail, code: string, kind: AnnexKind, today: SpecDate): ContractAnnexView | null {
  if (!annexAccountsFor(code).some((a) => a.email === email)) return null;
  const c = CASES.find((x) => x.code === code);
  if (!c || c.kind !== 'master_lease') return null;
  const rec = CONTRACTS.find((x) => x.case === code);
  const offset = offsetForRunDate(today);
  const day = (d: SpecDate) => shiftDate(d, offset);
  const editable = c.state === 'draft';
  const sentOn = rec?.history.find((h) => h.event === 'sent_for_signing')?.on;
  const contractItem = rec?.checklist.find((i) => i.documentType === 'contract');
  const statusLabel = editable ? '草稿' : contractItem?.status === 'done' ? '已完成' : '簽署中';
  const filledOn = day(c.createdOn);
  const conditionAnnex: ConditionAnnex = editable ? { ...DRAFT_CONDITION, filledOn: '' } : { ...SIGNED_CONDITION, filledOn };
  const lessorName = personName(c.lessor);
  const operatorName = orgName(c.host);
  const meta = ANNEX_META[kind];
  return {
    id: c.code,
    caseId: c.code,
    caseTitle: unitsPlace(c.units),
    documentName: contractNameOf(c.kind),
    kind,
    ...meta,
    statusLabel,
    signingMethod: 'online',
    host: operatorName,
    lessorName,
    operatorName,
    contractDate: sentOn ? day(sentOn) : null,
    editable,
    lockedReason: editable ? null : ANNEX_LOCKED_REASON,
    legalNotice: unreviewedNotice(currentTemplate('master_lease')),
    conditionAnnex,
    repairAnnex: editable ? DRAFT_REPAIR : SIGNED_REPAIR,
    facts: [
      { label: '狀態', value: statusLabel },
      { label: '合約', value: contractNameOf(c.kind) },
      { label: '出租人', value: lessorName },
      { label: '包租業', value: operatorName },
      { label: '簽章', value: meta.signers.join('、') },
    ],
  };
}
