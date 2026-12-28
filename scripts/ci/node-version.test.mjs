// node-version.mjs 與 verify 開跑前的版本檢查（#1721，PE-RENT-009、016、086）。
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ciNodeMajor, nodeMajorsIn, nodeVersionProblem } from './node-version.mjs';
import { nodePreflight } from './verify-local.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function fixture(workflow) {
  const dir = mkdtempSync(path.join(tmpdir(), 'node-version-'));
  if (workflow !== null) {
    mkdirSync(path.join(dir, '.github', 'workflows'), { recursive: true });
    writeFileSync(path.join(dir, '.github', 'workflows', 'ci-deploy.yml'), workflow);
  }
  return dir;
}

test('nodeMajorsIn：認得有引號與沒引號的寫法，重複的只算一種', () => {
  assert.deepEqual(nodeMajorsIn('    node-version: 26\n          node-version: "26"\n  node-version: \'26.1\'\n'), [26]);
  assert.deepEqual(nodeMajorsIn('node-version: 24\n  node-version: 26\n'), [24, 26]);
  assert.deepEqual(nodeMajorsIn('name: ci\n# node-version 26\n'), []);
});

test('這個 repo：CI 的 Node 主版本只有一種，其他工作流程寫的也是同一版', () => {
  const major = ciNodeMajor(REPO);
  assert.ok(Number.isInteger(major) && major >= 22, String(major));
  const dir = path.join(REPO, '.github', 'workflows');
  for (const file of readdirSync(dir).filter((f) => /\.ya?ml$/.test(f))) {
    for (const found of nodeMajorsIn(readFileSync(path.join(dir, file), 'utf8'))) assert.equal(found, major, file);
  }
});

test('ciNodeMajor：沒有寫版本、寫了兩種、讀不到檔，都丟出例外', () => {
  for (const workflow of ['name: ci\n', 'node-version: 24\nnode-version: 26\n', null]) {
    const dir = fixture(workflow);
    try {
      assert.throws(() => ciNodeMajor(dir));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('nodeVersionProblem：主版本相同回 null；不同時說明寫出兩個版本與做法在哪裡', () => {
  const dir = fixture('      node-version: 26\n');
  try {
    assert.equal(nodeVersionProblem(dir, '26.0.0'), null);
    assert.equal(nodeVersionProblem(dir, '26.15.1'), null);
    const problem = nodeVersionProblem(dir, '22.24.0');
    assert.ok(problem[0].includes('Node 22.24.0') && problem[0].includes('Node 26'), problem[0]);
    assert.ok(problem.some((l) => l.includes('docs/agents/environment.md')));
    // 比 CI 新也擋：結果一樣不能代表 CI
    assert.notEqual(nodeVersionProblem(dir, '27.0.0'), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('nodeVersionProblem：查不出 CI 的版本時回說明，不當成通過', () => {
  const dir = fixture('name: ci\n');
  try {
    const problem = nodeVersionProblem(dir, '26.0.0');
    assert.ok(problem && problem[0].includes('查不出'), String(problem));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('nodePreflight：版本不同回 1，印出 RESULT（node-version=1、ran=no）；相同回 0 並印出實際的版本', () => {
  const dir = fixture('      node-version: 26\n');
  try {
    const bad = [];
    assert.equal(nodePreflight(dir, (l) => bad.push(l), '22.24.0'), 1);
    assert.equal(bad.at(-1), 'RESULT mode=none node-version=1 ran=no');
    const good = [];
    assert.equal(nodePreflight(dir, (l) => good.push(l), '26.15.1'), 0);
    assert.deepEqual(good, ['== node v26.15.1（和 CI 的主版本相同）']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('verify-local.mjs：開跑前先做版本檢查，不通過就結束，排在算範圍與任何步驟之前', () => {
  const source = readFileSync(path.join(REPO, 'scripts', 'ci', 'verify-local.mjs'), 'utf8');
  const main = source.slice(source.lastIndexOf('if (process.argv[1]'));
  const preflight = main.indexOf('nodePreflight(root');
  assert.ok(preflight > 0, '主流程沒有呼叫 nodePreflight');
  assert.ok(/if \(exitCode !== 0\) process\.exit\(exitCode\)/.test(main));
  assert.ok(preflight < main.indexOf('computeScope(root)') && preflight < main.indexOf('runVerify('));
});

test('文件：環境說明寫了雲端容器的做法，verify 的判讀寫了 node-version', () => {
  assert.ok(readFileSync(path.join(REPO, 'docs', 'agents', 'environment.md'), 'utf8').includes('雲端容器'));
  assert.ok(readFileSync(path.join(REPO, 'docs', 'agents', 'implementing.md'), 'utf8').includes('node-version=1'));
});
