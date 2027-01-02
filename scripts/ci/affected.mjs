// 這次改動影響哪些畫面、哪些測試（#1239）。ci-deploy 的 usability 與 test-related 工作用。
//
// 用法（checkout 必須含第一個 parent：fetch-depth: 2）：
//   node scripts/ci/affected.mjs pages    寫 $GITHUB_OUTPUT：mode（all、some、none）、specs、names。理由寫進步驟摘要
//   node scripts/ci/affected.mjs tests    每行印一個路徑，交給 vitest related
//
// 改動的檔取自 `git diff HEAD^1 HEAD`：PR 的 checkout 是「PR 併進 base 的結果」，推 dev 的是合併 commit，兩者的第一個 parent 都是原本的 base。
//
// 畫面的規則，由上往下，第一條符合的決定（pageImpact）：
// 1. 文件、工作習慣環境與測試檔：沒有影響。
// 2. 設計系統的量測檔與基準圖：跑設計系統的量測。
// 3. src 以外的其他檔（設定、套件、public、migration、量測用的工具）與刪掉的檔：判斷不了，跑全部。
// 4. API、proxy、登入或量測工具用得到的檔：畫面經網路讀資料，匯入語句看不出是哪一頁，跑全部。
// 5. 頁面用得到的檔：跑那些頁面。
// 6. 哪裡都用不到的檔（例如測試用的假資料）：沒有影響。
// 判斷過程有任何例外：跑全部。
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROUTE_REGISTRY } from '../../src/lib/ui-structure/route-registry.mjs';
import { createGraph, isTest, listFiles } from './import-graph.mjs';
import { CODE, classifyPath } from './plan.mjs';

export const PAGES_FILE = 'e2e/flows/usability-pages.json';
const USABILITY_SPEC = 'e2e/flows/usability.e2e.ts';
const DESIGN_SYSTEM_SPECS = 'e2e/flows/design-system-.*\\.e2e\\.ts';
export const ALL_SPECS = [USABILITY_SPEC, DESIGN_SYSTEM_SPECS];

const DESIGN_SYSTEM_MEASURE = /^e2e\/(flows|screenshots\/flows)\/design-system-/;
// 頁面資料夾裡由 Next 自動套用、page.tsx 沒有匯入的檔
const SPECIAL = ['layout', 'template', 'loading', 'error', 'not-found', 'unauthorized', 'default'];

/** 這一頁由 Next 組合的所有檔：page.tsx 加上每一層資料夾的 layout、loading 等。 */
export function pageEntries(root, page) {
  const out = [page];
  for (let dir = path.posix.dirname(page); dir.startsWith('src/app'); dir = path.posix.dirname(dir)) {
    for (const name of SPECIAL) {
      const file = `${dir}/${name}.tsx`;
      if (existsSync(path.join(root, file))) out.push(file);
    }
  }
  return out;
}

const all = (reason) => ({ mode: 'all', specs: ALL_SPECS, names: [], reason });

/** changes 的每一項是 { path, deleted }。 */
export function pageImpact({ root, changes, graph = createGraph(root) }) {
  try {
    if (changes.length === 0) return all('沒有改動的檔清單');
    const pages = JSON.parse(readFileSync(path.join(root, PAGES_FILE), 'utf8'));
    const migrated = ROUTE_REGISTRY.filter((e) => e.status === 'migrated').map((e) => e.page);
    const reach = new Map();
    const reachOf = (page) => {
      if (!existsSync(path.join(root, page))) throw new Error(`找不到頁面 ${page}`);
      if (!reach.has(page)) reach.set(page, graph.closure(pageEntries(root, page)));
      return reach.get(page);
    };
    const shared = graph.closure([
      'src/proxy.ts',
      ...listFiles(root, 'src/app/api').filter((f) => /\.tsx?$/.test(f) && !isTest(f)),
      ...listFiles(root, 'e2e/helpers').filter((f) => f.endsWith('.ts')),
      ...listFiles(root, 'e2e/setup').filter((f) => f.endsWith('.ts')),
      USABILITY_SPEC,
      // 每個量測都要先登入：登入頁，與取驗證碼的頁
      'src/app/login/page.tsx',
      'src/app/demo/otp/page.tsx',
    ]);
    const names = new Set();
    let designSystem = false;
    for (const { path: file, deleted } of changes) {
      if (isTest(file) || classifyPath(file).category !== CODE) continue;
      if (/^src\/.*\.md$/.test(file)) continue;
      if (DESIGN_SYSTEM_MEASURE.test(file)) { designSystem = true; continue; }
      if (deleted) return all(`刪掉了 ${file}`);
      if (!/^src\/.*\.(ts|tsx|mjs|css)$/.test(file)) return all(`判斷不了 ${file} 影響哪些畫面`);
      if (shared.has(file)) return all(`${file} 是伺服器端或量測工具用到的檔`);
      for (const [name, list] of Object.entries(pages)) if (list.some((p) => reachOf(p).has(file))) names.add(name);
      if (migrated.some((p) => reachOf(p).has(file))) designSystem = true;
    }
    const specs = [...(names.size > 0 ? [USABILITY_SPEC] : []), ...(designSystem ? [DESIGN_SYSTEM_SPECS] : [])];
    if (specs.length === 0) return { mode: 'none', specs, names: [], reason: '改動的檔不影響任何有量測的畫面' };
    return { mode: 'some', specs, names: [...names], reason: `影響 ${names.size} 個量測畫面${designSystem ? '，加上設計系統的量測' : ''}` };
  } catch (error) {
    return all(`判斷失敗：${error.message}`);
  }
}

// 用 fs 讀專案原始檔的共用程式。用到它們的測試檢查的是檔案內容，匯入語句看不出和哪個檔有關，所以一律跑。
export const SOURCE_READERS = ['src/lib/ui-structure/source-scan.ts', 'src/lib/design-system/theme-source.ts', 'src/lib/design-theme-loader.ts', 'src/lib/ui-copy/pages.ts', 'src/lib/ui-copy/check.ts',
  'src/lib/case-store/stale-membership-suite.ts']; // 掃 src/app 找出全部的頁面與 route
// 用 fs、但讀的不是畫面原始檔：migration、上傳的檔案、測試用的樣本
export const OTHER_FS_MODULES = [
  'src/lib/audit/anchor/fake-tsa-test-kit.ts', 'src/lib/file-store/local-file-store.ts', 'src/lib/pdf.ts', 'src/lib/pg/migrate.ts',
  'src/lib/pg/demo-backfill-gate-kit.ts', 'src/lib/pg/test-harness.ts', 'src/lib/practice-entities/test-kit.ts', 'src/lib/signing-module/mock-adapter.ts',
  'src/lib/demo-seed/mock-data/seed/listing-photos.ts', 'src/lib/pg/leasing-authorities-suite.ts',
  'src/lib/contracts/overlapping-send-suite.ts', 'src/lib/contracts/seat-lock-suite.ts', 'src/lib/case-documents/disclosure-sending-suite.ts',
  'src/lib/pg/pg-database-kit.ts',
];
export const USES_FS = /from\s+['"](node:)?(fs|fs\/promises|child_process)['"]/;
const READS = /\b(readFile|readFileSync|readdir|readdirSync|createReadStream|execFile|execFileSync|spawn|spawnSync|globSync)\b/;

/**
 * 只改畫面的 PR 也一律要跑的測試：會讀原始檔的守門測試。
 * 略過 API 與資料庫目錄的測試（它們讀的是同目錄的程式、migration 或暫存檔，只改畫面的 PR 動不到），但守門與用詞檢查例外：它們掃全部的檔。
 * includeApiPg 為 true 時不略過這兩個目錄（`.pg.test.ts` 要真實的 PostgreSQL，仍然略過）：本機的 verify 用在所有改動，不只畫面（#1006）。CI 的 test-related 不傳它，行為不變。
 */
export function sourceReadingTests({ root, graph = createGraph(root), includeApiPg = false }) {
  const readers = new Set(SOURCE_READERS);
  return [...listFiles(root, 'src'), ...listFiles(root, 'eslint-rules')].filter((file) => {
    if (!isTest(file)) return false;
    if (/\.(guard|lint)\.test\.ts$/.test(file)) return true;
    if (file.endsWith('.pg.test.ts')) return false; // 要真實的 PostgreSQL，本機不跑（交給 CI 的分片）
    if (!includeApiPg && /^src\/(app\/api|lib\/pg)\//.test(file)) return false;
    const source = readFileSync(path.join(root, file), 'utf8');
    if (USES_FS.test(source) && READS.test(source)) return true;
    return [...graph.closure([file])].some((f) => readers.has(f));
  });
}

/** 交給 vitest related 的路徑：改動的原始檔，加上一律要跑的守門測試。 */
export function relatedInputs({ root, changes, graph = createGraph(root), includeApiPg = false }) {
  const changed = changes.filter((c) => !c.deleted && /^(src|e2e|eslint-rules)\/.*\.(ts|tsx|mjs|css|json)$/.test(c.path)).map((c) => c.path);
  return [...new Set([...changed, ...sourceReadingTests({ root, graph, includeApiPg })])];
}

/** 解析 `git diff --name-status --no-renames -z` 的輸出。 */
export function parseNameStatus(output) {
  const parts = output.split('\0').filter(Boolean);
  const changes = [];
  for (let i = 0; i + 1 < parts.length; i += 2) changes.push({ path: parts[i + 1], deleted: parts[i] === 'D' });
  return changes;
}

function changesFromGit(root) {
  const output = execFileSync('git', ['diff', '--name-status', '--no-renames', '-z', 'HEAD^1', 'HEAD'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return parseNameStatus(output);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = process.cwd();
  if (process.argv[2] === 'pages') {
    let result;
    try { result = pageImpact({ root, changes: changesFromGit(root) }); } catch (error) { result = all(`讀不到改動清單：${error.message}`); }
    console.log(result);
    const lines = [`mode=${result.mode}`, `specs=${result.specs.join(' ')}`, `names=${JSON.stringify(result.names)}`];
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${lines.join('\n')}\n`);
    if (process.env.GITHUB_STEP_SUMMARY) {
      const label = { all: '全部', some: '受影響的畫面', none: '不用跑' }[result.mode];
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### 畫面測試的範圍：${label}\n\n- 理由：${result.reason}\n${result.names.map((n) => `- ${n}`).join('\n')}\n`);
    }
  } else if (process.argv[2] === 'tests') {
    console.log(relatedInputs({ root, changes: changesFromGit(root) }).join('\n'));
  } else {
    console.error('用法：affected.mjs <pages|tests>');
    process.exit(64);
  }
}
