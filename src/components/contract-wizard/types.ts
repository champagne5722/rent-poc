// 建約 wizard 的合約類型畫面介面（MIL-73）。
// 共用的 ContractWizard 管步驟、儲存、簽署區與送簽，不判斷合約類型。
// 每種合約類型提供自己的第①步、第②步、確認頁摘要與表單轉換，登錄在 ./index.ts。
// 元件用方法簽名宣告，登錄表才能把各類型的畫面放進同一個型別。

import type { ReactNode } from 'react';
import type { DescriptionsProps, FormInstance } from 'antd';
import type { PartyLabels } from '@/lib/labels';
import type { MandateItem } from '@/lib/mandate-schedule';
import type { ContractFields, ContractPartyRole } from '@/lib/types';

export interface PropertyStepProps<F extends ContractFields = ContractFields> {
  fields: F;
  /** 分流條件面板（共用，ADR-0021），放在物件說明與範本之間。 */
  routingPanel: ReactNode;
  saving: boolean;
  /** 只改記憶體裡的草稿，按「下一步」時隨草稿存回。 */
  onFieldsChange(next: F): void;
  /** 改欄位並立刻存檔，成功時顯示 `successMessage`。 */
  onCommitFields(next: F, successMessage: string): Promise<void>;
}

export interface FieldsStepProps<F extends ContractFields = ContractFields> {
  form: FormInstance;
  /** 草稿的合約編號，讀設備附件能挑的動產用。 */
  contractId: string;
  fields: F;
  labels: PartyLabels;
  /** 當事人是執業主體的角色。這幾方的姓名與 Email 由當事人簽署人帶入，不開放手填。 */
  lockedPartyRoles: readonly ContractPartyRole[];
  /** 執業人員指派區（共用，簽署序列有執業人員席位時才有），放在雙方資訊與其他欄位之間。 */
  practitionerSlot: ReactNode;
  onFieldsChange(next: F): void;
  /** 表單欄位有改動時呼叫，讓精靈顯示「有變更尚未儲存」。 */
  onDirty(): void;
  /** 委託標的清單（委託管理合約，MIL-74）。其他合約類型不看。MIL-212 起唯讀，範圍由欄位推導，存檔時一併寫入。 */
  mandateItems: readonly MandateItem[];
}

export interface SummaryContext {
  labels: PartyLabels;
  contractId: string;
  /** 委託管理合約的委託標的清單。其他合約類型不看。 */
  mandateItems: readonly MandateItem[];
}

/** 每一步的畫面都拿得到的錯誤。委託管理的步驟把它與其他提示合併成一個提示框（#261）。 */
export interface StepErrorProps {
  stepError?: string | null;
}

interface WizardTypeUiBase<F extends ContractFields = ContractFields> {
  /** 這個類型的草稿有委託標的清單：wizard 載入時讀、按下一步時一併存。 */
  readonly hasMandateItems?: boolean;
  /**
   * 清單每列的委託範圍由欄位推導（MIL-212 畫面段甲）：委託管理合約的範圍依委託管理項目的勾選，畫面不讓逐列勾。
   * wizard 在載入、檢核、存檔與顯示時，都先經過它。沒有定義時清單原樣使用。
   */
  mandateItemsFor?(fields: F, items: readonly MandateItem[]): MandateItem[];
  PropertyStep(props: PropertyStepProps<F> & StepErrorProps): ReactNode;
  /** 確認頁在簽署順序說明之下的提醒，例如押金警告。 */
  ConfirmNotices(props: { fields: F }): ReactNode;
  /** 確認頁摘要的合約類型部分。執業人員、簽署序列與簽署區由共用流程接在後面。 */
  summaryItems(fields: F, context: SummaryContext): NonNullable<DescriptionsProps['items']>;
  /** 載入草稿時填進第②步表單的值。 */
  formValuesOf(fields: F): Record<string, unknown>;
  /** 把第②步表單當下的值併回欄位快照。 */
  mergeFormValues(base: F, values: Record<string, unknown>): F;
  /** 選定當事人簽署人後，填進表單的那一方姓名與 Email。 */
  partyFormValues(role: ContractPartyRole, person: { name: string; email: string }): Record<string, string>;
}

/** 租賃類：欄位在同一步填完（4 步）。 */
export interface SingleFieldsWizardUi<F extends ContractFields = ContractFields> extends WizardTypeUiBase<F> {
  FieldsStep(props: FieldsStepProps<F>): ReactNode;
}

/** 委託管理：欄位依卡片拆成「雙方與期間」「委託內容」兩步（5 步，#261）。 */
export interface SplitFieldsWizardUi<F extends ContractFields = ContractFields> extends WizardTypeUiBase<F> {
  PartiesStep(props: FieldsStepProps<F> & StepErrorProps): ReactNode;
  ContentStep(props: FieldsStepProps<F> & StepErrorProps): ReactNode;
}

export type WizardTypeUi<F extends ContractFields = ContractFields> = SingleFieldsWizardUi<F> | SplitFieldsWizardUi<F>;

export function isSplitFieldsUi<F extends ContractFields>(ui: WizardTypeUi<F>): ui is SplitFieldsWizardUi<F> {
  return 'PartiesStep' in ui;
}
