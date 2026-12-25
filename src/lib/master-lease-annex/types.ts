// 附件一的型別（#862）。純型別，types.ts 可以安全引用。

/**
 * 附件一「租賃標的現況確認書」的內容，收在 `MasterLeaseContractFields.conditionAnnex`，隨草稿保存，送簽後不再改動。
 * 鍵與可選的值由 definition.ts 的標記決定。沒有的鍵代表還沒填。
 */
export interface ConditionAnnex {
  version: number;
  /** 填表日期（YYYY-MM-DD）。 */
  filledOn: string;
  /** 勾選的項目，例如 `{ leak: 'no' }`。 */
  choices: Record<string, string>;
  /** 填寫的文字，例如 `{ leakPlace: '浴室天花板' }`。 */
  values: Record<string, string>;
}

/** 附件三明細表的一列。沒有的鍵代表還沒填。 */
export interface RepairEntry {
  quantity?: string;
  /** 點交狀態：現狀、修繕後點交。 */
  handover?: 'as_is' | 'after_repair' | null;
  /** 租賃期間損壞責任歸屬。 */
  damage?: 'operator' | 'lessor' | 'other' | null;
  damageOther?: string;
  /** 修繕費用之負擔。 */
  cost?: 'operator' | 'lessor' | 'other' | null;
  costOther?: string;
  note?: string;
}

/** 附件三「出租人負擔修繕費用之項目及範圍確認書」的內容，收在 `MasterLeaseContractFields.repairAnnex`。 */
export interface RepairAnnex {
  version: number;
  /** 官方列出的設備，鍵是「區域:設備」，例如 `室外:大門`。 */
  entries: Record<string, RepairEntry>;
  /** 自己加的設備，印在「其他」區域。 */
  extras: readonly (RepairEntry & { item: string })[];
  /** 修繕聯絡方式：同契約的基本資料，或另外填寫。 */
  contact: 'clause' | 'other' | null;
  contactNote: string;
}

/** 轉租契約書附件三明細表的一列（#1319）。沒有的鍵代表還沒填。 */
export interface OperatorRepairEntry {
  quantity?: string;
  /** 點交狀態：現狀、修繕後點交。 */
  handover?: 'as_is' | 'after_repair' | null;
  /** 租賃期間損壞之修繕責任：包租業有、無修繕責任。 */
  repair?: 'yes' | 'no' | null;
  note?: string;
}

/** 轉租契約書附件三「包租業負責修繕項目及範圍確認書」的內容（#1319），收在 `SubleaseContractFields.operatorRepairAnnex`。 */
export interface OperatorRepairAnnex {
  version: number;
  /** 公告列出的設備，鍵是「區域:設備」，例如 `室外:大門`。 */
  entries: Record<string, OperatorRepairEntry>;
  /** 自己加的設備，印在「其他」區域。 */
  extras: readonly (OperatorRepairEntry & { item: string })[];
  /** 修繕聯絡方式：同契約的包租業基本資料，或另外填寫。 */
  contact: 'clause' | 'other' | null;
  contactNote: string;
}

/** 簽署方式：線上（電子簽署）或紙本。決定簽署欄的日期句。與合約的 `signing_method` 同值。 */
export type AnnexSigningMethod = 'online' | 'paper';

/**
 * 附件一照哪一份公告：包租契約書範本（#862）、住宅轉租公告（#1318）或住宅租賃公告（#1338）。內容形狀相同，文字與選項不同；
 * 住宅租賃多幾個鍵（第 3 項的 parking、第 7 項的 chlorideExceeded 與 chlorideHandling、第 9 項的 waterHandling）。
 * `sublease_v4` 是轉租契約書範本 v4 印的文字，已凍結（ADR-0005）：和 `sublease`（v5 起）只差第 4 項備註的用詞（#1319）。
 */
export type ConditionAnnexVariant = 'master_lease' | 'sublease' | 'sublease_v4' | 'lease';
