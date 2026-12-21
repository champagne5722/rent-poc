import type { CaseKind, CaseState } from '../case-model';
import type { FlowStatus } from './flow';

// 新版資產列表的一列（#873，規格 docs/ui/list-spec.md 列表 1、3，ADR-0113 決議 2 到 4）。
// 只有型別與名稱對照：畫面吃這個形狀，資料來自資料庫（live-rows.ts）。流動狀況由 flow.ts 推導。

/** 檢視分頁：不動產、動產、服務。服務類（網路、第四台）不計入動產的筆數。 */
export type AssetView = 'property' | 'movable' | 'service';
export const ASSET_VIEW_ORDER: readonly AssetView[] = ['property', 'movable', 'service'];
export const ASSET_VIEW_LABEL: Record<AssetView, string> = { property: '不動產', movable: '動產', service: '服務' };

/** 健康度的分組。「尚未成立」是還在審核的登錄申請，不評健康度。 */
export type AssetHealth = 'at_risk' | 'attention' | 'on_track' | 'no_business' | 'not_established';
export const ASSET_HEALTH_ORDER: readonly AssetHealth[] = ['at_risk', 'attention', 'on_track', 'no_business', 'not_established'];
export const ASSET_HEALTH_LABEL: Record<AssetHealth, string> = {
  at_risk: '有風險',
  attention: '需要注意',
  on_track: '正常',
  no_business: '沒有業務',
  not_established: '尚未成立',
};

/** 持有方式。動產另有外部所有權人與歸屬待確認。 */
export type AssetHoldingForm = 'sole' | 'tenants_in_common' | 'joint_ownership' | 'trust' | 'external' | 'unknown' | 'none';
export const ASSET_HOLDING_LABEL: Record<AssetHoldingForm, string> = {
  sole: '單獨所有',
  tenants_in_common: '分別共有',
  joint_ownership: '公同共有',
  trust: '信託',
  external: '外部所有權人',
  unknown: '歸屬待確認',
  none: '尚未登記',
};

export interface AssetFact {
  label: string;
  value: string;
}

export interface AssetHolding {
  form: AssetHoldingForm;
  /** 列上「持有」欄的文字，例如「公同共有（繼承）」。 */
  text: string;
  /** 摘要裡的明細。 */
  lines: AssetFact[];
}

export type AssetUsage = 'in_use' | 'retired';
export const ASSET_USAGE_LABEL: Record<AssetUsage, string> = { in_use: '使用中', retired: '不再使用' };

export interface AssetCaseLine {
  kind: CaseKind;
  caseName: string;
  state: CaseState;
  stateLabel: string;
  host: string;
  /** 期間，例如「2026-09-15 至 2027-09-14」；沒有時是 null。 */
  term: string | null;
}

/** 整戶上的案件（#1258）：整戶被分租單位取代、不再列成租賃單位之後，掛在整戶上的案件。id 是案件詳情網址上的代號。 */
export interface AssetWholeCase extends AssetCaseLine {
  id: string;
}

/** 資產列表的摘要與資產詳情共用的字，兩頁說法一致。 */
export const WHOLE_CASES_TITLE = '整戶上的案件';
/** 每一列寫明它涵蓋整戶（整戶已由分租單位取代，不計入租賃單位）。 */
export const WHOLE_CASES_SCOPE = '涵蓋整戶';

export interface AssetUnitMovable {
  name: string;
  quantity: number | null;
}

/** 物件底下的一個租賃單位。整戶的標籤是「整戶」。 */
export interface AssetUnit {
  label: string;
  flow: FlowStatus;
  /** 出租方式：自己出租、純代租、純代管、代租代管、包租包管；還沒有時是 null。 */
  rentalMode: string | null;
  cases: AssetCaseLine[];
  movables: AssetUnitMovable[];
}

export interface AssetFlowAction {
  kind: CaseKind;
  /** 選單上的字，例如「新增租賃案件」。 */
  label: string;
}

interface AssetRowBase {
  id: string;
  /** 列的名稱：物件地址，或動產的名稱。 */
  title: string;
  holding: AssetHolding;
  /** 「目前的流動」欄：進行中的案件種類與狀態；沒有時寫「沒有進行中的案件」。 */
  currentFlow: string;
  /** 「狀況」欄。 */
  stateText: string;
  /** 「內容」欄。 */
  content: string;
  /** 關鍵字搜尋用。 */
  keywords: string;
}

export interface PropertyAssetRow extends AssetRowBase {
  view: 'property';
  established: boolean;
  health: AssetHealth;
  healthReasons: string[];
  basics: AssetFact[];
  units: AssetUnit[];
  /** 各流動狀況的租賃單位數。 */
  flowCounts: Record<FlowStatus, number>;
  /** 已經有進行中的同種案件的租賃單位編號。建立對話框預設帶入的來源跳過這些單位（#1249）。 */
  occupiedUnitIds?: { management: string[]; letting_mandate: string[] };
  /** 整戶被分租單位取代之後，掛在整戶上、還沒結束的案件（#1258）。沒有時省略。不計入租賃單位數與流動狀況。 */
  wholeCases?: AssetWholeCase[];
  actions: AssetFlowAction[];
}

export interface MovableAssetRow extends AssetRowBase {
  view: 'movable' | 'service';
  category: string;
  kind: string;
  usage: AssetUsage;
  /** 位置分組：「物件地址 › 租賃單位」，整戶只寫地址；沒有位置時是「沒有位置」。 */
  location: string;
  facts: AssetFact[];
}

export type AssetListRow = PropertyAssetRow | MovableAssetRow;

export const NO_LOCATION = '沒有位置';
export const NO_OPEN_CASE = '沒有進行中的案件';
