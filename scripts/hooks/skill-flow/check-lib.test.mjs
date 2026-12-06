// #662 的測試：檢查的共用基礎。示範用的檢查只存在這個測試裡，對照表沒有實際的檢查。
// 紀錄一律寫進暫存目錄（SKILL_FLOW_LOG_DIR）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkStatus, GithubUnavailable, runCheck } from './check-lib.mjs';
import { computeStats } from './gate-stats.mjs';
import { appendRecord, decisionLogPath, errorLogPath, loadLogPath } from './lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const REAL_MAP = JSON.parse(fs.readFileSync(path.join(here, 'skill-map.json'), 'utf8'));

const setup = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-662-'));
  return { dir, env: { ...process.env, SKILL_FLOW_LOG_DIR: dir } };
};
const readJsonl = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const mapWith = (status, enforce = true) => ({ ...REAL_MAP, enforce, checks: status ? { 'DEMO-01': { status } } : {} });

/** 示範用的檢查：回覆含「秘密內容」就違規。取自假的操作，不是實際的檢查。 */
const demo = {
  id: 'DEMO-01',
  evaluate: (event) =>
    String(event.last_assistant_message ?? '').includes('秘密內容')
      ? { violation: true, reason: 'demo-violation', message: '示範檢查擋下：缺少證明。補上證明後重做。' }
      : { violation: false, reason: 'demo-ok' },
};
const event = (extra = {}) => ({ session_id: 's1', hook_event_name: 'Stop', last_assistant_message: '這裡有秘密內容', ...extra });

test('對照表的 checks 欄位存在，沒登記的檢查預設是只記錄', () => {
  assert.equal(typeof REAL_MAP.checks, 'object');
  for (const [id, c] of Object.entries(REAL_MAP.checks)) assert.ok(['log-only', 'block'].includes(c.status), id);
  assert.equal(REAL_MAP.checks['DEMO-01'], undefined);
  assert.equal(checkStatus(REAL_MAP, 'NOPE-01'), 'log-only');
  assert.equal(checkStatus(mapWith('block'), 'DEMO-01'), 'block');
  assert.equal(checkStatus(mapWith('log-only'), 'DEMO-01'), 'log-only');
  assert.equal(checkStatus(mapWith('garbage'), 'DEMO-01'), 'log-only');
});

test('狀態是「擋下」且 enforce 是 true：違規時擋下，訊息寫出缺什麼與怎麼補', async () => {
  const { env } = setup();
  const r = await runCheck(demo, event(), mapWith('block'), { env });
  assert.equal(r.action, 'block');
  assert.equal(r.reason, 'demo-violation');
  assert.match(r.message, /缺少證明/);
});

test('狀態是「只記錄」：同樣的違規放行並留紀錄', async () => {
  const { dir, env } = setup();
  const r = await runCheck(demo, event(), mapWith('log-only'), { env });
  assert.equal(r.action, 'warn');
  const recs = readJsonl(decisionLogPath(dir, 's1'));
  assert.equal(recs.length, 1);
  assert.equal(recs[0].check, 'DEMO-01');
  assert.equal(recs[0].status, 'log-only');
  assert.equal(recs[0].action, 'warn');
  assert.equal(recs[0].reason, 'demo-violation');
});

test('新檢查沒在對照表登記時預設只記錄', async () => {
  const { env } = setup();
  assert.equal((await runCheck(demo, event(), mapWith(null), { env })).action, 'warn');
});

test('enforce 是 false：狀態是「擋下」也只記錄', async () => {
  const { env } = setup();
  assert.equal((await runCheck(demo, event(), mapWith('block', false), { env })).action, 'warn');
});

test('沒違規：放行並留 allow 紀錄', async () => {
  const { dir, env } = setup();
  const r = await runCheck(demo, event({ last_assistant_message: '乾淨' }), mapWith('block'), { env });
  assert.equal(r.action, 'allow');
  assert.equal(readJsonl(decisionLogPath(dir, 's1'))[0].action, 'allow');
});

test('紀錄含檢查編號與原因代號，不含提示、回覆與留言的內容', async () => {
  const { dir, env } = setup();
  await runCheck(demo, event({ prompt: '使用者提示全文', tool_input: { body: '留言全文' } }), mapWith('block'), { env });
  const raw = fs.readFileSync(decisionLogPath(dir, 's1'), 'utf8');
  for (const s of ['秘密內容', '使用者提示全文', '留言全文', '缺少證明']) assert.ok(!raw.includes(s), s);
  const rec = JSON.parse(raw);
  assert.equal(rec.type, 'check:DEMO-01');
  assert.equal(rec.check, 'DEMO-01');
  assert.equal(rec.reason, 'demo-violation');
});

test('檢查自己出錯：放行，留 check-error 與 errors.jsonl', async () => {
  const { dir, env } = setup();
  const bad = { id: 'DEMO-01', evaluate: () => { throw new Error('壞了'); } };
  const r = await runCheck(bad, event(), mapWith('block'), { env });
  assert.equal(r.action, 'note');
  assert.equal(r.reason, 'check-error');
  assert.equal(readJsonl(decisionLogPath(dir, 's1'))[0].reason, 'check-error');
  assert.equal(readJsonl(errorLogPath(dir)).length, 1);
});

test('檢查逾時：放行，留 check-timeout', async () => {
  const { dir, env } = setup();
  const slow = { id: 'DEMO-01', evaluate: () => new Promise(() => {}) };
  const r = await runCheck(slow, event(), mapWith('block'), { env, timeoutMs: 20 });
  assert.equal(r.action, 'note');
  assert.equal(r.reason, 'check-timeout');
  assert.equal(readJsonl(decisionLogPath(dir, 's1'))[0].reason, 'check-timeout');
});

test('查不到 GitHub：放行，留 github-unavailable', async () => {
  const { dir, env } = setup();
  const gh = { id: 'DEMO-01', evaluate: async () => { throw new GithubUnavailable(); } };
  const r = await runCheck(gh, event(), mapWith('block'), { env });
  assert.equal(r.action, 'note');
  assert.equal(r.reason, 'github-unavailable');
  assert.equal(readJsonl(decisionLogPath(dir, 's1'))[0].reason, 'github-unavailable');
});

test('子代理不借用主控的載入紀錄', async () => {
  const { dir, env } = setup();
  appendRecord(loadLogPath(dir, 's1'), { type: 'load', skill: 'grilling', agent_id: null });
  const needsSkill = {
    id: 'DEMO-01',
    evaluate: (_e, ctx) => (ctx.hasLoaded('grilling') ? { violation: false, reason: 'loaded' } : { violation: true, reason: 'skill-not-loaded', message: '先載入 grilling。' }),
  };
  assert.equal((await runCheck(needsSkill, event(), mapWith('block'), { env })).action, 'allow');
  const sub = await runCheck(needsSkill, event({ agent_id: 'a1', agent_type: 'general-purpose' }), mapWith('block'), { env });
  assert.equal(sub.action, 'block');
});

test('統計指令算得出每道新檢查擋下與放行的次數', async () => {
  const { dir, env } = setup();
  await runCheck(demo, event(), mapWith('block'), { env });
  await runCheck(demo, event(), mapWith('block'), { env });
  await runCheck(demo, event({ last_assistant_message: '乾淨' }), mapWith('block'), { env });
  await runCheck(demo, event(), mapWith('log-only'), { env });
  const stats = computeStats([dir]);
  assert.deepEqual(stats.gates['check:DEMO-01'], { block: 2, warn: 1, allow: 1, note: 0, total: 4 });
  const row = stats.groups.find((g) => g.gate === 'check:DEMO-01' && g.reason === 'demo-violation');
  assert.equal(row.block, 2);
});
