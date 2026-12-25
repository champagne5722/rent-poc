// 從原始檔算出「誰匯入誰」（#1239）。只用 Node 內建模組：skill-flow-tests 不安裝套件，這個檔的測試在那裡跑。
//
// 用途：affected.mjs 靠它判斷一次改動會影響哪些頁面、要跑哪些守門測試。
// 保守原則：寧可多連一條線，不可少連。只略過 `import type` 與 `export type`，因為型別不會改變畫面與行為。
// 專案內的路徑（'@/'、'./'、'../'）解析不到檔案時丟出例外，由呼叫端改成跑全部。
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

const EXTENSIONS = ['', '.ts', '.tsx', '.mjs', '.js', '.jsx', '.json', '.css', '/index.ts', '/index.tsx', '/index.mjs', '/index.js'];

/**
 * 執行時才用 fs 讀檔的程式，匯入語句看不出來，所以在這裡登記。值是它讀的原始檔。
 * 新增用 fs 讀檔的非測試程式時，affected.test.mjs 會要求在這裡或 OTHER_FS_MODULES 登記。
 */
export const FS_EDGES = {
  'src/lib/design-system/theme-source.ts': ['src/components/reui/theme-linear.css', 'src/components/reui/theme-reui.css'],
  'src/lib/design-theme-loader.ts': ['src/lib/legacy-antd-theme.yaml'],
};

/** 取出一個檔匯入的路徑（原文）。 */
export function importSpecifiers(source, file) {
  const found = new Set();
  const collect = (re) => { for (const m of source.matchAll(re)) found.add(m[1]); };
  if (file.endsWith('.css')) {
    collect(/@import\s+(?:url\(\s*)?['"]([^'"]+)['"]/g);
    collect(/\bfrom\s+['"]([^'"]+)['"]/g);
    return [...found];
  }
  // 靜態的 import 與 export from。[^;'"] 可以跨行，所以多行的清單也抓得到
  for (const m of source.matchAll(/\b(?:import|export)\s+(type\s+(?!from\b|,))?(?:[^;'"]*?\bfrom\s*)?['"]([^'"\n]+)['"]/g)) {
    if (!m[1]) found.add(m[2]);
  }
  // 動態匯入、require、vi.mock 等呼叫
  collect(/\b(?:import|require|importActual)\s*(?:<[^>]*>)?\(\s*['"]([^'"\n]+)['"]/g);
  return [...found];
}

/** 把匯入路徑解析成 repo 內的路徑。套件回傳 null。專案內的路徑找不到檔案時丟出例外。 */
export function resolveSpecifier(root, from, specifier) {
  const clean = specifier.replace(/\?.*$/, '');
  let base;
  if (clean.startsWith('@/')) base = path.posix.join('src', clean.slice(2));
  else if (/^\.\.?(\/|$)/.test(clean)) base = path.posix.join(path.posix.dirname(from), clean);
  else return null;
  for (const ext of EXTENSIONS) {
    const candidate = base + ext;
    const full = path.join(root, candidate);
    if (existsSync(full) && statSync(full).isFile()) return candidate;
  }
  // TypeScript 允許匯入路徑寫 .js、實際檔案是 .ts
  if (/\.m?js$/.test(base)) {
    const ts = base.replace(/\.m?js$/, '.ts');
    if (existsSync(path.join(root, ts))) return ts;
  }
  throw new Error(`${from} 匯入的「${specifier}」找不到檔案`);
}

const PARSED = /\.(ts|tsx|mts|mjs|js|jsx|css)$/;

/** 建立圖。讀過的檔會記住，同一次執行不重複讀。 */
export function createGraph(root) {
  const direct = new Map();
  const importsOf = (file) => {
    if (direct.has(file)) return direct.get(file);
    const out = new Set(FS_EDGES[file] ?? []);
    if (PARSED.test(file)) {
      for (const specifier of importSpecifiers(readFileSync(path.join(root, file), 'utf8'), file)) {
        let target = null;
        try {
          target = resolveSpecifier(root, file, specifier);
        } catch (error) {
          // 測試檔的字串裡有範例程式，抓到的路徑不一定存在。真的匯入不存在的檔時，型別檢查會失敗
          if (!isTest(file)) throw error;
        }
        if (target) out.add(target);
      }
    }
    direct.set(file, out);
    return out;
  };
  /** 從這些檔出發，走得到的所有檔（含自己）。 */
  const closure = (entries) => {
    const seen = new Set();
    const stack = [...entries];
    while (stack.length > 0) {
      const file = stack.pop();
      if (seen.has(file)) continue;
      seen.add(file);
      if (existsSync(path.join(root, file))) stack.push(...importsOf(file));
    }
    return seen;
  };
  return { closure };
}

export const isTest = (file) => /\.test\.(ts|tsx|mjs)$/.test(file);

/** 遞迴列出目錄下的檔案，路徑從 repo 根目錄算起。 */
export function listFiles(root, dir) {
  const out = [];
  const walk = (rel) => {
    for (const entry of readdirSync(path.join(root, rel), { withFileTypes: true })) {
      const child = path.posix.join(rel, entry.name);
      if (entry.isDirectory()) walk(child);
      else out.push(child);
    }
  };
  if (existsSync(path.join(root, dir))) walk(dir);
  return out.sort();
}
