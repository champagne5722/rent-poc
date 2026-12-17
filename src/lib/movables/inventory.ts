import type { OrgTx } from '@/lib/pg/with-tx';
import type { MovableCategoryNature } from '@/lib/types';

// 資產清冊（#514，規格 #461）：一個組織的全部資產，橫跨類型。唯一的讀取入口是資料庫的 org.asset_inventory。

/** 資產參照：資產類型加資產編號。物件的編號是存續錨點的編號，動產的是動產自己的編號。 */
export interface AssetRef {
  assetType: 'property' | 'movable';
  assetId: string;
}

export interface AssetHolder {
  name: string;
  mode: string | null;
  share_num: number | null;
  share_den: number | null;
  is_presumed: boolean;
}

export interface AssetUnit {
  rental_unit_id: string;
  name: string;
  label: string | null;
  suffix: string;
  archived: boolean;
}

export interface Asset extends AssetRef {
  assetClass: 'real_estate' | 'movable';
  displayName: string;
  locationSummary: string | null;
  /** 只含使用中的資產。 */
  holders: AssetHolder[];
  /** 歸屬待確認：使用中的動產沒有有效的持有關係。 */
  unconfirmed: boolean;
  usageStatus: 'in_use' | 'retired';
  category: { id: string; name: string; nature: MovableCategoryNature } | null;
  /** 動產的數量。物件與性質是服務的動產沒有。 */
  quantity: number | null;
  /** 物件的租賃單位。動產是空陣列。 */
  units: AssetUnit[];
}

export interface AssetFilter {
  assetType?: AssetRef['assetType'];
  categoryId?: string;
  /** 預設只列使用中的。all 是全部。 */
  usageStatus?: 'in_use' | 'retired' | 'all';
  unconfirmed?: boolean;
}

/**
 * 讀目前組織的資產清冊。受託管理的物件不在內。
 * 注意：共有人加入既有物件時，物件的 assetId 是先成立的那一方的錨點編號，不得直接放進回應給使用者（見 migration 0321）。
 */
export async function listAssets(tx: OrgTx, filter: AssetFilter = {}): Promise<Asset[]> {
  const usage = filter.usageStatus ?? 'in_use';
  const { rows } = await tx.query<{
    asset_type: AssetRef['assetType'];
    asset_id: string;
    asset_class: Asset['assetClass'];
    display_name: string;
    location_summary: string | null;
    holdings: AssetHolder[] | null;
    is_unconfirmed: boolean;
    usage_status: Asset['usageStatus'];
    category_id: string | null;
    category_name: string | null;
    category_nature: MovableCategoryNature | null;
    quantity: number | null;
    units: AssetUnit[];
  }>('SELECT * FROM org.asset_inventory($1, $2, $3, $4)', [filter.assetType ?? null, filter.categoryId ?? null, usage === 'all' ? null : usage, filter.unconfirmed ?? null]);
  return rows.map((r) => ({
    assetType: r.asset_type,
    assetId: r.asset_id,
    assetClass: r.asset_class,
    displayName: r.display_name,
    locationSummary: r.location_summary,
    holders: r.holdings ?? [],
    unconfirmed: r.is_unconfirmed,
    usageStatus: r.usage_status,
    category: r.category_id === null ? null : { id: r.category_id, name: r.category_name!, nature: r.category_nature! },
    quantity: r.quantity,
    units: r.units,
  }));
}

/** 資產的件數。性質是服務的動產不計入。動產算筆數乘數量。 */
export function countAssets(assets: readonly Asset[]): { properties: number; movables: number } {
  return {
    properties: assets.filter((a) => a.assetType === 'property').length,
    movables: assets.reduce((sum, a) => (a.assetType === 'movable' && a.category?.nature !== 'service' ? sum + (a.quantity ?? 0) : sum), 0),
  };
}
