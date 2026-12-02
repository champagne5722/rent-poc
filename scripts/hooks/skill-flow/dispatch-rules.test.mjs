// #305 的單元測試：派工規則。用固定事件樣本，不啟動 Claude Code。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { bindAssignment, evaluateDispatch, findAssignment, parseDispatch, TEMPLATE_PATH } from './dispatch-rules.mjs';
import { loadMap } from './lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../../..');
const GATE = path.join(here, 'dispatch-gate.mjs');
const MARK = path.join(here, 'mark-worker.mjs');

const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `skill-flow-${name}-`));
const readJsonl = (file) => fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const withEnforce = (enforce) => ({ ...loadMap(), enforce });

/** 建一個假家目錄，替真實對照表裡以 ~ 開頭的每個 skill 放一份 SKILL.md。回傳 home 與各 skill 的位置。 */
function makeHome() {
  const home = tmp('home');
  const paths = {};
  for (const e of loadMap().skills) {
    if (!e.skillMd.startsWith('~/')) continue;
    const file = path.join(home, e.skillMd.slice(2).replace(/\*/g, 'x'));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `# ${e.name}\n`);
    paths[e.name] = file;
  }
  return { home, paths };
}

const agentEvent = (prompt, extra = {}) => ({
  session_id: 's1',
  hook_event_name: 'PreToolUse',
  tool_name: 'Agent',
  tool_input: { description: '工作', prompt },
  ...extra,
});

const { home, paths } = makeHome();
const implementPrompt = (extra = '') =>
  ['skill：implement', `SKILL.md：${paths.implement}`, '票號：#305', '完成條件：測試通過', extra].filter(Boolean).join('\n');

for (const enforce of [true, false]) {
  const blocked = enforce ? 'block' : 'warn';
  const map = withEnforce(enforce);
  const decide = (prompt) => evaluateDispatch(agentEvent(prompt), map, { home });

  test(`enforce=${enforce}：寫了表內的 skill、位置與票號，放行`, () => {
    assert.equal(decide(implementPrompt()).action, 'allow');
  });

  test(`enforce=${enforce}：沒寫 skill，${enforce ? '擋下' : '只記錄'}並回傳 skill 名稱`, () => {
    const r = decide('查一下 #305 的內容\n完成條件：回報行數');
    assert.equal(r.action, blocked);
    assert.equal(r.reason, 'no-skill');
    assert.match(r.message, /skill：none/);
    assert.ok(r.message.includes('scripts/hooks/skill-flow/skill-map.json'), '訊息必須指向對照表');
    assert.ok(!r.message.includes(paths.implement), '訊息不列 SKILL.md 位置（#385）');
    assert.ok(r.message.includes(TEMPLATE_PATH));
  });

  test(`enforce=${enforce}：skill 名稱不在表裡，${enforce ? '擋下' : '只記錄'}並回傳 skill 名稱`, () => {
    const r = decide('skill：make-it-up\n票號：#305');
    assert.equal(r.action, blocked);
    assert.equal(r.reason, 'unknown-skill');
    assert.match(r.message, /make-it-up/);
    assert.ok(r.message.includes('implement'), '訊息列出所有 skill 的名稱（#385）');
    assert.ok(!r.message.includes(paths.tdd));
  });

  test(`enforce=${enforce}：none 加理由放行，沒有理由${enforce ? '擋下' : '只記錄'}`, () => {
    assert.equal(decide('skill：none，查單一檔案的行數').action, 'allow');
    assert.equal(decide('skill：none\n理由：只讀一個設定值').action, 'allow');
    for (const bad of ['skill：none', 'skill：none，', 'skill：none —', 'skill：none\n理由：']) {
      const r = decide(bad);
      assert.equal(r.action, blocked, bad);
      assert.equal(r.reason, 'none-without-reason');
    }
  });

  test(`enforce=${enforce}：實作派工沒有票號，${enforce ? '擋下' : '只記錄'}`, () => {
    for (const skill of ['implement', 'implement-spec']) {
      const r = decide(`skill：${skill}\nSKILL.md：${paths[skill]}\n完成條件：測試通過`);
      assert.equal(r.action, blocked);
      assert.equal(r.reason, 'missing-ticket');
    }
    assert.equal(decide(`skill：implement\nSKILL.md：${paths.implement}\n票號：305`).action, blocked, '票號必須是 #<n>');
    assert.equal(decide(`skill：research\nSKILL.md：${paths.research}`).action, 'allow', '非實作派工不必有票號');
  });

  test(`enforce=${enforce}：高風險類別且起點不是完整流程，${enforce ? '擋下' : '只記錄'}`, () => {
    for (const category of HIGH) {
      for (const start of ['起點：小改動', '起點：直接實作', null]) {
        const r = decide(implementPrompt([`類別：${category}`, start].filter(Boolean).join('\n')));
        assert.equal(r.action, blocked, `${category} ${start}`);
        assert.equal(r.reason, 'high-risk-not-full-flow');
      }
      assert.equal(decide(implementPrompt(`類別：${category}\n起點：完整流程`)).action, 'allow');
    }
    assert.equal(decide(implementPrompt('類別：金流、法律\n起點：小改動')).reason, 'high-risk-not-full-flow');
    assert.equal(decide(implementPrompt('類別：無\n起點：小改動')).action, 'allow', '非高風險類別得從小改動開始');
  });

  test(`enforce=${enforce}：寫了 skill 沒寫位置，${enforce ? '擋下' : '只記錄'}`, () => {
    const r = decide('skill：implement\n票號：#305');
    assert.equal(r.action, blocked);
    assert.equal(r.reason, 'missing-skill');
  });
}
const HIGH = ['金流', '契約', '法律', '資料遷移'];

test('欄位解析：全形冒號、skill 前綴、多個 skill、ticket 英文標籤', () => {
  const p = parseDispatch('Skill: mattpocock-skills:implement, tdd\nticket: #12\n類別: 契約、金流\n起點：完整流程');
  assert.deepEqual(p.skills, ['implement', 'tdd']);
  assert.equal(p.ticket, 12);
  assert.deepEqual(p.categories, ['金流', '契約']);
  assert.equal(p.start, 'full');
  assert.equal(parseDispatch('隨便寫').skills.length, 0);
});

test('範本含停下並回報主控這一條，且照範本填的指令放行', () => {
  const template = fs.readFileSync(path.join(repoRoot, TEMPLATE_PATH), 'utf8');
  assert.match(template, /超過小改動門檻時停下並回報主控/);
  assert.match(template, /3 個檔案與 50 行/);
  const filled = template
    .match(/```text\n([\s\S]*?)```/)[1]
    .replace('<對照表的 skill 名稱>', 'implement')
    .replace('<對照表查到的位置>', paths.implement)
    .replace('#<n>', '#305')
    .replace(/<金流[^>]*>/, '無')
    .replace(/<完整流程[^>]*>/, '小改動')
    .replace(/<可查證的條件>/, '測試通過');
  assert.equal(evaluateDispatch(agentEvent(filled), withEnforce(true), { home }).action, 'allow');
});

test('非 Agent 與 Task 的工具、沒有 prompt 的事件一律放行', () => {
  const map = withEnforce(true);
  assert.equal(evaluateDispatch({ tool_name: 'Bash', tool_input: { command: 'ls' } }, map, { home }).action, 'allow');
  assert.equal(evaluateDispatch({ tool_name: 'Agent', tool_input: {} }, map, { home }).action, 'allow');
  assert.equal(evaluateDispatch(agentEvent('x'), null, { home }).action, 'allow');
});

test('commit 進 repo 的對照表 enforce 是 true', () => {
  assert.equal(loadMap().enforce, true);
});

// CLI 與指派紀錄

function runGate(event, { enforce, logDir }) {
  const mapFile = path.join(logDir, 'map.json');
  fs.writeFileSync(mapFile, JSON.stringify(withEnforce(enforce)));
  return spawnSync('node', [GATE], {
    input: JSON.stringify(event),
    encoding: 'utf8',
    env: { ...process.env, SKILL_FLOW_HOME: home, SKILL_FLOW_MAP: mapFile, SKILL_FLOW_LOG_DIR: logDir },
  });
}

for (const enforce of [true, false]) {
  test(`enforce=${enforce}：CLI 結束碼與決策紀錄`, () => {
    const logDir = tmp('log');
    const bad = runGate(agentEvent('沒有寫 skill 的派工'), { enforce, logDir });
    assert.equal(bad.status, enforce ? 2 : 0);
    assert.equal(/對照表/.test(bad.stderr), enforce);
    const [d] = readJsonl(path.join(logDir, 's1.decisions.jsonl'));
    assert.equal(d.reason, 'no-skill');
    assert.equal(d.action, enforce ? 'block' : 'warn');
    assert.ok(!fs.existsSync(path.join(logDir, 'assignments.jsonl')), '沒有 skill 的派工不寫指派');
    if (enforce) {
      // 被擋下的派工不產生工人，所以不寫指派
      assert.equal(runGate(agentEvent('skill：implement\n票號：#9'), { enforce, logDir }).status, 2);
      assert.ok(!fs.existsSync(path.join(logDir, 'assignments.jsonl')));
    }
  });
}

test('none 加理由放行時，由程式在決策紀錄與指派紀錄各留一筆', () => {
  const logDir = tmp('log');
  const r = runGate(agentEvent('skill：none，只查一個檔案的行數\n完成條件：回報行數', { agent_id: 'ag0' }), { enforce: true, logDir });
  assert.equal(r.status, 0);
  const [d] = readJsonl(path.join(logDir, 's1.decisions.jsonl'));
  assert.equal(d.reason, 'none-with-reason');
  assert.equal(d.action, 'allow');
  assert.equal(d.none_reason, '只查一個檔案的行數');
  const [a] = readJsonl(path.join(logDir, 'assignments.jsonl'));
  assert.equal(a.skill, 'none');
  assert.equal(a.none_reason, '只查一個檔案的行數');
});

test('指派紀錄：派工寫入，SubagentStart 綁定 agent_id，findAssignment 查得到，且不含提示全文', () => {
  const logDir = tmp('log');
  const secret = '機密的完成條件全文';
  const prompt = `${implementPrompt('起點：小改動')}\n${secret}`;
  assert.equal(runGate(agentEvent(prompt), { enforce: false, logDir }).status, 0);
  const file = path.join(logDir, 'assignments.jsonl');
  const [a] = readJsonl(file);
  assert.equal(a.type, 'assignment');
  assert.equal(a.skill, 'implement');
  assert.equal(a.source, 305);
  assert.equal(a.start, 'small');
  assert.equal(a.session_id, 's1');
  assert.ok(a.assignment_id);
  assert.ok(!fs.readFileSync(file, 'utf8').includes(secret));

  assert.equal(findAssignment(logDir, { agentId: 'w1' }), null, '綁定前查不到');
  const mark = spawnSync('node', [MARK], {
    input: JSON.stringify({ session_id: 's1', hook_event_name: 'SubagentStart', agent_id: 'w1', agent_type: 'general-purpose' }),
    encoding: 'utf8',
    env: { ...process.env, SKILL_FLOW_LOG_DIR: logDir },
  });
  assert.equal(mark.status, 0);
  assert.deepEqual(findAssignment(logDir, { agentId: 'w1' }), {
    assignment_id: a.assignment_id,
    skill: 'implement',
    skills: ['implement'],
    source: 305,
    start: 'small',
    category: [],
    none_reason: null,
  });
  assert.equal(findAssignment(logDir, { agentId: 'w2' }), null);
  assert.equal(bindAssignment(logDir, { agentId: 'w2', sessionId: 's1' }), null, '沒有未綁定的指派');
});

test('兩個派工依先後綁定給兩個工人', () => {
  const logDir = tmp('log');
  runGate(agentEvent(implementPrompt().replace('#305', '#1')), { enforce: false, logDir });
  runGate(agentEvent(implementPrompt().replace('#305', '#2')), { enforce: false, logDir });
  bindAssignment(logDir, { agentId: 'a', sessionId: 's1' });
  bindAssignment(logDir, { agentId: 'b', sessionId: 's1' });
  assert.equal(findAssignment(logDir, { agentId: 'a' }).source, 1);
  assert.equal(findAssignment(logDir, { agentId: 'b' }).source, 2);
});

test('hook 自身出錯：放行並留一筆錯誤紀錄（指派紀錄無法寫入）', () => {
  const logDir = tmp('log');
  fs.mkdirSync(path.join(logDir, 'assignments.jsonl'));
  const r = runGate(agentEvent(implementPrompt(), { agent_id: 'x' }), { enforce: true, logDir });
  assert.equal(r.status, 0);
  const [e] = readJsonl(path.join(logDir, 'errors.jsonl'));
  assert.equal(e.type, 'error');
  assert.equal(e.hook, 'dispatch-gate');
  assert.equal(e.agent_id, 'x');
});

test('對照表讀不到、輸入不是 JSON：放行並留錯誤紀錄', () => {
  const logDir = tmp('log');
  const env = { ...process.env, SKILL_FLOW_LOG_DIR: logDir, SKILL_FLOW_MAP: path.join(logDir, 'missing.json') };
  for (const input of ['not json', JSON.stringify(agentEvent('x'))]) {
    assert.equal(spawnSync('node', [GATE], { input, encoding: 'utf8', env }).status, 0);
  }
  assert.equal(readJsonl(path.join(logDir, 'errors.jsonl')).length, 2);
});

test('綁定出錯不影響 SubagentStart：mark-worker 仍放行', () => {
  const logDir = tmp('log');
  fs.mkdirSync(path.join(logDir, 'assignments.jsonl'));
  const r = spawnSync('node', [MARK], {
    input: JSON.stringify({ session_id: 's1', agent_id: 'w1' }),
    encoding: 'utf8',
    env: { ...process.env, SKILL_FLOW_LOG_DIR: logDir },
  });
  assert.equal(r.status, 0);
});
