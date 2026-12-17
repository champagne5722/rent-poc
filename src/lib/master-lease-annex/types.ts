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
