import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ALL_SPECS, OTHER_FS_MODULES, PAGES_FILE, SOURCE_READERS, USES_FS, pageImpact, parseNameStatus, relatedInputs, sourceReadingTests } from './affected.mjs';
import { createGraph, importSpecifiers, isTest, listFiles } from './import-graph.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const graph = createGraph(root);
const impact = (...paths) => pageImpact({ root, graph, changes: paths.map((p) => ({ path: p, deleted: false })) });
const [USABILITY, DESIGN_SYSTEM] = ALL_SPECS;

test('匯入語句：多行、export from、動態匯入、副作用匯入與 CSS 都抓得到，只有型別的略過', () => {
  const source = `import a from './a';
import {
  b,
  type C,
} from './b';
import type { D } from './d';
import type E from './e';
export * from './f';
export type { G } from './g';
import './h.css';
const i = await import('./i');
const j = dynamic(() => import("./j"));
import k, { type L } from './k';`;
  assert.deepEqual(importSpecifiers(source, 'x.ts').sort(), ['./a', './b', './f', './h.css', './i', './j', './k']);
  assert.deepEqual(importSpecifiers('@import "./a.css";\n@import url("./b.css");\n.x { composes: y from "./c.css"; }', 'x.css').sort(), ['./a.css', './b.css', './c.css']);
});

test('改一個頁面的主元件：只量用到它的畫面', () => {
  const r = impact('src/components/asset-list/AssetListNext.tsx');
  assert.equal(r.mode, 'some');
  assert.deepEqual(r.specs, [USABILITY]);
  assert.deepEqual(r.names.sort(), ['新版資產列表（資料庫）', '新版資產列表的摘要（資料庫）'].sort());
});

test('改展示站的元件：只跑設計系統的量測', () => {
  assert.deepEqual(impact('src/components/design-system-settings/ListComposition.tsx').specs, [DESIGN_SYSTEM]);
  assert.deepEqual(impact('e2e/screenshots/flows/design-system-reui.e2e.ts/reui-composition-list.png').specs, [DESIGN_SYSTEM]);
});

test('改全站外框的樣式：所有頁面都算到', () => {
  const r = impact('src/app/globals.css');
  assert.equal(r.names.length, Object.keys(JSON.parse(readFileSync(path.join(root, PAGES_FILE), 'utf8'))).length);
  assert.ok(r.specs.includes(DESIGN_SYSTEM));
});

test('載入中與找不到的畫面沒有被 page.tsx 匯入，也算到那一頁', () => {
  assert.ok(impact('src/app/cases/(list)/loading.tsx').names.includes('新版案件列表'));
});

test('判斷不了就量全站：伺服器端、設定、量測工具、migration、沒看過的位置、刪檔、空清單', () => {
  for (const p of ['src/app/api/contracts/route.ts', 'src/proxy.ts', 'src/app/demo/otp/page.tsx', 'src/components/demo/DemoOtpList.tsx', 'src/components/auth/LoginForm.tsx', 'package.json', 'next.config.ts', 'e2e/helpers/usability.ts', 'e2e/flows/usability.e2e.ts',
    'e2e/flows/usability-baseline.json', 'db/migrations/0010_accounts_and_audit.sql', 'DESIGN.md', 'public/a.png', 'newdir/a.ts', '.github/workflows/ci-deploy.yml']) {
    assert.equal(impact(p).mode, 'all', p);
    // 和小範圍的改動混在一起時，仍然是全站
    assert.equal(impact('src/components/asset-list/AssetListNext.tsx', p).mode, 'all', p);
  }
  assert.equal(pageImpact({ root, graph, changes: [{ path: 'src/components/gone.tsx', deleted: true }] }).mode, 'all');
  assert.equal(pageImpact({ root, graph, changes: [] }).mode, 'all');
});

test('文件、工作習慣環境與測試檔不影響畫面', () => {
  assert.equal(impact('docs/a.md', 'AGENTS.md', 'src/lib/ledger/post.guard.test.ts').mode, 'none');
});

test('判斷過程出錯時量全站', () => {
  const broken = { closure: () => { throw new Error('壞掉'); } };
  const r = pageImpact({ root, graph: broken, changes: [{ path: 'src/components/page/EmptyState.tsx', deleted: false }] });
  assert.equal(r.mode, 'all');
  assert.match(r.reason, /壞掉/);
});

test('量測清單寫的 page.tsx 都存在，名稱和 usability.e2e.ts 相同', () => {
  const pages = JSON.parse(readFileSync(path.join(root, PAGES_FILE), 'utf8'));
  const files = new Set(listFiles(root, 'src/app'));
  for (const [name, list] of Object.entries(pages)) {
    assert.ok(list.length > 0, name);
    for (const p of list) assert.ok(files.has(p), `${name}：${p}`);
  }
  const names = [...readFileSync(path.join(root, 'e2e/flows/usability.e2e.ts'), 'utf8').matchAll(/^ {2}(?:\{ | {2})name: '([^']+)'/gm)].map((m) => m[1]);
  assert.deepEqual(Object.keys(pages).sort(), names.sort());
});

test('一律要跑的守門測試：用詞、結構與會讀原始檔的測試都在', () => {
  const tests = sourceReadingTests({ root, graph });
  for (const f of ['src/lib/labels/raw-text-terms.lint.test.ts', 'src/lib/ui-structure/reui-tokens.guard.test.ts', 'src/lib/design-theme.test.ts', 'src/app/rent/css-isolation.test.ts',
    'src/lib/nav.test.ts', 'src/lib/pg/pg-test-teardown.guard.test.ts', 'src/components/list-workspace/ListWorkspace.test.ts']) {
    assert.ok(tests.includes(f), f);
  }
});

test('用 fs 讀檔的共用程式都登記過：新增時要決定它讀的是不是畫面原始檔', () => {
  const known = new Set([...SOURCE_READERS, ...OTHER_FS_MODULES]);
  const users = listFiles(root, 'src').filter((f) => /\.(ts|tsx|mjs)$/.test(f) && !isTest(f) && USES_FS.test(readFileSync(path.join(root, f), 'utf8')));
  assert.deepEqual(users.filter((f) => !known.has(f)), [], '登記在 affected.mjs 的 SOURCE_READERS 或 OTHER_FS_MODULES；頁面執行時會用到的，另外登記在 import-graph.mjs 的 FS_EDGES');
});

test('交給 vitest 的清單：含改動的檔，不含刪掉的檔與文件', () => {
  const list = relatedInputs({ root, graph, changes: [
    { path: 'src/components/page/EmptyState.tsx', deleted: false }, { path: 'src/components/page/Gone.tsx', deleted: true }, { path: 'docs/a.md', deleted: false }] });
  assert.ok(list.includes('src/components/page/EmptyState.tsx'));
  assert.ok(!list.some((f) => f.includes('Gone') || f.endsWith('.md')));
});

test('includeApiPg（本機 verify 用）：多收 api 與 pg 目錄的讀檔測試；不傳時和 CI 一樣略過；要真實資料庫的 .pg.test.ts 兩種都不收（#1006）', () => {
  const ci = sourceReadingTests({ root, graph });
  const local = sourceReadingTests({ root, graph, includeApiPg: true });
  const pgDir = 'src/lib/pg/demo-seeder-absent.test.ts';
  assert.ok(!ci.includes(pgDir));
  assert.ok(local.includes(pgDir));
  assert.ok(ci.every((f) => local.includes(f)), '多收，不少收');
  assert.ok(!local.some((f) => f.endsWith('.pg.test.ts')));
});

test('git 的改動清單：中文與括號的路徑、刪除', () => {
  assert.deepEqual(parseNameStatus('M\0src/app/(workbench)/page.tsx\0D\0src/中文.ts\0'), [
    { path: 'src/app/(workbench)/page.tsx', deleted: false }, { path: 'src/中文.ts', deleted: true }]);
});

const dir = mkdtempSync(path.join(tmpdir(), 'import-graph-'));
after(() => rmSync(dir, { recursive: true, force: true }));
test('專案內的匯入找不到檔案時丟出例外，套件略過', () => {
  mkdirSync(path.join(dir, 'src'), { recursive: true });
  writeFileSync(path.join(dir, 'src/a.ts'), "import 'react';\nimport './b';");
  writeFileSync(path.join(dir, 'src/b.ts'), "import '@/missing';");
  assert.throws(() => createGraph(dir).closure(['src/a.ts']), /src\/b\.ts 匯入的「@\/missing」/);
});
