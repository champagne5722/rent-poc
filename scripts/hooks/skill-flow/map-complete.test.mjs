// #304 的單元測試：對照表補全、位置檢查、開場警告。用固定事件樣本，不啟動 Claude Code。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { decideDispatch, loadMap, resolveSkillMd } from './lib.mjs';
import { buildWarning, checkLocations, MAX_CONTEXT_CHARS } from './session-start-check.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../../..');
const map = loadMap();
const byName = new Map(map.skills.map((e) => [e.name, e]));

const REQUIRED_STAGES = {
  wayfinder: '立地圖、關票',
  'deep-research': '市場事實',
  research: '法規事實',
  think: '套框架',
  jtbd: '套框架',
  'blue-ocean': '套框架',
  bmc: '套框架',
  'product-brainstorming': '對打收斂',
  grilling: '定案',
  'grill-with-docs': '定案',
  'to-spec': '轉規格',
  'to-tickets': '拆票',
  implement: '實作',
  'implement-spec': '實作',
  pr: '開 PR',
  'code-review': '審查',
  retro: '回顧',
  handoff: '交接',
};
const REQUIRED_OTHERS = ['domain-modeling', 'tdd', 'diagnosing-bugs', 'diagram-design', 'backoffice-ui', 'impeccable'];

/** 建假的家目錄與專案根目錄，依對照表每個樣式放一個 SKILL.md。version 取代樣式裡的版本號層。 */
function makeFiles({ skip = [], version = '1.3.1' } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-home-'));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-root-'));
  for (const e of map.skills) {
    if (skip.includes(e.name)) continue;
    const parts = e.skillMd.split('/');
    // mattpocock-skills 與 diagram-design 的樣式有版本號層，其餘的 `*` 填固定名稱。
    const fixed = parts.map((p, i) => (p === '*' ? (parts[i - 1] === 'mattpocock-skills' || parts[i - 1] === 'diagram-design' ? version : 'x1') : p));
    const file = e.skillMd.startsWith('~/') ? path.join(home, ...fixed.slice(1)) : path.join(root, ...fixed);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `# ${e.name}\n`);
    if (e.wrapperMd) {
      fs.mkdirSync(path.dirname(path.join(root, e.wrapperMd)), { recursive: true });
      fs.writeFileSync(path.join(root, e.wrapperMd), `# wrapper ${e.name}\n`);
    }
  }
  return { home, root };
}

test('三種對應齊全：情境、產出物、位置，涵蓋規格列的所有 skill 與階段', () => {
  for (const [name, stage] of Object.entries(REQUIRED_STAGES)) {
    const e = byName.get(name);
    assert.ok(e, `對照表缺少 ${name}`);
    assert.equal(e.stage, stage, `${name} 的階段`);
  }
  for (const name of REQUIRED_OTHERS) assert.ok(byName.get(name), `對照表缺少 ${name}`);
  for (const e of map.skills) {
    assert.ok(e.scenario, `${e.name} 缺情境`);
    assert.ok(e.skillMd, `${e.name} 缺位置`);
    assert.ok(Array.isArray(e.triggers) && e.triggers.length > 0, `${e.name} 缺 triggers`);
    for (const t of e.triggers) assert.doesNotThrow(() => new RegExp(t, 'i'), `${e.name} 的 trigger 不是合法正則：${t}`);
    assert.ok(!/\d+\.\d+\.\d+/.test(e.skillMd), `${e.name} 的位置不得寫死版本號`);
  }
  assert.deepEqual(
    [...new Set(map.skills.filter((e) => e.stage).map((e) => e.runIn))].sort(),
    ['CI', '主對話', '子代理', '工作對話', '工作對話當協調者'].sort(),
  );
});

test('每種產出物只有一個負責的 skill，且沒有重複', () => {
  const names = map.artifacts.map((a) => a.name);
  assert.equal(new Set(names).size, names.length, '產出物名稱重複');
  assert.equal(new Set(map.skills.map((e) => e.name)).size, map.skills.length, 'skill 名稱重複');
  for (const a of map.artifacts) assert.ok(byName.has(a.owner), `${a.name} 的負責 skill ${a.owner} 不在對照表`);
  for (const e of map.skills) {
    const owned = map.artifacts.filter((a) => a.owner === e.name);
    if (e.artifact) {
      assert.equal(owned.filter((a) => a.name === e.artifact).length, 1, `${e.name} 的產出物 ${e.artifact} 必須在 artifacts 登記一次`);
    } else {
      assert.equal(owned.length, 0, `${e.name} 沒有 artifact 欄位卻負責產出物`);
    }
  }
  for (const a of map.artifacts) assert.equal(byName.get(a.owner).artifact, a.name, `${a.name} 與負責 skill 的 artifact 欄位不一致`);
});

test('受保護檔案清單有七類加 #391 的三類，且負責者唯一、存在', () => {
  assert.deepEqual(
    map.protectedFiles.map((p) => p.name),
    ['GLOSSARY.md', 'ADR', '畫面檔', 'DESIGN.md', 'PRODUCT.md', '圖的來源檔', '圖的匯出檔', 'AGENTS.md', 'skill-flow workflow 檔', '對照表'],
  );
  const owners = {
    'GLOSSARY.md': 'domain-modeling',
    ADR: 'domain-modeling',
    畫面檔: 'backoffice-ui',
    'DESIGN.md': 'impeccable',
    'PRODUCT.md': 'impeccable',
    圖的來源檔: 'diagram-design',
    圖的匯出檔: 'diagram-design',
    'AGENTS.md': 'writing-for-agents',
    'skill-flow workflow 檔': 'implement',
    對照表: 'implement',
  };
  for (const p of map.protectedFiles) {
    assert.equal(p.owner, owners[p.name]);
    assert.ok(byName.has(p.owner));
    for (const o of p.alsoOwners ?? []) assert.ok(byName.has(o), `${p.name} 的 alsoOwners ${o} 不在對照表`);
    assert.ok(Array.isArray(p.globs) && p.globs.length > 0);
  }
  const allGlobs = map.protectedFiles.flatMap((p) => p.globs);
  assert.equal(new Set(allGlobs).size, allGlobs.length, '同一個樣式不得出現在兩類');
});

test('wraps 指的 skill 都在對照表內', () => {
  for (const e of map.skills) for (const w of e.wraps ?? []) assert.ok(byName.has(w), `${e.name} 包裝的 ${w} 不在對照表`);
  assert.deepEqual(byName.get('grill-with-docs').wraps, ['grilling', 'domain-modeling']);
  assert.deepEqual(byName.get('implement').wraps, ['tdd', 'code-review']);
});

test('位置檢查：全部找得到時沒有缺少項目', () => {
  const { home, root } = makeFiles();
  assert.deepEqual(checkLocations(map, { home, root }), { missing: [] });
});

test('位置檢查：有位置找不到時逐一列出，包裝 skill 所指的原檔也檢查', () => {
  const { home, root } = makeFiles({ skip: ['tdd', 'eli5'] });
  const { missing } = checkLocations(map, { home, root });
  const keys = missing.map((m) => `${m.via ?? '-'}>${m.skill}`).sort();
  assert.deepEqual(keys, ['->eli5','->tdd', 'implement>tdd', 'implement-spec>tdd'].sort());
  for (const m of missing) assert.ok(m.pattern);
});

test('外掛升版時位置樣式仍找得到 SKILL.md', () => {
  for (const version of ['1.3.1', '1.4.0', '2.0.0-beta.1', '10.0.0']) {
    const { home, root } = makeFiles({ version });
    assert.deepEqual(checkLocations(map, { home, root }), { missing: [] }, `版本 ${version}`);
  }
  // 兩個版本並存時，兩個都找得到，呼叫端取排序最後一個
  const { home, root } = makeFiles({ version: '1.3.1' });
  const newer = path.join(home, '.claude/plugins/cache/claude-plugins-official/mattpocock-skills/1.4.0/skills/engineering/tdd');
  fs.mkdirSync(newer, { recursive: true });
  fs.writeFileSync(path.join(newer, 'SKILL.md'), '# tdd\n');
  assert.equal(resolveSkillMd(byName.get('tdd').skillMd, home, root).length, 2);
});

test('新增或改名 skill 只改對照表：閘門與檢查的程式不必改', () => {
  const extended = structuredClone(map);
  extended.skills.push({
    name: 'brand-new',
    scenario: '新 skill 的情境',
    artifact: null,
    triggers: ['brand-new'],
    skillMd: '~/.claude/skills/brand-new/SKILL.md',
  });
  const { home, root } = makeFiles();
  assert.deepEqual(checkLocations(extended, { home, root }).missing.map((m) => m.skill), ['brand-new']);
  fs.mkdirSync(path.join(home, '.claude/skills/brand-new'), { recursive: true });
  fs.writeFileSync(path.join(home, '.claude/skills/brand-new/SKILL.md'), '# brand-new\n');
  assert.deepEqual(checkLocations(extended, { home, root }).missing, []);
  const event = { tool_name: 'Agent', tool_input: { prompt: '用 brand-new 做事' } };
  assert.equal(decideDispatch(event, extended, { home }).reason, 'missing-skill');
  // 改名：換 name 與位置樣式，閘門照新名稱判斷
  const renamed = structuredClone(extended);
  renamed.skills.find((e) => e.name === 'brand-new').name = 'brand-newer';
  renamed.skills.find((e) => e.name === 'brand-newer').triggers = ['brand-newer'];
  assert.equal(decideDispatch({ tool_name: 'Agent', tool_input: { prompt: '用 brand-newer 做事' } }, renamed, { home }).skill, 'brand-newer');
});

test('警告文字不超過開場內容欄位上限，且要求主控轉述', () => {
  const many = Array.from({ length: 500 }, (_, i) => ({ skill: `skill-${i}`, pattern: `~/.claude/plugins/cache/*/some-plugin/*/skills/*/skill-${i}/SKILL.md`, via: null }));
  const text = buildWarning(many);
  assert.ok(text.length <= MAX_CONTEXT_CHARS);
  assert.ok(MAX_CONTEXT_CHARS < 10000);
  assert.match(text, /第一則回覆/);
  assert.match(text, /另有 \d+ 項未列出/);
  assert.match(buildWarning([many[0]]), /skill-0：找不到/);
});

const runCheck = (event, env) => spawnSync('node', [path.join(here, 'session-start-check.mjs')], { input: typeof event === 'string' ? event : JSON.stringify(event), encoding: 'utf8', env: { ...process.env, ...env } });

for (const enforce of [true, false]) {
  test(`enforce=${enforce}：開場檢查在位置找不到時輸出警告，結束碼 0`, () => {
    const { home, root } = makeFiles({ skip: ['grilling'] });
    const logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-log-'));
    const mapFile = path.join(logDir, 'map.json');
    fs.writeFileSync(mapFile, JSON.stringify({ ...map, enforce }));
    const run = runCheck({ session_id: 's1', hook_event_name: 'SessionStart', source: 'startup' }, { SKILL_FLOW_HOME: home, SKILL_FLOW_ROOT: root, SKILL_FLOW_MAP: mapFile, SKILL_FLOW_LOG_DIR: logDir });
    assert.equal(run.status, 0);
    const out = JSON.parse(run.stdout);
    assert.equal(out.hookSpecificOutput.hookEventName, 'SessionStart');
    const ctx = out.hookSpecificOutput.additionalContext;
    assert.match(ctx, /第一則回覆/);
    assert.match(ctx, /grilling：找不到/);
    assert.match(ctx, /（grill-with-docs 包裝的原檔）/);
    assert.ok(ctx.length <= 10000);
    const rec = JSON.parse(fs.readFileSync(path.join(logDir, 's1.decisions.jsonl'), 'utf8').trim());
    assert.equal(rec.type, 'location-check');
    assert.ok(rec.missing.some((m) => m.skill === 'grilling'));
  });

  test(`enforce=${enforce}：全部找得到時沒有警告，也不記錄`, () => {
    const { home, root } = makeFiles();
    const logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-log-'));
    const mapFile = path.join(logDir, 'map.json');
    fs.writeFileSync(mapFile, JSON.stringify({ ...map, enforce }));
    const run = runCheck({ session_id: 's2', hook_event_name: 'SessionStart' }, { SKILL_FLOW_HOME: home, SKILL_FLOW_ROOT: root, SKILL_FLOW_MAP: mapFile, SKILL_FLOW_LOG_DIR: logDir });
    assert.equal(run.status, 0);
    // 沒有位置警告。開場內容只有流程第一步卡（#573）。
    assert.ok(!run.stdout.includes('[skill-flow 警告]'));
    assert.equal(fs.existsSync(path.join(logDir, 's2.decisions.jsonl')), false);
  });

  test(`enforce=${enforce}：補全後的對照表，派工閘門照 enforce 擋下或只記錄`, () => {
    const { home } = makeFiles();
    const full = { ...map, enforce };
    const result = decideDispatch({ tool_name: 'Agent', tool_input: { prompt: '請用 grilling 把這個決策定案' } }, full, { home });
    assert.equal(result.action, enforce ? 'block' : 'warn');
    assert.equal(result.skill, 'grilling');
    const ok = decideDispatch(
      { tool_name: 'Agent', tool_input: { prompt: `用 grilling 定案。SKILL.md：${resolveSkillMd(byName.get('grilling').skillMd, home).at(-1)}` } },
      full,
      { home },
    );
    assert.equal(ok.action, 'allow');
  });
}

test('開場檢查出錯一律放行並留錯誤紀錄：壞輸入、對照表壞掉、對照表不存在', () => {
  const logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-log-'));
  const env = { SKILL_FLOW_LOG_DIR: logDir };
  assert.equal(runCheck('not json', env).status, 0);
  const bad = path.join(logDir, 'bad.json');
  fs.writeFileSync(bad, '{"skills": 3}');
  assert.equal(runCheck({ session_id: 's3' }, { ...env, SKILL_FLOW_MAP: bad }).status, 0);
  assert.equal(runCheck({ session_id: 's3' }, { ...env, SKILL_FLOW_MAP: path.join(logDir, 'nope.json') }).status, 0);
  const errors = fs.readFileSync(path.join(logDir, 'errors.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(errors.length, 3);
  assert.ok(errors.every((r) => r.type === 'error' && r.hook === 'session-start-check'));
});

test('開場檢查在內部例外時放行並留錯誤紀錄（對照表的 skillMd 不是字串）', () => {
  const logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-log-'));
  const mapFile = path.join(logDir, 'weird.json');
  fs.writeFileSync(mapFile, JSON.stringify({ enforce: false, skills: [{ name: 'x', skillMd: 42 }] }));
  const run = runCheck({ session_id: 's4' }, { SKILL_FLOW_LOG_DIR: logDir, SKILL_FLOW_MAP: mapFile });
  assert.equal(run.status, 0);
  assert.equal(run.stdout, '');
  const rec = JSON.parse(fs.readFileSync(path.join(logDir, 'errors.jsonl'), 'utf8').trim());
  assert.equal(rec.hook, 'session-start-check');
});

test('settings 有 SessionStart 項目，找不到腳本時放行，且既有項目仍在', () => {
  const settings = JSON.parse(fs.readFileSync(path.join(repoRoot, '.claude/settings.json'), 'utf8'));
  const entry = settings.hooks.SessionStart.find((e) => e.hooks.some((h) => h.command.includes('session-start-check.mjs')));
  assert.ok(entry);
  const command = entry.hooks[0].command;
  assert.match(command, /\|\| exit 0/);
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-empty-'));
  const run = spawnSync('sh', ['-c', command], { input: '{}', encoding: 'utf8', env: { ...process.env, CLAUDE_PROJECT_DIR: empty }, cwd: empty });
  assert.equal(run.status, 0);
  const pre = settings.hooks.PreToolUse.flatMap((e) => e.hooks.map((h) => h.command));
  assert.ok(pre.some((c) => c.includes('guard-heavy.sh')));
  assert.ok(pre.some((c) => c.includes('dispatch-gate.mjs')));
});

test('triggers 保守：一般派工與常見路徑不會誤判，列出的每個 skill 都有對應的明確說法才觸發', () => {
  const home = os.homedir();
  const ordinary = [
    '查 #302 的內容並回報',
    '讀 rent-poc-notes/top-controller-handoff.md 然後接手',
    '修正 src/app/cases/page.tsx 的型別錯誤，跑 npm test',
    '查 research/foo 分支的 diff',
    '用 vitest 補 contract 的測試，接著合併 PR',
    '整理 GLOSSARY.md 與 ADR 的現況給我看',
    '這個決策已經定案，繼續下一步',
    '想一下 think about it 與 pr 的差別',
  ];
  for (const prompt of ordinary) {
    const result = decideDispatch({ tool_name: 'Agent', tool_input: { prompt } }, map, { home });
    assert.equal(result.action, 'allow', `誤判：${prompt}（${result.skill}）`);
  }
  // 每個 skill 至少有一種說法能觸發
  const sample = { think: 'strategy-frameworks:think', research: '去查法規', pr: '幫我開 PR', retro: '跑 retro', handoff: '寫交接', 'diagram-design': '畫圖' };
  for (const [name, prompt] of Object.entries(sample)) {
    assert.equal(decideDispatch({ tool_name: 'Agent', tool_input: { prompt } }, map, { home: fs.mkdtempSync(path.join(os.tmpdir(), 'h-')) }).skill, name);
  }
});

test('這台機器上對照表的每個位置都找得到 SKILL.md（CI 沒有這些外掛，略過）', { skip: process.env.CI ? 'CI 沒有本機外掛' : false }, () => {
  const { missing } = checkLocations(map, { home: os.homedir(), root: repoRoot });
  assert.deepEqual(missing, []);
});
