// #701 的測試：拿掉包裝 skill 後，wayfinder 與 grill-with-docs 直接用外掛原檔。
// 載入有兩條路：用 Skill 工具載入（名稱可帶外掛前綴），或讀外掛原檔。
// 縫：對照表、位置檢查、載入紀錄與閘門。外掛目錄與紀錄一律用暫存目錄，不寫進真正的紀錄資料夾。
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

test('對照表：沒有包裝檔欄位，保留 wraps；兩個包裝資料夾不存在；enforce 是 true', () => {
  assert.equal(map.enforce, true);
  for (const e of map.skills) {
    assert.ok(!('wrapperMd' in e), `${e.name} 不得有 wrapperMd`);
  }
  for (const name of WRAPPED) {
    const e = map.skills.find((s) => s.name === name);
    assert.match(e.skillMd, /mattpocock-skills\/\*\/skills\/\*\/.+\/SKILL\.md$/, '原檔用樣式，不含版本號');
    assert.ok(Array.isArray(e.wraps) && e.wraps.length > 0, `${name} 的 wraps 必須保留`);
    assert.ok(!fs.existsSync(path.join(repoRoot, '.claude/skills', name)), `${name} 的包裝資料夾必須不存在`);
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

test('位置檢查：沒有包裝檔分支。對照表項目多了 wrapperMd 也不檢查它，原檔缺少仍列出', () => {
  const home = tmp('home');
  const root = tmp('root');
  plant(home, 'wayfinder', '1.3.1');
  plant(home, 'grill-with-docs', '1.3.1');
  const only = { ...map, skills: map.skills.filter((e) => WRAPPED.includes(e.name)).map((e) => ({ ...e, wrapperMd: `.claude/skills/${e.name}/SKILL.md` })) };
  assert.deepEqual(checkLocations(only, { home, root }).missing.filter((m) => WRAPPED.includes(m.skill)), []);

  const lost = checkLocations(only, { home: tmp('empty'), root });
  assert.ok(lost.missing.some((m) => m.skill === 'wayfinder' && m.via === null), '原檔缺少');
  assert.ok(!lost.missing.some((m) => m.via === '包裝檔'));
  assert.doesNotMatch(buildWarning(lost.missing), /包裝 skill 的檔案/);
});

test('載入紀錄：用 Skill 工具載入（名稱可帶外掛前綴）算載入，讀原檔也算，讀專案內同名檔不算', () => {
  for (const name of WRAPPED) {
    for (const skill of [name, `mattpocock-skills:${name}`]) {
      assert.deepEqual(extractLoad({ tool_name: 'Skill', tool_input: { skill } }, map), { skill: name, via: 'skill-tool', path: null, full: true }, skill);
    }
    const original = plant(tmp('home'), name, '1.3.1');
    assert.deepEqual(extractLoad({ tool_name: 'Read', tool_input: { file_path: original } }, map, { home: original.split('/.claude/')[0] }), { skill: name, via: 'read', path: original, full: true });
    // 讀包裝檔不再算載入，即使對照表還留著 wrapperMd。
    const former = path.join(repoRoot, '.claude/skills', name, 'SKILL.md');
    const withField = { ...map, skills: map.skills.map((e) => (e.name === name ? { ...e, wrapperMd: `.claude/skills/${name}/SKILL.md` } : e)) };
    assert.equal(extractLoad({ tool_name: 'Read', tool_input: { file_path: former } }, withField), null);
  }
});

test('閘門：用 Skill 工具載入（帶外掛前綴）後放行，沒載入時擋下', () => {
  const logDir = tmp('log');
  const closeCmd = { tool_name: 'Bash', tool_input: { command: 'gh issue close 1 -R champagne5722/rent-poc' } };
  const session = 'skill-tool-701';
  const ctx = { hasLoaded: (s) => hasLoaded(logDir, session, s) };
  assert.equal(decideCheckpoint(closeCmd, { ...map, enforce: true }, ctx).action, 'block');
  const r = spawnSync('node', [RECORDER], {
    input: JSON.stringify({ session_id: session, hook_event_name: 'PostToolUse', tool_name: 'Skill', tool_input: { skill: 'mattpocock-skills:wayfinder' } }),
    encoding: 'utf8',
    env: { ...process.env, SKILL_FLOW_LOG_DIR: logDir, SKILL_FLOW_HOME: tmp('home') },
  });
  assert.equal(r.status, 0);
  assert.equal(decideCheckpoint(closeCmd, { ...map, enforce: true }, ctx).action, 'allow');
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
