import sharp from 'sharp';

// 刊登的示範照片：程式產生的平面示意圖（#856，刊登照片的留言）。
// 來源：這個檔案本身，沒有任何第三方素材、照片或字型；授權：與本 repo 相同，專案自有。
// 圖裡只有色塊與線條：沒有人、門牌、車牌、文字與真實地址。每張由「刊登代號、第幾張」決定，輸入相同輸出相同，重跑不會產生不同的圖。

const WIDTH = 1600;
const HEIGHT = 1200;

/** 固定種子的亂數（mulberry32）。不用 Math.random，圖才能重現。 */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash(text: string): number {
  let h = 2166136261;
  for (const ch of text) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return h >>> 0;
}

const PALETTES = [
  { floor: '#f1ebe0', wall: '#6b6359', accent: '#c9b79c', furniture: '#a58f74' },
  { floor: '#e8eef2', wall: '#4f5d68', accent: '#a9c1d1', furniture: '#7f9aae' },
  { floor: '#eef2e8', wall: '#58634f', accent: '#b4c8a0', furniture: '#8aa070' },
  { floor: '#f2e8ee', wall: '#68505d', accent: '#d1a9bf', furniture: '#ae7f98' },
] as const;

/** 一張平面示意圖的 SVG。第 index 張換不同的隔間與家具位置。 */
export function floorPlanSvg(listingCode: string, index: number): string {
  const random = rng(hash(`${listingCode}:${index}`));
  const palette = PALETTES[hash(listingCode) % PALETTES.length];
  const pick = (min: number, max: number) => Math.round(min + random() * (max - min));
  const margin = 140;
  const inner = { x: margin, y: margin, w: WIDTH - margin * 2, h: HEIGHT - margin * 2 };
  const parts: string[] = [];
  parts.push(`<rect width="${WIDTH}" height="${HEIGHT}" fill="${palette.floor}"/>`);
  // 外牆
  parts.push(`<rect x="${inner.x}" y="${inner.y}" width="${inner.w}" height="${inner.h}" fill="none" stroke="${palette.wall}" stroke-width="18"/>`);
  // 隔間：一道直牆加一道橫牆，位置隨張數變
  const wallX = inner.x + pick(Math.round(inner.w * 0.35), Math.round(inner.w * 0.6));
  const wallY = inner.y + pick(Math.round(inner.h * 0.4), Math.round(inner.h * 0.65));
  parts.push(`<line x1="${wallX}" y1="${inner.y}" x2="${wallX}" y2="${wallY}" stroke="${palette.wall}" stroke-width="14"/>`);
  parts.push(`<line x1="${inner.x}" y1="${wallY}" x2="${wallX}" y2="${wallY}" stroke="${palette.wall}" stroke-width="14"/>`);
  // 門的開口與窗：留白的缺口
  parts.push(`<rect x="${wallX - 7}" y="${inner.y + 90}" width="14" height="120" fill="${palette.floor}"/>`);
  parts.push(`<rect x="${inner.x + 200 + index * 40}" y="${inner.y - 9}" width="260" height="18" fill="${palette.accent}"/>`);
  parts.push(`<rect x="${inner.x + inner.w - 460}" y="${inner.y + inner.h - 9}" width="260" height="18" fill="${palette.accent}"/>`);
  // 家具：色塊與圓，位置由亂數決定，落在各自的房間內
  const blocks = 5 + (index % 3);
  for (let i = 0; i < blocks; i += 1) {
    const w = pick(110, 260);
    const h = pick(90, 200);
    const x = pick(inner.x + 40, inner.x + inner.w - w - 40);
    const y = pick(inner.y + 40, inner.y + inner.h - h - 40);
    if (random() < 0.3) parts.push(`<circle cx="${x + w / 2}" cy="${y + h / 2}" r="${Math.min(w, h) / 2}" fill="${palette.furniture}" fill-opacity="0.85"/>`);
    else parts.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="14" fill="${i % 2 === 0 ? palette.furniture : palette.accent}" fill-opacity="0.9"/>`);
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}">${parts.join('')}</svg>`;
}

/** 轉成 PNG 位元組，交給 renderListingPhoto 重新編碼。 */
export async function floorPlanPng(listingCode: string, index: number): Promise<Uint8Array> {
  const out = await sharp(Buffer.from(floorPlanSvg(listingCode, index))).png().toBuffer();
  return new Uint8Array(out);
}
