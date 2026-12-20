import { NO_BUSINESS_REASON, ON_TRACK_REASON } from '../asset-list/live-health';
import { flowSummaryText } from '../asset-list/flow';
import { ASSET_HEALTH_LABEL, ASSET_HEALTH_ORDER, type AssetHealth, type MovableAssetRow, type PropertyAssetRow } from '../asset-list/row';

// 資產總覽的清冊（#889，ADR-0113）：最上方是總數，下面依資產分類分段（不動產、動產），每段有小計，每一列有健康度與目前的流動。
// 件數規則：總數＝各分類小計加總。小計只算「成立的不動產」與「使用中的實體動產」，每一筆記錄算一件，不加總數量欄。
// 不計入件數的有三種，都列出但不計入：未成立的登錄申請、服務類（網路、第四台；data-model 的資產清冊：服務類列出，不計入件數）、不再使用的動產（#889 結案留言「採用的決定」，#1111）。不顯示估值、報酬率與投資建議（P0-20 規則 5）。
// 輸入是資產列表的列（asset-list/row.ts）裡總覽用得到的欄位，健康度與流動狀況不在這裡重算。示範資料與資料庫（load.ts）各自產生同樣形狀的列。

/** 總覽用得到的欄位。資產列表的列（AssetListRow）是它的子型別，所以示範資料的列直接可用。 */
export type OverviewSourceRow =
  | Pick<PropertyAssetRow, 'view' | 'id' | 'title' | 'established' | 'health' | 'healthReasons' | 'currentFlow' | 'flowCounts'>
  | Pick<MovableAssetRow, 'view' | 'id' | 'title' | 'usage' | 'stateText' | 'currentFlow' | 'location'>;

export type OverviewCategory = 'property' | 'movable';
export const OVERVIEW_CATEGORY_LABEL: Record<OverviewCategory, string> = { property: '不動產', movable: '動產' };

export interface OverviewRow {
  id: string;
  title: string;
  /** 動產沒有健康度（規格 4.3 只評不動產），是 null。 */
  health: AssetHealth | null;
  /** 不動產寫健康度的名稱；動產寫使用中或歸屬待確認。 */
  healthLabel: string;
  /** 健康度的原因；動產是空的。 */
  reasons: string[];
  /** 目前的流動：進行中的案件種類與狀態。 */
  currentFlow: string;
  /** 不動產的流動狀況，例如「出租中 2・招租中 1」；動產是 null。 */
  flowSummary: string | null;
  /** 動產的位置；不動產是 null。 */
  location: string | null;
  counted: boolean;
  /** 動產不計入件數的原因：服務類或不再使用；計入的列與不動產是 null。 */
  notCountedReason: 'service' | 'retired' | null;
  href: string | null;
}

export interface OverviewSection {
  category: OverviewCategory;
  label: string;
  count: number;
  rows: OverviewRow[];
}

export interface AssetOverview {
  total: number;
  sections: OverviewSection[];
  /** 不計入件數的筆數：不再使用的動產、服務類、還沒成立的登錄申請。 */
  notCounted: { retired: number; service: number; notEstablished: number };
}

const byTitle = (a: OverviewRow, b: OverviewRow) => a.title.localeCompare(b.title, 'zh-Hant');
const healthRank = (r: OverviewRow) => (r.health === null ? ASSET_HEALTH_ORDER.length : ASSET_HEALTH_ORDER.indexOf(r.health));

export function deriveAssetOverview<R extends OverviewSourceRow>(rows: readonly R[], hrefOf: (row: R) => string | null): AssetOverview {
  const properties: OverviewRow[] = [];
  const movables: OverviewRow[] = [];
  const notCounted = { retired: 0, service: 0, notEstablished: 0 };

  for (const row of rows) {
    if (row.view === 'property') {
      const reasons = row.healthReasons.length > 0 ? row.healthReasons : [row.health === 'no_business' ? NO_BUSINESS_REASON : ON_TRACK_REASON];
      if (!row.established) notCounted.notEstablished += 1;
      properties.push({
        id: row.id,
        title: row.title,
        health: row.health,
        healthLabel: ASSET_HEALTH_LABEL[row.health],
        reasons,
        currentFlow: row.currentFlow,
        flowSummary: row.established ? flowSummaryText(row.flowCounts) : null,
        location: null,
        counted: row.established,
        notCountedReason: null,
        href: hrefOf(row),
      });
      continue;
    }
    // 不再使用的動產列出但不計入；同時是服務類時，原因寫不再使用
    const retired = row.usage === 'retired';
    const isService = row.view === 'service';
    if (retired) notCounted.retired += 1;
    else if (isService) notCounted.service += 1;
    movables.push({
      id: row.id,
      title: row.title,
      health: null,
      healthLabel: row.stateText,
      reasons: [],
      currentFlow: row.currentFlow,
      flowSummary: null,
      location: row.location,
      counted: !retired && !isService,
      notCountedReason: retired ? 'retired' : isService ? 'service' : null,
      href: hrefOf(row),
    });
  }

  properties.sort((a, b) => healthRank(a) - healthRank(b) || byTitle(a, b));
  // 計入的在前，不計入的（服務類、不再使用）排在後面
  movables.sort((a, b) => Number(b.counted) - Number(a.counted) || byTitle(a, b));
  const sections: OverviewSection[] = (
    [
      ['property', properties],
      ['movable', movables],
    ] as const
  ).map(([category, list]) => ({ category, label: OVERVIEW_CATEGORY_LABEL[category], count: list.filter((r) => r.counted).length, rows: list }));
  return { total: sections.reduce((n, s) => n + s.count, 0), sections, notCounted };
}
