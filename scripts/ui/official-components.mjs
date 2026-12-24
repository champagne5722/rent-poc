// 官方元件檔（src/components/reui/official/）的雜湊（ADR-0119）：由官方工具安裝，不得手改。
// 用法：安裝或升級官方元件之後，執行 node scripts/ui/official-components.mjs --update 更新雜湊。
// 目前的設定是定案外觀（scripts/ui/preset-pins.json 有它）時，固定紀錄的元件雜湊一起更新（#1372）。
// 比對由 src/lib/ui-structure/official-components.guard.test.ts 執行。
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const OFFICIAL = 'src/components/reui/official';
const DIR = path.join(ROOT, OFFICIAL);
const FILE = path.join(DIR, 'fixtures/hashes.json');
const PINS = 'scripts/ui/preset-pins.json';

/** 某個專用目錄的元件檔與 hooks。回傳 { 相對路徑: 雜湊 }，依路徑排序。換外觀的指令（apply-preset.mjs）也用它。 */
export function hashesOf(dir) {
  const files = ['ui', 'hooks'].flatMap((sub) => readdirSync(path.join(dir, sub)).map((name) => `${sub}/${name}`)).sort();
  return Object.fromEntries(files.map((file) => [file, createHash('sha256').update(readFileSync(path.join(dir, file))).digest('hex').slice(0, 16)]));
}
/** 目前的檔案。 */
export const currentHashes = () => hashesOf(DIR);
/** 安裝時記下的雜湊。 */
export const recordedHashes = () => JSON.parse(readFileSync(FILE, 'utf8'));

/**
 * 安裝或升級官方元件後更新紀錄：fixtures/hashes.json；目前的設定是定案外觀時，固定紀錄（preset-pins.json）的 components 也更新。
 * 回傳更新了的檔（相對 root）。
 */
export function updateRecords(root = ROOT) {
  const json = (value) => `${JSON.stringify(value, null, 2)}\n`;
  const hashes = hashesOf(path.join(root, OFFICIAL));
  writeFileSync(path.join(root, OFFICIAL, 'fixtures/hashes.json'), json(hashes));
  const updated = [`${OFFICIAL}/fixtures/hashes.json`];
  const { code } = JSON.parse(readFileSync(path.join(root, OFFICIAL, 'fixtures/preset.json'), 'utf8'));
  const pins = JSON.parse(readFileSync(path.join(root, PINS), 'utf8'));
  if (pins[code]) {
    pins[code].components = hashes;
    writeFileSync(path.join(root, PINS), json(pins));
    updated.push(PINS);
  }
  return updated;
}

if (process.argv[1] === fileURLToPath(import.meta.url) && process.argv.includes('--update')) {
  console.log(`已更新 ${updateRecords().join('、')}。請在 PR 寫出安裝指令。`);
}
