// 測試留在系統暫存的資料夾，自動清掉（#1019 驗收條件 E）。
//
// 對象：系統暫存（os.tmpdir()）第一層、名稱符合這個 repo 的測試程式建立暫存的樣式、後面接 6 個英數字尾碼的資料夾。
// 下列條件全部成立才刪：
//   1. 名稱符合樣式。樣式由程式從目前 checkout 的測試檔推導（deriveTmpPatterns），不另立手寫清單。
//   2. 擁有者是執行的人，而且是真的資料夾，不是符號連結。
//   3. 整棵樹最新的修改時間超過 1 小時。
//   4. 沒有行程開啟裡面的檔案，也沒有行程以它為工作目錄（lsof 查一次）。
// 查不到行程時（沒有 lsof、逾時、輸出少到不可信），一個都不刪。
//
// 不擋人：
//   - 開對話的掛鉤（scripts/hooks/test-tmp-sweep-hook.mjs）與整組 node 測試結束（test-tmp-root.mjs）只呼叫
//     launchSweep：啟動獨立的行程就返回，不等結果，任何錯誤都吞掉。
//   - 清理整體上限 90 秒：期限在資料夾與資料夾之間檢查，單一資料夾的刪除不中斷，所以實際結束時間最多比 90 秒多一個資料夾的刪除時間。
//     沒有計時器當最後防線：同步執行時計時器不會觸發。
//   - 同一時間只有一個清理在跑（鎖；鎖超過 10 分鐘視為失效）。距離上次完成不到 15 分鐘時，背景啟動的不跑。
//   - CI=true 或 TEST_TMP_SWEEP=0 時不啟動。
//
// 掃的資料夾是系統暫存本身（真實路徑是 /tmp、/private/tmp、/var/tmp、/private/var/tmp 或檔案系統根目錄）時，一個都不刪，也不讀那個資料夾的內容，
// 紀錄寫出原因。
//
// 不動到：rent-poc-test-run-* 根目錄（test-tmp-root.mjs 原本的機制處理）、/tmp、各對話的草稿區、名稱不符合樣式的任何東西。
//
// 每次實際執行在 ${XDG_STATE_HOME:-$HOME/.local/state}/rent-poc/test-tmp-sweep.log 加一行，只留最後 200 行。
// 手動：npm run test-tmp:sweep（前景，印出那一行）；加 -- --dry-run 只列不刪，不寫紀錄、不取鎖。
import { spawn as nodeSpawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ROOT_PREFIX } from './test-tmp-root.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../..');
const SELF = fileURLToPath(import.meta.url);

export const MIN_AGE_MS = 60 * 60 * 1000;
export const HARD_CAP_MS = 90 * 1000;
export const LOCK_STALE_MS = 10 * 60 * 1000;
export const MIN_INTERVAL_MS = 15 * 60 * 1000;
export const LOG_MAX_LINES = 200;
/** 固定開頭少於這個長度的樣式不納入（太短會誤傷別的程式建的資料夾）。 */
export const MIN_FIXED_PREFIX = 4;
/** lsof 回的路徑少於這個數量就不可信（真的開發機有幾千筆）。 */
export const MIN_TRUSTED_PATHS = 50;

const TAIL = '[A-Za-z0-9]{6}';
const SEGMENT = '[A-Za-z0-9_.-]+';
const SKIP_DIRS = new Set(['node_modules', '.git', '.next', '.claude', '.scratch', '.vercel', 'coverage', 'out', 'build', 'dist', 'e2e-results', 'playwright-report']);
const TEST_FILE_RE = /\.test\.(mjs|js|ts|tsx|sh)$/;
const KIT_FILE_RE = /\.(mjs|ts)$/;

// ---------------------------------------------------------------- 推導樣式

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * 把樣式字串（可含 `${…}`）轉成「整個名稱」的正規式與固定開頭。
 * `${…}` 當成一段英數、`_`、`.`、`-`；大括號可以巢狀。`tail` 是 mkdtemp 的隨機尾碼的正規式。
 * 回傳 null：固定開頭少於 MIN_FIXED_PREFIX，或含不能當資料夾名稱的字元。
 */
export function templateToPattern(template, tail = TAIL) {
  let fixed = '';
  let seenHole = false;
  let re = '';
  for (let i = 0; i < template.length; i++) {
    const c = template[i];
    if (c === '$' && template[i + 1] === '{') {
      let depth = 1;
      let j = i + 2;
      while (j < template.length && depth > 0) {
        if (template[j] === '{') depth++;
        else if (template[j] === '}') depth--;
        j++;
      }
      if (depth !== 0) return null;
      re += SEGMENT;
      seenHole = true;
      i = j - 1;
      continue;
    }
    if (c === '/' || c === '\\' || c === '\n') return null;
    re += escapeRe(c);
    if (!seenHole) fixed += c;
  }
  if (fixed.length < MIN_FIXED_PREFIX) return null;
  return { source: template, fixed, re: new RegExp(`^${re}${tail}$`) };
}

const JS_JOIN_RE = /tmpdir\(\)\s*,\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1\s*([,)]?)/g;
const JS_PLUS_RE = /tmpdir\(\)\s*\+\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1\s*([+,)]?)/g;
const JS_TEMPLATE_RE = /tmpdir\(\)\s*\}\/((?:[^`\\]|\\.)*)`/g;
const SH_RE = /mktemp\s+(?:-[A-Za-z]+\s+)*"\$\{TMPDIR:-\/tmp\}\/([^"\/$]*?)(X{6,})"/g;

/** 一個檔案的內容裡，系統暫存第一層資料夾的樣式。 */
export function patternsFromText(text, { shell = false } = {}) {
  const found = [];
  if (shell) {
    for (const m of text.matchAll(SH_RE)) {
      const p = templateToPattern(m[1], `[A-Za-z0-9]{${m[2].length}}`);
      if (p) found.push(p);
    }
    return found;
  }
  for (const m of text.matchAll(JS_JOIN_RE)) {
    // 後面還接逗號：是 path.join(os.tmpdir(), 'a', 'b-') 這種多層，第一層沒有隨機尾碼，不納入。
    if (m[3] === ',') continue;
    if (m[1] !== '`' && m[2].includes('${')) continue;
    const p = templateToPattern(m[2].startsWith('/') ? m[2].slice(1) : m[2]);
    if (p) found.push(p);
  }
  for (const m of text.matchAll(JS_PLUS_RE)) {
    if (m[3] === '+' || m[3] === ',') continue;
    if (m[1] !== '`' && m[2].includes('${')) continue;
    if (!m[2].startsWith('/')) continue;
    const p = templateToPattern(m[2].slice(1));
    if (p) found.push(p);
  }
  for (const m of text.matchAll(JS_TEMPLATE_RE)) {
    const p = templateToPattern(m[1]);
    if (p) found.push(p);
  }
  return found;
}

function* walkFiles(dir, depth = 0) {
  if (depth > 12) return;
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const ent of entries) {
    if (ent.isDirectory()) {
      if (SKIP_DIRS.has(ent.name) || ent.name.startsWith('.next-')) continue;
      yield* walkFiles(path.join(dir, ent.name), depth + 1);
    } else if (ent.isFile()) {
      yield path.join(dir, ent.name);
    }
  }
}

/** 從 root（checkout）的測試檔與檔名含 kit 的 .mjs、.ts 推導樣式。依來源字串去重複、排序。 */
export function deriveTmpPatterns(root = REPO) {
  const byKey = new Map();
  for (const file of walkFiles(root)) {
    const base = path.basename(file);
    const isTest = TEST_FILE_RE.test(base);
    const isKit = !isTest && base.includes('kit') && KIT_FILE_RE.test(base);
    if (!isTest && !isKit) continue;
    let text;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    for (const p of patternsFromText(text, { shell: base.endsWith('.sh') })) {
      const key = `${p.re.source}`;
      if (!byKey.has(key)) byKey.set(key, p);
    }
  }
  return [...byKey.values()].sort((a, b) => a.re.source.localeCompare(b.re.source));
}

/** 名稱符合任一樣式，而且不是 rent-poc-test-run-* 根目錄（那由 test-tmp-root.mjs 處理）。 */
export function matchesAny(name, patterns) {
  if (name.startsWith(ROOT_PREFIX)) return false;
  return patterns.some((p) => p.re.test(name));
}

// ---------------------------------------------------------------- 行程查詢

/**
 * 預設的行程查詢：lsof 列出所有行程開啟的路徑（含工作目錄）。查不到（沒有 lsof、逾時、輸出少到不可信）回傳 null。
 * 這一步約 10 秒，所以只在獨立的行程裡執行。
 */
export function defaultOpenPaths({ timeout = 60000 } = {}) {
  const r = spawnSync('lsof', ['-nP', '-Fn'], { encoding: 'utf8', timeout, maxBuffer: 512 * 1024 * 1024 });
  if (r.error || typeof r.stdout !== 'string') return null;
  const out = new Set();
  for (const line of r.stdout.split('\n')) if (line.startsWith('n/')) out.add(line.slice(1));
  return [...out];
}

/** 從開啟的路徑算出 base 第一層「使用中」的名稱集合。路徑可能是 base 或它的真實路徑底下。 */
export function busyNames(openPaths, bases) {
  const busy = new Set();
  const prefixes = bases.map((b) => (b.endsWith(path.sep) ? b : b + path.sep));
  for (const p of openPaths) {
    for (const prefix of prefixes) {
      if (!p.startsWith(prefix)) continue;
      const first = p.slice(prefix.length).split('/')[0];
      if (first) busy.add(first);
    }
  }
  return busy;
}

// ---------------------------------------------------------------- 掃一次

const myUid = () => (typeof process.getuid === 'function' ? process.getuid() : null);
const lstat = (p) => {
  try {
    return fs.lstatSync(p);
  } catch {
    return null;
  }
};

class OutOfTime extends Error {}

/**
 * 整棵樹最新的修改時間。不跟隨符號連結。超過 cutoff（比 cutoff 新）就提早回傳。
 * 回傳 { newest } 或 { error: 'unreadable' }；超過期限丟 OutOfTime。
 */
function newestMtime(dir, cutoff, ctx) {
  let newest = 0;
  const stack = [dir];
  while (stack.length) {
    const d = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return { error: 'unreadable' };
    }
    for (const ent of entries) {
      if (++ctx.steps % 256 === 0 && ctx.now() >= ctx.deadline) throw new OutOfTime();
      const full = path.join(d, ent.name);
      const st = lstat(full);
      if (!st) continue;
      if (st.mtimeMs > newest) newest = st.mtimeMs;
      if (newest >= cutoff) return { newest };
      if (ent.isDirectory() && !st.isSymbolicLink()) stack.push(full);
    }
  }
  return { newest };
}

/** 這些真實路徑是系統共用的暫存本身，不是這個 repo 的測試專用資料夾：不讀、不刪。 */
export const SHARED_TMP_REALPATHS = new Set(['/tmp', '/private/tmp', '/var/tmp', '/private/var/tmp']);
export const REFUSED_SHARED_TMP = '掃的是系統暫存，一個都不動';

/** base 的真實路徑是系統暫存或檔案系統根目錄時回傳 true。 */
export function isSharedTmp(realBase) {
  return SHARED_TMP_REALPATHS.has(realBase) || path.parse(realBase).root === realBase;
}

/**
 * 掃 base 第一層一次。
 * 參數：base、patterns、now()、uid、openPaths()（回傳路徑陣列或 null；測試用替身）、deadline（毫秒時間戳）、dryRun、
 *       removeTree、realpath、readDir（測試可換）、minTrusted。
 * 回傳：{ base（真實路徑）, deleted: [名稱], wouldDelete: [名稱], skipped: { 原因: 數量 }, candidates, aborted, refused }
 * base 的真實路徑是系統暫存時，refused 寫原因，不讀資料夾、不刪、不查行程。
 */
export function sweepTmp({
  base,
  patterns,
  now = Date.now,
  uid = myUid(),
  openPaths = () => defaultOpenPaths(),
  deadline = Infinity,
  dryRun = false,
  removeTree = (p) => fs.rmSync(p, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }),
  minTrusted = MIN_TRUSTED_PATHS,
  realpath = (p) => fs.realpathSync.native(p),
  readDir = (p) => fs.readdirSync(p),
}) {
  const result = { base, deleted: [], wouldDelete: [], skipped: {}, candidates: 0, aborted: false, refused: null };
  const skip = (why, n = 1) => {
    result.skipped[why] = (result.skipped[why] ?? 0) + n;
  };
  let realBase = base;
  try {
    realBase = realpath(base);
  } catch {
    // 真實路徑查不到：用原路徑判斷；原路徑本身是系統暫存也要擋
  }
  result.base = realBase;
  if (isSharedTmp(realBase) || isSharedTmp(base)) {
    result.refused = REFUSED_SHARED_TMP;
    return result;
  }
  let names;
  try {
    names = readDir(base).filter((n) => matchesAny(n, patterns));
  } catch {
    return result;
  }
  result.candidates = names.length;
  if (names.length === 0) return result;

  // 先查行程：查不到或不可信，一個都不刪。
  let open = null;
  try {
    open = openPaths({ timeout: Math.max(1000, Math.min(60000, deadline - now())) });
  } catch {
    open = null;
  }
  if (!Array.isArray(open) || open.length < minTrusted) {
    skip('查不到行程', names.length);
    return result;
  }
  const busy = busyNames(open, [...new Set([base, realBase])]);

  const cutoff = now() - MIN_AGE_MS;
  const ctx = { steps: 0, now, deadline };
  for (let i = 0; i < names.length; i++) {
    const name = names[i];
    if (now() >= deadline) {
      skip('超過時間上限', names.length - i);
      result.aborted = true;
      break;
    }
    const full = path.join(base, name);
    const st = lstat(full);
    if (!st) continue;
    if (st.isSymbolicLink() || !st.isDirectory()) {
      skip('不是資料夾或是符號連結');
      continue;
    }
    if (uid !== null && st.uid !== uid) {
      skip('擁有者不是自己');
      continue;
    }
    if (st.mtimeMs >= cutoff) {
      skip('太新');
      continue;
    }
    let tree;
    try {
      tree = newestMtime(full, cutoff, ctx);
    } catch (e) {
      if (!(e instanceof OutOfTime)) throw e;
      skip('超過時間上限', names.length - i);
      result.aborted = true;
      break;
    }
    if (tree.error) {
      skip('讀不到');
      continue;
    }
    if (tree.newest >= cutoff) {
      skip('太新');
      continue;
    }
    if (busy.has(name)) {
      skip('使用中');
      continue;
    }
    if (dryRun) {
      result.wouldDelete.push(name);
      continue;
    }
    // 刪之前再看一次最上層：是同一個真的資料夾、沒有變新。
    const again = lstat(full);
    if (!again || again.isSymbolicLink() || !again.isDirectory() || again.mtimeMs >= cutoff) {
      skip('太新');
      continue;
    }
    try {
      removeTree(full);
      result.deleted.push(name);
    } catch {
      skip('刪除失敗');
    }
  }
  return result;
}

/** 紀錄的那一行：時間、掃的資料夾（真實路徑）、刪了幾個、略過幾個與原因分類、花了幾秒。 */
export function formatLine({ at, result, seconds, dryRun = false }) {
  const where = result.base ? ` 掃 ${result.base}，` : ' ';
  const skippedTotal = Object.values(result.skipped).reduce((a, b) => a + b, 0);
  const reasons = Object.entries(result.skipped)
    .filter(([, n]) => n > 0)
    .map(([why, n]) => `${why} ${n}`)
    .join('、');
  const action = dryRun ? `只列不刪，會刪 ${result.wouldDelete.length} 個` : `刪 ${result.deleted.length} 個`;
  const refused = result.refused ? `，沒有掃：${result.refused}` : '';
  return `${new Date(at).toISOString()}${where}${action}，略過 ${skippedTotal} 個${reasons ? `（${reasons}）` : ''}${result.aborted ? '，超過時間上限提早結束' : ''}${refused}，花 ${seconds.toFixed(1)} 秒`;
}

// ---------------------------------------------------------------- 狀態、鎖、紀錄

export function stateDir(env = process.env) {
  const home = env.XDG_STATE_HOME || path.join(env.HOME || os.homedir(), '.local', 'state');
  return path.join(home, 'rent-poc');
}
const lockPath = (dir) => path.join(dir, 'test-tmp-sweep.lock');
const stampPath = (dir) => path.join(dir, 'test-tmp-sweep.last');
export const logPath = (dir) => path.join(dir, 'test-tmp-sweep.log');

/** 取鎖。成功回傳釋放函式；已有人持有（鎖不到 10 分鐘）或取不到回傳 null。鎖超過 10 分鐘視為失效，搶一次。 */
export function acquireLock(dir, now = Date.now) {
  try {
    return acquireLockUnsafe(dir, now);
  } catch {
    // 狀態資料夾寫不進去：當成取不到鎖，這次不跑，不丟例外
    return null;
  }
}

function acquireLockUnsafe(dir, now) {
  fs.mkdirSync(dir, { recursive: true });
  const lock = lockPath(dir);
  const tryMake = () => {
    try {
      fs.mkdirSync(lock);
      fs.writeFileSync(path.join(lock, 'owner'), `${process.pid} ${now()}\n`);
      return true;
    } catch (e) {
      if (e.code === 'EEXIST') return false;
      throw e;
    }
  };
  if (!tryMake()) {
    const st = lstat(lock);
    if (st && now() - st.mtimeMs > LOCK_STALE_MS) {
      // 改名是原子的：同時搶失效鎖的人只有一個成功。
      const moved = `${lock}.stale-${process.pid}-${now()}`;
      try {
        fs.renameSync(lock, moved);
        fs.rmSync(moved, { recursive: true, force: true });
      } catch {
        return null;
      }
      if (!tryMake()) return null;
    } else {
      return null;
    }
  }
  return () => {
    try {
      fs.rmSync(lock, { recursive: true, force: true });
    } catch {
      // 釋放不了就留給 10 分鐘的失效判斷
    }
  };
}

function lastDoneAt(dir) {
  try {
    return Number(fs.readFileSync(stampPath(dir), 'utf8').trim()) || 0;
  } catch {
    return 0;
  }
}

/** 紀錄加一行，只留最後 LOG_MAX_LINES 行。寫不進去不影響清理。 */
export function appendLog(dir, line) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const file = logPath(dir);
    let lines = [];
    try {
      lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
    } catch {
      // 還沒有紀錄
    }
    lines.push(line);
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${lines.slice(-LOG_MAX_LINES).join('\n')}\n`);
    fs.renameSync(tmp, file);
  } catch {
    // 紀錄寫不進去不影響結果
  }
}

/**
 * 完整一次：背景啟動的（background）先看距離上次完成有沒有 15 分鐘；取鎖；掃；寫紀錄與完成時間；放鎖。
 * dryRun：不看間隔、不取鎖、不寫紀錄。手動執行（background 為 false）不看間隔，但仍取鎖。
 * 回傳 { status: 'ran' | 'too-soon' | 'locked', line?, result? }
 */
export function runSweep({
  env = process.env,
  base = os.tmpdir(),
  root = REPO,
  now = Date.now,
  uid = myUid(),
  openPaths,
  background = false,
  dryRun = false,
  capMs = HARD_CAP_MS,
  patterns,
  removeTree,
} = {}) {
  const dir = stateDir(env);
  const started = now();
  if (!dryRun && background && started - lastDoneAt(dir) < MIN_INTERVAL_MS) return { status: 'too-soon' };
  const release = dryRun ? () => {} : acquireLock(dir, now);
  if (!release) return { status: 'locked' };
  try {
    const result = sweepTmp({
      base,
      patterns: patterns ?? deriveTmpPatterns(root),
      now,
      uid,
      openPaths,
      deadline: started + capMs,
      dryRun,
      ...(removeTree ? { removeTree } : {}),
    });
    const seconds = (now() - started) / 1000;
    const line = formatLine({ at: started, result, seconds, dryRun });
    if (!dryRun) {
      appendLog(dir, line);
      try {
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(stampPath(dir), String(now()));
      } catch {
        // 沒寫成功只是下次提早再跑
      }
    }
    return { status: 'ran', line, result };
  } finally {
    release();
  }
}

// ---------------------------------------------------------------- 啟動（不擋人）

/**
 * 啟動獨立的背景行程做清理，立刻返回。任何錯誤都吞掉，不丟例外。
 * 不啟動：CI=true、TEST_TMP_SWEEP=0，或距離上次完成不到 15 分鐘（粗略檢查，行程內還會再檢查）。
 * 環境變數 TEST_TMP_SWEEP_SCRIPT 換掉要執行的腳本（測試用）。
 */
export function launchSweep({ env = process.env, spawn = nodeSpawn, now = Date.now } = {}) {
  try {
    if (env.CI === 'true') return { launched: false, reason: 'ci' };
    if (env.TEST_TMP_SWEEP === '0') return { launched: false, reason: 'disabled' };
    if (now() - lastDoneAt(stateDir(env)) < MIN_INTERVAL_MS) return { launched: false, reason: 'too-soon' };
    const script = env.TEST_TMP_SWEEP_SCRIPT || SELF;
    const child = spawn(process.execPath, [script, '--background'], { detached: true, stdio: 'ignore', env });
    if (child && typeof child.on === 'function') child.on('error', () => {});
    if (child && typeof child.unref === 'function') child.unref();
    return { launched: true };
  } catch {
    return { launched: false, reason: 'error' };
  }
}

// ---------------------------------------------------------------- 指令列

export function cli(argv, { out = process.stdout, err = process.stderr, run = runSweep } = {}) {
  const known = new Set(['--dry-run', '--background']);
  const unknown = argv.filter((a) => !known.has(a));
  if (unknown.length) {
    err.write(`不認得的參數：${unknown.join(' ')}\n用法：npm run test-tmp:sweep [-- --dry-run]\n`);
    return 2;
  }
  const dryRun = argv.includes('--dry-run');
  const background = argv.includes('--background');
  if (background && process.env.CI === 'true') return 0;
  const r = run({ dryRun, background });
  if (r.status === 'too-soon') {
    if (!background) out.write('距離上次完成不到 15 分鐘，沒有執行。\n');
    return 0;
  }
  if (r.status === 'locked') {
    if (!background) out.write('已有另一個清理在執行，沒有執行。\n');
    return 0;
  }
  if (!background) {
    out.write(`${r.line}\n`);
    if (dryRun) for (const n of r.result.wouldDelete) out.write(`  會刪：${n}\n`);
  }
  return 0;
}

if (process.argv[1] && fs.existsSync(process.argv[1]) && fs.realpathSync.native(process.argv[1]) === fs.realpathSync.native(SELF)) {
  // 背景行程的 90 秒上限由掃的迴圈在資料夾與資料夾之間檢查；單一資料夾的刪除不中斷。這裡不設計時器：同步執行時它不會觸發。
  try {
    process.exitCode = cli(process.argv.slice(2));
  } catch (e) {
    process.stderr.write(`清理失敗：${String(e && e.message).split('\n')[0]}\n`);
    process.exitCode = process.argv.includes('--background') ? 0 : 1;
  }
}
