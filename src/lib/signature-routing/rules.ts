// 簽章分流規則表（ADR-0018 決議 5、7）。
// 規則表是程式碼內的資料常數，只經 PR 修改，不建資料表。改順序時只改這份資料。
// 每個席位的 rule_id 是「列的 id」加「席位名」。簽署序列送簽時凍結，簽章紀錄存 rule_id 與 rule_version。
//
// 所有列的法律狀態都是「待法務確認」（MIL-62）。這裡的假設：
// - 順序原則：非業者的當事人先簽，執業人員其次，執業主體的當事人最後，經紀人排在最後（決議 4）。
// - §32 席位的證書種類是 rental_housing_manager，專任要求為 true。
// - 經紀人席位的證書種類是 real_estate_broker，專任要求為 false。經紀營業員禁止簽章（P0-12 規則 7），所以證書種類不含 real_estate_sales_agent。
// - 點交證明與退還證明的 §32 第 4、6 款，依條文文義推得。
//
// 用詞（ADR-0030 決議 2）：列的 id 在簽章紀錄裡已凍結，不改名。讀 id 時照下表換讀。
//   id 中的 master_lease        轉租案件（案件種類 sublease）
//   id 中的 lessee_master_lessor 包租案件（案件種類 master_lease，屋主租給包租業者那一份）
// 版本 2 之前，點交證明、押金結算單與退還證明不帶「承租人是否為包租業者」，所以包租案件沿用自管那一列（待法務確認）。
// 版本 3 起，點交證明的包租案件有自己的列（第 14 列，id `handover_certificate.lessee_master_lessor`）：
// 條例第 32 條第 1 項第 4 款對代管與包租業務都適用，罰則是第 38 條第 4 款（調研 docs/research/repair-inspection-registry-law.md 第 3 題）。
// 押金結算單與退還證明的包租案件仍沿用自管那一列，這一階段不動。

import type { StatutoryCaseKind } from '../cases';
import type { SignerVerifyMethod } from '../signing-module/verification';
import type { ContractSignerRole } from '../types';
import type {
  PractitionerEntitySource,
  PractitionerRequirement,
  SignatureFieldPage,
  DocumentType,
  LeaseBusinessType,
} from './types';

/**
 * 規則表版本。任何一列的順序、角色、依據或條件改動時加一。
 * - 版本 1：條件看業務類型與「承租人是否為包租業者」（ADR-0018 決議 5）。
 * - 版本 2：條件改看案件種類（ADR-0030 決議 2、3，MIL-197）。列的 id、席位、順序與依據都沒有改。
 *   所以版本 1 凍結的 `rule_id` 與簽署區域 `slot` 在版本 2 仍然解析得到，見 `findSeatRule`。
 * - 版本 3：點交證明的包租案件改要專任管理人員簽章（MIL-138 段二）。第 7 列縮成租賃案件自管，
 *   新增第 14 列。其他列的 id、席位、順序與依據都沒有改，舊版規則下已建立的簽章紀錄與簽署區域不受影響。
 *   第 14 列標 `sinceVersion: 3`：版本 1、2 沒有這一列，用舊版解析它的 rule_id 回 null。
 * - 版本 4：新增第 15 列，委託租賃案件的房屋委託租賃契約書（#855，ADR-0106 決議 1）。其他列不變。
 */
export const SIGNATURE_RULES_VERSION = 4;

/**
 * 仍能解讀的規則表版本。版本 2 只換條件，列 id 與席位不變，所以版本 1、2 共用同一份規則表。
 * 版本 3 多一列（有 `sinceVersion` 的列），其他列不變。
 */
export const SUPPORTED_RULE_VERSIONS: readonly number[] = [1, 2, 3, 4];

interface SeatTemplate {
  role: ContractSignerRole;
  /**
   * 這個席位的驗證方式覆寫。沒有預設值：驗證方式的來源是簽署模組的簽署人驗證設定（ADR-0098）。
   * 第一版沒有任何席位覆寫。
   */
  verifyMethods?: readonly SignerVerifyMethod[];
  /** 覆蓋列的依據。經紀人席位的依據與所在列不同。 */
  statuteRef?: string;
  requiredFieldPages?: readonly SignatureFieldPage[];
  practitioner?: PractitionerRequirement;
  /** 覆蓋席位名（rule_id 的最後一段）。預設是角色。 */
  seatName?: string;
}

const partyA: SeatTemplate = { role: 'party_a' };
const partyB: SeatTemplate = { role: 'party_b' };

/** §32 的專任管理人員席位。 */
const manager = (
  entitySource: PractitionerEntitySource,
  requiredFieldPages: readonly SignatureFieldPage[] = ['body'],
): SeatTemplate => ({
  role: 'practitioner',
  requiredFieldPages,
  practitioner: { certificateKinds: ['rental_housing_manager'], fullTime: true, entitySource },
});

/**
 * 條件：文件類型加案件種類（ADR-0030 決議 2）。
 * `businessType` 只限縮租賃案件：業務類型只留給租賃案件，分自管與代管（決議 3）。
 * 沒有寫 `businessType` 的列，租賃案件的自管與代管都適用。其他案件種類沒有業務類型，不看這個欄位。
 */
interface RuleCondition {
  documentType: DocumentType;
  caseKinds: readonly StatutoryCaseKind[];
  businessType?: LeaseBusinessType;
}

interface SequenceRule {
  /** 列的 id，也是 rule_id 的前綴。 */
  id: string;
  when: RuleCondition;
  /** 沒有 seats 代表「不送簽，由雙方確認」。 */
  seats: readonly SeatTemplate[] | null;
  statuteRef: string;
  /** 這一列從哪個規則表版本起存在。沒有寫的列從版本 1 就有。`findSeatRule` 用它擋下舊版解析新列。 */
  sinceVersion?: number;
  /**
   * 紙本簽署的「主辦方自己的當事人席位」（MIL-249，事實檔第 4 節）。只有契約的列（租賃、轉租、包租、委託管理）有這個欄位。
   * 對方席位 = 當事人席位（party_a 與 party_b）減去這個席位，是「誰是對方」的唯一來源。
   * 值是 `null` 代表主辦方不是任何一方的當事人：代管租賃，承租人與屋主都是對方。
   * 沒有這個欄位（`undefined`）的列不支援紙本簽署：點交證明、押金結算單與退還證明。
   * 這個欄位不影響簽署序列，所以不升規則表版本（同 `rules.ts` 版本 2 的先例）。
   */
  hostRole?: PaperHostRole;
}

/** 紙本簽署中主辦方自己的當事人席位。`null` 是主辦方不是當事人（代管租賃）。 */
export type PaperHostRole = 'party_a' | 'party_b' | null;

/** 居間時加在租賃合約序列最後的席位（決議 5 第 6 列）。 */
export interface BrokerAppendRule {
  id: 'lease.broker';
  statuteRef: string;
  seat: SeatTemplate;
}

export const BROKER_APPEND_RULE: BrokerAppendRule = {
  id: 'lease.broker',
  statuteRef: '經紀條例 §22',
  seat: {
    role: 'practitioner',
    seatName: 'broker',
    requiredFieldPages: ['body'],
    practitioner: { certificateKinds: ['real_estate_broker'], fullTime: false, entitySource: 'broker_entity' },
  },
};

/**
 * 規則表的列：ADR-0018 決議 5 的 13 列，加版本 3 新增的第 14 列與版本 4 新增的第 15 列。
 * 第 1 到 5 列與第 7 到 15 列在 SEQUENCE_RULES，第 6 列（居間）是 BROKER_APPEND_RULE。
 * 押金結算單的「全部」是同一列，條件列出租賃、包租與轉租三種案件。
 */
export const SEQUENCE_RULES: readonly SequenceRule[] = [
  // 1
  {
    id: 'management.managed',
    when: { documentType: 'management', caseKinds: ['management'] },
    // 現況確認書附在契約裡（公告應記載事項第八點第一項，範本 v3 起）：專任管理人員在本文與附件頁都簽章，做法照轉租契約（MIL-71）。
    // 委託人與受託人只簽本文。這一列在 MIL-212 之前不能送簽，沒有已凍結的簽章紀錄，所以不改規則表版本
    seats: [partyA, manager('party_b', ['body', 'status_annex']), partyB],
    statuteRef: '§32 第 1 款',
    hostRole: 'party_b',
  },
  // 2
  {
    id: 'lease.self_managed',
    when: { documentType: 'lease', caseKinds: ['lease'], businessType: 'self_managed' },
    seats: [partyB, partyA],
    statuteRef: 'P0-10 AC7（現況）',
    hostRole: 'party_a',
  },
  // 3
  {
    id: 'lease.managed',
    when: { documentType: 'lease', caseKinds: ['lease'], businessType: 'managed' },
    seats: [partyB, partyA],
    statuteRef: '§32 第 2 款（代管不適用）',
    hostRole: null,
  },
  // 4
  {
    id: 'lease.master_lease',
    when: { documentType: 'lease', caseKinds: ['sublease'] },
    seats: [partyB, manager('party_a', ['body', 'status_annex']), partyA],
    statuteRef: '§32 第 2、3 款',
    hostRole: 'party_a',
  },
  // 5
  {
    id: 'lease.self_managed_lessee_master_lessor',
    when: { documentType: 'lease', caseKinds: ['master_lease'] },
    seats: [partyA, manager('party_b'), partyB],
    statuteRef: '§32 第 2 款（承租人是包租業者）',
    hostRole: 'party_b',
  },
  // 6 是 BROKER_APPEND_RULE
  // 7（版本 3 起只剩租賃案件自管。包租案件改走第 14 列）
  {
    id: 'handover_certificate.self_managed',
    when: { documentType: 'handover_certificate', caseKinds: ['lease'], businessType: 'self_managed' },
    seats: null,
    statuteRef: 'ADR-0016 決議 6（雙方確認）',
  },
  // 8
  {
    id: 'handover_certificate.managed',
    when: { documentType: 'handover_certificate', caseKinds: ['lease'], businessType: 'managed' },
    seats: [partyB, partyA, manager('case_mandatary')],
    statuteRef: '§32 第 4 款',
  },
  // 9
  {
    id: 'handover_certificate.master_lease',
    when: { documentType: 'handover_certificate', caseKinds: ['sublease'] },
    seats: [partyB, manager('party_a'), partyA],
    statuteRef: '§32 第 4 款',
  },
  // 10
  {
    id: 'deposit_settlement.all',
    when: { documentType: 'deposit_settlement', caseKinds: ['lease', 'master_lease', 'sublease'] },
    seats: [partyB, partyA],
    statuteRef: 'P0-18（不屬 §32）',
  },
  // 11
  {
    id: 'deposit_refund_certificate.self_managed',
    when: { documentType: 'deposit_refund_certificate', caseKinds: ['lease', 'master_lease'], businessType: 'self_managed' },
    seats: [partyB, partyA],
    statuteRef: '不屬 §32',
  },
  // 12
  {
    id: 'deposit_refund_certificate.managed',
    when: { documentType: 'deposit_refund_certificate', caseKinds: ['lease'], businessType: 'managed' },
    seats: [partyB, partyA, manager('case_mandatary')],
    statuteRef: '§32 第 6 款',
  },
  // 13
  {
    id: 'deposit_refund_certificate.master_lease',
    when: { documentType: 'deposit_refund_certificate', caseKinds: ['sublease'] },
    seats: [partyB, manager('party_a'), partyA],
    statuteRef: '§32 第 6 款',
  },
  // 14（版本 3 新增）。包租案件是屋主租給包租業者，所以甲方是出租人（屋主），乙方是包租業，專任管理人員取自乙方。
  // 順序原則同第 5 列：非業者的當事人先簽，專任管理人員其次，執業主體的當事人最後。
  {
    id: 'handover_certificate.lessee_master_lessor',
    when: { documentType: 'handover_certificate', caseKinds: ['master_lease'] },
    seats: [partyA, manager('party_b'), partyB],
    statuteRef: '§32 第 4 款',
    sinceVersion: 3,
  },
  // 15（版本 4 新增）。委託租賃案件：委託人（屋主）、經紀人、受託人（經紀業者）。
  // 經紀人簽章的依據是經紀業條例第 22 條第 1 項第 1 款。條文只要求經紀人，不要求專任管理人員。
  // 順序原則同第 1 列：非業者的當事人先簽，執業人員其次，執業主體的當事人最後。
  {
    id: 'letting_mandate.brokerage',
    when: { documentType: 'letting_mandate', caseKinds: ['letting_mandate'] },
    seats: [
      partyA,
      {
        role: 'practitioner',
        requiredFieldPages: ['body'],
        practitioner: { certificateKinds: ['real_estate_broker'], fullTime: false, entitySource: 'party_b' },
      },
      partyB,
    ],
    statuteRef: '經紀條例 §22 第 1 項第 1 款',
    hostRole: 'party_b',
    sinceVersion: 4,
  },
];

/** 席位 rule_id 解析出的規則列與席位名。 */
export interface FoundSeatRule {
  /** 規則列的 id，也是 `PlannedSeat.baseRuleId` 的值。 */
  rowId: string;
  /** rule_id 的最後一段：角色，或覆蓋過的席位名（經紀人席位是 broker）。 */
  seatName: string;
  /** 該列這個席位的角色。 */
  role: ContractSignerRole;
  /** 該席位在列內的順序，從 0 起算。經紀人席位排在列之後，回傳 null。 */
  index: number | null;
}

/**
 * 由已凍結的 rule_id 與 rule_version 找回規則列與席位。簽章紀錄與簽署區域的 `slot` 存的就是 rule_id。
 * 版本 1 與版本 2 的列 id 與席位相同，所以兩個版本都解析得到。不認得的版本或 rule_id 回 null，不猜。
 */
export function findSeatRule(ruleId: string, ruleVersion: number): FoundSeatRule | null {
  if (!SUPPORTED_RULE_VERSIONS.includes(ruleVersion)) return null;
  if (ruleId === BROKER_APPEND_RULE.id) {
    return { rowId: ruleId, seatName: 'broker', role: BROKER_APPEND_RULE.seat.role, index: null };
  }
  for (const rule of SEQUENCE_RULES) {
    if (ruleVersion < (rule.sinceVersion ?? 1)) continue;
    const index = (rule.seats ?? []).findIndex((t) => `${rule.id}.${t.seatName ?? t.role}` === ruleId);
    if (index >= 0) {
      const template = rule.seats![index];
      return { rowId: rule.id, seatName: template.seatName ?? template.role, role: template.role, index };
    }
  }
  return null;
}

/**
 * 紙本簽署的主辦方席位：由規則列的 id（`PlannedSeat.baseRuleId`）找回 `hostRole`。
 * 回 `undefined` 代表這一列不支援紙本簽署（不是契約的列、或找不到列）。回 `null` 是代管租賃，沒有主辦方的當事人席位。
 */
export function paperHostRoleOfRule(rowId: string): PaperHostRole | undefined {
  return SEQUENCE_RULES.find((rule) => rule.id === rowId)?.hostRole;
}

export type { SequenceRule, SeatTemplate };
