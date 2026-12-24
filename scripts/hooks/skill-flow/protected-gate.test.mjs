// #310 的測試：受保護檔案的 commit 前檢查、commit 上的 trailer、出錯放行。
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { appendRecord, loadLogPath } from './lib.mjs';
import { parseCommitCommand, spliceTrailers } from './commit-ops.mjs';
import { classifyFiles, decideCommit, isGitCommit } from './protected-files.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const GATE = path.join(here, 'protected-gate.mjs');
const REAL_MAP = JSON.parse(fs.readFileSync(path.join(here, 'skill-map.json'), 'utf8'));

const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `skill-flow-${name}-`));
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' });
const write = (cwd, rel, text = 'x') => {
  fs.mkdirSync(path.dirname(path.join(cwd, rel)), { recursive: true });
  fs.writeFileSync(path.join(cwd, rel), text);
};

// 七類各抽一個樣本檔
const SAMPLES = [
  ['GLOSSARY.md', 'GLOSSARY.md', 'domain-modeling'],
  ['ADR', 'docs/adr/0030-x.md', 'domain-modeling'],
  ['畫面檔', 'src/app/(admin)/foo/page.tsx', 'backoffice-ui'],
  ['DESIGN.md', 'DESIGN.md', 'impeccable'],
  ['PRODUCT.md', 'PRODUCT.md', 'impeccable'],
  ['圖的來源檔', 'docs/manual/assets/diagrams/a.html', 'diagram-design'],
  ['圖的匯出檔', 'docs/manual/assets/diagrams/a.svg', 'diagram-design'],
];

test('七類受保護檔案各抽樣一個，分到對的類別與負責 skill', () => {
  for (const [name, file, owner] of SAMPLES) {
    const [hit] = classifyFiles([file], REAL_MAP);
    assert.equal(hit?.name, name, file);
    assert.equal(hit?.owner, owner, file);
  }
  assert.deepEqual(classifyFiles(['src/lib/util.ts', 'README.md', 'docs/adr/sub/x.md'], REAL_MAP), []);
});

test('decideCommit：無變動、已載入、未載入（enforce true 與 false）', () => {
  const f = ['docs/adr/0030-x.md'];
  const base = { map: REAL_MAP, files: f };
  assert.equal(decideCommit({ ...base, files: ['src/lib/a.ts'], loaded: new Set(), enforce: true }).action, 'allow');
  assert.equal(decideCommit({ ...base, loaded: new Set(['domain-modeling']), enforce: true }).action, 'allow');
  const blocked = decideCommit({ ...base, loaded: new Set(['impeccable']), enforce: true });
  assert.equal(blocked.action, 'block');
  assert.equal(blocked.missing[0].owner, 'domain-modeling');
  assert.equal(decideCommit({ ...base, loaded: new Set(), enforce: false }).action, 'warn');
});

test('指令判斷：git commit、-a 與插入 trailer 後仍是合法 git 指令', () => {
  assert.ok(isGitCommit('git commit -m x'));
  assert.ok(isGitCommit('git add . && git commit -m x'));
  assert.ok(!isGitCommit('git status'));
  assert.ok(!isGitCommit('echo "git commit"'));
  const all = (command) => parseCommitCommand(command, { cwd: here }).ops.find((o) => o.kind === 'commit').all;
  assert.ok(all('git commit -am x'));
  assert.ok(all('git commit --all -m x'));
  assert.ok(!all('git commit -m "fix a bug -a"'));
  const parsed = parseCommitCommand('git commit -m x', { cwd: here });
  assert.equal(spliceTrailers(parsed.source, [{ insertAt: parsed.ops[0].insertAt, trailers: ["A: it's"] }]), "git commit --trailer 'A: it'\\''s' -m x");
});

// 建一個含初始 commit 的暫時 repo，回傳環境與執行函式
function setup({ enforce, loaded = [], mapText } = {}) {
  const repo = tmp('repo');
  git(repo, 'init', '-q');
  git(repo, 'config', 'user.email', 't@example.com');
  git(repo, 'config', 'user.name', 't');
  write(repo, 'README.md', 'init');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'init');
  const logDir = tmp('log');
  const mapFile = path.join(logDir, 'map.json');
  fs.writeFileSync(mapFile, mapText ?? JSON.stringify({ ...REAL_MAP, enforce }));
  for (const skill of loaded) appendRecord(loadLogPath(logDir, 's1'), { type: 'load', skill });
  const env = { SKILL_FLOW_MAP: mapFile, SKILL_FLOW_LOG_DIR: logDir };
  const run = (command, input) =>
    spawnSync('node', [GATE], {
      input: typeof input === 'string' ? input : JSON.stringify({ session_id: 's1', cwd: repo, tool_name: 'Bash', tool_input: { command }, ...input }),
      encoding: 'utf8',
      env: { ...process.env, ...env },
    });
  return { repo, logDir, run };
}
const parse = (r) => JSON.parse(r.stdout).hookSpecificOutput;
const trailers = (repo) => git(repo, 'log', '-1', '--format=%(trailers:only,unfold)').trim().split('\n');
const readJsonl = (f) => fs.readFileSync(f, 'utf8').trim().split('\n').map((l) => JSON.parse(l));

for (const [name, file, owner] of SAMPLES) {
  test(`${name}：變動且 ${owner} 未載入，enforce true 時擋下並說明原因`, () => {
    const { repo, run } = setup({ enforce: true });
    write(repo, file);
    git(repo, 'add', '.');
    const r = run('git commit -m x');
    assert.equal(r.status, 0);
    const out = parse(r);
    assert.equal(out.permissionDecision, 'deny');
    assert.match(out.permissionDecisionReason, new RegExp(owner));
    assert.match(out.permissionDecisionReason, new RegExp(file.replace(/[()]/g, '.')));
    assert.equal(out.updatedInput, undefined);
  });
}

test('負責 skill 已載入：放行，commit 帶 Skill-Loaded，沒有 Skill-Flow-Pass', () => {
  const { repo, run } = setup({ enforce: true, loaded: ['domain-modeling', 'implement'] });
  write(repo, 'docs/adr/0030-x.md');
  git(repo, 'add', '.');
  const out = parse(run('git commit -q -m "加 ADR"'));
  assert.equal(out.permissionDecision, undefined);
  execFileSync('sh', ['-c', out.updatedInput.command], { cwd: repo });
  assert.deepEqual(trailers(repo), ['Skill-Flow-Record: v1', 'Skill-Loaded: domain-modeling, implement']);
});

test('沒有受保護檔案變動：放行，commit 帶 Skill-Flow-Record', () => {
  const { repo, run } = setup({ enforce: true });
  write(repo, 'src/lib/a.ts');
  git(repo, 'add', '.');
  const out = parse(run('git commit -q -m x'));
  assert.equal(out.permissionDecision, undefined);
  execFileSync('sh', ['-c', out.updatedInput.command], { cwd: repo });
  assert.deepEqual(trailers(repo), ['Skill-Flow-Record: v1']);
});

test('enforce false：未載入時放行，commit 帶放行紀錄，決策紀錄與警告都留下', () => {
  const { repo, logDir, run } = setup({ enforce: false });
  write(repo, 'GLOSSARY.md');
  write(repo, 'src/lib/a.ts');
  git(repo, 'add', '.');
  const out = parse(run('git commit -q -m x', { agent_id: 'w1', agent_type: 'general-purpose' }));
  assert.equal(out.permissionDecision, undefined);
  assert.match(out.additionalContext, /GLOSSARY\.md/);
  execFileSync('sh', ['-c', out.updatedInput.command], { cwd: repo });
  assert.deepEqual(trailers(repo), ['Skill-Flow-Record: v1', 'Skill-Flow-Pass: enforce-off GLOSSARY.md']);
  const [rec] = readJsonl(path.join(logDir, 's1.decisions.jsonl'));
  assert.equal(rec.type, 'commit-gate');
  assert.equal(rec.action, 'warn');
  assert.equal(rec.agent_id, 'w1');
});

test('commit -a 會看到未暫存的已追蹤檔案', () => {
  const { repo, run } = setup({ enforce: true });
  write(repo, 'DESIGN.md', 'a');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '--no-verify', '-m', 'design');
  write(repo, 'DESIGN.md', 'b');
  assert.equal(parse(run('git commit -am x')).permissionDecision, 'deny');
  assert.equal(parse(run('git commit -m x')).permissionDecision, undefined);
});

// #738：合併中只算和 HEAD 與每一個 MERGE_HEAD 都不同的檔案。
// dev 改 GLOSSARY.md 與 DESIGN.md（受保護），分支改 DESIGN.md 的另一處，合併後 DESIGN.md 有衝突。
function setupMerge(resolveDesign) {
  const ctx = setup({ enforce: true });
  const { repo } = ctx;
  git(repo, 'branch', '-m', 'dev');
  write(repo, 'DESIGN.md', 'base\n');
  write(repo, 'GLOSSARY.md', 'base\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '--no-verify', '-m', 'base');
  git(repo, 'checkout', '-q', '-b', 'feat');
  write(repo, 'src/feat.ts', 'feat\n');
  write(repo, 'DESIGN.md', 'feat\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '--no-verify', '-m', 'feat');
  git(repo, 'checkout', '-q', 'dev');
  write(repo, 'GLOSSARY.md', 'dev\n');
  write(repo, 'DESIGN.md', 'dev\n');
  git(repo, 'commit', '-qam', 'dev');
  git(repo, 'checkout', '-q', 'feat');
  try {
    git(repo, 'merge', '--no-commit', 'dev');
  } catch {
    // DESIGN.md 衝突，預期會失敗
  }
  write(repo, 'DESIGN.md', resolveDesign);
  return ctx;
}

test('合併 dev：dev 已有的受保護檔案不算，解衝突的結果和 dev 相同時放行', () => {
  const { repo, run } = setupMerge('dev\n');
  git(repo, 'add', '.');
  const out = parse(run('git commit -m merge'));
  assert.equal(out.permissionDecision, undefined);
  assert.ok(out.updatedInput.command.includes('Skill-Flow-Record'));
});

test('合併時解衝突改到受保護檔案：擋下，訊息只列這個檔案', () => {
  const { repo, run } = setupMerge('resolved\n');
  git(repo, 'add', '.');
  const out = parse(run('git commit -m merge'));
  assert.equal(out.permissionDecision, 'deny');
  assert.match(out.permissionDecisionReason, /DESIGN\.md/);
  assert.doesNotMatch(out.permissionDecisionReason, /GLOSSARY\.md/);
});

test('合併時用 -a：未暫存的受保護檔案改動和兩邊都不同時擋下', () => {
  const { repo, run } = setupMerge('dev\n');
  git(repo, 'add', '.');
  write(repo, 'DESIGN.md', 'resolved\n');
  const out = parse(run('git commit -am merge'));
  assert.equal(out.permissionDecision, 'deny');
  assert.match(out.permissionDecisionReason, /DESIGN\.md/);
  assert.doesNotMatch(out.permissionDecisionReason, /GLOSSARY\.md/);
});

test('不是合併時：dev 的檔案照舊算，擋下', () => {
  const { repo, run } = setupMerge('dev\n');
  git(repo, 'merge', '--abort');
  write(repo, 'GLOSSARY.md', 'again\n');
  git(repo, 'add', '.');
  assert.equal(parse(run('git commit -m x')).permissionDecision, 'deny');
});

test('不是 git commit 的 Bash 指令：不輸出、不改寫', () => {
  const { run } = setup({ enforce: true });
  const r = run('git status');
  assert.equal(r.status, 0);
  assert.equal(r.stdout, '');
});

for (const [label, build] of [
  ['事件不是合法 JSON', () => ({ input: '{ nope' })],
  ['對照表壞掉', () => ({ setup: { mapText: '{ nope' } })],
  ['cwd 不是 git repo', () => ({ extra: { cwd: os.tmpdir() } })],
]) {
  test(`${label}：放行、不改寫指令並留錯誤紀錄（enforce true 也一樣）`, () => {
    const spec = build();
    const { repo, logDir, run } = setup({ enforce: true, ...(spec.setup ?? {}) });
    write(repo, 'DESIGN.md');
    git(repo, 'add', '.');
    const r = run('git commit -m x', spec.input ?? { cwd: spec.extra?.cwd ?? repo });
    assert.equal(r.status, 0);
    assert.equal(r.stdout, '');
    const [e] = readJsonl(path.join(logDir, 'errors.jsonl'));
    assert.equal(e.type, 'error');
    assert.equal(e.hook, 'protected-gate');
  });
}
