// 官方元件檔（src/components/reui/official/）的雜湊（ADR-0119）：由官方工具安裝，不得手改。
// 用法：安裝或升級官方元件之後，執行 node scripts/ui/official-components.mjs --update 更新雜湊。
// 比對由 src/lib/ui-structure/official-components.guard.test.ts 執行。
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = fileURLToPath(new URL('../../src/components/reui/official/', import.meta.url));
const FILE = path.join(DIR, 'fixtures/hashes.json');

/** 某個專用目錄的元件檔與 hooks。回傳 { 相對路徑: 雜湊 }，依路徑排序。換外觀的指令（apply-preset.mjs）也用它。 */
export function hashesOf(dir) {
  const files = ['ui', 'hooks'].flatMap((sub) => readdirSync(path.join(dir, sub)).map((name) => `${sub}/${name}`)).sort();
  return Object.fromEntries(files.map((file) => [file, createHash('sha256').update(readFileSync(path.join(dir, file))).digest('hex').slice(0, 16)]));
}
/** 目前的檔案。 */
export const currentHashes = () => hashesOf(DIR);
/** 安裝時記下的雜湊。 */
export const recordedHashes = () => JSON.parse(readFileSync(FILE, 'utf8'));

if (process.argv[1] === fileURLToPath(import.meta.url) && process.argv.includes('--update')) {
  writeFileSync(FILE, `${JSON.stringify(currentHashes(), null, 2)}\n`);
  console.log(`已更新 ${path.relative(process.cwd(), FILE)}。請在 PR 寫出安裝指令。`);
}
