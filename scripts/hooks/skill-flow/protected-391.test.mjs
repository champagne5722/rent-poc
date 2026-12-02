// #391 的測試：AGENTS.md、skill-flow workflow 檔與對照表列入受保護的檔案。
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { evaluate } from './ci-protected-check.mjs';
import { appendRecord, loadLogPath } from './lib.mjs';
import { classifyFiles, decideCommit } from './protected-files.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const GATE = path.join(here, 'protected-gate.mjs');
const MAP = JSON.parse(fs.readFileSync(path.join(here, 'skill-map.json'), 'utf8'));

const NEW_CLASSES = [
  ['AGENTS.md', 'AGENTS.md', ['writing-for-agents']],
  ['skill-flow workflow 檔', '.github/workflows/skill-flow-check.yml', ['implement', 'implement-spec']],
  ['對照表', 'scripts/hooks/skill-flow/skill-map.json', ['implement', 'implement-spec']],
];

const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `skill-flow-${name}-`));
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' });
const write = (cwd, rel, text = 'x') => {
  fs.mkdirSync(path.dirname(path.join(cwd, rel)), { recursive: true });
  fs.writeFileSync(path.join(cwd, rel), text);
};
const ownersOf = (hit) => [hit.owner, ...(hit.alsoOwners ?? [])];

test('三個新類別各自分到對的名稱與負責 skill', () => {
  for (const [name, file, owners] of NEW_CLASSES) {
    const [hit] = classifyFiles([file], MAP);
    assert.equal(hit?.name, name, file);
    assert.deepEqual(ownersOf(hit), owners, file);
  }
  assert.deepEqual(classifyFiles(['.github/workflows/ci-deploy.yml', 'docs/agents/implementing.md'], MAP), []);
});

test('decideCommit：負責 skill 任一個載入就放行，都沒載入就擋下', () => {
  for (const [, file, owners] of NEW_CLASSES) {
    const base = { map: MAP, files: [file], enforce: true };
    assert.equal(decideCommit({ ...base, loaded: new Set() }).action, 'block', file);
    assert.equal(decideCommit({ ...base, loaded: new Set(['tdd', 'pr']) }).action, 'block', file);
    for (const o of owners) assert.equal(decideCommit({ ...base, loaded: new Set([o]) }).action, 'allow', `${file} 載入 ${o}`);
  }
});

function setup({ loaded = [] } = {}) {
  const repo = tmp('repo');
  git(repo, 'init', '-q');
  git(repo, 'config', 'user.email', 't@example.com');
  git(repo, 'config', 'user.name', 't');
  write(repo, 'README.md', 'init');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'init');
  const logDir = tmp('log');
  const mapFile = path.join(logDir, 'map.json');
  fs.writeFileSync(mapFile, JSON.stringify({ ...MAP, enforce: true }));
  for (const skill of loaded) appendRecord(loadLogPath(logDir, 's1'), { type: 'load', skill });
  const run = (command) =>
    spawnSync('node', [GATE], {
      input: JSON.stringify({ session_id: 's1', cwd: repo, tool_name: 'Bash', tool_input: { command } }),
      encoding: 'utf8',
      env: { ...process.env, SKILL_FLOW_MAP: mapFile, SKILL_FLOW_LOG_DIR: logDir },
    });
  return { repo, run, env: { SKILL_FLOW_MAP: mapFile, SKILL_FLOW_LOG_DIR: logDir } };
}
const parse = (r) => JSON.parse(r.stdout).hookSpecificOutput;

for (const [name, file, owners] of NEW_CLASSES) {
  test(`${name}：沒載入負責的 skill 就 commit，commit 前檢查擋下並寫出可用的 skill`, () => {
    const { repo, run } = setup();
    write(repo, file);
    git(repo, 'add', '.');
    const out = parse(run('git commit -m x'));
    assert.equal(out.permissionDecision, 'deny');
    for (const o of owners) assert.match(out.permissionDecisionReason, new RegExp(o));
  });

  for (const o of owners) {
    test(`${name}：載入 ${o} 後放行`, () => {
      const { repo, run } = setup({ loaded: [o] });
      write(repo, file);
      git(repo, 'add', '.');
      const out = parse(run('git commit -m x'));
      assert.equal(out.permissionDecision, undefined);
      assert.ok(out.updatedInput.command.includes('Skill-Flow-Record'));
    });
  }

  test(`${name}：使用者寫 [skip-flow] 時放行並記放行行`, () => {
    const { repo, run, env } = setup();
    write(repo, file);
    git(repo, 'add', '.');
    assert.equal(parse(run('git commit -q -m x')).permissionDecision, 'deny');
    const h = spawnSync('node', [path.join(here, 'skip-flow.mjs')], {
      input: JSON.stringify({ session_id: 's1', hook_event_name: 'UserPromptSubmit', prompt: '[skip-flow]' }),
      encoding: 'utf8',
      env: { ...process.env, ...env },
    });
    assert.equal(h.status, 0);
    const out = parse(run('git commit -q -m x'));
    assert.equal(out.permissionDecision, undefined);
    assert.ok(out.updatedInput.command.includes(`Skill-Flow-Pass: skip-flow ${file}`));
  });
}

test('CI 比對：新類別的檔案沒有載入紀錄時違規，載入任一負責 skill 時通過', () => {
  const commit = (trailers) => ({ sha: 'a'.repeat(40), files: ['AGENTS.md', 'scripts/hooks/skill-flow/skill-map.json'], trailers });
  const netFiles = ['AGENTS.md', 'scripts/hooks/skill-flow/skill-map.json'];
  assert.equal(evaluate({ commits: [commit('Skill-Flow-Record: v1')], netFiles, map: MAP }).violations.length, 2);
  const ok = evaluate({ commits: [commit('Skill-Flow-Record: v1\nSkill-Loaded: implement-spec, writing-for-agents')], netFiles, map: MAP });
  assert.equal(ok.violations.length, 0);
});
