// node-readers.mjs 的測試（#1006）：改到的檔，哪些 node 測試會匯入它或讀到它。用假的檔案內容，不讀這台電腦的檔案。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createNodeReaders, mentions } from './node-readers.mjs';

const files = {
  'scripts/ci/plan.test.mjs': "import { plan } from './plan.mjs';",
  'scripts/ci/plan.mjs': 'export const plan = 1;',
  'scripts/ci/affected.test.mjs': "import './affected.mjs';",
  'scripts/ci/affected.mjs': "import { CODE } from './plan.mjs';",
  'scripts/hooks/skill-flow/answer-675.test.mjs': "import { x } from './lib.mjs'; const f = 'docs/agents/implementing.md';",
  'scripts/hooks/skill-flow/lib.mjs': "export const x = readFileSync('skill-map.json');",
  'scripts/hooks/skill-flow/dir.test.mjs': "for (const f of readdirSync(path.join(root, 'docs', 'agents'))) check(f);",
  'scripts/hooks/skill-flow/onlyone.test.mjs': "readFileSync('docs/agents/proof-registry.md')",
  'scripts/hooks/skill-flow/dyn.test.mjs': "const m = await import('../../ci/plan.mjs');",
  'scripts/hooks/skill-flow/none.test.mjs': 'assert.ok(true)',
};
const tests = Object.keys(files).filter((f) => f.endsWith('.test.mjs'));
const readers = createNodeReaders({ tests, read: (p) => files[p] ?? null });

test('匯入：直接或間接匯入改動檔的測試都算', () => {
  assert.deepEqual(readers('scripts/ci/plan.mjs').sort(), ['scripts/ci/affected.test.mjs', 'scripts/ci/plan.test.mjs', 'scripts/hooks/skill-flow/dyn.test.mjs']);
});

test('讀到：測試或它匯入的程式提到改動檔的路徑或檔名', () => {
  assert.deepEqual(readers('docs/agents/implementing.md'), ['scripts/hooks/skill-flow/answer-675.test.mjs', 'scripts/hooks/skill-flow/dir.test.mjs']);
  assert.deepEqual(readers('scripts/hooks/skill-flow/skill-map.json'), ['scripts/hooks/skill-flow/answer-675.test.mjs']);
});

test('讀到：用 path.join 分段寫的資料夾也算', () => {
  assert.ok(mentions("readdirSync(path.join(root, 'docs', 'agents'))", 'docs/agents/x.md'));
  assert.ok(!mentions("path.join(root, 'docs', 'agents')", 'docs/agents/x.md'), '只提到資料夾、沒有列舉：不算讀到裡面每個檔');
  assert.ok(!mentions('nothing here', 'docs/agents/x.md'));
});

test('說明文字與註解裡提到檔名不算讀到：只有路徑的字串常值才算', () => {
  assert.ok(!mentions("const msg = '做法見 docs/agents/implementing.md 的第 3 點';", 'docs/agents/implementing.md'));
  assert.ok(!mentions('// 規則在 docs/agents/implementing.md', 'docs/agents/implementing.md'));
  assert.ok(mentions("readFileSync(`${root}/docs/agents/implementing.md`)", 'docs/agents/implementing.md'));
  assert.ok(mentions("readFileSync('AGENTS.md')", 'AGENTS.md'));
  assert.ok(mentions("readFileSync(join(dir, 'skill-map.json'))", 'scripts/hooks/skill-flow/skill-map.json'), '只寫檔名也算');
  assert.ok(!mentions("readFileSync('docs/design-atlas/README.md')", 'scripts/hooks/skill-flow/README.md'), '指到別的資料夾的同名檔不算');
  assert.ok(mentions("readFileSync('scripts/hooks/skill-flow/README.md')", 'scripts/hooks/skill-flow/README.md'));
});

test('沒有任何測試讀到：回傳空清單；已刪掉的檔照樣用路徑比對', () => {
  // 列舉整個資料夾的測試也算；只讀資料夾裡另一個檔的測試不算
  assert.deepEqual(readers('docs/agents/never-read.md'), ['scripts/hooks/skill-flow/dir.test.mjs']);
  assert.deepEqual(readers('src/lib/unrelated-thing.ts'), []);
  assert.deepEqual(readers('scripts/ci/gone.mjs'), []);
});

test('讀不到檔案的匯入不會丟出例外', () => {
  const r = createNodeReaders({ tests: ['a.test.mjs'], read: (p) => (p === 'a.test.mjs' ? "import './missing.mjs';" : null) });
  assert.deepEqual(r('x.md'), []);
});
