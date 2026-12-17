// 地圖的幾何計算（#821）。純函式，不碰地圖套件與 DOM。

export interface LngLat {
  lng: number;
  lat: number;
}

export interface Pin extends LngLat {
  id: string;
}

/** 畫面上疊在一起的標籤合成一組。位置是組內各點的中心。 */
export interface PinGroup extends LngLat {
  ids: string[];
}

/** 大概位置的圓圈半徑（ADR-0109 決議 2）。 */
export const APPROX_RADIUS_M = 200;

const METRES_PER_DEGREE = 111_195;
const TILE = 512;

/** 以公尺為半徑的圓，畫成多邊形的頂點。第一點與最後一點相同。 */
export function circleRing(center: LngLat, radius = APPROX_RADIUS_M, steps = 64): [number, number][] {
  const perLng = METRES_PER_DEGREE * Math.cos((center.lat * Math.PI) / 180);
  return Array.from({ length: steps + 1 }, (_, i) => {
    const angle = ((i % steps) / steps) * 2 * Math.PI;
    return [center.lng + (radius * Math.cos(angle)) / perLng, center.lat + (radius * Math.sin(angle)) / METRES_PER_DEGREE];
  });
}

/** 包住所有圓圈的範圍：[西, 南, 東, 北]。沒有點時回 null。 */
export function boundsOf(points: readonly LngLat[]): [number, number, number, number] | null {
  if (points.length === 0) return null;
  const rings = points.flatMap((p) => circleRing(p, APPROX_RADIUS_M, 4));
  const lngs = rings.map((r) => r[0]);
  const lats = rings.map((r) => r[1]);
  return [Math.min(...lngs), Math.min(...lats), Math.max(...lngs), Math.max(...lats)];
}

/** 經緯度換成這個縮放下的世界像素（Web Mercator，圖磚 512）。只有相對距離有意義。 */
function toPixels(p: LngLat, zoom: number): { x: number; y: number } {
  const size = TILE * 2 ** zoom;
  const sin = Math.sin((p.lat * Math.PI) / 180);
  return { x: ((p.lng + 180) / 360) * size, y: (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * size };
}

/** 租金標籤在畫面上佔的大小（含間隔）。小於這個距離就算疊在一起。 */
export const PIN_BOX = { width: 108, height: 48 };

/** 把疊在一起的標籤合成一組。合併後的中心又疊到別組時繼續合併，所以結果裡沒有任何兩組重疊。 */
export function groupPins(pins: readonly Pin[], zoom: number): PinGroup[] {
  const groups: PinGroup[] = pins.map((p) => ({ ids: [p.id], lng: p.lng, lat: p.lat }));
  for (let merged = true; merged; ) {
    merged = false;
    for (let i = 0; i < groups.length && !merged; i += 1) {
      for (let j = i + 1; j < groups.length && !merged; j += 1) {
        const [a, b] = [groups[i], groups[j]];
        const [pa, pb] = [toPixels(a, zoom), toPixels(b, zoom)];
        if (Math.abs(pa.x - pb.x) >= PIN_BOX.width || Math.abs(pa.y - pb.y) >= PIN_BOX.height) continue;
        const [na, nb] = [a.ids.length, b.ids.length];
        groups[i] = { ids: [...a.ids, ...b.ids], lng: (a.lng * na + b.lng * nb) / (na + nb), lat: (a.lat * na + b.lat * nb) / (na + nb) };
        groups.splice(j, 1);
        merged = true;
      }
    }
  }
  return groups;
}
