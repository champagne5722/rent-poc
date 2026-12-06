// #302 的單元測試。用固定事件樣本，不啟動 Claude Code。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { decideDispatch, extractLoad, hasLoaded, loadLogPath, loadMap, resolveSkillMd } from './lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../../..');
const PATTERN = '~/.claude/plugins/cache/*/mattpocock-skills/*/skills/*/to-tickets/SKILL.md';

const makeMap = (enforce) => ({
  enforce,
  skills: [
    {
      name: 'to-tickets',
      scenario: '把已定案的 spec 拆成可獨立實作的票',
      artifact: '子 issue 加原生阻擋關係',
      triggers: ['to-tickets', '拆票'],
      skillMd: PATTERN,
    },
  ],
});

/** 建一個假的家目錄。withSkill 為 true 時，放入 SKILL.md。 */
function makeHome(withSkill) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-home-'));
  const dir = path.join(home, '.claude/plugins/cache/claude-plugins-official/mattpocock-skills/1.3.1/skills/engineering/to-tickets');
  if (withSkill) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'SKILL.md'), '# to-tickets\n');
  }
  return { home, skillMd: path.join(dir, 'SKILL.md') };
}

const agentEvent = (prompt, tool = 'Agent') => ({
  session_id: 's1',
  hook_event_name: 'PreToolUse',
  tool_name: tool,
  tool_input: { description: '拆票', prompt },
});

for (const enforce of [true, false]) {
  const blocked = enforce ? 'block' : 'warn';

  test(`enforce=${enforce}：寫了表內的 skill 與位置，放行`, () => {
    const { home, skillMd } = makeHome(true);
    const prompt = `用 to-tickets 拆 #298。SKILL.md：${skillMd}。完成條件：每票有 AC。`;
    assert.deepEqual(decideDispatch(agentEvent(prompt), makeMap(enforce), { home }), { action: 'allow' });
  });

  test(`enforce=${enforce}：位置用 ~ 寫法也放行`, () => {
    const { home } = makeHome(true);
    const prompt = 'to-tickets，SKILL.md 在 ~/.claude/plugins/cache/claude-plugins-official/mattpocock-skills/1.3.1/skills/engineering/to-tickets/SKILL.md';
    assert.equal(decideDispatch(agentEvent(prompt), makeMap(enforce), { home }).action, 'allow');
  });

  test(`enforce=${enforce}：沒寫 skill 名稱與位置，${enforce ? '擋下' : '只記錄'}並回傳對照表`, () => {
    const { home, skillMd } = makeHome(true);
    const result = decideDispatch(agentEvent('幫我拆票，把 #298 拆成可實作的工作'), makeMap(enforce), { home });
    assert.equal(result.action, blocked);
    assert.equal(result.reason, 'missing-skill');
    assert.match(result.message, /to-tickets/);
    assert.ok(result.message.includes(skillMd), '訊息必須含對照表查到的 SKILL.md 位置');
  });

  test(`enforce=${enforce}：只寫名稱沒寫位置，${enforce ? '擋下' : '只記錄'}`, () => {
    const { home } = makeHome(true);
    const result = decideDispatch(agentEvent('用 to-tickets 拆 #298'), makeMap(enforce), { home });
    assert.equal(result.action, blocked);
    assert.match(result.message, /缺少：SKILL\.md 位置/);
  });

  test(`enforce=${enforce}：SKILL.md 找不到，${enforce ? '擋下' : '只記錄'}並說明`, () => {
    const { home } = makeHome(false);
    const prompt = 'to-tickets 拆 #298，SKILL.md：/nowhere/skills/engineering/to-tickets/SKILL.md';
    const result = decideDispatch(agentEvent(prompt), makeMap(enforce), { home });
    assert.equal(result.action, blocked);
    assert.equal(result.reason, 'skill-md-not-found');
    assert.match(result.message, /找不到/);
    assert.match(result.message, /回報給主控/);
  });

  test(`enforce=${enforce}：CLI 的結束碼與記錄`, () => {
    const { home } = makeHome(true);
    const logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-log-'));
    const mapFile = path.join(logDir, 'map.json');
    fs.writeFileSync(mapFile, JSON.stringify(makeMap(enforce)));
    const run = spawnSync('node', [path.join(here, 'dispatch-gate.mjs')], {
      input: JSON.stringify(agentEvent('幫我拆票')),
      encoding: 'utf8',
      env: { ...process.env, SKILL_FLOW_HOME: home, SKILL_FLOW_MAP: mapFile, SKILL_FLOW_LOG_DIR: logDir },
    });
    assert.equal(run.status, enforce ? 2 : 0);
    assert.equal(enforce ? /to-tickets/.test(run.stderr) : run.stderr === '', true);
    const decisions = fs.readFileSync(path.join(logDir, 's1.decisions.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(decisions.length, 1);
    assert.equal(decisions[0].action, blocked);
    assert.equal(decisions[0].reason, 'missing-skill');
  });
}

test('與 to-tickets 無關的派工與其他工具一律放行', () => {
  const { home } = makeHome(true);
  const map = makeMap(true);
  assert.equal(decideDispatch(agentEvent('查 #302 的內容'), map, { home }).action, 'allow');
  assert.equal(decideDispatch({ tool_name: 'Bash', tool_input: { command: '拆票 to-tickets' } }, map, { home }).action, 'allow');
  assert.equal(decideDispatch(agentEvent('拆票', 'Task'), map, { home }).action, 'block');
  assert.equal(decideDispatch(agentEvent('拆票'), null, { home }).action, 'allow');
});

test('commit 進 repo 的對照表enforce 為 true，且含 to-tickets', () => {
  const map = loadMap();
  assert.equal(map.enforce, true);
  const toTickets = map.skills.find((s) => s.name === 'to-tickets');
  assert.ok(toTickets.scenario && toTickets.artifact && toTickets.skillMd);
});

test('樣式不寫死外掛版本號', () => {
  const { home, skillMd } = makeHome(true);
  assert.deepEqual(resolveSkillMd(PATTERN, home), [skillMd]);
  assert.deepEqual(resolveSkillMd(loadMap().skills.find((s) => s.name === 'to-tickets').skillMd, home), [skillMd]);
});

test('載入紀錄：讀取 SKILL.md 與 Skill 工具都記錄，其他事件不記', () => {
  const { home, skillMd } = makeHome(true);
  const map = makeMap(false);
  const read = extractLoad({ tool_name: 'Read', tool_input: { file_path: skillMd } }, map, { home });
  assert.deepEqual(read, { skill: 'to-tickets', via: 'read', path: skillMd, full: true });
  const viaSkill = extractLoad({ tool_name: 'Skill', tool_input: { skill: 'mattpocock-skills:to-tickets' } }, map, { home });
  assert.deepEqual(viaSkill, { skill: 'to-tickets', via: 'skill-tool', path: null, full: true });
  assert.equal(extractLoad({ tool_name: 'Skill', tool_input: { skill: 'tdd' } }, map, { home }), null);
  assert.equal(extractLoad({ tool_name: 'Read', tool_input: { file_path: '/etc/hosts' } }, map, { home }), null);
  assert.equal(extractLoad({ tool_name: 'Bash', tool_input: { command: `cat ${skillMd}` } }, map, { home }), null);
});

test('載入紀錄 CLI：寫入每個對話一份的檔案，hasLoaded 讀得到', () => {
  const { home, skillMd } = makeHome(true);
  const logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-log-'));
  const env = { ...process.env, SKILL_FLOW_HOME: home, SKILL_FLOW_LOG_DIR: logDir };
  const send = (event) =>
    spawnSync('node', [path.join(here, 'load-recorder.mjs')], { input: JSON.stringify(event), encoding: 'utf8', env });
  assert.equal(hasLoaded(logDir, 's1', 'to-tickets'), false);
  assert.equal(send({ session_id: 's1', agent_id: 'a1', tool_name: 'Read', tool_input: { file_path: skillMd } }).status, 0);
  assert.equal(send({ session_id: 's2', tool_name: 'Skill', tool_input: { skill: 'to-tickets' } }).status, 0);
  assert.equal(send({ session_id: 's3', tool_name: 'Read', tool_input: { file_path: '/etc/hosts' } }).status, 0);
  assert.equal(hasLoaded(logDir, 's1', 'to-tickets'), true);
  assert.equal(hasLoaded(logDir, 's2', 'to-tickets'), true);
  assert.equal(hasLoaded(logDir, 's3', 'to-tickets'), false);
  const rec = JSON.parse(fs.readFileSync(loadLogPath(logDir, 's1'), 'utf8').trim().split('\n')[0]);
  assert.equal(rec.type, 'load');
  assert.equal(rec.via, 'read');
  assert.equal(rec.agent_id, 'a1');
});

test('壞輸入一律放行', () => {
  for (const script of ['dispatch-gate.mjs', 'load-recorder.mjs']) {
    const logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-log-'));
    const run = spawnSync('node', [path.join(here, script)], { input: 'not json', encoding: 'utf8', env: { ...process.env, SKILL_FLOW_LOG_DIR: logDir } });
    assert.equal(run.status, 0);
  }
});

test('與既有的重命令 hook 並存：settings 兩者都在，guard-heavy 仍會擋', () => {
  const settings = JSON.parse(fs.readFileSync(path.join(repoRoot, '.claude/settings.json'), 'utf8'));
  const pre = settings.hooks.PreToolUse;
  const cmds = (matcher) => pre.filter((e) => e.matcher === matcher).flatMap((e) => e.hooks.map((h) => h.command));
  assert.ok(cmds('Bash').some((c) => c.includes('scripts/hooks/guard-heavy.sh')));
  const agentCmds = cmds('Agent|Task');
  assert.ok(agentCmds.some((c) => c.includes('skill-flow/dispatch-gate.mjs')));
  const post = settings.hooks.PostToolUse.filter((e) => e.matcher === 'Read|Skill').flatMap((e) => e.hooks.map((h) => h.command));
  assert.ok(post.some((c) => c.includes('skill-flow/load-recorder.mjs')));
  // 新項目找不到腳本時放行
  for (const c of [...agentCmds, ...post]) assert.match(c, /\|\| exit 0/);

  const guard = spawnSync('node', [path.join(repoRoot, 'scripts/hooks/guard-heavy.mjs')], {
    input: JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'npx vitest run' } }),
    encoding: 'utf8',
    env: { ...process.env, CI: '' },
  });
  assert.equal(guard.status, 2);
});

test('新 hook 項目的命令在腳本不存在時放行', () => {
  const settings = JSON.parse(fs.readFileSync(path.join(repoRoot, '.claude/settings.json'), 'utf8'));
  const entry = settings.hooks.PreToolUse.find((e) => e.matcher === 'Agent|Task');
  const command = entry.hooks[0].command;
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-empty-'));
  const run = spawnSync('sh', ['-c', command], { input: '{}', encoding: 'utf8', env: { ...process.env, CLAUDE_PROJECT_DIR: empty }, cwd: empty });
  assert.equal(run.status, 0);
});
