import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { EngineError, collectSlop, compare, main, parseFindings, runDetect, toBaseline } from './check-impeccable-slop.mjs';

const root = '/repo';
const slop = (file, rule, line = 1) => ({ category: 'slop', antipattern: rule, severity: 'warning', file: `${root}/${file}`, line, description: `說明 ${rule}` });
const quality = (file, rule) => ({ category: 'quality', antipattern: rule, severity: 'advisory', file: `${root}/${file}`, line: 3 });

test('parseFindings：壞 JSON、非陣列、缺欄位都丟 EngineError，不當成沒有違規', () => {
  assert.throws(() => parseFindings('not json'), EngineError);
  assert.throws(() => parseFindings('{"a":1}'), EngineError);
  assert.throws(() => parseFindings(''), EngineError);
  assert.throws(() => parseFindings('[{"antipattern":"x"}]'), EngineError);
  assert.deepEqual(parseFindings('[]'), []);
});

test('collectSlop：只算 slop 類，路徑轉成相對路徑，同檔同規則累計', () => {
  const out = collectSlop([slop('src/a.tsx', 'side-tab', 4), slop('src/a.tsx', 'side-tab', 9), quality('src/a.tsx', 'design-system-color')], root);
  assert.deepEqual(Object.keys(out), ['src/a.tsx']);
  assert.equal(out['src/a.tsx']['side-tab'].count, 2);
  assert.deepEqual(out['src/a.tsx']['side-tab'].lines, [4, 9]);
  assert.equal(out['src/a.tsx']['design-system-color'], undefined);
});

test('toBaseline：鍵排序，只留數量', () => {
  const out = collectSlop([slop('src/b.tsx', 'z-rule'), slop('src/a.tsx', 'side-tab')], root);
  assert.equal(JSON.stringify(toBaseline(out)), '{"src/a.tsx":{"side-tab":1},"src/b.tsx":{"z-rule":1}}');
});

test('compare：與基準相同通過；多於基準失敗並寫出檔、規則、行與怎麼改；少於基準要求降基準', () => {
  const now = collectSlop([slop('src/a.tsx', 'side-tab', 7)], root);
  assert.deepEqual(compare(now, { 'src/a.tsx': { 'side-tab': 1 } }), { added: [], stale: [] });
  const more = compare(now, {});
  assert.equal(more.added.length, 1);
  assert.match(more.added[0], /src\/a\.tsx/);
  assert.match(more.added[0], /side-tab/);
  assert.match(more.added[0], /第 7 行/);
  assert.match(more.added[0], /怎麼改/);
  const less = compare({}, { 'src/a.tsx': { 'side-tab': 2 } });
  assert.equal(less.stale.length, 1);
  assert.match(less.stale[0], /slop:update/);
});

test('compare：advisory 的 slop 也算（31 條全擋）', () => {
  const f = { ...slop('src/a.tsx', 'em-dash-overuse'), severity: 'advisory', advisory: true };
  assert.equal(compare(collectSlop([f], root), {}).added.length, 1);
});

const fake = (status, stdout = '[]', stderr = '') => () => ({ status, stdout, stderr });
const engine = process.execPath; // 只需要一個存在的檔

test('runDetect：結束碼 0 與 2 是掃描完成；1、127、無法啟動都丟 EngineError', () => {
  assert.deepEqual(runDetect({ engine, run: fake(0) }), []);
  assert.deepEqual(runDetect({ engine, run: fake(2) }), []);
  assert.throws(() => runDetect({ engine, run: fake(1, '[]') }), /結束碼是 1/);
  assert.throws(() => runDetect({ engine, run: fake(127, '', 'could not download') }), /下載失敗/);
  assert.throws(() => runDetect({ engine, run: () => ({ status: null, error: new Error('ENOENT') }) }), /無法啟動/);
  assert.throws(() => runDetect({ engine: '/不存在/impeccable', run: fake(0) }), /找不到引擎/);
});

test('runDetect：slop 掃描帶 --no-config 與 --no-inline-ignores', () => {
  let seen;
  runDetect({ engine, extra: ['--no-config', '--no-inline-ignores'], run: (_c, args) => { seen = args; return { status: 0, stdout: '[]' }; } });
  assert.deepEqual(seen.slice(0, 4), ['detect', '--json', '--no-config', '--no-inline-ignores']);
});

function setup(baseline) {
  const dir = mkdtempSync(path.join(tmpdir(), 'slop-'));
  const baselineFile = path.join(dir, 'baseline.json');
  writeFileSync(baselineFile, JSON.stringify(baseline));
  const out = [];
  const errs = [];
  const opts = { engine, baselineFile, root, log: (m) => out.push(m), err: (m) => errs.push(m) };
  return { dir, baselineFile, out, errs, opts };
}

test('main：多於基準回傳 1，並印出繁體中文訊息', () => {
  const { opts, errs } = setup({});
  const code = main({ ...opts, argv: [], run: fake(2, JSON.stringify([slop('src/a.tsx', 'side-tab', 5)])) });
  assert.equal(code, 1);
  assert.match(errs.join('\n'), /去 AI 味檢查失敗/);
  assert.match(errs.join('\n'), /src\/a\.tsx/);
});

test('main：少於基準回傳 1（要求降基準）；相同回傳 0', () => {
  const stale = setup({ 'src/a.tsx': { 'side-tab': 1 } });
  assert.equal(main({ ...stale.opts, argv: [], run: fake(0) }), 1);
  assert.match(stale.errs.join('\n'), /基準檔過期/);
  const same = setup({ 'src/a.tsx': { 'side-tab': 1 } });
  assert.equal(main({ ...same.opts, argv: [], run: fake(2, JSON.stringify([slop('src/a.tsx', 'side-tab')])) }), 0);
});

test('main：quality 類只報告，不影響結果', () => {
  const { opts, out } = setup({});
  assert.equal(main({ ...opts, argv: [], run: fake(2, JSON.stringify([quality('src/a.tsx', 'design-system-color')])) }), 0);
  assert.match(out.join('\n'), /品質類（quality）：1 筆/);
});

test('main：引擎壞掉（結束碼 1、127、JSON 壞）回傳 2，不當成通過', () => {
  for (const run of [fake(1), fake(127), fake(0, 'oops')]) {
    const { opts, errs } = setup({});
    assert.equal(main({ ...opts, argv: [], run }), 2);
    assert.match(errs.join('\n'), /無法執行/);
  }
});

test('main：基準檔不存在或壞掉回傳 2', () => {
  const { opts, baselineFile } = setup({});
  writeFileSync(baselineFile, 'nope');
  assert.equal(main({ ...opts, argv: [], run: fake(0) }), 2);
});

test('main --update：把目前的 slop 寫成基準，之後比對通過', async () => {
  const { opts, baselineFile } = setup({});
  const run = fake(2, JSON.stringify([slop('src/a.tsx', 'side-tab'), slop('src/a.tsx', 'side-tab')]));
  assert.equal(main({ ...opts, argv: ['--update'], run }), 0);
  const { readFileSync } = await import('node:fs');
  assert.deepEqual(JSON.parse(readFileSync(baselineFile, 'utf8')), { 'src/a.tsx': { 'side-tab': 2 } });
  assert.equal(main({ ...opts, argv: [], run }), 0);
});

test('用真的可執行檔當引擎：結束碼 127 的啟動檔讓檢查回傳 2', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'slop-bin-'));
  const bin = path.join(dir, 'impeccable');
  writeFileSync(bin, '#!/bin/sh\necho "impeccable: could not download" >&2\nexit 127\n');
  chmodSync(bin, 0o755);
  const { opts, errs } = setup({});
  assert.equal(main({ ...opts, engine: bin, root: dir, argv: [] }), 2);
  assert.match(errs.join('\n'), /結束碼是 127/);
});
