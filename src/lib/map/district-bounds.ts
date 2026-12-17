// 行政區的範圍（#823）。資料由 scripts/map/build-districts.mjs 產生。只在地圖載入時才下載。
import districts from './districts.json';

type Bounds = [number, number, number, number];

/** 臺灣本島與澎湖。讀不到行政區時用。 */
export const TAIWAN_BOUNDS: Bounds = [119.3, 21.85, 122.1, 25.35];

/** 用「縣市加鄉鎮市區」查範圍，例如「臺北市大安區」。「台」與「臺」都查得到。查不到時回臺灣全圖。 */
export function districtBounds(area: string | null): Bounds {
  const found = area ? (districts as Record<string, number[]>)[area.replaceAll('台', '臺')] : undefined;
  return (found as Bounds | undefined) ?? TAIWAN_BOUNDS;
}
