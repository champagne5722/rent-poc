import type { CaseKind, CaseState } from '../case-model';
import type { AssetFact, AssetFlowAction, AssetUnit, AssetWholeCase } from '../asset-list/row';
import type { StatusTone } from '../status-presentation';
import type { HostedListing } from '../listings/hosted-read';
import type { AssetListingView } from './listing';
import type { TimelineGroup } from './timeline';
import type { PropertyOwnershipRoster } from '../types';

// 新版資產詳情的資料形狀（#888，規格 docs/ui/daily-tasks.md 的 T8、docs/ui/linear-patterns.md 的 L9，ADR-0113 決議 5）。
// 畫面吃這個形狀，資料來自資料庫（#986）。出租方式與流動狀況由 case-model 推導，頁面不自己判斷。
// 一家組織是哪一方，看它和這件案件的關係；這裡沒有「屋主」「業者」的欄位。

/** 時間軸的一筆：一件案件。點了開到案件詳情。 */
export interface AssetDetailEntry {
  /** 案件的代號，也是案件詳情網址上的代號。 */
  id: string;
  kind: CaseKind;
  caseName: string;
  state: CaseState;
  stateLabel: string;
  stateTone: StatusTone;
  host: string;
  /** 期間，例如「2026-09-15 至 2027-09-14」；還沒有時是 null。 */
  term: string | null;
  termStart: string | null;
  termEnd: string | null;
  /** 這件案件的標的：這件資產底下的租賃單位。 */
  units: string[];
}

export interface AssetDetailTimelineGroup {
  group: TimelineGroup;
  label: string;
  entries: AssetDetailEntry[];
}

/** 放在這件資產裡的一件動產。動產是獨立的一件，有自己的持有方式。 */
export interface AssetDetailMovable {
  name: string;
  quantity: number | null;
  /** 服務類（網路、第四台）不計入動產的件數（data-model 2.2 資產清冊）。 */
  service: boolean;
  /** 放在哪個租賃單位。 */
  place: string;
  holding: string;
}

export interface AssetDetailView {
  /** 網址上的代號：物件的 ID。 */
  id: string;
  /** 物件地址。 */
  title: string;
  healthLabel: string;
  healthReasons: string[];
  /** 右側屬性欄。 */
  facts: AssetFact[];
  units: AssetUnit[];
  /** 整戶被分租單位取代之後，掛在整戶上、還沒結束的案件（#1258）。與資產列表同一種寫法。沒有時省略。 */
  wholeCases?: AssetWholeCase[];
  /** 這件資產的全部案件：進行中、即將開始、已結束。 */
  timeline: AssetDetailTimelineGroup[];
  caseCount: number;
  movables: AssetDetailMovable[];
  /** 已經有進行中的同種案件的租賃單位編號。建立對話框預設帶入的來源跳過這些單位（#1249）。 */
  occupiedUnitIds?: { management: string[]; letting_mandate: string[] };
  /** 「新增案件」：這件資產能新增哪幾種案件，資產自動帶入。 */
  actions: AssetFlowAction[];
  /** 這個成員能不能建立案件（contract.draft_send）。唯讀成員是 false，建立對話框寫出權限不足（#1249）。沒給時當作可以。 */
  canCreateCase?: boolean;
  /**
   * 刊登區（#965）：這個租賃單位的刊登狀態與能做的動作。資料來自資料庫，示範資料不寫入，所以沒有這一段。
   */
  listing?: AssetListingView;
  /** 業者憑包租或委託租賃案件刊登在這個租賃單位上的刊登，唯讀（#1024）。資料來自資料庫，示範資料沒有這一段。 */
  hostedListings?: HostedListing[];
  /**
   * 資料庫才有的物件管理資料（#1123）：封存與新增分租單位的入口、所有權部。示範資料沒有這一段，畫面不放這些入口。
   * canManage 是 property.manage 的檢查結果（新增分租單位）；canArchive 再加上物件是自己登錄的（受託物件是唯讀的，不能封存）；ownershipRoster 只有自己有已核對節點的組織讀得到，受託的業者是 null。
   */
  management?: AssetManagement;
}

export interface AssetManagement {
  archived: boolean;
  canManage: boolean;
  canArchive: boolean;
  ownershipRoster: PropertyOwnershipRoster | null;
}
