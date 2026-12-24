// 整組 node 測試的暫存根目錄（#1457）。由 `node --test --test-global-setup=scripts/ci/test-tmp-root.mjs` 載入，
// `package.json` 的 `test:scripts` 帶這個旗標；`npm run verify` 從同一處讀同一組旗標（node-test-globs.mjs）。
//
// 做什麼：
// 1. 開始時在系統暫存底下建這次執行專用的根目錄（名稱含執行器的 pid），並把 `process.env.TMPDIR` 指過去。
//    每個測試檔的子行程都繼承它，`os.tmpdir()` 與 `mkdtemp` 就建在根目錄裡。
// 2. 結束（通過或失敗）、收到 SIGINT／SIGTERM／SIGHUP 時，整個根目錄刪掉。
// 3. SIGKILL 收不到訊號，清不到。補救：每次開始時，刪掉系統暫存裡名稱符合、而且 pid 已不存在或超過 24 小時的舊根目錄。
//    只刪名稱符合這個模組自己建的資料夾，別的不碰；pid 還活著的根目錄（另一條線正在跑）不動。
// 4. 殘留檢查：開始與結束各列一次系統暫存與 /tmp。結束時多出來、擁有者是自己的項目就是殘留（別的執行的根目錄不算）。
//    `CI=true` 或 `TEST_TMP_STRICT=1` 時有殘留就讓整組失敗並列出名稱；本機預設只印警告，因為開發機同時有許多條線與其他程式
//    在寫系統暫存，分不出是誰建的。`TEST_TMP_STRICT=0` 在 CI 也關掉判失敗。
//    環境變數 `TEST_TMP_WATCH_DIRS`（以 path.delimiter 分隔）換掉要監看的資料夾，測試用它指到私有資料夾。
//
// 5. 結束時順手啟動「測試暫存的自動清理」（scripts/ci/test-tmp-sweep.mjs，#1019）：獨立行程、立刻返回，CI=true 與 TEST_TMP_SWEEP=0 不啟動。
//
// 寫新測試時暫存放哪裡：見 docs/agents/implementing.md 的「本機驗證」一節。
import { lstatSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const ROOT_PREFIX = 'rent-poc-test-run-';
const ROOT_RE = /^rent-poc-test-run-(\d+)-/;
export const STALE_MS = 24 * 60 * 60 * 1000;

export function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

const myUid = () => (typeof process.getuid === 'function' ? process.getuid() : null);
const safeStat = (p) => {
  try {
    return lstatSync(p);
  } catch {
    return null;
  }
};
const removeTree = (p) => rmSync(p, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });

/** base 底下過期的根目錄：名稱符合、擁有者是自己、是真的資料夾，而且 pid 已不存在或超過 24 小時。回傳實際刪掉的名稱。 */
export function sweepStaleRoots({ base, now = Date.now(), alive = pidAlive, uid = myUid() }) {
  const removed = [];
  let names = [];
  try {
    names = readdirSync(base);
  } catch {
    return removed;
  }
  for (const name of names) {
    const m = ROOT_RE.exec(name);
    if (!m) continue;
    const full = path.join(base, name);
    const st = safeStat(full);
    if (!st || !st.isDirectory() || st.isSymbolicLink()) continue;
    if (uid !== null && st.uid !== uid) continue;
    if (alive(Number(m[1])) && now - st.mtimeMs <= STALE_MS) continue;
    try {
      removeTree(full);
      removed.push(name);
    } catch {
      // 刪不掉就留著，下次再掃
    }
  }
  return removed;
}

/** 要監看的資料夾：TEST_TMP_WATCH_DIRS，沒有就是原本的系統暫存與 /tmp。依真實路徑去掉重複。 */
export function watchDirs({ env = process.env, base }) {
  const raw = env.TEST_TMP_WATCH_DIRS ? env.TEST_TMP_WATCH_DIRS.split(path.delimiter).filter(Boolean) : [base, '/tmp'];
  const seen = new Set();
  const dirs = [];
  for (const d of raw) {
    let real;
    try {
      real = realpathSync(d);
    } catch {
      continue;
    }
    if (!seen.has(real)) {
      seen.add(real);
      dirs.push(real);
    }
  }
  return dirs;
}

/** dirs 底下擁有者是自己的項目（完整路徑的集合）。這個模組的根目錄不算（那是別條線的，或自己的）。 */
export function snapshot(dirs, uid = myUid()) {
  const entries = new Set();
  for (const dir of dirs) {
    let names = [];
    try {
      names = readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of names) {
      if (ROOT_RE.test(name)) continue;
      const full = path.join(dir, name);
      const st = safeStat(full);
      if (!st) continue;
      if (uid !== null && st.uid !== uid) continue;
      entries.add(full);
    }
  }
  return entries;
}

export const addedSince = (before, after) => [...after].filter((p) => !before.has(p)).sort();

export function isStrict(env = process.env) {
  if (env.TEST_TMP_STRICT === '1') return true;
  if (env.TEST_TMP_STRICT === '0') return false;
  return env.CI === 'true';
}

let state = null;

function cleanupSync() {
  if (!state || state.cleaned) return;
  state.cleaned = true;
  try {
    removeTree(state.root);
  } catch {
    // exit 事件裡不能再丟例外；殘留由下次執行的掃描處理
  }
}

export async function globalSetup() {
  if (state) return;
  const base = os.tmpdir();
  sweepStaleRoots({ base });
  const watched = watchDirs({ base });
  const before = snapshot(watched);
  const root = mkdtempSync(path.join(base, `${ROOT_PREFIX}${process.pid}-`));
  state = { base, root, watched, before, cleaned: false };
  process.env.TMPDIR = root;
  process.on('exit', cleanupSync);
  for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]]) {
    process.on(signal, () => {
      cleanupSync();
      process.exit(code);
    });
  }
}

/** 啟動自動清理（#1019 E）：獨立行程、立刻返回、任何錯誤都吞掉，不影響測試的通過與否。TMPDIR 要指回原本的系統暫存（共用根目錄已刪）。 */
async function launchTmpSweep() {
  try {
    const { launchSweep } = await import('./test-tmp-sweep.mjs');
    launchSweep({ env: { ...process.env, TMPDIR: state.base } });
  } catch {
    // 清理是順手做的事，失敗不得影響測試結果
  }
}

export async function globalTeardown() {
  if (!state) return;
  cleanupSync();
  await launchTmpSweep();
  const leftovers = [];
  if (safeStat(state.root)) leftovers.push(state.root);
  leftovers.push(...addedSince(state.before, snapshot(state.watched)));
  if (leftovers.length === 0) return;
  const strict = isStrict();
  // 每一行都以 [test-tmp-root] 開頭，verify 的輸出過濾只留這個前綴的行（verify-local.mjs），本機跑 verify 也看得到名稱
  const head = `[test-tmp-root] 測試跑完後暫存多了 ${leftovers.length} 個項目（共用根目錄以外的殘留）：`;
  const lines = leftovers.slice(0, 50).map((p) => `[test-tmp-root]   ${p}`);
  if (leftovers.length > 50) lines.push(`[test-tmp-root]   ...還有 ${leftovers.length - 50} 個`);
  console.error([head, ...lines].join('\n'));
  if (strict) {
    console.error('[test-tmp-root] 嚴格模式（CI=true 或 TEST_TMP_STRICT=1）：殘留判失敗。把暫存建在 os.tmpdir() 底下，不要寫死 /tmp，子行程保留 TMPDIR。');
    process.exitCode = 1;
  } else {
    console.error('[test-tmp-root] 本機預設只警告（開發機同時有別的行程在寫系統暫存）。要判失敗：TEST_TMP_STRICT=1。');
  }
}
