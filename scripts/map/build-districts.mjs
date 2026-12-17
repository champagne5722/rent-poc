// 產生 src/lib/map/districts.json：每個鄉鎮市區的範圍 [西, 南, 東, 北]，後台標位置時把地圖移到物件所在的行政區（#823）。
// 來源是內政部的鄉鎮市區界線（https://data.gov.tw/dataset/7441，政府資料開放授權條款），
// 用 npm 套件 taiwan-atlas 2021.9.20（MIT）整理過的 towns-10t.json。行政區調整後重跑：
//   npm pack taiwan-atlas && tar -xzf taiwan-atlas-*.tgz
//   node scripts/map/build-districts.mjs package/towns-10t.json
// 一個行政區有好幾塊時只取最大的一塊。例如旗津區含東沙島，全部算進去範圍會跨過整個南海。
import { readFile, writeFile } from 'node:fs/promises';

const file = process.argv[2];
if (!file) throw new Error('用法：node scripts/map/build-districts.mjs <towns-10t.json>');
const topology = JSON.parse(await readFile(file, 'utf8'));
const { scale, translate } = topology.transform;

const arcs = topology.arcs.map((arc) => {
  let [x, y] = [0, 0];
  return arc.map(([dx, dy]) => {
    x += dx;
    y += dy;
    return [x * scale[0] + translate[0], y * scale[1] + translate[1]];
  });
});
// 只要範圍，不在乎順序與方向，所以不用把弧線接成環
const pointsOf = (ring) => ring.flatMap((i) => arcs[i < 0 ? ~i : i]);
const boxOf = (points) => {
  const [xs, ys] = [points.map((p) => p[0]), points.map((p) => p[1])];
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
};
const area = (b) => (b[2] - b[0]) * (b[3] - b[1]);

const rows = topology.objects.towns.geometries.map(({ type, arcs: shape, properties }) => {
  const outer = (type === 'Polygon' ? [shape] : shape).map((polygon) => boxOf(pointsOf(polygon[0])));
  const box = outer.reduce((best, b) => (area(b) > area(best) ? b : best));
  return [`${properties.COUNTYNAME}${properties.TOWNNAME}`.replaceAll('台', '臺'), box.map((v) => Number(v.toFixed(3)))];
});
rows.sort((a, b) => (a[0] < b[0] ? -1 : 1));
await writeFile(new URL('../../src/lib/map/districts.json', import.meta.url), `{\n${rows.map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)}`).join(',\n')}\n}\n`);
console.log(`行政區 ${rows.length} 個`);
