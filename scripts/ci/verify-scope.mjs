// `npm run verify` 的範圍判斷（#1006）：這個分支的改動（已提交加還沒提交）要跑哪些測試、lint 哪些檔。
//
// 為什麼：本機只有 16 GB，完整 vitest 要占一個排程名額很久；完整測試交給 CI（見 docs/agents/implementing.md）。
// 共用的部分：改動的檔 → 測試的對應，直接用 CI 的 test-related 工作用的 affected.mjs 的 relatedInputs，不另寫一套。
//
// 結果的 mode：
// - related：算得出範圍。跑 vitestFiles（vitest related）、nodeTests（node --test）。
// - none：沒有任何相關的測試。印出 MSG_NONE，結束碼 0。
// - unknown：算不出範圍（共用設定、資料庫結構、測試環境、沒有對應測試的 scripts 程式，或改動清單讀不到）。
//   印出 MSG_UNKNOWN，至少跑改到的測試檔。
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { CODE, classifyPath } from './plan.mjs';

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
const APP_SOURCE = /^(src|e2e|eslint-rules)\//;
const VITEST_TEST = /^(src|eslint-rules)\/.*\.test\.tsx?$/;
const NODE_TEST = /^scripts\/.*\.test\.mjs$/;
const SCRIPT_CODE = /^scripts\/.*\.(mjs|js|sh|ts)$/;
const LINTABLE = /\.(ts|tsx|js|jsx|mjs|cjs)$/;

/**
 * changes：[{ path, deleted }]。related(changes)：回傳交給 vitest related 的路徑（affected.mjs 的 relatedInputs）。exists(path)：檔案是否存在。
 * 回傳 { mode, vitestFiles, nodeTests, lintFiles, reasons, message }。
 */
export function decideScope({ changes, related, exists }) {
  const reasons = [];
  const testFiles = [];
  const nodeTests = new Set();
  let needsRelated = false;
  for (const { path: file, deleted } of changes) {
    const shared = SHARED.find((s) => s.re.test(file));
    if (shared) { reasons.push(`${file} 是${shared.why}`); }
    if (deleted) continue;
    if (VITEST_TEST.test(file)) { testFiles.push(file); continue; }
    if (NODE_TEST.test(file)) { nodeTests.add(file); continue; }
    if (shared) continue;
    if (SCRIPT_CODE.test(file)) {
      const sibling = file.replace(/\.(mjs|js|ts)$/, '.test.mjs');
      if (sibling !== file && exists(sibling)) nodeTests.add(sibling);
      else reasons.push(`${file} 沒有對應的測試檔`);
      continue;
    }
    if (classifyPath(file).category !== CODE) continue;
    if (APP_SOURCE.test(file)) needsRelated = true;
    else if (!/^public\//.test(file)) reasons.push(`${file} 判斷不了影響哪些測試`);
  }
  const lintFiles = changes.filter((c) => !c.deleted && LINTABLE.test(c.path)).map((c) => c.path);
  let vitestFiles = [...new Set(testFiles)];
  const base = { nodeTests: [...nodeTests], lintFiles, reasons };
  if (reasons.length > 0) return { mode: 'unknown', vitestFiles, message: MSG_UNKNOWN, ...base };
  if (needsRelated) {
    try {
      vitestFiles = [...new Set([...related(changes), ...testFiles])];
    } catch (error) {
      return { mode: 'unknown', vitestFiles: [...new Set(testFiles)], message: MSG_UNKNOWN, ...base, reasons: [`算有關的測試時失敗：${error.message}`] };
    }
  }
  if (vitestFiles.length === 0 && nodeTests.size === 0) return { mode: 'none', vitestFiles, message: MSG_NONE, ...base };
  return { mode: 'related', vitestFiles, message: null, ...base };
}

const git = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });

/**
 * 這個分支相對 origin/dev 的改動：已提交、已暫存、未暫存與未追蹤的檔。
 * base 取 HEAD 與 origin/dev 的共同祖先，所以併入 dev 之後 dev 的改動不算在內。
 * 回傳 { ok: true, changes } 或 { ok: false, reason }。
 */
export function collectChanges(root, ref = 'origin/dev') {
  try {
    const base = git(root, ['merge-base', 'HEAD', ref]).trim();
    const changes = [];
    const parts = git(root, ['diff', '--name-status', '--no-renames', '-z', base]).split('\0').filter(Boolean);
    for (let i = 0; i + 1 < parts.length; i += 2) changes.push({ path: parts[i + 1], deleted: parts[i] === 'D' });
    const seen = new Set(changes.map((c) => c.path));
    for (const p of git(root, ['ls-files', '--others', '--exclude-standard', '-z']).split('\0').filter(Boolean)) {
      if (!seen.has(p)) changes.push({ path: p, deleted: false });
    }
    return { ok: true, changes };
  } catch (error) {
    return { ok: false, reason: `讀不到和 ${ref} 的差異：${String(error.stderr || error.message).trim().split('\n')[0]}` };
  }
}

/** 真實環境的範圍：讀 git，用 affected.mjs 算有關的測試。 */
export async function computeScope(root) {
  // VERIFY_BASE_REF：量測或除錯時改基準（例如 HEAD 代表只看還沒提交的改動）。預設 origin/dev
  const got = collectChanges(root, process.env.VERIFY_BASE_REF || undefined);
  if (!got.ok) return { mode: 'unknown', vitestFiles: [], nodeTests: [], lintFiles: [], reasons: [got.reason], message: MSG_UNKNOWN };
  const { relatedInputs } = await import('./affected.mjs');
  return decideScope({ changes: got.changes, related: (changes) => relatedInputs({ root, changes }), exists: (p) => existsSync(path.join(root, p)) });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(JSON.stringify(await computeScope(process.cwd()), null, 2));
}
