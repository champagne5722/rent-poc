// #319 的測試：由程式把 SKILL.md 全文交給工人。SKILL.md 全是自己編的假檔案，紀錄一律寫進暫存目錄。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { recordAssignment } from './dispatch-rules.mjs';
import { hasLoadedBy } from './artifact-gate-lib.mjs';
import { CONTEXT_LIMIT, buildDelivery } from './skill-deliver.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const MARK = path.join(here, 'mark-worker.mjs');
const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `skill-flow-${name}-`));
const readJsonl = (file) => fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));

function fixture(skillTexts) {
  const home = tmp('home');
  const logDir = tmp('log');
  const entries = [];
  for (const [name, text] of Object.entries(skillTexts)) {
    if (text !== null) {
      const dir = path.join(home, 'skills', name);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'SKILL.md'), text);
    }
    entries.push({ name, scenario: 's', artifact: 'a', triggers: [name], skillMd: `~/skills/${name}/SKILL.md` });
  }
  const mapFile = path.join(tmp('map'), 'skill-map.json');
  fs.writeFileSync(mapFile, JSON.stringify({ enforce: false, skills: entries }));
  const env = { SKILL_FLOW_LOG_DIR: logDir, SKILL_FLOW_HOME: home, SKILL_FLOW_MAP: mapFile, SKILL_FLOW_ROOT: home };
  return { home, logDir, env, map: { skills: entries } };
}
const assign = (logDir, skills) => recordAssignment(logDir, { session_id: 's1', tool_input: { description: 'd' } }, { skills, none: false, noneReason: null, ticket: 1, categories: [], start: 'full' });
const start = (env, extra = {}) =>
  spawnSync('node', [MARK], { input: JSON.stringify({ session_id: 's1', hook_event_name: 'SubagentStart', agent_id: 'w1', agent_type: 'general-purpose', ...extra }), encoding: 'utf8', env: { ...process.env, ...env } });

test('未超過上限：工人收到 SKILL.md 全文，有起訖標記，並寫一筆程式交付的載入紀錄', () => {
  const body = '# 假 skill\n步驟一\n步驟二\n';
  const f = fixture({ alpha: body });
  assign(f.logDir, ['alpha']);
  const r = start(f.env);
  assert.equal(r.status, 0);
  const out = JSON.parse(r.stdout);
  assert.equal(out.hookSpecificOutput.hookEventName, 'SubagentStart');
  const ctx = out.hookSpecificOutput.additionalContext;
  assert.ok(ctx.includes(body));
  assert.ok(ctx.includes('程式交付開始：alpha') && ctx.includes('程式交付結束：alpha'));
  assert.ok(ctx.indexOf('程式交付開始') < ctx.indexOf(body) && ctx.indexOf(body) < ctx.indexOf('程式交付結束'));
  assert.ok(ctx.length <= CONTEXT_LIMIT);
  const [load] = readJsonl(path.join(f.logDir, 's1.jsonl'));
  assert.equal(load.type, 'load');
  assert.equal(load.skill, 'alpha');
  assert.equal(load.via, 'hook-inject');
  assert.equal(load.delivered_by, 'program');
  assert.equal(load.agent_id, 'w1');
  assert.ok(hasLoadedBy(f.logDir, { session_id: 's1', agent_id: 'w1' }, 'alpha'), '閘門認得這筆載入');
  assert.ok(!hasLoadedBy(f.logDir, { session_id: 's1' }, 'alpha'), '主控不能借工人的載入');
});

test('超過上限：只給位置與先讀的要求，不交付全文，也不寫載入紀錄', () => {
  const big = `開頭\n${'長'.repeat(CONTEXT_LIMIT)}\n結尾`;
  const f = fixture({ big });
  assign(f.logDir, ['big']);
  const r = start(f.env);
  assert.equal(r.status, 0);
  const ctx = JSON.parse(r.stdout).hookSpecificOutput.additionalContext;
  assert.ok(!ctx.includes('長長長'));
  assert.ok(!ctx.includes('程式交付開始'));
  assert.ok(ctx.includes(path.join(f.home, 'skills', 'big', 'SKILL.md')) && ctx.includes('必須先讀'));
  assert.ok(!fs.existsSync(path.join(f.logDir, 's1.jsonl')));
  assert.equal(readJsonl(path.join(f.logDir, 'skill-deliveries.jsonl'))[0].outcome, 'too-large');
});

test('含起訖標記後超過上限的邊界：全文剛好 10,000 字元也退回位置', () => {
  const f = fixture({ edge: 'x'.repeat(CONTEXT_LIMIT) });
  const { context, results } = buildDelivery({ skills: ['edge'], map: f.map, home: f.home, root: f.home });
  assert.equal(results[0].outcome, 'too-large');
  assert.ok(!context.includes('xxxx'));
});

test('SKILL.md 找不到：不輸出內容，不擋，記一筆 not-found', () => {
  const f = fixture({ ghost: null });
  assign(f.logDir, ['ghost']);
  const r = start(f.env);
  assert.equal(r.status, 0);
  assert.equal(r.stdout, '');
  assert.equal(readJsonl(path.join(f.logDir, 'skill-deliveries.jsonl'))[0].outcome, 'not-found');
  assert.ok(!fs.existsSync(path.join(f.logDir, 's1.jsonl')));
});

test('多個 skill：放得下的交付全文，放不下的給位置', () => {
  const f = fixture({ a: 'A'.repeat(6000), b: 'B'.repeat(6000) });
  const { context, results } = buildDelivery({ skills: ['a', 'b'], map: f.map, home: f.home, root: f.home });
  assert.deepEqual(results.map((x) => x.outcome), ['delivered', 'too-large']);
  assert.ok(context.length <= CONTEXT_LIMIT);
  assert.ok(!context.includes('BBBB'));
});

test('沒有 skill：的派工（skill：none 或沒有指派）不輸出任何內容', () => {
  const f = fixture({ alpha: 'x' });
  assert.equal(start(f.env).stdout, '', '沒有指派');
  recordAssignment(f.logDir, { session_id: 's1', tool_input: {} }, { skills: [], none: true, noneReason: '查行數', ticket: null, categories: [], start: null });
  assert.equal(start(f.env).stdout, '', 'none');
});

test('出錯一律放行：對照表壞掉時結束碼 0、沒有輸出、留錯誤紀錄，且紀錄不含 SKILL.md 內文', () => {
  const secret = '機密的 SKILL 內文';
  const f = fixture({ alpha: secret });
  assign(f.logDir, ['alpha']);
  fs.writeFileSync(f.env.SKILL_FLOW_MAP, '{壞掉');
  const r = start(f.env);
  assert.equal(r.status, 0);
  assert.equal(r.stdout, '');
  const errors = readJsonl(path.join(f.logDir, 'errors.jsonl'));
  assert.equal(errors[0].hook, 'skill-deliver');
  for (const file of fs.readdirSync(f.logDir)) {
    if (fs.statSync(path.join(f.logDir, file)).isFile()) assert.ok(!fs.readFileSync(path.join(f.logDir, file), 'utf8').includes(secret), file);
  }
});

test('交付紀錄不含 SKILL.md 內文', () => {
  const secret = '另一段機密內文';
  const f = fixture({ alpha: secret });
  assign(f.logDir, ['alpha']);
  start(f.env);
  assert.ok(!fs.readFileSync(path.join(f.logDir, 'skill-deliveries.jsonl'), 'utf8').includes(secret));
  assert.ok(!fs.readFileSync(path.join(f.logDir, 's1.jsonl'), 'utf8').includes(secret));
});

test('交付不受 enforce 控制：enforce 為 false 與 true 都交付；既有的標記與綁定照舊', () => {
  const f = fixture({ alpha: '內文' });
  for (const enforce of [false, true]) {
    fs.writeFileSync(f.env.SKILL_FLOW_MAP, JSON.stringify({ enforce, skills: f.map.skills }));
    fs.rmSync(f.logDir, { recursive: true, force: true });
    assign(f.logDir, ['alpha']);
    const r = start(f.env);
    assert.ok(JSON.parse(r.stdout).hookSpecificOutput.additionalContext.includes('內文'));
    assert.ok(fs.existsSync(path.join(f.logDir, 'roles')), '工人標記仍寫入');
    assert.ok(readJsonl(path.join(f.logDir, 'assignments.jsonl')).some((x) => x.type === 'assignment-bound'));
  }
});

test('commit 進 dev 的 enforce 仍是 false，settings.json 沿用既有的 SubagentStart 項目', () => {
  const root = path.resolve(here, '../../..');
  assert.equal(JSON.parse(fs.readFileSync(path.join(here, 'skill-map.json'), 'utf8')).enforce, false);
  const settings = JSON.parse(fs.readFileSync(path.join(root, '.claude', 'settings.json'), 'utf8'));
  assert.ok(settings.hooks.SubagentStart.some((e) => e.hooks.some((h) => h.command.includes('mark-worker.mjs'))));
});
