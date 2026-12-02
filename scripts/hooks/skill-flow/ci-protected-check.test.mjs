// #311 的測試：CI 的受保護檔案檢查。
// 縫隙有兩個：evaluate（純函式，輸入 commit 資料）與 main（CLI，在暫時的 git repo 內執行）。
// 測試不連 GitHub，也不寫真正的紀錄資料夾。
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { evaluate, formatReport, parseTrailers } from './ci-protected-check.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(here, 'ci-protected-check.mjs');
const MAP = JSON.parse(fs.readFileSync(path.join(here, 'skill-map.json'), 'utf8'));

const commit = (sha, files, trailers = '') => ({ sha, files, trailers });

test('parseTrailers 讀出紀錄版本、載入的 skill 與放行行', () => {
  const t = parseTrailers(
    'Skill-Flow-Record: v1\nSkill-Loaded: domain-modeling, implement\nSkill-Flow-Pass: enforce-off docs/adr/0030-a b.md\nOther: x',
  );
  assert.equal(t.record, 'v1');
  assert.deepEqual([...t.loaded].sort(), ['domain-modeling', 'implement']);
  assert.deepEqual(t.passes, [{ reason: 'enforce-off', path: 'docs/adr/0030-a b.md' }]);
});

test('受保護檔案變動，沒有載入紀錄也沒有放行紀錄：違規', () => {
  const r = evaluate({ commits: [commit('a1', ['docs/adr/0030-x.md'])], netFiles: ['docs/adr/0030-x.md'], map: MAP });
  assert.equal(r.ok, false);
  assert.equal(r.violations.length, 1);
  assert.equal(r.violations[0].file, 'docs/adr/0030-x.md');
  assert.equal(r.violations[0].owner, 'domain-modeling');
});

test('有 Skill-Flow-Record 但沒載入負責的 skill：違規', () => {
  const r = evaluate({
    commits: [commit('a1', ['DESIGN.md'], 'Skill-Flow-Record: v1\nSkill-Loaded: domain-modeling')],
    netFiles: ['DESIGN.md'],
    map: MAP,
  });
  assert.equal(r.ok, false);
});

test('有載入紀錄：通過，沒有放行清單', () => {
  const r = evaluate({
    commits: [commit('a1', ['docs/adr/0030-x.md'], 'Skill-Flow-Record: v1\nSkill-Loaded: domain-modeling, implement')],
    netFiles: ['docs/adr/0030-x.md'],
    map: MAP,
  });
  assert.equal(r.ok, true);
  assert.deepEqual(r.waived, []);
});

test('有放行紀錄：通過，並列出被放行的檔案與原因', () => {
  const r = evaluate({
    commits: [
      commit(
        'a1',
        ['DESIGN.md', 'GLOSSARY.md'],
        'Skill-Flow-Record: v1\nSkill-Flow-Pass: enforce-off DESIGN.md\nSkill-Flow-Pass: skip-flow GLOSSARY.md',
      ),
    ],
    netFiles: ['DESIGN.md', 'GLOSSARY.md'],
    map: MAP,
  });
  assert.equal(r.ok, true);
  assert.deepEqual(
    r.waived.map((w) => [w.file, w.reason]),
    [
      ['DESIGN.md', 'enforce-off'],
      ['GLOSSARY.md', 'skip-flow'],
    ],
  );
  assert.match(formatReport(r), /DESIGN\.md/);
});

test('放行行只放行它寫的那個檔案', () => {
  const r = evaluate({
    commits: [commit('a1', ['DESIGN.md', 'PRODUCT.md'], 'Skill-Flow-Record: v1\nSkill-Flow-Pass: enforce-off DESIGN.md')],
    netFiles: ['DESIGN.md', 'PRODUCT.md'],
    map: MAP,
  });
  assert.equal(r.ok, false);
  assert.deepEqual(
    r.violations.map((v) => v.file),
    ['PRODUCT.md'],
  );
});

test('不認得的放行原因不算放行', () => {
  const r = evaluate({
    commits: [commit('a1', ['DESIGN.md'], 'Skill-Flow-Record: v1\nSkill-Flow-Pass: because DESIGN.md')],
    netFiles: ['DESIGN.md'],
    map: MAP,
  });
  assert.equal(r.ok, false);
});

test('紀錄只對自己的 commit 有效，不能借用別的 commit', () => {
  const r = evaluate({
    commits: [
      commit('a1', ['docs/adr/0030-x.md']),
      commit('a2', ['README.md'], 'Skill-Flow-Record: v1\nSkill-Loaded: domain-modeling'),
    ],
    netFiles: ['docs/adr/0030-x.md', 'README.md'],
    map: MAP,
  });
  assert.equal(r.ok, false);
  assert.equal(r.violations[0].sha, 'a1');
});

test('最後的淨差異沒有的檔案不檢查（改了又還原）', () => {
  const r = evaluate({ commits: [commit('a1', ['DESIGN.md'])], netFiles: [], map: MAP });
  assert.equal(r.ok, true);
});

test('沒有動受保護檔案：通過', () => {
  const r = evaluate({ commits: [commit('a1', ['src/lib/a.ts'])], netFiles: ['src/lib/a.ts'], map: MAP });
  assert.equal(r.ok, true);
  assert.equal(r.violations.length, 0);
});

// ---- CLI：在暫時的 git repo 內執行 ----

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

function makeRepo(enforce) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-ci-'));
  git(dir, 'init', '-q', '-b', 'dev');
  git(dir, 'config', 'user.email', 't@example.com');
  git(dir, 'config', 'user.name', 't');
  git(dir, 'config', 'commit.gpgsign', 'false');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'a');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'base');
  const base = git(dir, 'rev-parse', 'HEAD');
  // 對照表放在 repo 外，不進 commit
  const mapPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-map-')), 'map.json');
  fs.writeFileSync(mapPath, JSON.stringify({ ...MAP, enforce }));
  const add = (rel, msg) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), `x${Math.random()}`);
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', msg);
  };
  return { dir, base, mapPath, add, head: () => git(dir, 'rev-parse', 'HEAD') };
}

function runCli(repo, extraEnv = {}) {
  const summaryPath = path.join(path.dirname(repo.mapPath), 'summary.md');
  const r = spawnSync('node', [CLI], {
    cwd: repo.dir,
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH,
      BASE_SHA: repo.base,
      HEAD_SHA: repo.head(),
      SKILL_FLOW_MAP: repo.mapPath,
      GITHUB_STEP_SUMMARY: summaryPath,
      ...extraEnv,
    },
  });
  return { ...r, summary: fs.existsSync(summaryPath) ? fs.readFileSync(summaryPath, 'utf8') : '' };
}

test('CLI：enforce 是 true，沒有紀錄時失敗', () => {
  const repo = makeRepo(true);
  repo.add('DESIGN.md', 'change design');
  const r = runCli(repo);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /DESIGN\.md/);
});

test('CLI：enforce 是 false，沒有紀錄時只回報，不失敗', () => {
  const repo = makeRepo(false);
  repo.add('DESIGN.md', 'change design');
  const r = runCli(repo);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /DESIGN\.md/);
  assert.match(r.summary, /DESIGN\.md/);
});

test('CLI：commit 帶載入紀錄時通過', () => {
  const repo = makeRepo(true);
  repo.add('DESIGN.md', 'change design\n\nSkill-Flow-Record: v1\nSkill-Loaded: impeccable');
  assert.equal(runCli(repo).status, 0);
});

test('CLI：commit 帶放行紀錄時通過，摘要列出被放行的檔案', () => {
  const repo = makeRepo(true);
  repo.add('DESIGN.md', 'change design\n\nSkill-Flow-Record: v1\nSkill-Flow-Pass: enforce-off DESIGN.md');
  const r = runCli(repo);
  assert.equal(r.status, 0);
  assert.match(r.summary, /DESIGN\.md/);
  assert.match(r.summary, /enforce-off/);
});

test('CLI：檢查自身出錯（BASE_SHA 不存在），enforce 是 true 時失敗', () => {
  const repo = makeRepo(true);
  repo.add('src/a.ts', 'x');
  const r = runCli(repo, { BASE_SHA: 'deadbeef'.repeat(5) });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /檢查自身出錯/);
});

test('CLI：檢查自身出錯，enforce 是 false 時只回報，不失敗', () => {
  const repo = makeRepo(false);
  repo.add('src/a.ts', 'x');
  const r = runCli(repo, { BASE_SHA: 'deadbeef'.repeat(5) });
  assert.equal(r.status, 0);
  assert.match(r.stdout, /檢查自身出錯/);
});

test('CLI：讀不到對照表時失敗（enforce 未知，保守擋下）', () => {
  const repo = makeRepo(false);
  repo.add('src/a.ts', 'x');
  const r = runCli(repo, { SKILL_FLOW_MAP: path.join(repo.dir, 'nope.json') });
  assert.equal(r.status, 1);
});

test('CLI：缺少 BASE_SHA 時失敗（enforce 是 true）', () => {
  const repo = makeRepo(true);
  const r = runCli(repo, { BASE_SHA: '' });
  assert.equal(r.status, 1);
});

test('commit 進 repo 的 enforce 仍是 false（總開關只有對照表一個來源）', () => {
  assert.equal(MAP.enforce, false);
});
