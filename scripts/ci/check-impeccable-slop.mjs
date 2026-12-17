// 去 AI 味檢查（#800）：用 impeccable 的 detect 掃 src，slop 類 31 條和基準檔比對。
//
// 做法和 e2e/flows/usability.e2e.ts 相同（ratchet）：
// - 某檔某條規則的違規數多於基準：失敗，要改掉新增的違規。
// - 少於基準：也失敗，要把基準降下來（npm run slop:update），讓改好的不會悄悄退回去。
// - quality 類只印報告，不影響結果。
//
// 用法：
//   node scripts/ci/check-impeccable-slop.mjs            比對基準
//   node scripts/ci/check-impeccable-slop.mjs --update   把目前的 slop 違規寫成新基準（PR 要寫明原因）
//
// 結束碼：0 通過；1 有違規或基準過期；2 檢查本身壞了（引擎沒裝好、下載失敗、掃不到目標、JSON 壞掉）。
// 檢查本身壞掉時一律失敗，不會當成「沒有違規」。
//
// 引擎在 .claude/skills/impeccable/scripts/impeccable。第一次執行時從 GitHub releases 下載平台執行檔，
// 並用同資料夾的 engine-checksums.txt 驗證（不需要 Node 套件）。環境變數 IMPECCABLE_BIN 可指定已裝好的執行檔。
//
// 判定讀 JSON，不看引擎的結束碼：引擎的 advisory 不影響結束碼，但這裡的 slop 類（含 advisory）全部要擋。
// 引擎的結束碼只用來判斷掃描有沒有完成：0 與 2 是完成，其他（例如 1 有目標掃不到、127 沒裝好）都算檢查壞掉。
// slop 掃描加 --no-config 與 --no-inline-ignores：不讀專案設定的忽略清單，也不認程式裡的
// impeccable-disable 註解，例外只能放在基準檔。slop 規則不依賴 DESIGN.md，所以關掉設定不影響判定。
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(HERE, '../..');
export const ENGINE = path.join(ROOT, '.claude/skills/impeccable/scripts/impeccable');
export const BASELINE_FILE = path.join(HERE, 'impeccable-slop-baseline.json');
export const TARGETS = ['src'];
// slop 掃描的旗標：不讀專案設定、不認檔內忽略註解
export const SLOP_FLAGS = ['--no-config', '--no-inline-ignores'];

/** 檢查本身壞掉（不是違規）。 */
export class EngineError extends Error {}

// 解析引擎的 JSON。不是陣列或欄位不對時丟 EngineError，不會當成沒有違規。
export function parseFindings(stdout) {
  let data;
  try {
    data = JSON.parse(stdout);
  } catch {
    throw new EngineError('引擎的輸出不是有效的 JSON（解析失敗）');
  }
  if (!Array.isArray(data)) throw new EngineError('引擎的 JSON 不是陣列，格式與預期不符');
  for (const f of data) {
    if (!f || typeof f.antipattern !== 'string' || typeof f.category !== 'string' || typeof f.file !== 'string') {
      throw new EngineError('引擎的 JSON 有項目缺少 antipattern、category 或 file，格式與預期不符');
    }
  }
  return data;
}

// 執行引擎。run 可注入（測試用），預設用 spawnSync。回傳 { status, stdout, stderr, error }。
export function defaultRun(command, args, options) {
  return spawnSync(command, args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, ...options });
}

export function runDetect({ engine = ENGINE, targets = TARGETS, extra = [], run = defaultRun, cwd = ROOT } = {}) {
  if (!existsSync(engine)) {
    throw new EngineError(`找不到引擎啟動檔 ${engine}。請確認 .claude/skills/impeccable 有被簽出，不得刪除`);
  }
  const res = run(engine, ['detect', '--json', ...extra, ...targets], { cwd });
  if (res.error) throw new EngineError(`無法啟動引擎：${res.error.message}`);
  // 0：沒有主要違規。2：有主要違規。兩者都代表掃描完成。
  if (res.status !== 0 && res.status !== 2) {
    const why = {
      1: '至少一個掃描目標掃不到',
      127: '引擎沒裝好或下載失敗（需要網路連到 github.com，與 curl 或 wget）',
    }[res.status] ?? '引擎異常結束';
    const tail = String(res.stderr ?? '').trim().split('\n').slice(-5).join('\n');
    throw new EngineError(`引擎結束碼是 ${res.status}：${why}。${tail ? `\n${tail}` : ''}`);
  }
  return parseFindings(res.stdout);
}

// 轉成相對路徑（用 /）。引擎給絕對路徑。
function relFile(file, root) {
  const rel = path.isAbsolute(file) ? path.relative(root, file) : file;
  return rel.split(path.sep).join('/');
}

// slop 類的違規，整理成 { 檔: { 規則: { count, lines, description } } }。
export function collectSlop(findings, root = ROOT) {
  const out = {};
  for (const f of findings) {
    if (f.category !== 'slop') continue;
    const file = relFile(f.file, root);
    const entry = ((out[file] ??= {})[f.antipattern] ??= { count: 0, lines: [], description: f.description ?? '' });
    entry.count += 1;
    if (typeof f.line === 'number') entry.lines.push(f.line);
  }
  return out;
}

// 基準檔的格式：{ "<檔>": { "<規則>": 數量 } }，鍵排序，讓 diff 穩定。
export function toBaseline(slop) {
  const out = {};
  for (const file of Object.keys(slop).sort()) {
    out[file] = {};
    for (const rule of Object.keys(slop[file]).sort()) out[file][rule] = slop[file][rule].count;
  }
  return out;
}

// 比對。回傳 { added: [...], stale: [...] }，每項是給人看的繁體中文訊息。
export function compare(slop, baseline) {
  const added = [];
  const stale = [];
  const files = new Set([...Object.keys(slop), ...Object.keys(baseline)]);
  for (const file of [...files].sort()) {
    const rules = new Set([...Object.keys(slop[file] ?? {}), ...Object.keys(baseline[file] ?? {})]);
    for (const rule of [...rules].sort()) {
      const now = slop[file]?.[rule]?.count ?? 0;
      const before = baseline[file]?.[rule] ?? 0;
      if (now > before) {
        const lines = slop[file][rule].lines.join('、');
        const desc = slop[file][rule].description;
        added.push(
          `${file}：規則 ${rule} 從 ${before} 筆增加到 ${now} 筆${lines ? `（第 ${lines} 行）` : ''}。` +
            `${desc ? `\n    規則說明（引擎原文）：${desc}` : ''}` +
            '\n    怎麼改：照規則說明把那段樣式或文案改掉。CI 不認程式裡的 impeccable-disable 註解。' +
            '確有理由時，先請使用者核准，再執行 npm run slop:update，並在 PR 寫明原因。',
        );
      } else if (now < before) {
        stale.push(
          `${file}：規則 ${rule} 從 ${before} 筆降到 ${now} 筆。請執行 npm run slop:update 把基準降下來，並把基準檔一起 commit。`,
        );
      }
    }
  }
  return { added, stale };
}

function qualitySummary(findings, root) {
  const q = findings.filter((f) => f.category === 'quality');
  if (q.length === 0) return '品質類（quality）：0 筆。';
  const lines = q.map((f) => `  ${relFile(f.file, root)}:${f.line ?? '?'}  ${f.antipattern}（${f.severity}）`);
  return `品質類（quality）：${q.length} 筆，只報告，不擋 PR。\n${lines.join('\n')}`;
}

export function main({ argv = process.argv.slice(2), run = defaultRun, engine = ENGINE, baselineFile = BASELINE_FILE, root = ROOT, log = console.log, err = console.error } = {}) {
  const update = argv.includes('--update');
  let findings;
  try {
    findings = runDetect({ engine, run, cwd: root, extra: SLOP_FLAGS });
  } catch (e) {
    if (!(e instanceof EngineError)) throw e;
    err(`去 AI 味檢查無法執行（不是違規，是檢查壞了）：${e.message}`);
    err('排查：1. 確認 .claude/skills/impeccable/scripts/impeccable 存在；2. 確認可連到 github.com 下載引擎，或用 IMPECCABLE_BIN 指定已裝好的執行檔；3. 本機執行 .claude/skills/impeccable/scripts/impeccable detect --json src 看原始輸出。');
    return 2;
  }
  const slop = collectSlop(findings, root);

  if (update) {
    writeFileSync(baselineFile, `${JSON.stringify(toBaseline(slop), null, 2)}\n`);
    const total = Object.values(slop).reduce((n, rules) => n + Object.values(rules).reduce((m, r) => m + r.count, 0), 0);
    log(`已更新基準檔 ${path.relative(root, baselineFile)}：slop 類 ${total} 筆。請把它 commit，並在 PR 寫明原因。`);
    return 0;
  }

  let baseline;
  try {
    baseline = JSON.parse(readFileSync(baselineFile, 'utf8'));
    if (!baseline || typeof baseline !== 'object' || Array.isArray(baseline)) throw new Error('不是物件');
  } catch (e) {
    err(`基準檔 ${path.relative(root, baselineFile)} 讀不到或格式不對（${e.message}）。要重建時執行 npm run slop:update。`);
    return 2;
  }

  // 品質類在 slop 掃描裡因為關掉專案設定而不完整，所以另跑一次帶設定的掃描，只報告。失敗只警告。
  try {
    log(qualitySummary(runDetect({ engine, run, cwd: root }), root));
  } catch (e) {
    log(`品質類報告略過：${e.message}`);
  }

  const { added, stale } = compare(slop, baseline);
  if (added.length === 0 && stale.length === 0) {
    const total = Object.values(slop).reduce((n, rules) => n + Object.values(rules).reduce((m, r) => m + r.count, 0), 0);
    log(`去 AI 味檢查通過：slop 類 ${total} 筆，與基準相同。`);
    return 0;
  }
  if (added.length > 0) {
    err(`去 AI 味檢查失敗：新增了 ${added.length} 項 slop 類違規（#800）。`);
    for (const m of added) err(`  ${m}`);
  }
  if (stale.length > 0) {
    err(`基準檔過期：有 ${stale.length} 項違規已減少。`);
    for (const m of stale) err(`  ${m}`);
  }
  return 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main();
}
