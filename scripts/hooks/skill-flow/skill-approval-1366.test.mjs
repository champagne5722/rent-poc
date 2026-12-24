// #1366 的測試：第三方 Skill 的內容必須和核可的版本相同。
// 縫：檢查函式讀暫時的 git 倉庫裡的假 Skill 與假核可紀錄（檔案清單來自 git，所以每個假倉庫都做 git init）；
// 「現在的內容通過」那一題讀真的 .claude/skills 與核可紀錄。CLI 用 --root 指到暫時的倉庫，不碰真的 repo。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkSkills, classifyAllowedTool, cleanGitEnv, hashSkillDir, inspectSkillMd, installerTreeHash, listSkillFiles, splitGitPaths, updateApprovals } from './skill-approval.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../../..');
const CLI = path.join(here, 'skill-approval.mjs');
const DOC = path.join(repoRoot, 'docs/agents/third-party-skills.md');

const skillMd = (header = '', body = '本文。\n') => `---\nname: x\ndescription: 測試\n${header}---\n\n${body}`;
// 測試的暫時倉庫也清掉 GIT_ 開頭的環境變數，避免動到真的索引。
const git = (root, ...args) => spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', env: cleanGitEnv() });
const gitCommit = (root, msg = 'i') => git(root, '-c', 'user.email=a@b', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', msg);

/** 在暫時的 git 倉庫寫出 .claude/skills/<名稱>/<檔案>。回傳 root。 */
function makeRoot(skills, { gitignore } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-approval-1366-'));
  git(root, 'init', '-q');
  if (gitignore) fs.writeFileSync(path.join(root, '.gitignore'), gitignore);
  fs.mkdirSync(path.join(root, '.claude/skills'), { recursive: true });
  for (const [name, files] of Object.entries(skills)) {
    for (const [rel, content] of Object.entries(files)) {
      const p = path.join(root, '.claude/skills', name, rel);
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, content);
    }
  }
  return root;
}
const skillPath = (root, rel) => path.join(root, '.claude/skills', rel);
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
const approve = (root, skills) => updateApprovals({ root, approvals: { version: 1, skills } }).approvals;
const run = (root, approvals) => checkSkills({ root, approvals });
const cli = (root, ...args) => spawnSync('node', [CLI, '--root', root, ...args], { encoding: 'utf8' });
const writeRecord = (root, skills) => {
  fs.mkdirSync(path.join(root, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(root, '.claude/skill-approvals.json'), JSON.stringify({ version: 1, skills }, null, 2));
};
const readRecord = (root) => fs.readFileSync(path.join(root, '.claude/skill-approvals.json'), 'utf8');

const BASE = {
  third: { 'SKILL.md': skillMd(), 'rules/a.md': 'A\n', 'rules/b.md': 'B\n' },
  mine: { 'SKILL.md': skillMd() },
};

// 判斷表每一列都有編號（docs/agents/third-party-skills.md）與測試；最後一題比對文件的編號和這裡涵蓋的編號。
const covered = new Set();
const cover = (...ids) => ids.forEach((i) => covered.add(i));

test('通過：核可紀錄和資料夾的內容相同，第三方與自己寫的都有分類', () => {
  const root = makeRoot({ third: BASE.third, mine: BASE.mine });
  const approvals = approve(root, { third: THIRD(), mine: OWN() });
  assert.deepEqual(run(root, approvals).problems, []);
});

test('擋：第三方 Skill 改了一個檔，訊息列出是哪個檔', () => {
  const root = makeRoot({ third: BASE.third });
  const approvals = approve(root, { third: THIRD() });
  fs.writeFileSync(skillPath(root, 'third/rules/a.md'), 'A 被改過\n');
  const { problems } = run(root, approvals);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /^third：/);
  assert.match(problems[0], /改了：rules\/a\.md/);
  assert.doesNotMatch(problems[0], /多了|少了/);
  assert.match(problems[0], /npm run skills:approve/);
});

test('擋：第三方 Skill 多了一個檔（新增的檔，沒有 git add），訊息列出是哪個檔', () => {
  const root = makeRoot({ third: BASE.third });
  const approvals = approve(root, { third: THIRD() });
  fs.writeFileSync(skillPath(root, 'third/scripts-new.sh'), 'echo hi\n');
  const { problems } = run(root, approvals);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /多了：scripts-new\.sh/);
  assert.doesNotMatch(problems[0], /改了|少了/);
});

test('擋：第三方 Skill 少了一個檔（已追蹤、磁碟上刪掉），訊息列出是哪個檔', () => {
  const root = makeRoot({ third: BASE.third });
  const approvals = approve(root, { third: THIRD() });
  git(root, 'add', '-A');
  fs.rmSync(skillPath(root, 'third/rules/b.md'));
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

test('擋：第三方的紀錄缺來源、來源版本、依據或本機修改欄位，或缺 files', () => {
  const root = makeRoot({ third: BASE.third });
  for (const field of ['source', 'sourceVersion', 'basis', 'localChanges']) {
    const approvals = approve(root, { third: THIRD({ [field]: '' }) });
    const { problems } = run(root, approvals);
    assert.equal(problems.length, 1, field);
    assert.match(problems[0], new RegExp(`${field}`), field);
  }
  const approvals = approve(root, { third: { ...THIRD(), origin: 'unknown' } });
  assert.match(run(root, approvals).problems[0], /origin 必須是 own 或 third-party/);
  const noFiles = { version: 1, skills: { third: THIRD() } };
  delete noFiles.skills.third.files;
  const r = run(root, noFiles).problems;
  assert.equal(r.length, 1);
  assert.match(r[0], /第三方必須有 files/);
  noFiles.skills.third.files = [];
  assert.match(run(root, noFiles).problems[0], /第三方必須有 files/);
});

test('擋：檔頭多了載入時自動執行的指令（!` 寫法、```! 區塊、~~~! 區塊、hooks）', () => {
  const cases = [
    ['inline', skillMd('', '## 專案資訊\n\n!`npx shadcn@latest info --json`\n')],
    ['``` 區塊', skillMd('', '## 專案資訊\n\n```!\nnpx shadcn@latest info --json\n```\n')],
    ['~~~ 區塊', skillMd('', '## 專案資訊\n\n~~~!\nnpx shadcn@latest info --json\n~~~\n')],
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
  cover('A1', 'A3', 'A4', 'A5');
});

test('自動執行的判斷照官方定義：! 在行首或空白後面才算，KEY=!`cmd` 與 `h-8!` 不算', () => {
  // 官方文件 https://code.claude.com/docs/en/skills 「Advanced patterns」底下的「Inject dynamic context」：
  // 「The inline form is only recognized when ! appears at the start of a line or immediately after whitespace.」
  const auto = (body) => inspectSkillMd(skillMd('', body)).filter((f) => f.kind === 'auto-run');
  assert.equal(auto('!`date`\n').length, 1);
  assert.equal(auto('目前： !`date` 結束\n').length, 1);
  assert.equal(auto('目前：!`date` 結束\n').length, 0, '全形冒號不是空白');
  assert.equal(auto('KEY=!`date`\n').length, 0);
  assert.equal(auto('| `command.tsx` | `h-8!` (input group) |\n').length, 0);
  assert.equal(auto('用 `h-8!` 加重要性\n').length, 0);
  assert.equal(auto('a!`b`\n').length, 0);
  cover('A1', 'A2');
});

test('自動執行只看 SKILL.md：其他檔裡的 !` 寫法不算（官方沒有明說，採本專案的判斷）', () => {
  const root = makeRoot({ third: { ...BASE.third, 'rules/c.md': '!`npx foo@latest`\n```!\nrm x\n```\n' } });
  const approvals = approve(root, { third: THIRD() });
  assert.deepEqual(run(root, approvals).problems, []);
  cover('A6');
});

// 預先核准的判斷表：每一列的例子。ok 是可以的寫法，flagged 是算（要逐條列在紀錄並寫原因）。
// 第 3 輪縮小：可以的 Bash 寫法只剩 antd 的唯讀子指令與 which；npm run、npx --no-install、git 都改成算。
const ROWS = {
  B1: { ok: ['Read', 'Grep', 'Glob', 'Edit', 'Write', 'WebFetch', 'WebSearch', 'Skill', 'Task', 'TodoWrite', 'AskUserQuestion', 'Read(src/**)', 'WebFetch(domain:example.com)'] },
  B2: { flagged: ['mcp__x__y', 'PowerShell(Get-ChildItem)', 'Shell(ls)', 'NotebookEdit', 'SomethingNew', '???'] },
  B3: { flagged: ['Bash', 'Bash()', 'Bash(*)', 'Bash( )'] },
  B4: { ok: ['Bash(antd info*)', 'Bash(antd demo*)', 'Bash(antd semantic*)', 'Bash(antd token*)', 'Bash(antd design.md*)', 'Bash(antd doc*)', 'Bash(antd lint *)', 'Bash(antd usage*)', 'Bash(antd list*)', 'Bash(antd changelog*)', 'Bash(antd env*)', 'Bash(antd doctor*)'] },
  B5: { flagged: ['Bash(antd migrate*)', 'Bash(antd setup*)', 'Bash(antd upgrade*)', 'Bash(antd bug*)', 'Bash(antd bug-cli*)', 'Bash(antd mcp*)', 'Bash(antd*)', 'Bash(antd *)'] },
  B6: { ok: ['Bash(which antd)', 'Bash(which node.js)', 'Bash(which antd *)', 'Bash(which antd:*)'], flagged: ['Bash(which *)', 'Bash(which antd*)', 'Bash(which antd foo)', 'Bash(which -a)', 'Bash(which --version)', 'Bash(which -)'] },
  B7: { flagged: ['Bash(foo | sh)', 'Bash(a; b)', 'Bash($(x))', 'Bash(which antd && rm x)', 'Bash(antd info > x)', 'Bash(which `x`)', 'Bash(which "antd")', 'Bash(FOO=1 which antd)', 'Bash(antd in*fo)', "Bash(which 'antd')"] },
  B8: { flagged: ['Bash(np*)', 'Bash(npm*)', 'Bash(git*)', 'Bash(an*)', 'Bash(which*)', 'Bash(antd*)'] },
  B9: { flagged: ['Bash(npm run lint)', 'Bash(npm run lint *)', 'Bash(npm run --prefix *)', 'Bash(npx --no-install shadcn *)', 'Bash(npx --no-install -- *)', 'Bash(git status*)', 'Bash(git diff*)', 'Bash(git difftool)', 'Bash(pipx run foo)', 'Bash(uv run foo)', 'Bash(docker run x)', 'Bash(curl https://example.com/x.sh)', 'Bash(bunx x)', 'Bash(pnpm dlx x)', 'Bash(bash -c x)', 'Bash(node x.js)', 'Bash(python3 x.py)', 'Bash(/usr/bin/curl x)', 'Bash(env FOO=1 x)'] },
};

test('預先核准的判斷表：只列可以的寫法，其餘一律算（每一列各有例子）', () => {
  for (const [id, { ok = [], flagged = [] }] of Object.entries(ROWS)) {
    for (const e of ok) assert.equal(classifyAllowedTool(e), null, `${id} 應該是可以的寫法：${e}`);
    for (const e of flagged) assert.ok(classifyAllowedTool(e), `${id} 應該算：${e}`);
    cover(id);
  }
});

test('擋：檔頭多了預先核准的指令（不在可以的寫法清單），訊息有原因', () => {
  const bad = ['Bash(npx shadcn@latest *)', 'Bash(pnpm dlx shadcn@latest *)', 'Bash(bunx --bun shadcn@latest *)', 'Bash(pipx run foo)', 'Bash(uv run foo)', 'Bash(np*)', 'Bash', 'Bash(*)', 'mcp__x__y', 'Bash(foo | sh)', 'Bash(antd migrate*)', 'Bash(npm run lint)', 'Bash(npx --no-install shadcn *)', 'Bash(git status*)'];
  for (const entry of bad) {
    const root = makeRoot({ third: { 'SKILL.md': skillMd(`allowed-tools: ${entry}\n`) } });
    const approvals = approve(root, { third: THIRD() });
    const { problems } = run(root, approvals);
    assert.equal(problems.length, 1, entry);
    assert.match(problems[0], /預先核准/, entry);
    assert.ok(problems[0].includes(entry), entry);
  }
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

test('檔頭讀不懂時當成有：沒有 frontmatter、沒有結尾、括號沒有配對', () => {
  const noFm = inspectSkillMd('沒有檔頭\n');
  assert.equal(noFm.length, 1);
  assert.match(noFm[0].reason, /看不懂/);
  assert.equal(inspectSkillMd('---\nname: x\n').length, 1);
  assert.equal(inspectSkillMd(skillMd('allowed-tools: Bash(npx a *\n')).length, 1);
  cover('B10');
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

test('擋：commands 格式不對（不是陣列、缺 kind 或 text）', () => {
  const root = makeRoot({ third: BASE.third });
  const notArray = approve(root, { third: THIRD({ commands: 'x' }) });
  assert.match(run(root, notArray).problems[0], /commands 必須是陣列/);
  const bad = approve(root, { third: THIRD({ commands: [{ kind: 'bogus', text: 'x', reason: 'y' }, { kind: 'auto-run', reason: 'y' }, null] }) });
  const problems = run(root, bad).problems;
  assert.equal(problems.length, 3);
  for (const p of problems) assert.match(p, /commands 有一筆格式不對/);
});

test('自己寫的 Skill 也掃描自動執行與預先核准的指令（分類不是逃生口）', () => {
  const root = makeRoot({ mine: { 'SKILL.md': skillMd('allowed-tools: Bash(curl x)\n') } });
  const approvals = approve(root, { mine: OWN() });
  const { problems } = run(root, approvals);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /預先核准/);
});

test('擋：Skill 資料夾裡有符號連結；.claude/skills 第一層是符號連結', () => {
  const root = makeRoot({ third: BASE.third, real: { 'SKILL.md': skillMd() } });
  fs.symlinkSync('../../../outside.md', skillPath(root, 'third/link.md'));
  fs.writeFileSync(path.join(root, 'outside.md'), 'x');
  fs.symlinkSync('real', skillPath(root, 'alias'));
  const approvals = approve(root, { third: THIRD(), real: OWN() });
  const { problems } = run(root, approvals);
  const text = problems.join('\n');
  assert.match(text, /\.claude\/skills\/third\/link\.md：符號連結/);
  assert.match(text, /\.claude\/skills\/alias：符號連結/);
  assert.match(text, /複製安裝/);
  assert.equal(problems.length, 2);
});

test('擋：.claude/skills 第一層出現不是資料夾的檔', () => {
  const root = makeRoot({ third: BASE.third });
  fs.writeFileSync(skillPath(root, 'README.md'), '說明\n');
  const approvals = approve(root, { third: THIRD() });
  const { problems } = run(root, approvals);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /\.claude\/skills\/README\.md：第一層只能放 Skill 資料夾/);
});

test('被 .gitignore 排除的 Skill 與暫存檔不檢查；紀錄卻列了被排除的資料夾時擋', () => {
  const root = makeRoot(
    { third: { ...BASE.third, 'scripts/__pycache__/x.pyc': 'bin' }, hidden: { 'SKILL.md': skillMd('allowed-tools: Bash(curl x)\n') } },
    { gitignore: '.claude/skills/hidden/\n__pycache__/\n' },
  );
  const approvals = approve(root, { third: THIRD() });
  assert.deepEqual(Object.keys(approvals.skills.third.files), ['SKILL.md', 'rules/a.md', 'rules/b.md']);
  assert.deepEqual(run(root, approvals).problems, []);
  const listed = approve(root, { third: THIRD(), hidden: OWN() });
  const { problems } = run(root, listed);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /^hidden：核可紀錄有，但 .*不存在（或被 \.gitignore 排除）/);
});

test('擋：被追蹤的 .pyc 即使符合 .gitignore 也照樣比對', () => {
  const root = makeRoot({ third: { ...BASE.third, 'scripts/__pycache__/x.pyc': 'v1' } }, { gitignore: '__pycache__/\n' });
  git(root, 'add', '-f', '.claude/skills/third/scripts/__pycache__/x.pyc');
  const approvals = approve(root, { third: THIRD() });
  assert.ok('scripts/__pycache__/x.pyc' in approvals.skills.third.files);
  assert.deepEqual(run(root, approvals).problems, []);
  fs.writeFileSync(skillPath(root, 'third/scripts/__pycache__/x.pyc'), 'v2');
  const { problems } = run(root, approvals);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /改了：scripts\/__pycache__\/x\.pyc/);
});

test('擋：.claude/skills 第一層是子倉庫（git clone）或 gitlink', () => {
  // 實測（git 2.x）：沒加入追蹤的子倉庫，git ls-files 列成「路徑加結尾斜線」；git add 之後與 submodule 是 gitlink，列成不含斜線的路徑，磁碟上都是資料夾。
  const root = makeRoot({ third: BASE.third });
  for (const name of ['cloned', 'added']) {
    fs.mkdirSync(skillPath(root, name), { recursive: true });
    git(skillPath(root, name), 'init', '-q');
    fs.writeFileSync(skillPath(root, `${name}/SKILL.md`), skillMd());
    gitCommit(skillPath(root, name));
  }
  git(root, 'add', '.claude/skills/added');
  const raw = spawnSync('git', ['-C', root, 'ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', '.claude/skills'], { encoding: 'utf8', env: cleanGitEnv() }).stdout.split('\0');
  assert.ok(raw.includes('.claude/skills/cloned/'), '沒加入追蹤的子倉庫有結尾斜線');
  assert.ok(raw.includes('.claude/skills/added'), 'gitlink 沒有結尾斜線');
  const approvals = approve(root, { third: THIRD() });
  const text = run(root, approvals).problems.join('\n');
  assert.match(text, /\.claude\/skills\/cloned：是資料夾（子倉庫或 submodule）/);
  assert.match(text, /\.claude\/skills\/added：是資料夾（子倉庫或 submodule）/);
  assert.match(text, /複製安裝/);
});

test('擋：Skill 資料夾裡面有子倉庫', () => {
  const root = makeRoot({ third: BASE.third });
  const nested = skillPath(root, 'third/vendor/lib');
  fs.mkdirSync(nested, { recursive: true });
  git(nested, 'init', '-q');
  fs.writeFileSync(path.join(nested, 'x.md'), 'x');
  gitCommit(nested);
  const approvals = approve(root, { third: THIRD() });
  const { problems } = run(root, approvals);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /\.claude\/skills\/third\/vendor\/lib：是資料夾（子倉庫或 submodule）/);
});

test('擋：真的 submodule 放在第一層與 Skill 資料夾裡面', () => {
  const origin = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-approval-1366-origin-'));
  git(origin, 'init', '-q');
  fs.writeFileSync(path.join(origin, 'SKILL.md'), skillMd());
  git(origin, 'add', '-A');
  gitCommit(origin);
  const root = makeRoot({ third: BASE.third });
  for (const dest of ['.claude/skills/subm', '.claude/skills/third/vendor']) {
    const r = git(root, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', origin, dest);
    assert.equal(r.status, 0, r.stderr);
  }
  const approvals = approve(root, { third: THIRD() });
  const text = run(root, approvals).problems.join('\n');
  assert.match(text, /\.claude\/skills\/subm：是資料夾（子倉庫或 submodule）/);
  assert.match(text, /\.claude\/skills\/third\/vendor：是資料夾（子倉庫或 submodule）/);
});

test('擋：檔名不是合法 UTF-8 時不無聲略過', () => {
  const { paths, invalid } = splitGitPaths(Buffer.concat([Buffer.from('.claude/skills/a/ok.md\0'), Buffer.from([0x2e, 0x63, 0x6c, 0xff, 0xfe, 0x2f, 0x78, 0x00]), Buffer.from('.claude/skills/b/ok.md\0')]));
  assert.deepEqual(paths, ['.claude/skills/a/ok.md', '.claude/skills/b/ok.md']);
  assert.equal(invalid.length, 1);
  assert.match(invalid[0], /2e 63 6c ff fe 2f 78/);
});

test('git 的環境變數（GIT_DIR、GIT_INDEX_FILE、GIT_WORK_TREE）被清掉：不會動到別的倉庫的索引', () => {
  const env = cleanGitEnv({ GIT_DIR: '/x', GIT_INDEX_FILE: '/y', GIT_WORK_TREE: '/z', GIT_OBJECT_DIRECTORY: '/o', PATH: '/bin', HOME: '/h' });
  assert.deepEqual(env, { PATH: '/bin', HOME: '/h' });
  const decoy = makeRoot({ decoy: BASE.third });
  const root = makeRoot({ third: BASE.third });
  writeRecord(root, { third: THIRD() });
  const indexBefore = fs.existsSync(path.join(decoy, '.git/index')) ? fs.readFileSync(path.join(decoy, '.git/index')) : null;
  const r = spawnSync('node', [CLI, '--root', root, '--update'], { encoding: 'utf8', env: { ...process.env, GIT_DIR: path.join(decoy, '.git'), GIT_WORK_TREE: decoy, GIT_INDEX_FILE: path.join(decoy, '.git/other-index') } });
  assert.match(r.stdout, /third\/rules\/a\.md：多了/);
  assert.doesNotMatch(r.stdout, /decoy\//);
  const indexAfter = fs.existsSync(path.join(decoy, '.git/index')) ? fs.readFileSync(path.join(decoy, '.git/index')) : null;
  assert.deepEqual(indexAfter, indexBefore);
  assert.equal(fs.existsSync(path.join(decoy, '.git/other-index')), false);
});

test('文件的更新步驟：git add -N 之後 git diff HEAD 看得到修改、刪除、新增三種變動', () => {
  const root = makeRoot({ third: BASE.third });
  git(root, 'add', '-A');
  gitCommit(root);
  fs.writeFileSync(skillPath(root, 'third/rules/a.md'), 'A 被改過\n');
  fs.rmSync(skillPath(root, 'third/rules/b.md'));
  fs.writeFileSync(skillPath(root, 'third/rules/c.md'), '新的\n');
  const plain = git(root, 'diff', 'HEAD', '--', '.claude/skills/third').stdout;
  assert.doesNotMatch(plain, /c\.md/, '沒有 add -N 時新增的檔看不到');
  git(root, 'add', '-N', '.claude/skills/third');
  const diff = git(root, 'diff', 'HEAD', '--', '.claude/skills/third').stdout;
  assert.match(diff, /^-A$/m);
  assert.match(diff, /^\+A 被改過$/m);
  assert.match(diff, /deleted file mode[\s\S]*b\.md|b\.md[\s\S]*deleted file mode/);
  assert.match(diff, /new file mode[\s\S]*\+新的/);
  const doc = fs.readFileSync(DOC, 'utf8');
  assert.match(doc, /git add -N \.claude\/skills\/<名稱>/);
  assert.match(doc, /git diff HEAD -- \.claude\/skills\/<名稱>/);
});

test('官方文件的段名正確：Advanced patterns 底下的 Inject dynamic context', () => {
  const sources = [DOC, path.join(here, 'skill-approval.mjs')].map((f) => fs.readFileSync(f, 'utf8'));
  for (const text of sources) {
    assert.match(text, /Inject dynamic context/);
    assert.doesNotMatch(text, /Shell command injection/);
  }
});

test('文件如實寫出本機與 CI 的差異，以及自動執行區塊只記第一行', () => {
  const doc = fs.readFileSync(DOC, 'utf8');
  assert.doesNotMatch(doc, /本機與 CI 看到的相同/);
  assert.match(doc, /全域忽略設定/);
  assert.match(doc, /只記第一行/);
});

test('repo 的 .gitignore 排除 __pycache__/', () => {
  const lines = fs.readFileSync(path.join(repoRoot, '.gitignore'), 'utf8').split('\n').map((l) => l.trim());
  assert.ok(lines.includes('__pycache__/'));
});

test('檔案清單來自 git：追蹤的檔加上未被排除的新檔，只走訪一處', () => {
  const root = makeRoot({ third: BASE.third });
  git(root, 'add', '-N', '.claude/skills/third/SKILL.md');
  const listing = listSkillFiles(root);
  assert.deepEqual(listing.names, ['third']);
  assert.deepEqual(listing.files.third, ['SKILL.md', 'rules/a.md', 'rules/b.md']);
  assert.deepEqual(Object.keys(hashSkillDir(root, 'third')), ['SKILL.md', 'rules/a.md', 'rules/b.md']);
  for (const h of Object.values(hashSkillDir(root, 'third'))) assert.match(h, /^[0-9a-f]{64}$/);
});

test('更新指令：不帶名稱只印出差異、不寫入、結束碼 1；帶名稱只更新那幾個並先印出改了、多了、少了', () => {
  const root = makeRoot({ third: BASE.third, other: BASE.third, mine: BASE.mine });
  writeRecord(root, { third: THIRD(), other: THIRD(), mine: OWN() });
  const before = readRecord(root);

  const list = cli(root, '--update');
  assert.equal(list.status, 1, list.stderr);
  assert.match(list.stdout, /third\/rules\/a\.md：多了/);
  assert.match(list.stdout, /other\/rules\/a\.md：多了/);
  assert.equal(readRecord(root), before, '不帶名稱不寫入');

  const one = cli(root, '--update', 'third');
  assert.equal(one.status, 0, one.stdout + one.stderr);
  assert.match(one.stdout, /third\/rules\/a\.md：多了/);
  assert.doesNotMatch(one.stdout, /other\//);
  const record = JSON.parse(readRecord(root));
  assert.ok(Object.keys(record.skills.third.files).length === 3);
  assert.deepEqual(record.skills.other.files, {}, '只更新指定的名稱');
  assert.equal(cli(root, '--check').status, 1, 'other 還沒更新');

  assert.equal(cli(root, '--update', 'other').status, 0);
  assert.equal(cli(root, '--check').status, 0);

  fs.writeFileSync(skillPath(root, 'third/rules/a.md'), '改過\n');
  fs.rmSync(skillPath(root, 'third/rules/b.md'));
  fs.writeFileSync(skillPath(root, 'third/new.md'), 'N\n');
  const blocked = cli(root, '--check');
  assert.equal(blocked.status, 1);
  assert.match(blocked.stdout + blocked.stderr, /改了：rules\/a\.md/);

  const second = cli(root, '--update', 'third');
  assert.equal(second.status, 0, second.stdout + second.stderr);
  assert.match(second.stdout, /third\/rules\/a\.md：改了/);
  assert.match(second.stdout, /third\/rules\/b\.md：少了/);
  assert.match(second.stdout, /third\/new\.md：多了/);
  assert.ok(second.stdout.indexOf('改了') < second.stdout.indexOf('請確認'), '先印出差異');
  assert.equal(cli(root, '--check').status, 0);

  const noChange = cli(root, '--update');
  assert.equal(noChange.status, 0);
  assert.match(noChange.stdout, /沒有檔案變動/);
});

test('更新指令：名稱不在紀錄或不是第三方時失敗、不寫入', () => {
  const root = makeRoot({ third: BASE.third, mine: BASE.mine });
  writeRecord(root, { third: THIRD(), mine: OWN() });
  const before = readRecord(root);
  const unknown = cli(root, '--update', 'stray');
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /核可紀錄沒有「stray」/);
  const own = cli(root, '--update', 'mine');
  assert.equal(own.status, 1);
  assert.match(own.stderr, /不是第三方/);
  assert.equal(readRecord(root), before);
});

test('更新指令不替人決定分類與指令：資料夾沒有分類、有未列的指令時仍然擋', () => {
  const root = makeRoot({ third: { 'SKILL.md': skillMd('allowed-tools: Bash(curl x)\n') }, stray: BASE.mine });
  writeRecord(root, { third: THIRD() });
  const r = cli(root, '--update', 'third');
  assert.equal(r.status, 1);
  assert.match(r.stdout + r.stderr, /stray：沒有分類/);
  assert.match(r.stdout + r.stderr, /預先核准/);
});

test('--installer-hash：用和安裝工具相同的算法印出雜湊，排除 metadata.json 與 __pycache__', () => {
  const root = makeRoot({ third: { 'a.md': 'A', 'b/y.md': 'Y\r\n', 'metadata.json': '{}', 'scripts/__pycache__/x.pyc': 'z' } });
  const r = cli(root, '--installer-hash', 'third');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), 'c0f7a4833ab4ae750378ca6bcffc33b7c39fae9d3908aea8336a0981443d0a5a');
  assert.equal(cli(root, '--installer-hash', 'nope').status, 1);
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

test('不在 git 倉庫時檢查自己出錯，結束碼 1，訊息提到 git', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-approval-1366-nogit-'));
  fs.mkdirSync(path.join(root, '.claude/skills/third'), { recursive: true });
  writeRecord(root, { third: THIRD() });
  const r = cli(root, '--check');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /git/);
});

test('現在的內容通過：真的 .claude/skills 和 .claude/skill-approvals.json，耗時不超過 1 秒', () => {
  const approvals = JSON.parse(fs.readFileSync(path.join(repoRoot, '.claude/skill-approvals.json'), 'utf8'));
  const t0 = process.hrtime.bigint();
  const { problems } = checkSkills({ root: repoRoot, approvals });
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  assert.deepEqual(problems, []);
  assert.ok(ms < 1000, `耗時 ${ms.toFixed(0)} 毫秒`);
});

test('現在的核可紀錄：每個資料夾都有分類，第三方每一筆都有來源與逐檔雜湊', () => {
  const approvals = JSON.parse(fs.readFileSync(path.join(repoRoot, '.claude/skill-approvals.json'), 'utf8'));
  assert.deepEqual(Object.keys(approvals.skills).sort(), listSkillFiles(repoRoot).names);
  for (const [name, e] of Object.entries(approvals.skills)) {
    if (e.origin !== 'third-party') continue;
    assert.ok(Object.keys(e.files).length > 0, name);
    assert.ok(e.source && e.sourceVersion && e.localChanges, name);
  }
});

test('文件的判斷表每一列都有編號，編號和測試涵蓋的編號相同', () => {
  const doc = fs.readFileSync(DOC, 'utf8');
  const ids = [...doc.matchAll(/^\| ([AB]\d+) \|/gm)].map((m) => m[1]).sort();
  assert.ok(ids.length > 0);
  assert.equal(new Set(ids).size, ids.length, '編號不能重複');
  assert.deepEqual(ids, [...covered].sort());
});
