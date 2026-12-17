// 地圖用到的租屋資料（#821）。只挑公開刊登的欄位，位置是大概位置。
import type { PublishedListing } from '@/lib/listings/public';

export interface MapListing {
  id: string;
  rent: number;
  lng: number;
  lat: number;
}

/** 有大概位置的租屋。沒有的留在列表，不上地圖（#818 主控的決定第 4 點）。 */
export function toMapListings(listings: readonly PublishedListing[]): MapListing[] {
  return listings.flatMap((l) => (l.approx_lat === null || l.approx_lng === null ? [] : [{ id: l.id, rent: l.rent, lng: l.approx_lng, lat: l.approx_lat }]));
}
