// 頁面結構守門測試（#277）共用的讀檔工具。只給測試用，不被頁面匯入。
// 守門測試不得讀 .claude/ 底下的檔：只改 skill 的 PR 不會跑 test（scripts/ci/plan.mjs 把它當文件）。

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { designSystemScope, uiStructureExempt } from '../../../eslint.config.mjs';

const ROOT = process.cwd();

/** 讀專案內的檔案，路徑從 repo 根目錄算起。 */
export function readRepoFile(path: string): string {
  return readFileSync(join(ROOT, path), 'utf8');
}

/** 遞迴列出目錄下的檔案，回傳從 repo 根目錄算起、以 / 分隔的路徑。 */
export function listFiles(dir: string, accept: (path: string) => boolean): string[] {
  const out: string[] = [];
  const visit = (abs: string) => {
    for (const name of readdirSync(abs)) {
      const full = join(abs, name);
      if (statSync(full).isDirectory()) visit(full);
      else {
        const rel = relative(ROOT, full).split('\\').join('/');
        if (accept(rel)) out.push(rel);
      }
    }
  };
  visit(join(ROOT, dir));
  return out.sort();
}

/** 把 eslint.config.mjs 用的 glob（只有 ** 與 *）轉成正規表示式。 */
export function globToRegExp(glob: string): RegExp {
  let source = '';
  for (let i = 0; i < glob.length; i += 1) {
    const ch = glob[i];
    if (ch === '*' && glob[i + 1] === '*') {
      if (glob[i + 2] === '/') {
        source += '(?:.*/)?';
        i += 2;
      } else {
        source += '.*';
        i += 1;
      }
    } else if (ch === '*') {
      source += '[^/]*';
    } else {
      source += ch.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(`^${source}$`);
}

const EXEMPT = uiStructureExempt.map(globToRegExp);

/** 這個 .tsx 檔在頁面結構規則的範圍之外嗎？排除清單的原因寫在 eslint.config.mjs。 */
export function isUiStructureExempt(path: string): boolean {
  return EXEMPT.some((re) => re.test(path));
}

/** 範圍內的 .tsx 檔：src/app 與 src/components，已去掉排除清單與測試檔。 */
export function uiStructureSources(): string[] {
  return [...listFiles('src/app', (p) => p.endsWith('.tsx')), ...listFiles('src/components', (p) => p.endsWith('.tsx'))].filter(
    (p) => !isUiStructureExempt(p),
  );
}

/** 範圍內的 *.module.css：排除清單裡的 .tsx 換成同名的 .module.css，目錄的排除照用。 */
export function uiStructureCssSources(): string[] {
  const cssExempt = uiStructureExempt.map((glob) => globToRegExp(glob.replace(/\.tsx$/, '.module.css')));
  return [...listFiles('src/app', (p) => p.endsWith('.module.css')), ...listFiles('src/components', (p) => p.endsWith('.module.css'))].filter(
    (p) => !cssExempt.some((re) => re.test(p)),
  );
}

/** 去掉 /* *\/ 與 // 註解。字串裡的 // 不處理（網址），所以只在行首或空白後的 // 才算註解。 */
export function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1');
}

const DS_SCOPE = designSystemScope.map(globToRegExp);

/**
 * 設計系統範圍內的檔案（版型與組合元件，#1129）：eslint.config.mjs 的 designSystemScope 底下，符合 accept 的檔案。
 * 目錄還沒建立時回傳空陣列。頁面在登記表（#1128 第三節）建好後加進範圍。
 */
function designSystemFiles(accept: (path: string) => boolean): string[] {
  if (!existsSync(join(ROOT, 'src/components/reui'))) return [];
  return listFiles('src/components/reui', accept).filter((p) => DS_SCOPE.some((re) => re.test(p)));
}

/** 設計系統範圍內的 .ts 與 .tsx（不含測試檔）。G2 掃它們。 */
export function designSystemSources(): string[] {
  return designSystemFiles((p) => /\.(ts|tsx)$/.test(p) && !/\.test\.(ts|tsx)$/.test(p));
}

/** 設計系統範圍內的 .css。G1 的 CSS 部分掃它們。 */
export function designSystemCssSources(): string[] {
  return designSystemFiles((p) => p.endsWith('.css'));
}
