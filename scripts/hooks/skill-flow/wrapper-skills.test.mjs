// #306 的測試：包裝 skill（wayfinder、grill-with-docs）。
// 包裝檔只指向外掛原檔，要求用 Glob 找到並用 Read 讀全文。載入紀錄靠讀取記下。
// 縫：對照表的 wrapperMd、位置檢查、載入紀錄與閘門。外掛目錄與紀錄一律用暫存目錄，不寫進真正的紀錄資料夾。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { decideCheckpoint } from './checkpoint-lib.mjs';
import { extractLoad, hasLoaded, loadMap, resolveSkillMd } from './lib.mjs';
import { buildWarning, checkLocations } from './session-start-check.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../../..');
const RECORDER = path.join(here, 'load-recorder.mjs');
const map = loadMap();
const WRAPPED = ['wayfinder', 'grill-with-docs'];
const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `skill-flow-${name}-`));

/** 在假家目錄放某個版本的原檔，回傳檔案路徑。 */
function plant(home, skill, version) {
  const dir = path.join(home, '.claude/plugins/cache/some-market/mattpocock-skills', version, 'skills/engineering', skill);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'SKILL.md'), 'x');
  return path.join(dir, 'SKILL.md');
}

test('包裝 skill 檔案：存在、名稱對、不設旗標、不帶權限、不執行指令、不複製原檔、不寫死版本與家目錄', () => {
  for (const name of WRAPPED) {
    const text = fs.readFileSync(path.join(repoRoot, '.claude/skills', name, 'SKILL.md'), 'utf8');
    const front = text.split('---')[1];
    assert.match(front, new RegExp(`^name: ${name}$`, 'm'));
    assert.doesNotMatch(front, /disable-model-invocation|user-invocable|allowed-tools/);
    assert.doesNotMatch(text, /```!|!`/, '不在載入時注入指令');
    assert.ok(text.length < 1500, '包裝檔只放指標，不放原檔內文');
    assert.doesNotMatch(text, /\/Users\//);
    assert.doesNotMatch(text, /mattpocock-skills\/\d/, '不寫死外掛版本號');
    assert.ok(text.includes(map.skills.find((e) => e.name === name).skillMd), '位置樣式與對照表一致');
    assert.match(text, /Glob/);
    assert.match(text, /用 Read 讀原檔全文/);
    assert.match(text, /必須停下/);
    assert.match(text, /不得假裝有內容/);
  }
});

test('對照表：兩個包裝 skill 有 wrapperMd，指向 repo 內存在的檔案；enforce 是 true', () => {
  assert.equal(map.enforce, true);
  for (const name of WRAPPED) {
    const e = map.skills.find((s) => s.name === name);
    assert.equal(e.wrapperMd, `.claude/skills/${name}/SKILL.md`);
    assert.ok(fs.existsSync(path.join(repoRoot, e.wrapperMd)));
    assert.match(e.skillMd, /mattpocock-skills\/\*\/skills\/\*\/.+\/SKILL\.md$/, '原檔用樣式，不含版本號');
  }
});

test('外掛升版後，原檔樣式仍找得到', () => {
  for (const version of ['1.3.1', '2.0.0-beta.1', '10.0.0']) {
    const home = tmp('home');
    for (const name of WRAPPED) {
      const file = plant(home, name, version);
      const entry = map.skills.find((e) => e.name === name);
      assert.deepEqual(resolveSkillMd(entry.skillMd, home, tmp('root')), [file], `${name} ${version}`);
    }
  }
});

test('位置檢查：包裝檔缺少與原檔缺少都列出，且分得出是哪一種', () => {
  const home = tmp('home');
  const root = tmp('root');
  plant(home, 'wayfinder', '1.3.1');
  plant(home, 'grill-with-docs', '1.3.1');
  fs.mkdirSync(path.join(root, '.claude/skills/wayfinder'), { recursive: true });
  fs.writeFileSync(path.join(root, '.claude/skills/wayfinder/SKILL.md'), 'w');
  const only = { ...map, skills: map.skills.filter((e) => WRAPPED.includes(e.name)) };
  const { missing } = checkLocations(only, { home, root });
  const own = missing.filter((m) => m.skill === 'grill-with-docs' && m.via === '包裝檔');
  assert.equal(own.length, 1);
  assert.equal(own[0].pattern, '.claude/skills/grill-with-docs/SKILL.md');
  assert.ok(!missing.some((m) => m.skill === 'wayfinder' && m.via === '包裝檔'));
  assert.match(buildWarning(own), /grill-with-docs：包裝 skill 的檔案找不到/);

  const lost = checkLocations(only, { home: tmp('empty'), root });
  assert.ok(lost.missing.some((m) => m.skill === 'wayfinder' && m.via === null), '原檔缺少');
});

test('載入紀錄：用 Skill 工具載入包裝 skill 算載入了它包的 skill，讀包裝檔也算', () => {
  for (const name of WRAPPED) {
    assert.deepEqual(extractLoad({ tool_name: 'Skill', tool_input: { skill: name } }, map), { skill: name, via: 'skill-tool', path: null, full: false });
    const wrapper = path.join(repoRoot, '.claude/skills', name, 'SKILL.md');
    assert.deepEqual(extractLoad({ tool_name: 'Read', tool_input: { file_path: wrapper } }, map), { skill: name, via: 'read', path: wrapper, full: true });
    assert.equal(extractLoad({ tool_name: 'Read', tool_input: { file_path: '/x/.claude/skills/other/SKILL.md' } }, map), null);
  }
});

test('只走讀原檔這條路：Read 原檔記成 wayfinder 或 grill-with-docs，enforce 為 true 時閘門放行', () => {
  const home = tmp('home');
  const logDir = tmp('log');
  const closeCmd = { tool_name: 'Bash', tool_input: { command: 'gh issue close 1 -R champagne5722/rent-poc' } };
  const decideComment = { tool_name: 'Bash', tool_input: { command: 'gh issue comment 1 -R a/b --body "【定案】結論"' } };
  for (const [name, cmd] of [['wayfinder', closeCmd], ['grill-with-docs', decideComment]]) {
    for (const version of ['1.3.1', '2.0.0']) {
      const original = plant(home, name, version);
      const session = `${name}-${version}`;
      const ctx = { hasLoaded: (s) => hasLoaded(logDir, session, s) };
      assert.equal(decideCheckpoint(cmd, { ...map, enforce: true }, ctx).action, 'block', '沒讀原檔時擋下');
      assert.equal(decideCheckpoint(cmd, { ...map, enforce: false }, ctx).action, 'warn', 'enforce 為 false 只警告');
      const r = spawnSync('node', [RECORDER], {
        input: JSON.stringify({ session_id: session, hook_event_name: 'PostToolUse', tool_name: 'Read', tool_input: { file_path: original } }),
        encoding: 'utf8',
        env: { ...process.env, SKILL_FLOW_LOG_DIR: logDir, SKILL_FLOW_HOME: home },
      });
      assert.equal(r.status, 0);
      assert.equal(decideCheckpoint(cmd, { ...map, enforce: true }, ctx).action, 'allow', `讀 ${version} 版原檔後放行`);
      assert.equal(decideCheckpoint(cmd, { ...map, enforce: false }, ctx).action, 'allow');
    }
  }
});
