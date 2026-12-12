// 搜尋條件的解析（#763）。規則與 /api/rent/listings 相同：條件不合法時當作沒帶。
import { PROPERTY_TYPES } from '@/lib/types';
import type { ListingSearch } from '@/lib/listings/public';

export type RawSearchParams = Record<string, string | string[] | undefined>;

export interface FrontSearch extends ListingSearch {
  /** 解析後有幾個條件 */
  count: number;
}

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export const RENT_MAX_OPTIONS = [15000, 25000, 35000, 50000] as const;

export function parseFrontSearch(params: RawSearchParams): FrontSearch {
  const out: ListingSearch = {};
  const city = first(params.city)?.trim();
  if (city && city.length <= 10) out.city = city;
  const district = first(params.district)?.trim();
  if (district && district.length <= 10) out.district = district;
  const rawMax = first(params.rent_max)?.trim();
  const rentMax = Number(rawMax);
  if (rawMax && Number.isInteger(rentMax) && rentMax > 0) out.rentMax = rentMax;
  const type = first(params.type)?.trim();
  if (type && (PROPERTY_TYPES as readonly string[]).includes(type)) out.propertyType = type;
  return { ...out, count: Object.keys(out).length };
}

/** 結果數標題：「臺北市大安區有 6 間租屋可以詢問」，沒有地區條件時「目前有 N 間租屋可以詢問」。 */
export function searchHeading(search: ListingSearch, n: number): string {
  const area = `${search.city ?? ''}${search.district ?? ''}`;
  return area ? `${area}有 ${n} 間租屋可以詢問` : `目前有 ${n} 間租屋可以詢問`;
}

/** 沒有結果時，指出哪個條件可能太窄。 */
export function emptyHint(search: ListingSearch): string {
  if (search.rentMax !== undefined) return '月租上限可能太低，放寬一點再看看。';
  if (search.district) return '這個行政區目前沒有，可以改看整個縣市。';
  if (search.propertyType) return '這個類型目前沒有，可以改看各種類型。';
  if (search.city) return '這個縣市目前沒有。';
  return '目前沒有刊登中的租屋。';
}

/** 縣市與行政區的選項。Phase 1 只有雙北。 */
export const AREAS: Record<string, readonly string[]> = {
  臺北市: ['中正區', '大同區', '中山區', '松山區', '大安區', '萬華區', '信義區', '士林區', '北投區', '內湖區', '南港區', '文山區'],
  新北市: ['板橋區', '三重區', '中和區', '永和區', '新莊區', '新店區', '土城區', '蘆洲區', '汐止區', '樹林區', '淡水區', '林口區'],
};
