// #314 的單元測試：派工分工與巢狀 skill 規則。用固定事件樣本，紀錄一律寫進暫存目錄。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { markWorker } from './artifact-gate-lib.mjs';
import { classifyReportLocation, dispatchSource, EXECUTORS, evaluateDispatchRoles, executorsOf, MAIN_ONLY_MESSAGE_HINT, mainOnlySkills, parseReportLocation } from './dispatch-roles.mjs';
import { loadMap, MESSAGE_MAX } from './lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const GATE = path.join(here, 'dispatch-gate.mjs');
const TEMPLATE = path.join(here, 'dispatch-template.md');

const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `skill-flow-${name}-`));
const readJsonl = (file) => fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const withEnforce = (enforce) => ({ ...loadMap(), enforce });

/** 建一個假家目錄，替對照表裡以 ~ 開頭的每個 skill 放一份 SKILL.md。專案內的 skill 由 SKILL_FLOW_ROOT 指向的假根目錄放。 */
function makeFiles() {
  const home = tmp('home');
  const root = tmp('root');
  const paths = {};
  for (const e of loadMap().skills) {
    const home_ = e.skillMd.startsWith('~/');
    const file = home_ ? path.join(home, e.skillMd.slice(2).replace(/\*/g, 'x')) : path.join(root, e.skillMd.replace(/\*/g, 'x'));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `# ${e.name}\n`);
    paths[e.name] = file;
  }
  return { home, root, paths };
}

const { home, root, paths } = makeFiles();
process.env.SKILL_FLOW_ROOT = root;

const agentEvent = (prompt, extra = {}) => ({
  session_id: 's1',
  hook_event_name: 'PreToolUse',
  tool_name: 'Agent',
  tool_input: { description: '工作', prompt },
  ...extra,
});
const prompt = (skill, extra = '') => [`skill：${skill}`, `SKILL.md：${paths[skill]}`, '票號：#314', '完成條件：回報', extra].filter(Boolean).join('\n');

/** 三種派工來源：主控（沒有標記、沒有 agent_id）、工作對話（有 session 標記）、子代理（事件有 agent_id）。 */
function makeSources() {
  const logDir = tmp('log');
  markWorker(logDir, { sessionId: 'worker-session', source: 'session' });
  return {
    logDir,
    controller: agentEvent('x', { session_id: 'main-session' }),
    worker: agentEvent('x', { session_id: 'worker-session' }),
    subagent: agentEvent('x', { session_id: 'main-session', agent_id: 'agent-1' }),
  };
}
const SOURCES = ['controller', 'worker', 'subagent'];
const dispatchFrom = (src, source, p, map) => {
  const event = { ...src[source], tool_input: { description: '工作', prompt: p } };
  return { event, result: evaluateDispatchRoles(event, map, { home, logDir: src.logDir }) };
};

test('對照表標記每個 skill 的執行者，值只能是主對話、工作對話、子代理、CI', () => {
  const map = loadMap();
  for (const e of map.skills) {
    const ex = executorsOf(e);
    assert.ok(ex.length > 0, `${e.name} 沒有標記執行者`);
    for (const x of ex) assert.ok(EXECUTORS.includes(x), `${e.name} 的執行者 ${x} 不合法`);
  }
  assert.deepEqual(executorsOf({ runIn: '工作對話當協調者' }), ['工作對話']);
  assert.deepEqual(executorsOf({ runIn: '主對話或子代理' }), ['主對話', '子代理']);
  assert.deepEqual(executorsOf({}), []);
  assert.deepEqual(executorsOf(null), []);
});

test('只能在主對話執行的 skill：立地圖與關票、對打收斂、定案、交接、帶使用者做只有使用者能做的步驟', () => {
  assert.deepEqual(
    mainOnlySkills(loadMap()).sort(),
    ['grill-with-docs', 'grilling', 'handoff', 'product-brainstorming', 'wayfinder', 'wizard'].sort(),
  );
});

test('派工來源：沒有標記是主控，有標記是工作對話，有 agent_id 是子代理', () => {
  const src = makeSources();
  assert.equal(dispatchSource(src.logDir, src.controller), 'controller');
  assert.equal(dispatchSource(src.logDir, src.worker), 'worker');
  assert.equal(dispatchSource(src.logDir, src.subagent), 'subagent');
  assert.equal(dispatchSource(src.logDir, null), 'controller');
  assert.equal(dispatchSource(src.logDir, {}), 'controller');
});

for (const enforce of [true, false]) {
  const blocked = enforce ? 'block' : 'warn';
  const map = withEnforce(enforce);
  const src = makeSources();

  for (const source of SOURCES) {
    test(`enforce=${enforce}，來源 ${source}：正常的實作派工放行，並標出來源`, () => {
      const { result } = dispatchFrom(src, source, prompt('implement'), map);
      assert.equal(result.action, 'allow');
      assert.equal(result.source, source);
    });

    test(`enforce=${enforce}，來源 ${source}：派出的指令同樣經過閘門，沒寫 skill ${enforce ? '擋下' : '只記錄'}`, () => {
      const { result } = dispatchFrom(src, source, '查一下內容', map);
      assert.equal(result.action, blocked);
      assert.equal(result.reason, 'no-skill');
      assert.equal(result.source, source);
    });

    for (const skill of ['wayfinder', 'product-brainstorming', 'grilling', 'grill-with-docs']) {
      test(`enforce=${enforce}，來源 ${source}：派工指名 ${skill}，${enforce ? '擋下' : '只記錄'}並要求留在主對話`, () => {
        const { result } = dispatchFrom(src, source, prompt(skill), map);
        assert.equal(result.action, blocked);
        assert.equal(result.reason, 'main-conversation-only');
        assert.equal(result.skill, skill);
        assert.equal(result.source, source);
        assert.match(result.message, /留在主對話/);
        assert.ok(result.message.includes(MAIN_ONLY_MESSAGE_HINT));
        assert.ok(result.message.includes(paths[skill]), '訊息必須含這個 skill 的 SKILL.md 位置');
        assert.ok(!result.message.includes(paths.implement), '訊息不列整份對照表（#385）');
      });
    }

    test(`enforce=${enforce}，來源 ${source}：多個 skill 其中一個只能在主對話，${enforce ? '擋下' : '只記錄'}`, () => {
      const p = ['skill：implement，grilling', `SKILL.md：${paths.implement} ${paths.grilling}`, '票號：#314'].join('\n');
      const { result } = dispatchFrom(src, source, p, map);
      assert.equal(result.action, blocked);
      assert.equal(result.skill, 'grilling');
    });

    for (const skill of ['research', 'deep-research']) {
      test(`enforce=${enforce}，來源 ${source}：${skill} 沒寫報告位置，${enforce ? '擋下' : '只記錄'}`, () => {
        const { result } = dispatchFrom(src, source, prompt(skill), map);
        assert.equal(result.action, blocked);
        assert.equal(result.reason, 'missing-report-location');
        assert.equal(result.skill, skill);
        assert.match(result.message, /報告位置/);
      });
    }
  }

  test(`enforce=${enforce}：調研的報告位置在 docs/research/ 下的相對路徑時放行（#629）`, () => {
    const s = makeSources();
    for (const good of ['報告位置：docs/research/market.md', '報告位置：docs/research/phase1/legal.md', '- 報告位置: docs/research/a.md']) {
      assert.equal(dispatchFrom(s, 'controller', prompt('research', good), map).result.action, 'allow', good);
    }
    assert.equal(dispatchFrom(s, 'worker', prompt('deep-research', 'report：docs/research/x.md'), map).result.action, 'allow');
  });

  // 四種擋下的寫法，各一個案例（#629）。訊息必須寫出正確的寫法，且不超過 MESSAGE_MAX。
  const BAD_LOCATIONS = [
    ['絕對路徑', '報告位置：/shared/notes/market.md', /絕對路徑/],
    ['家目錄開頭的路徑', '報告位置：~/notes/market.md', /家目錄/],
    ['其他資料夾的路徑', '報告位置：docs/handover/market.md', /其他資料夾/],
    ['其他資料夾的路徑（只有檔名）', '報告位置：report.md', /其他資料夾/],
    ['其他資料夾的路徑（用 .. 跳出）', '報告位置：docs/research/../handover/a.md', /其他資料夾/],
    ['佔位文字', '報告位置：<docs/research/ 下的相對路徑>', /佔位/],
  ];
  for (const [label, line, kindRe] of BAD_LOCATIONS) {
    for (const source of SOURCES) {
      test(`enforce=${enforce}，來源 ${source}：報告位置是${label}，${enforce ? '擋下' : '只記錄'}並寫出正確的寫法`, () => {
        const { result } = dispatchFrom(src, source, prompt('research', line), map);
        assert.equal(result.action, blocked, line);
        assert.equal(result.reason, 'invalid-report-location', line);
        assert.equal(result.skill, 'research');
        assert.match(result.message, kindRe);
        assert.ok(result.message.includes('docs/research/'), '訊息必須寫出正確的寫法');
        assert.ok(result.message.length <= MESSAGE_MAX);
      });
    }
  }

  test(`enforce=${enforce}：不是調研的 skill 不要求報告位置`, () => {
    const s = makeSources();
    for (const skill of ['jtbd', 'to-spec', 'pr', 'retro']) {
      assert.equal(dispatchFrom(s, 'controller', prompt(skill), map).result.action, 'allow', skill);
    }
  });

  test(`enforce=${enforce}：skill：none 加理由不受角色規則影響，其他工具一律放行`, () => {
    const s = makeSources();
    assert.equal(dispatchFrom(s, 'worker', 'skill：none，只讀一個設定值', map).result.action, 'allow');
    const bash = { tool_name: 'Bash', tool_input: { command: 'skill：wayfinder' }, session_id: 's1' };
    assert.equal(evaluateDispatchRoles(bash, map, { home, logDir: s.logDir }).action, 'allow');
    assert.equal(evaluateDispatchRoles(agentEvent(prompt('wayfinder')), null, { home, logDir: s.logDir }).action, 'allow');
  });
}

test('parseReportLocation：取出報告位置，沒有時回傳 null', () => {
  assert.equal(parseReportLocation('報告位置：docs/research/a.md'), 'docs/research/a.md');
  assert.equal(parseReportLocation('- 報告位置: docs/research/a.md'), 'docs/research/a.md');
  assert.equal(parseReportLocation('Report：docs/research/a.md'), 'docs/research/a.md');
  assert.equal(parseReportLocation('完成條件：把報告寫到 /a/b.md'), null);
  assert.equal(parseReportLocation('報告位置：'), null);
});

test('classifyReportLocation：五種結果（#629）', () => {
  assert.equal(classifyReportLocation('docs/research/a.md'), 'ok');
  assert.equal(classifyReportLocation('docs/research/x/y.md'), 'ok');
  assert.equal(classifyReportLocation('/a/b.md'), 'absolute');
  assert.equal(classifyReportLocation('~/a.md'), 'home');
  assert.equal(classifyReportLocation('<路徑>'), 'placeholder');
  assert.equal(classifyReportLocation('docs/research/'), 'other-folder');
  assert.equal(classifyReportLocation('docs/research/../a.md'), 'other-folder');
  assert.equal(classifyReportLocation('docs/other/a.md'), 'other-folder');
  assert.equal(classifyReportLocation('report.md'), 'other-folder');
});

test('派工指令範本含「問題寫在回報裡送回主控」與報告位置', () => {
  const text = fs.readFileSync(TEMPLATE, 'utf8');
  assert.ok(text.includes('問題寫在回報裡送回主控'));
  assert.ok(text.includes('報告位置'));
  assert.ok(text.includes('主對話'));
});

test('派工指令範本：報告位置寫 docs/research/ 的相對路徑，不提共用筆記；handoff 只在主對話執行，主控得啟動（#629、#702）', () => {
  const text = fs.readFileSync(TEMPLATE, 'utf8');
  assert.ok(text.includes('docs/research/'));
  assert.ok(!text.includes('共用筆記'));
  assert.ok(text.includes('`handoff` 只在主對話執行，主控得啟動，用途限四種情況'));
  assert.ok(!text.includes('使用者啟動'));
  assert.ok(!text.includes('交接必須留在主對話'));
  const mainLine = text.split('\n').find((l) => l.includes('必須留在主對話'));
  assert.ok(mainLine && !mainLine.includes('handoff'), '留在主對話的那一行不再列 handoff');
});

test('對照表的 handoff：沒有啟動者欄位，runIn 是主對話，產出位置是系統的暫存目錄，情境是 Matt 的四種情況（#629、#702）', () => {
  const e = loadMap().skills.find((x) => x.name === 'handoff');
  assert.equal(e.runIn, '主對話');
  assert.equal(e.outputLocation, '系統的暫存目錄');
  assert.ok(!('startedBy' in e), 'handoff 不該有 startedBy');
  assert.ok(!/使用者下指令/.test(e.scenario), '情境不寫使用者下指令');
  for (const s of ['換工具', '換目錄或換 repo', '交給同事', '做到一半分出旁支']) assert.ok(e.scenario.includes(s), s);
  for (const other of loadMap().skills) {
    assert.equal(other.startedBy, undefined, `${other.name} 不該有 startedBy`);
  }
});

test('只能在主對話執行的清單仍是六項，不增減（#702）', () => {
  assert.deepEqual([...mainOnlySkills(loadMap())].sort(), ['grill-with-docs', 'grilling', 'handoff', 'product-brainstorming', 'wayfinder', 'wizard']);
});

for (const enforce of [true, false]) {
  test(`enforce=${enforce}：派工指名 handoff 被擋下，訊息寫「只能在主對話執行」，不含「使用者啟動」（#629、#702）`, () => {
    const src = makeSources();
    const { result } = dispatchFrom(src, 'controller', prompt('handoff'), withEnforce(enforce));
    assert.equal(result.action, enforce ? 'block' : 'warn');
    assert.equal(result.reason, 'main-conversation-only');
    assert.match(result.message, /只能在主對話執行/);
    assert.ok(!result.message.includes('使用者啟動'));
  });
}

test('CLI：寫入決策紀錄時含派工來源，且結束碼符合 enforce', () => {
  for (const enforce of [true, false]) {
    for (const source of SOURCES) {
      const logDir = tmp('cli');
      markWorker(logDir, { sessionId: 'worker-session', source: 'session' });
      const mapFile = path.join(logDir, 'map.json');
      fs.writeFileSync(mapFile, JSON.stringify(withEnforce(enforce)));
      const sessionId = source === 'worker' ? 'worker-session' : 'main-session';
      const event = agentEvent(prompt('wayfinder'), { session_id: sessionId, ...(source === 'subagent' ? { agent_id: 'agent-9', agent_type: 'general-purpose' } : {}) });
      const run = spawnSync('node', [GATE], {
        input: JSON.stringify(event),
        encoding: 'utf8',
        env: { ...process.env, SKILL_FLOW_HOME: home, SKILL_FLOW_MAP: mapFile, SKILL_FLOW_LOG_DIR: logDir },
      });
      assert.equal(run.status, enforce ? 2 : 0, `${enforce} ${source}`);
      assert.equal(enforce ? /留在主對話/.test(run.stderr) : run.stderr === '', true);
      const rec = readJsonl(path.join(logDir, `${sessionId}.decisions.jsonl`)).at(-1);
      assert.equal(rec.reason, 'main-conversation-only');
      assert.equal(rec.source, source);
      assert.equal(rec.action, enforce ? 'block' : 'warn');
      assert.ok(!JSON.stringify(rec).includes('完成條件'), '紀錄不得含提示全文');
    }
  }
});

test('hook 自身出錯、讀不到資料時放行並留錯誤紀錄', () => {
  const logDir = tmp('err');
  const badMap = path.join(logDir, 'map.json');
  // skills 陣列內有 null，會讓判斷丟出例外
  fs.writeFileSync(badMap, JSON.stringify({ enforce: true, skills: [null] }));
  const env = { ...process.env, SKILL_FLOW_HOME: home, SKILL_FLOW_MAP: badMap, SKILL_FLOW_LOG_DIR: logDir };
  const throwing = spawnSync('node', [GATE], { input: JSON.stringify(agentEvent(prompt('wayfinder'))), encoding: 'utf8', env });
  assert.equal(throwing.status, 0);
  const empty = spawnSync('node', [GATE], { input: '', encoding: 'utf8', env });
  assert.equal(empty.status, 0);
  const missingMap = spawnSync('node', [GATE], {
    input: JSON.stringify(agentEvent(prompt('wayfinder'))),
    encoding: 'utf8',
    env: { ...env, SKILL_FLOW_MAP: path.join(logDir, 'nope.json') },
  });
  assert.equal(missingMap.status, 0);
  const errors = readJsonl(path.join(logDir, 'errors.jsonl'));
  assert.equal(errors.length, 3);
  for (const e of errors) {
    assert.equal(e.type, 'error');
    assert.equal(e.hook, 'dispatch-gate');
    assert.ok(e.message);
    assert.ok(Array.isArray(e.event_keys));
    assert.ok(!JSON.stringify(e).includes('完成條件'), '紀錄不得含提示全文');
  }
});

test('commit 進 repo 的對照表 enforce 是 true，research 與 deep-research 要求報告位置', () => {
  const map = loadMap();
  assert.equal(map.enforce, true);
  for (const e of map.skills) assert.equal(e.reportRequired === true, ['research', 'deep-research'].includes(e.name), e.name);
});
