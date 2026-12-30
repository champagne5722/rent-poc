// 官方元件檔（src/components/reui/official/）的雜湊（ADR-0119）：由官方工具安裝，不得手改。
// 用法：安裝或升級官方元件之後，執行 node scripts/ui/official-components.mjs --update --command "<安裝指令>" --reason "<為什麼>"。
// 雜湊與安裝紀錄（fixtures/installs.json）一起更新：只改檔案、只改雜湊，或沒有寫安裝指令，測試都會失敗（#1709）。
// 涵蓋整個目錄：元件、hook、設定、字型，以及用來比對風格檔的官方原檔（fixtures/）。
// 比對由 src/lib/ui-structure/official-components.guard.test.ts 執行。
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = fileURLToPath(new URL('../../src/components/reui/official/', import.meta.url));
const FILE = path.join(DIR, 'fixtures/hashes.json');

const INSTALLS = path.join(DIR, 'fixtures/installs.json');
/** 這兩個檔記錄別的檔，不記自己。 */
const RECORDS = new Set(['fixtures/hashes.json', 'fixtures/installs.json']);

const sha = (content) => createHash('sha256').update(content).digest('hex').slice(0, 16);

/** 一個目錄底下所有檔（官方目錄或測試用的副本）。回傳 { 相對路徑: 雜湊 }，依路徑排序。 */
export function hashesOf(dir) {
  const files = readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'))
    .filter((file) => !RECORDS.has(file))
    .sort();
  return Object.fromEntries(files.map((file) => [file, sha(readFileSync(path.join(dir, file)))]));
}
/** 目前的檔案。 */
export const currentHashes = () => hashesOf(DIR);
/** 安裝時記下的雜湊。 */
export const recordedHashes = () => JSON.parse(readFileSync(FILE, 'utf8'));
/** 每一次安裝：日期、指令、原因，與安裝後整份雜湊的指紋。 */
export const recordedInstalls = () => JSON.parse(readFileSync(INSTALLS, 'utf8'));
/** 整份雜湊的指紋。 */
export const fingerprint = (hashes) => sha(JSON.stringify(hashes));

/** 官方工具的安裝指令。照 docs/agents/ui.md「使用官方元件」：固定版本，不得 --overwrite 與 --all。 */
const COMMAND = /^npx (?:--no-install shadcn|(?:-y )?shadcn@\d+\.\d+\.\d+) add (?!.*--(?:overwrite|all)\b)\S/;

/** 安裝紀錄的問題。空陣列代表：最後一筆的指紋就是目前的雜湊，而且寫了指令與原因。 */
export function installProblems(hashes, installs) {
  const last = installs.at(-1);
  if (!last) return ['沒有安裝紀錄'];
  const out = [];
  if (last.fingerprint !== fingerprint(hashes)) out.push('雜湊改了，但沒有新的安裝紀錄');
  for (const one of installs) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(one.date)) out.push(`日期的格式不對：${one.date}`);
    if (!COMMAND.test(one.command)) out.push(`不是官方工具的安裝指令：${one.command}`);
    if (!one.reason || one.reason.length < 6) out.push(`沒有寫原因：${one.command}`);
  }
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url) && process.argv.includes('--update')) {
  const arg = (name) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : '');
  const hashes = currentHashes();
  const next = [...recordedInstalls(), { date: new Date().toISOString().slice(0, 10), command: arg('--command') ?? '', reason: arg('--reason') ?? '', fingerprint: fingerprint(hashes) }];
  const problems = installProblems(hashes, next);
  if (problems.length) {
    console.error(`沒有更新：${problems.join('；')}。用法：--update --command "npx --no-install shadcn add <名稱>" --reason "<為什麼>"`);
    process.exit(1);
  }
  writeFileSync(FILE, `${JSON.stringify(hashes, null, 2)}\n`);
  writeFileSync(INSTALLS, `${JSON.stringify(next, null, 2)}\n`);
  console.log(`已更新 ${path.relative(process.cwd(), FILE)} 與安裝紀錄。請在 PR 寫出安裝指令。`);
}
