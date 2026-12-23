// `npm run verify` 的範圍判斷（#1006）：這個分支的改動（已提交加還沒提交）要跑哪些測試、lint 哪些檔。
//
// 為什麼：本機只有 16 GB，完整 vitest 要占一個排程名額很久（分工見 docs/agents/implementing.md）。
// 共用的部分：改動的檔 → 測試的對應，直接用 CI 的 test-related 工作用的 affected.mjs 的 relatedInputs，不另寫一套。
// 和 CI 不同的地方：verify 用在所有改動，所以不只改畫面時，relatedInputs 多收 src/app/api 與 src/lib/pg 的讀檔測試（includeApiPg）。
//
// 結果的 mode：
// - related：算得出範圍。跑 vitestFiles（vitest related）、整組 node 測試（nodeGlobs）、改到的 .sh 對應的 shell 測試（shellTests）。
// - none：沒有任何改動。印出 MSG_NONE，結束碼 0。
// - unknown：算不出範圍（共用設定、資料庫結構、測試環境、被刪掉的程式、沒有對應 shell 測試的 .sh，或改動清單讀不到）。
//   印出 MSG_UNKNOWN，並照跑已經算得出的有關測試與整組 node 測試。
//
// node 測試不猜哪些有關：只要有任何改動，就跑整組（清單在 package.json 的 test:scripts，讀法在 node-test-globs.mjs）。
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseNameStatus, relatedInputs } from './affected.mjs';
import { nodeTestGlobs } from './node-test-globs.mjs';
import { CODE, HARNESS, classifyPath, isUiOnly } from './plan.mjs';

export const MSG_NONE = '沒有相關的測試';
export const MSG_UNKNOWN = '範圍無法判斷，完整測試交給合併前檢查';

// 改到這些，影響的範圍看不出來：共用設定、資料庫結構、測試環境、CI 設定
const SHARED = [
  { re: /^package(-lock)?\.json$/, why: '套件與指令設定' },
  { re: /^tsconfig[^/]*\.json$/, why: '型別設定' },
  { re: /^(vitest\.config\.ts|vitest\.setup\.ts)$/, why: '測試環境設定' },
  { re: /^(eslint\.config\.mjs|next\.config\.ts|postcss\.config\.mjs|components\.json)$/, why: '共用設定' },
  { re: /^db\//, why: '資料庫結構' },
  { re: /^\.github\//, why: 'CI 設定' },
  { re: /^src\/lib\/pg\/(test-harness|pg-database-kit|migrate)\.ts$/, why: '測試環境' },
  { re: /^(Dockerfile|\.dockerignore|deploy\/)/, why: '部署設定' },
];
// shell 測試與它測的檔（test:scripts 裡的三個）。改到其中一個或它的測試時，verify 跑那個 shell 測試。
// 全程用替身的 docker，不碰真的 Docker。
const SHELL_TESTS = [
  { test: 'scripts/heavy.test.sh', subjects: [/^scripts\/heavy\.sh$/] },
  { test: 'scripts/scratch-data.test.sh', subjects: [/^scripts\/lib\/scratch-data\.sh$/] },
  { test: 'scripts/pg-test.test.sh', subjects: [/^scripts\/pg-test\.sh$/, /^scripts\/lib\/pg-test-container\.sh$/, /^scripts\/demo-(backfill|reset)\/rehearse-local\.sh$/, /^deploy\/smoke-test\.sh$/] },
];
const SHELL_FILE = /^(scripts|deploy)\/.*\.sh$/;
const APP_SOURCE = /^(src|e2e|eslint-rules)\//;
const VITEST_TEST = /^(src|eslint-rules)\/.*\.test\.tsx?$/;
const NODE_TEST = /^scripts\/.*\.test\.mjs$/;
const SCRIPT_CODE = /^scripts\/.*\.(mjs|js|sh|ts)$/;
const LINTABLE = /\.(ts|tsx|js|jsx|mjs|cjs|mts|cts)$/;
// 改到 lint 規則本身：每個檔都可能受影響，所以跑完整 lint
const LINT_RULES = /^(eslint-rules\/|eslint\.config\.mjs$)/;

/**
 * changes：[{ path, deleted }]。related(changes, { includeApiPg })：回傳交給 vitest related 的路徑（affected.mjs 的 relatedInputs）。
 * exists(path)：檔案是否存在。nodeGlobs：整組 node 測試的清單（node-test-globs.mjs），有任何改動時整組都跑；讀不到時 nodeGlobsError 寫原因。
 * 回傳 { mode, vitestFiles, nodeGlobs, shellTests, lintFiles, lintAll, reasons, message }。
 */
export function decideScope({ changes, related, exists, nodeGlobs = [], nodeGlobsError = null }) {
  const reasons = [];
  const testFiles = [];
  const shellTests = new Set();
  let needsRelated = false;
  if (changes.length > 0 && nodeGlobs.length === 0) reasons.push(`讀不到整組 node 測試的清單（package.json 的 test:scripts）${nodeGlobsError ? `：${nodeGlobsError}` : ''}；另跑 npm run test:scripts`);
  for (const { path: file, deleted } of changes) {
    const shared = SHARED.find((s) => s.re.test(file));
    if (shared) { reasons.push(`${file} 是${shared.why}`); }
    const category = classifyPath(file).category;
    const isTest = VITEST_TEST.test(file) || NODE_TEST.test(file);
    // shell 測試：改到 .sh 或它的測試時跑對應的那一個；對不到的 .sh 要另跑 npm run test:scripts
    if (SHELL_FILE.test(file) && !deleted) {
      const hit = SHELL_TESTS.find((t) => t.test === file || t.subjects.some((re) => re.test(file)));
      if (hit && exists(hit.test)) shellTests.add(hit.test);
      else if (hit) reasons.push(`${file} 對應的 shell 測試 ${hit.test} 不存在；另跑 npm run test:scripts`);
      else if (!/\.test\.sh$/.test(file)) reasons.push(`${file} 沒有對應的 shell 測試，verify 不知道要跑哪一個；另跑 npm run test:scripts`);
    }
    // 刪掉程式類的檔（含改名出 src）：影響哪些測試看不出來。刪掉測試檔只影響它自己
    if (deleted && (category === CODE || SCRIPT_CODE.test(file)) && !isTest && !shared) reasons.push(`${file} 被刪掉或改名，影響哪些測試判斷不了`);
    if (!deleted) {
      if (VITEST_TEST.test(file)) { testFiles.push(file); needsRelated = true; continue; }
      if (NODE_TEST.test(file)) continue;
    } else if (isTest) continue;
    // scripts 與工作習慣環境（skill-map.json、README、.claude、docs/agents、AGENTS.md）：沒有 CI 的 test-related 可用，
    // 整組 node 測試都跑（nodeGlobs），不在這裡猜哪些有關
    if (/^scripts\//.test(file) || category === HARNESS) continue;
    if (deleted || shared) continue;
    if (category !== CODE) continue;
    if (APP_SOURCE.test(file)) needsRelated = true;
    else if (!/^public\//.test(file)) reasons.push(`${file} 判斷不了影響哪些測試`);
  }
  const lintFiles = changes.filter((c) => !c.deleted && LINTABLE.test(c.path)).map((c) => c.path);
  const lintAll = changes.some((c) => LINT_RULES.test(c.path));
  let vitestFiles = [...new Set(testFiles)];
  if (needsRelated) {
    try {
      // 只改畫面時和 CI 一樣略過 api 與 pg 目錄的讀檔測試；其餘的改動都收進來
      const includeApiPg = !isUiOnly(changes.map((c) => c.path));
      // 共用設定與測試環境的檔不交給 related：它會選到幾乎所有測試（含要真實資料庫的），這類改動交給 CI 補
      const inputs = changes.filter((c) => !SHARED.some((x) => x.re.test(c.path)));
      vitestFiles = [...new Set([...related(inputs, { includeApiPg }), ...testFiles])];
    } catch (error) {
      reasons.push(`算有關的測試時失敗：${error.message}`);
    }
  }
  const base = { vitestFiles, nodeGlobs: changes.length > 0 ? nodeGlobs : [], shellTests: [...shellTests], lintFiles, lintAll, reasons };
  if (reasons.length > 0) return { mode: 'unknown', message: MSG_UNKNOWN, ...base };
  if (changes.length === 0) return { mode: 'none', message: MSG_NONE, ...base };
  return { mode: 'related', message: null, ...base };
}

const git = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });

/**
 * 這個分支相對 origin/dev 的改動：已提交、已暫存、未暫存與未追蹤的檔。
 * base 取 HEAD 與 origin/dev 的共同祖先，所以併入 dev 之後 dev 的改動不算在內。
 * 改名算「舊路徑刪掉、新路徑新增」。檔案還在磁碟上、只是不在版控裡的，不當成刪除。
 * 回傳 { ok: true, changes } 或 { ok: false, reason }。
 */
export function collectChanges(root, ref = 'origin/dev', fileExists = (p) => existsSync(path.join(root, p))) {
  try {
    const base = git(root, ['merge-base', 'HEAD', ref]).trim();
    const changes = parseNameStatus(git(root, ['diff', '--name-status', '--no-renames', '-z', base])).map((c) => (c.deleted && fileExists(c.path) ? { ...c, deleted: false } : c));
    const seen = new Set(changes.map((c) => c.path));
    for (const p of git(root, ['ls-files', '--others', '--exclude-standard', '-z']).split('\0').filter(Boolean)) {
      if (!seen.has(p)) changes.push({ path: p, deleted: false });
    }
    return { ok: true, changes };
  } catch (error) {
    return { ok: false, reason: `讀不到和 ${ref} 的差異：${String(error.stderr || error.message).trim().split('\n')[0]}` };
  }
}

/** 真實環境的範圍：讀 git，用 affected.mjs 算有關的測試。基準固定是 origin/dev，不接受環境變數覆寫。 */
export async function computeScope(root) {
  const got = collectChanges(root);
  if (!got.ok) return { mode: 'unknown', vitestFiles: [], nodeGlobs: [], shellTests: [], lintFiles: [], lintAll: false, reasons: [got.reason], message: MSG_UNKNOWN };
  let nodeGlobs = [];
  let nodeGlobsError = null;
  try {
    nodeGlobs = nodeTestGlobs(root);
  } catch (error) {
    nodeGlobsError = error.message;
  }
  return decideScope({
    changes: got.changes,
    related: (changes, opts) => relatedInputs({ root, changes, ...opts }),
    exists: (p) => existsSync(path.join(root, p)),
    nodeGlobs,
    nodeGlobsError,
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(JSON.stringify(await computeScope(process.cwd()), null, 2));
}
