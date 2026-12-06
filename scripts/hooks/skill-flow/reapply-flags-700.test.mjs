// #700 的測試：旗標名單（對照表的 flagSkills）與重套指令（reapply-flags.mjs）。
// 縫一：真實指令跑在假家目錄上（SKILL_FLOW_HOME 指向暫存目錄），檢查輸出、檔案內容與結束碼。
// 縫二：對照表與 package.json 的一致性。
// 指令不寫紀錄。測試仍設定 SKILL_FLOW_LOG_DIR 指向暫存目錄，保證不寫進 repo 的 .claude/skill-flow-loads/。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadMap } from './lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../../..');
const SCRIPT = path.join(here, 'reapply-flags.mjs');
const map = loadMap();

const EXPECTED_15 = [
  'ask-matt', 'grill-with-docs', 'wayfinder', 'to-spec', 'to-tickets', 'implement', 'implement-spec', 'retro',
  'triage', 'improve-codebase-architecture', 'to-questionnaire', 'handoff', 'wait-what', 'grill-me', 'teach',
];

const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `skill-flow-${name}-`));

/** 在假家目錄放某個外掛版本的某個 skill。回傳 SKILL.md 路徑。 */
function plant(home, { version = '1.3.1', category = 'engineering', skill, text, market = 'some-market' }) {
  const dir = path.join(home, '.claude/plugins/cache', market, 'mattpocock-skills', version, 'skills', category, skill);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'SKILL.md');
  fs.writeFileSync(file, text);
  return file;
}

const flagged = (name, extra = '') =>
  `---\nname: ${name}\ndescription: "說明 ${name}"\ndisable-model-invocation: true\n${extra}---\n\n# ${name}\n\n內文有一行 disable-model-invocation: true 不能動。\n`;
const clean = (name) => `---\nname: ${name}\ndescription: "說明 ${name}"\n---\n\n# ${name}\n\n內文有一行 disable-model-invocation: true 不能動。\n`;

/** 在假家目錄放全部 15 個有旗標的 skill，另放 setup-matt-pocock-skills 與 in-progress 資料夾。 */
function plantAll(home, version = '1.3.1') {
  const files = {};
  for (const skill of EXPECTED_15) files[skill] = plant(home, { version, skill, text: flagged(skill) });
  files.setup = plant(home, { version, skill: 'setup-matt-pocock-skills', text: flagged('setup-matt-pocock-skills') });
  files.inProgress = plant(home, { version, category: 'in-progress', skill: 'claude-handoff', text: flagged('claude-handoff') });
  const readme = path.join(home, '.claude/plugins/cache/some-market/mattpocock-skills', version, 'skills/in-progress/README.md');
  fs.writeFileSync(readme, '# in-progress\n\ndisable-model-invocation: true\n');
  files.readme = readme;
  return files;
}

function run(home, args = [], extraEnv = {}) {
  const logDir = tmp('log');
  const r = spawnSync('node', [SCRIPT, ...args], {
    encoding: 'utf8',
    env: { ...process.env, SKILL_FLOW_HOME: home, SKILL_FLOW_LOG_DIR: logDir, ...extraEnv },
  });
  assert.deepEqual(fs.readdirSync(logDir), [], '指令不寫紀錄');
  return { status: r.status, out: r.stdout, err: r.stderr };
}

const read = (f) => fs.readFileSync(f);
/** frontmatter 內是否還有旗標行（內文同樣的字不算）。 */
const hasFlag = (f) => /^---\n(?:(?!---\n)[^\n]*\n)*?disable-model-invocation: true\n/.test(read(f).toString());
const itemLines = (out) => out.split('\n').filter((l) => l.includes('：') && !l.startsWith('合計'));

test('對照表：頂層欄位 flagSkills 是 15 個不重複的名稱，不含 setup-matt-pocock-skills', () => {
  assert.ok(Array.isArray(map.flagSkills));
  assert.equal(map.flagSkills.length, 15);
  assert.equal(new Set(map.flagSkills).size, 15);
  assert.deepEqual([...map.flagSkills].sort(), [...EXPECTED_15].sort());
  assert.ok(!map.flagSkills.includes('setup-matt-pocock-skills'));
});

test('package.json：重套指令登記為 npm script，指向 reapply-flags.mjs', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
  assert.match(pkg.scripts['skill-flow:reapply-flags'], /scripts\/hooks\/skill-flow\/reapply-flags\.mjs/);
  assert.ok(fs.existsSync(SCRIPT));
});

test('重套：15 個旗標行被拿掉，其餘每個位元組不變', () => {
  const home = tmp('home');
  const files = plantAll(home);
  const before = Object.fromEntries(EXPECTED_15.map((s) => [s, read(files[s]).toString('latin1')]));
  const r = run(home);
  assert.equal(r.status, 0);
  for (const s of EXPECTED_15) {
    const expected = before[s].replace('disable-model-invocation: true\n---\n', '---\n');
    assert.notEqual(expected, before[s]);
    assert.equal(read(files[s]).toString('latin1'), expected, s);
  }
});

test('名單外不被改動：setup-matt-pocock-skills、in-progress 的 skill 與 README 逐位元組相同', () => {
  const home = tmp('home');
  const files = plantAll(home);
  const keep = ['setup', 'inProgress', 'readme'];
  const before = Object.fromEntries(keep.map((k) => [k, read(files[k])]));
  const r = run(home);
  assert.equal(r.status, 0);
  for (const k of keep) assert.deepEqual(read(files[k]), before[k], k);
  assert.doesNotMatch(r.out, /setup-matt-pocock-skills/);
});

test('只刪 frontmatter 內的旗標：內文同樣的行、CRLF 換行、BOM 與非 UTF-8 位元組都保留', () => {
  const home = tmp('home');
  const crlf = plant(home, { skill: 'to-spec', text: '---\r\nname: to-spec\r\ndisable-model-invocation: true\r\n---\r\n\r\n內文\r\n' });
  const bom = plant(home, { skill: 'retro', text: '﻿---\nname: retro\ndisable-model-invocation: true\n---\n正文\n' });
  const raw = path.join(home, '.claude/plugins/cache/some-market/mattpocock-skills/1.3.1/skills/engineering/triage/SKILL.md');
  fs.mkdirSync(path.dirname(raw), { recursive: true });
  fs.writeFileSync(raw, Buffer.concat([Buffer.from('---\nname: triage\ndisable-model-invocation: true\n---\n'), Buffer.from([0xff, 0xfe, 0x0a])]));
  const r = run(home);
  assert.equal(r.status, 0);
  assert.equal(read(crlf).toString('latin1'), Buffer.from('---\r\nname: to-spec\r\n---\r\n\r\n內文\r\n').toString('latin1'));
  assert.equal(read(bom).toString('utf8'), '﻿---\nname: retro\n---\n正文\n');
  assert.deepEqual(read(raw), Buffer.concat([Buffer.from('---\nname: triage\n---\n'), Buffer.from([0xff, 0xfe, 0x0a])]));
});

test('沒有旗標的檔案不寫入，重複執行的結果相同', () => {
  const home = tmp('home');
  const files = plantAll(home);
  const first = run(home);
  assert.equal(first.status, 0);
  const contents = Object.fromEntries(EXPECTED_15.map((s) => [s, read(files[s])]));
  const old = new Date(2000, 0, 1);
  for (const s of EXPECTED_15) fs.utimesSync(files[s], old, old);
  const second = run(home);
  assert.equal(second.status, 0);
  for (const s of EXPECTED_15) {
    assert.equal(fs.statSync(files[s]).mtimeMs, old.getTime(), `${s} 沒有被寫入`);
    assert.deepEqual(read(files[s]), contents[s]);
  }
  assert.notDeepEqual(first.out, second.out, '第一次是已拿掉，第二次是本來就沒有');
  assert.match(second.out, /本來就沒有/);
  assert.doesNotMatch(itemLines(second.out).join('\n'), /已拿掉/);
});

test('多個外掛版本並存：每個版本都處理，每個版本分別列出', () => {
  const home = tmp('home');
  const v1 = plantAll(home, '1.3.1');
  const v2 = plantAll(home, '1.4.0');
  const r = run(home);
  assert.equal(r.status, 0);
  for (const s of EXPECTED_15) {
    assert.equal(hasFlag(v1[s]), false, `${s} 1.3.1`);
    assert.equal(hasFlag(v2[s]), false, `${s} 1.4.0`);
  }
  assert.match(r.out, /1\.3\.1/);
  assert.match(r.out, /1\.4\.0/);
});

test('逐個 skill 列出三種結果：已拿掉、本來就沒有、找不到', () => {
  const home = tmp('home');
  plant(home, { skill: 'to-spec', text: flagged('to-spec') });
  plant(home, { skill: 'to-tickets', text: clean('to-tickets') });
  const r = run(home);
  assert.equal(r.status, 0);
  assert.match(r.out.split('\n').find((l) => /\bto-spec\b/.test(l)), /已拿掉/);
  assert.match(r.out.split('\n').find((l) => /\bto-tickets\b/.test(l)), /本來就沒有/);
  for (const s of EXPECTED_15.filter((n) => n !== 'to-spec' && n !== 'to-tickets')) {
    assert.match(r.out.split('\n').find((l) => new RegExp(`(?<![\\w-])${s}(?![\\w-])`).test(l)) ?? '', /找不到/, s);
  }
});

test('外掛目錄不存在：不報錯，15 個都列為找不到，結束碼 0', () => {
  const r = run(tmp('home'));
  assert.equal(r.status, 0);
  assert.equal((r.out.match(/找不到/g) ?? []).length >= 15, true);
});

test('旗標值不是 true：不處理，檔案不變', () => {
  const home = tmp('home');
  const texts = {
    'to-spec': '---\nname: to-spec\ndisable-model-invocation: false\n---\n內文\n',
    retro: '---\nname: retro\ndisable-model-invocation: "true"\n---\n內文\n',
    triage: '---\nname: triage\ndisable-model-invocation:\n---\n內文\n',
  };
  const files = Object.fromEntries(Object.entries(texts).map(([s, t]) => [s, plant(home, { skill: s, text: t })]));
  const r = run(home);
  assert.equal(r.status, 0);
  for (const [s, t] of Object.entries(texts)) assert.equal(read(files[s]).toString(), t, s);
  assert.doesNotMatch(r.out.split('\n').find((l) => /\bto-spec\b/.test(l)), /已拿掉/);
});

test('frontmatter 缺結尾 ---：不修改該檔，列為錯誤，其他檔案照常處理', () => {
  const home = tmp('home');
  const bad = '---\nname: to-spec\ndisable-model-invocation: true\n\n# 沒有結尾\n';
  const badFile = plant(home, { skill: 'to-spec', text: bad });
  const good = plant(home, { skill: 'retro', text: flagged('retro') });
  const r = run(home);
  assert.notEqual(r.status, 0, '有錯誤時結束碼不是 0');
  assert.equal(read(badFile).toString(), bad);
  assert.equal(hasFlag(good), false);
  assert.match(r.out.split('\n').find((l) => /\bto-spec\b/.test(l)), /錯誤/);
  assert.match(r.out, /缺少結尾/);
});

test('檔案讀不到：列為錯誤，結束碼 2，其他檔案照常處理（#699）', (t) => {
  if (process.getuid?.() === 0) return t.skip('root 讀得到 000 的檔案');
  const home = tmp('home');
  const badFile = plant(home, { skill: 'to-spec', text: flagged('to-spec') });
  const good = plant(home, { skill: 'retro', text: flagged('retro') });
  fs.chmodSync(badFile, 0o000);
  t.after(() => fs.chmodSync(badFile, 0o644));
  const r = run(home);
  assert.equal(r.status, 2);
  assert.match(r.out.split('\n').find((l) => /\bto-spec\b/.test(l)), /錯誤/);
  assert.equal(hasFlag(good), false);
});

test('--check：不修改任何檔案，有旗標時結束碼 1，列出仍有旗標的 skill 與版本', () => {
  const home = tmp('home');
  const files = plantAll(home);
  const before = Object.fromEntries(Object.entries(files).map(([k, f]) => [k, read(f)]));
  const r = run(home, ['--check']);
  assert.equal(r.status, 1);
  for (const [k, f] of Object.entries(files)) assert.deepEqual(read(f), before[k], k);
  for (const s of EXPECTED_15) assert.match(r.out, new RegExp(`(?<![\\w-])${s}(?![\\w-])`), s);
  assert.match(r.out, /1\.3\.1/);
  assert.doesNotMatch(r.out, /已拿掉/);
});

test('--check：全部乾淨時結束碼 0，不修改檔案', () => {
  const home = tmp('home');
  const files = plantAll(home);
  assert.equal(run(home).status, 0);
  const before = Object.fromEntries(EXPECTED_15.map((s) => [s, read(files[s])]));
  const r = run(home, ['--check']);
  assert.equal(r.status, 0);
  for (const s of EXPECTED_15) assert.deepEqual(read(files[s]), before[s]);
});

test('--check：外掛目錄不存在時結束碼 0', () => {
  assert.equal(run(tmp('home'), ['--check']).status, 0);
});

test('--check：多版本中只有一個版本有旗標時結束碼 1', () => {
  const home = tmp('home');
  plantAll(home, '1.3.1');
  plant(home, { version: '1.4.0', skill: 'to-spec', text: flagged('to-spec') });
  run(home);
  plant(home, { version: '1.5.0', skill: 'handoff', category: 'productivity', text: flagged('handoff') });
  const r = run(home, ['--check']);
  assert.equal(r.status, 1);
  const flaggedLines = r.out.split('\n').filter((l) => l.includes('仍有旗標') && !l.startsWith('合計'));
  assert.equal(flaggedLines.length, 1);
  assert.match(flaggedLines[0], /handoff/);
  assert.match(flaggedLines[0], /1\.5\.0/);
});

test('不認得的參數：結束碼 2，不修改檔案', () => {
  const home = tmp('home');
  const f = plant(home, { skill: 'to-spec', text: flagged('to-spec') });
  const before = read(f);
  const r = run(home, ['--bogus']);
  assert.equal(r.status, 2);
  assert.deepEqual(read(f), before);
});

test('跑完測試後，repo 內的 .claude/skill-flow-loads/ 沒有新檔案', () => {
  const dir = path.join(repoRoot, '.claude/skill-flow-loads');
  const tracked = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
  run(tmp('home'));
  const after = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
  assert.deepEqual(after, tracked);
});
