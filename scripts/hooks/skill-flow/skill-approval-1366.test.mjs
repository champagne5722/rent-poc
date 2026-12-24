// #1366 的測試：第三方 Skill 的內容必須和核可的版本相同。
// 縫：檢查函式讀暫存資料夾裡的假 Skill 與假核可紀錄；「現在的內容通過」那一題讀真的 .claude/skills 與核可紀錄。
// 檔案縫：CLI 用 --root 指到暫存資料夾，不碰真的 repo。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkSkills, classifyAllowedTool, hashSkillDir, inspectSkillMd, installerTreeHash, updateApprovals } from './skill-approval.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../../..');
const CLI = path.join(here, 'skill-approval.mjs');

const skillMd = (header = '', body = '本文。\n') => `---\nname: x\ndescription: 測試\n${header}---\n\n${body}`;

/** 在暫存資料夾寫出 .claude/skills/<名稱>/<檔案>。回傳 root。 */
function makeRoot(skills) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-approval-1366-'));
  for (const [name, files] of Object.entries(skills)) {
    for (const [rel, content] of Object.entries(files)) {
      const p = path.join(root, '.claude/skills', name, rel);
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, content);
    }
  }
  fs.mkdirSync(path.join(root, '.claude/skills'), { recursive: true });
  return root;
}
const skillsDirOf = (root) => path.join(root, '.claude/skills');
const THIRD = (extra = {}) => ({
  origin: 'third-party',
  basis: '測試：檔頭有作者與授權',
  source: 'example/skills 的 skills/x',
  sourceVersion: 'commit abc1234',
  localChanges: '無',
  files: {},
  ...extra,
});
const OWN = () => ({ origin: 'own', basis: '測試：自己寫的' });

/** 用目前的檔案內容產生核可紀錄（等於「看過差異後執行更新指令」）。 */
function approve(root, skills) {
  return updateApprovals({ skillsDir: skillsDirOf(root), approvals: { version: 1, skills } }).approvals;
}
const run = (root, approvals) => checkSkills({ skillsDir: skillsDirOf(root), approvals });

const BASE = {
  third: { 'SKILL.md': skillMd(), 'rules/a.md': 'A\n', 'rules/b.md': 'B\n' },
  mine: { 'SKILL.md': skillMd() },
};

test('通過：核可紀錄和資料夾的內容相同，第三方與自己寫的都有分類', () => {
  const root = makeRoot({ third: BASE.third, mine: BASE.mine });
  const approvals = approve(root, { third: THIRD(), mine: OWN() });
  assert.deepEqual(run(root, approvals).problems, []);
});

test('擋：第三方 Skill 改了一個檔，訊息列出是哪個檔', () => {
  const root = makeRoot({ third: BASE.third });
  const approvals = approve(root, { third: THIRD() });
  fs.writeFileSync(path.join(skillsDirOf(root), 'third/rules/a.md'), 'A 被改過\n');
  const { problems } = run(root, approvals);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /^third：/);
  assert.match(problems[0], /改了：rules\/a\.md/);
  assert.doesNotMatch(problems[0], /多了|少了/);
  assert.match(problems[0], /npm run skills:approve/);
});

test('擋：第三方 Skill 多了一個檔，訊息列出是哪個檔', () => {
  const root = makeRoot({ third: BASE.third });
  const approvals = approve(root, { third: THIRD() });
  fs.writeFileSync(path.join(skillsDirOf(root), 'third/scripts-new.sh'), 'echo hi\n');
  const { problems } = run(root, approvals);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /多了：scripts-new\.sh/);
  assert.doesNotMatch(problems[0], /改了|少了/);
});

test('擋：第三方 Skill 少了一個檔，訊息列出是哪個檔', () => {
  const root = makeRoot({ third: BASE.third });
  const approvals = approve(root, { third: THIRD() });
  fs.rmSync(path.join(skillsDirOf(root), 'third/rules/b.md'));
  const { problems } = run(root, approvals);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /少了：rules\/b\.md/);
  assert.doesNotMatch(problems[0], /改了|多了/);
});

test('擋：資料夾沒有任何分類（不在核可紀錄）', () => {
  const root = makeRoot({ third: BASE.third, stray: { 'SKILL.md': skillMd() } });
  const approvals = approve(root, { third: THIRD() });
  const { problems } = run(root, approvals);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /^stray：沒有分類/);
});

test('擋：核可紀錄有這個 Skill，資料夾不存在', () => {
  const root = makeRoot({ third: BASE.third });
  const approvals = approve(root, { third: THIRD() });
  approvals.skills.gone = THIRD({ files: { 'SKILL.md': 'a'.repeat(64) } });
  const { problems } = run(root, approvals);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /^gone：核可紀錄有，但 \.claude\/skills\/gone 不存在/);
});

test('擋：第三方的紀錄缺來源、來源版本、依據或本機修改欄位', () => {
  const root = makeRoot({ third: BASE.third });
  for (const field of ['source', 'sourceVersion', 'basis', 'localChanges']) {
    const approvals = approve(root, { third: THIRD({ [field]: '' }) });
    const { problems } = run(root, approvals);
    assert.equal(problems.length, 1, field);
    assert.match(problems[0], new RegExp(`${field}`), field);
  }
  const approvals = approve(root, { third: { ...THIRD(), origin: 'unknown' } });
  assert.match(run(root, approvals).problems[0], /origin 必須是 own 或 third-party/);
});

test('擋：檔頭多了載入時自動執行的指令（!` 寫法、```! 區塊、hooks）', () => {
  const cases = [
    ['inline', skillMd('', '## 專案資訊\n\n!`npx shadcn@latest info --json`\n')],
    ['區塊', skillMd('', '## 專案資訊\n\n```!\nnpx shadcn@latest info --json\n```\n')],
    ['hooks', skillMd('hooks:\n  PreToolUse:\n    - command: ./x.sh\n')],
  ];
  for (const [label, md] of cases) {
    const root = makeRoot({ third: { 'SKILL.md': md } });
    const approvals = approve(root, { third: THIRD() });
    const { problems } = run(root, approvals);
    assert.equal(problems.length, 1, label);
    assert.match(problems[0], /載入時自動執行/, label);
    assert.match(problems[0], /commands/, label);
  }
});

test('擋：檔頭多了預先核准會下載並執行網路程式的指令', () => {
  const bad = [
    'Bash(npx shadcn@latest *)',
    'Bash(pnpm dlx shadcn@latest *)',
    'Bash(bunx --bun shadcn@latest *)',
    'Bash(curl https://example.com/x.sh)',
    'Bash(bash -c *)',
    'Bash',
    'Bash(*)',
    'Bash(npm install -g foo)',
    'Bash(foo | sh)',
  ];
  for (const entry of bad) {
    const root = makeRoot({ third: { 'SKILL.md': skillMd(`allowed-tools: ${entry}\n`) } });
    const approvals = approve(root, { third: THIRD() });
    const { problems } = run(root, approvals);
    assert.equal(problems.length, 1, entry);
    assert.match(problems[0], /預先核准/, entry);
    assert.ok(problems[0].includes(entry), entry);
  }
});

test('預先核准的判斷表：這些寫法不算，那些寫法算', () => {
  const ok = ['Bash(antd info*)', 'Bash(which antd)', 'Bash(npx --no-install shadcn *)', 'Bash(npm run lint)', 'Read', 'Grep', 'WebFetch', 'mcp__x__y', 'Bash(git status*)'];
  const flagged = ['Bash', 'Bash()', 'Bash(*)', 'Bash(npx shadcn@latest *)', 'Bash(npx shadcn *)', 'Bash(pnpm dlx x)', 'Bash(yarn dlx x)', 'Bash(bunx x)', 'Bash(uvx x)', 'Bash(curl -s x)', 'Bash(wget x)', 'Bash(sh -c x)', 'Bash(node -e x)', 'Bash(python3 x.py)', 'Bash(env FOO=1 x)', 'Bash(FOO=1 x)', 'Bash(npm exec foo)', 'Bash(npm install foo)', 'Bash(pnpm add foo)', 'Bash(* install)', 'Bash(a; b)', 'Bash($(x))', 'Bash(/usr/bin/curl x)', 'Bash(x', '???'];
  for (const e of ok) assert.equal(classifyAllowedTool(e), null, `應該不算：${e}`);
  for (const e of flagged) assert.ok(classifyAllowedTool(e), `應該算：${e}`);
});

test('allowed-tools 的各種寫法都讀得到：單行、逗號、YAML 清單、方括號、折行', () => {
  const entries = (header) => inspectSkillMd(skillMd(header)).filter((f) => f.kind === 'pre-approved').map((f) => f.text);
  const one = 'Bash(npx a@latest *)';
  const two = 'Bash(bunx b *)';
  assert.deepEqual(entries(`allowed-tools: ${one}, ${two}\n`), [one, two]);
  assert.deepEqual(entries(`allowed-tools: ${one} ${two}\n`), [one, two]);
  assert.deepEqual(entries(`allowed-tools:\n  - ${one}\n  - ${two}\n`), [one, two]);
  assert.deepEqual(entries(`allowed-tools: [${one}, ${two}]\n`), [one, two]);
  assert.deepEqual(entries(`allowed-tools: >\n  ${one}\n  ${two}\n`), [one, two]);
  assert.deepEqual(entries(`allowed-tools:\n- "${one}"\n`), [one]);
});

test('檔頭讀不懂時當成有：沒有 frontmatter、括號沒有配對', () => {
  const noFm = inspectSkillMd('沒有檔頭\n');
  assert.equal(noFm.length, 1);
  assert.match(noFm[0].reason, /看不懂/);
  const unclosed = inspectSkillMd('---\nname: x\n');
  assert.equal(unclosed.length, 1);
  const unbalanced = inspectSkillMd(skillMd('allowed-tools: Bash(npx a *\n'));
  assert.equal(unbalanced.length, 1);
});

test('已逐條列在核可紀錄並寫原因的指令放行；沒寫原因或指令已不存在都擋', () => {
  const md = skillMd('allowed-tools: Bash(npx shadcn@latest *)\n', '!`npx shadcn@latest info --json`\n');
  const root = makeRoot({ third: { 'SKILL.md': md } });
  const commands = [
    { kind: 'pre-approved', text: 'Bash(npx shadcn@latest *)', reason: '官方原版就有，這個 repo 需要它安裝元件' },
    { kind: 'auto-run', text: '!`npx shadcn@latest info --json`', reason: '官方原版就有，載入時注入專案資訊' },
  ];
  const approved = approve(root, { third: THIRD({ commands }) });
  assert.deepEqual(run(root, approved).problems, []);

  const noReason = approve(root, { third: THIRD({ commands: [{ ...commands[0], reason: '' }, commands[1]] }) });
  const r1 = run(root, noReason).problems;
  assert.equal(r1.length, 1);
  assert.match(r1[0], /reason/);

  const stale = approve(root, { third: THIRD({ commands: [...commands, { kind: 'pre-approved', text: 'Bash(bunx old *)', reason: '舊的' }] }) });
  const r2 = run(root, stale).problems;
  assert.equal(r2.length, 1);
  assert.match(r2[0], /Bash\(bunx old \*\)/);
  assert.match(r2[0], /已不存在/);
});

test('自己寫的 Skill 也掃描自動執行與預先核准的指令（分類不是逃生口）', () => {
  const root = makeRoot({ mine: { 'SKILL.md': skillMd('allowed-tools: Bash(curl x)\n') } });
  const approvals = approve(root, { mine: OWN() });
  const { problems } = run(root, approvals);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /預先核准/);
});

test('hashSkillDir：每個檔各一個雜湊，忽略 .DS_Store', () => {
  const root = makeRoot({ third: { ...BASE.third, '.DS_Store': 'x' } });
  const files = hashSkillDir(path.join(skillsDirOf(root), 'third'));
  assert.deepEqual(Object.keys(files), ['SKILL.md', 'rules/a.md', 'rules/b.md']);
  for (const h of Object.values(files)) assert.match(h, /^[0-9a-f]{64}$/);
});

test('更新指令：重算紀錄並印出哪些檔變了，之後檢查通過', () => {
  const root = makeRoot({ third: BASE.third, mine: BASE.mine });
  fs.mkdirSync(path.join(root, '.claude'), { recursive: true });
  const recordPath = path.join(root, '.claude/skill-approvals.json');
  fs.writeFileSync(recordPath, JSON.stringify({ version: 1, skills: { third: THIRD(), mine: OWN() } }, null, 2));
  const cli = (...args) => spawnSync('node', [CLI, '--root', root, ...args], { encoding: 'utf8' });

  const first = cli('--update');
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /third\/rules\/a\.md：多了/);
  assert.equal(cli('--check').status, 0);

  fs.writeFileSync(path.join(skillsDirOf(root), 'third/rules/a.md'), '改過\n');
  fs.rmSync(path.join(skillsDirOf(root), 'third/rules/b.md'));
  fs.writeFileSync(path.join(skillsDirOf(root), 'third/new.md'), 'N\n');
  const blocked = cli('--check');
  assert.equal(blocked.status, 1);
  assert.match(blocked.stdout + blocked.stderr, /改了：rules\/a\.md/);

  const second = cli('--update');
  assert.equal(second.status, 0, second.stderr);
  assert.match(second.stdout, /third\/rules\/a\.md：改了/);
  assert.match(second.stdout, /third\/rules\/b\.md：少了/);
  assert.match(second.stdout, /third\/new\.md：多了/);
  assert.equal(cli('--check').status, 0);

  const noChange = cli('--update');
  assert.match(noChange.stdout, /沒有檔案變動/);
});

test('更新指令不替人決定分類與指令：資料夾沒有分類、有未列的指令時仍然擋', () => {
  const root = makeRoot({ third: { 'SKILL.md': skillMd('allowed-tools: Bash(curl x)\n') }, stray: BASE.mine });
  fs.mkdirSync(path.join(root, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(root, '.claude/skill-approvals.json'), JSON.stringify({ version: 1, skills: { third: THIRD() } }));
  const r = spawnSync('node', [CLI, '--root', root, '--update'], { encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stdout + r.stderr, /stray：沒有分類/);
  assert.match(r.stdout + r.stderr, /預先核准/);
});

test('installerTreeHash：和安裝工具（skills 1.12.2）的 computedHash 同一個算法', () => {
  // 路徑排序，每個檔依序送進 sha256：路徑、NUL、位元組長度、NUL、內容；排除 metadata.json；CRLF 換成 LF。
  // 這個算法對 e44e9b920 的 shadcn 22 個檔重算，得到 skills-lock.json 記的 837ecde5...（#1366 查證）。
  const files = [
    { path: 'b/y.md', content: Buffer.from('Y\r\n') },
    { path: 'a.md', content: Buffer.from('A') },
    { path: 'metadata.json', content: Buffer.from('{}') },
  ];
  assert.equal(installerTreeHash(files), 'c0f7a4833ab4ae750378ca6bcffc33b7c39fae9d3908aea8336a0981443d0a5a');
});

test('現在的內容通過：真的 .claude/skills 和 .claude/skill-approvals.json，耗時不超過 1 秒', () => {
  const approvals = JSON.parse(fs.readFileSync(path.join(repoRoot, '.claude/skill-approvals.json'), 'utf8'));
  const t0 = process.hrtime.bigint();
  const { problems } = checkSkills({ skillsDir: path.join(repoRoot, '.claude/skills'), approvals });
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  assert.deepEqual(problems, []);
  assert.ok(ms < 1000, `耗時 ${ms.toFixed(0)} 毫秒`);
});

test('現在的核可紀錄：每個資料夾都有分類，第三方每一筆都有來源與逐檔雜湊', () => {
  const approvals = JSON.parse(fs.readFileSync(path.join(repoRoot, '.claude/skill-approvals.json'), 'utf8'));
  const dirs = fs.readdirSync(path.join(repoRoot, '.claude/skills'), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  assert.deepEqual(Object.keys(approvals.skills).sort(), dirs.sort());
  for (const [name, e] of Object.entries(approvals.skills)) {
    if (e.origin !== 'third-party') continue;
    assert.ok(Object.keys(e.files).length > 0, name);
    assert.ok(e.source && e.sourceVersion && e.localChanges, name);
  }
});
