// 整組 node 測試的清單與旗標（#1006、#1457）。只有一份定義：package.json 的 `test:scripts` 裡 `node --test` 的那幾個 glob 與 `--` 開頭的旗標。
// `npm run test:scripts` 與 `npm run verify` 都讀它，所以加或減一個資料夾只要改 package.json 一處。
import { readFileSync } from 'node:fs';
import path from 'node:path';

/** 從 test:scripts 的指令字串取出 `node --test` 到第一個 `&&` 之間的參數（引號內外都認），格式不對時丟出例外。 */
function parseNodeTestTokens(script) {
  const first = String(script).split('&&')[0];
  const m = first.match(/^\s*node\s+--test\s+(.*)$/s);
  if (!m) throw new Error('package.json 的 test:scripts 不是「node --test <路徑>」開頭，讀不到整組 node 測試的清單');
  return [...m[1].matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((x) => x[1] ?? x[2] ?? x[3]).filter(Boolean);
}

/** `node --test` 後面的測試路徑（不含 `--` 開頭的旗標）。格式不對或沒有路徑時丟出例外。 */
export function parseNodeTestGlobs(script) {
  const globs = parseNodeTestTokens(script).filter((x) => !x.startsWith('--'));
  if (globs.length === 0) throw new Error('package.json 的 test:scripts 在 node --test 後面沒有測試路徑');
  return globs;
}

/** `node --test` 後面 `--` 開頭的旗標（#1457：`--test-global-setup=<模組>`）。只認 `--旗標=值` 的寫法，值不放在下一個參數。 */
export function parseNodeTestFlags(script) {
  return parseNodeTestTokens(script).filter((x) => x.startsWith('--'));
}

function testScript(root) {
  let pkg;
  try {
    pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  } catch (error) {
    throw new Error(`讀不到 package.json：${error.message}`);
  }
  if (typeof pkg?.scripts?.['test:scripts'] !== 'string') throw new Error('package.json 沒有 test:scripts');
  return pkg.scripts['test:scripts'];
}

/** root 底下 package.json 的整組 node 測試清單。讀不到或格式不對時丟出例外。 */
export function nodeTestGlobs(root) {
  return parseNodeTestGlobs(testScript(root));
}

/** root 底下 package.json 的 `node --test` 旗標。verify 組指令時帶同一組，所以旗標只有 package.json 一處。 */
export function nodeTestFlags(root) {
  return parseNodeTestFlags(testScript(root));
}
