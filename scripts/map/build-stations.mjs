// 產生 src/lib/map/stations.json：雙北與鄰近地區的捷運站與鐵路車站，給縮放 12 以下用。
// OpenFreeMap 的圖資在縮放 12 以下沒有車站，搜尋範圍是整個縣市時，地圖會看不到任何車站（#821）。
// 縮放 12 以上直接用圖資，所以這份檔案過期時，只影響看整個縣市的時候。新站通車後重跑：
//   node scripts/map/build-stations.mjs
// 只讀約 80 張圖磚，在 OpenFreeMap 服務條款的離線下載上限（3,000 張、50 MB）以內。
import { writeFile } from 'node:fs/promises';
import { VectorTile } from '@mapbox/vector-tile';
import Pbf from 'pbf';

const BOX = { west: 121.28, east: 122.02, south: 24.67, north: 25.31 };
const Z = 12;
const n = 2 ** Z;
const tileX = (lng) => Math.floor(((lng + 180) / 360) * n);
const tileY = (lat) => {
  const r = (lat * Math.PI) / 180;
  return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n);
};

const { tiles } = await (await fetch('https://tiles.openfreemap.org/planet')).json();
const found = [];
for (let x = tileX(BOX.west); x <= tileX(BOX.east); x += 1) {
  for (let y = tileY(BOX.north); y <= tileY(BOX.south); y += 1) {
    const res = await fetch(tiles[0].replace('{z}', Z).replace('{x}', x).replace('{y}', y));
    if (!res.ok) throw new Error(`圖磚 ${Z}/${x}/${y} 讀取失敗：${res.status}`);
    const layer = new VectorTile(new Pbf(new Uint8Array(await res.arrayBuffer()))).layers.poi;
    for (let i = 0; i < (layer?.length ?? 0); i += 1) {
      const feature = layer.feature(i);
      const { class: kind, subclass, name } = feature.properties;
      if (kind !== 'railway' || !['station', 'subway', 'halt'].includes(subclass) || !name) continue;
      const [lng, lat] = feature.toGeoJSON(x, y, Z).geometry.coordinates;
      if (lng < BOX.west || lng > BOX.east || lat < BOX.south || lat > BOX.north) continue;
      // 轉乘站在圖資裡有好幾個點，同名而且在約 1 公里內的只留一個
      const twin = found.some(([other, x2, y2]) => other === name && Math.abs(x2 - lng) < 0.01 && Math.abs(y2 - lat) < 0.01);
      if (!twin) found.push([name, Number(lng.toFixed(4)), Number(lat.toFixed(4))]);
    }
  }
}
const rows = found.sort((a, b) => a[1] - b[1] || a[2] - b[2]);
await writeFile(new URL('../../src/lib/map/stations.json', import.meta.url), `[\n${rows.map((r) => `  ${JSON.stringify(r)}`).join(',\n')}\n]\n`);
console.log(`車站 ${rows.length} 個`);
