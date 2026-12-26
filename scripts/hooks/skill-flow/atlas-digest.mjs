// 設計圖冊來源的摘要值（#1688）。知識庫建置時（docs/km/scripts/sync.mjs）把它寫進成品，
// 發佈前的檢查（S2-02）拿成品裡的值和目前的來源比，不同代表知識庫是用舊的圖冊建的。
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/** 成品裡放摘要值的檔，和知識庫的 index.html 在同一個資料夾。 */
export const DIGEST_FILE = 'atlas-source.json';

/** 知識庫從圖冊讀的檔：說明檔、頁面來源檔與每張圖的 PNG。atlasDir 是 docs/design-atlas 的路徑。 */
export function atlasDigest(atlasDir) {
  const pngs = fs.readdirSync(path.join(atlasDir, 'diagrams')).filter((f) => f.endsWith('.png')).sort();
  const hash = createHash('sha256');
  for (const file of ['README.md', 'index.html', ...pngs.map((f) => `diagrams/${f}`)]) {
    hash.update(`${file}\0`).update(createHash('sha256').update(fs.readFileSync(path.join(atlasDir, file))).digest());
  }
  return hash.digest('hex');
}
