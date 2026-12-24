// #1365 擋下會整批蓋掉後台元件與設定的 shadcn 指令，並只准固定的版本（S2-11）。
// 判斷表在 shadcn-kit-1365.mjs，每一格一個案例。這裡逐格驗證，再驗證票的驗收條件、閘門接線與 [skip-flow]。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { FS, ROOT, TABLE, verdict } from './shadcn-kit-1365.mjs';
import { checkShadcn } from './shadcn-guard.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const run = (row) => {
  const [, command, , , opts = {}] = row;
  return verdict(command, { cwd: opts.cwd ?? ROOT, fsx: FS[opts.fs ?? 'ok'] });
};
const kindOf = (r) => (r.kind === 'block' ? 'block' : r.kind);
const rows = (prefix) => TABLE.filter((r) => r[0].startsWith(prefix));

for (const row of TABLE) {
  const [id, command, expected, reason] = row;
  test(`判斷表 ${id}：${expected === 'block' ? '擋下' : expected === 'allow' ? '接受' : '不處理'} ${command.replace(/\n/g, '⏎').slice(0, 70)}`, () => {
    const r = run(row);
    assert.equal(kindOf(r), expected, `${id} 預期 ${expected}，實際 ${r.kind} ${r.reason ?? ''}\n${r.message ?? ''}`);
    if (expected === 'block' && reason) {
      const reasons = [r.reason, ...(r.message ?? '').match(/shadcn-[a-z-]+/g) ?? []];
      assert.ok(reasons.includes(reason) || r.reason === reason, `${id} 預期原因 ${reason}，實際 ${r.reason}`);
    }
  });
}

test('驗收 1：init、apply、add 帶 --overwrite（含短寫）或 --all（含短寫）被擋下，訊息寫得出原因與該用的做法', () => {
  const cmds = ['npx --no-install shadcn init', 'npx --no-install shadcn apply abc', 'npx --no-install shadcn add button --overwrite', 'npx --no-install shadcn add button -o', 'npx --no-install shadcn add --all', 'npx --no-install shadcn add -a', 'npx --no-install shadcn add button -yo'];
  for (const c of cmds) {
    const r = verdict(c);
    assert.equal(r.kind, 'block', c);
    assert.match(r.message, /S2-11/);
    assert.match(r.message, /npx --no-install shadcn add <元件> --dry-run/, '訊息要有可以照抄的指令');
    assert.match(r.message, /\[skip-flow\]/, '訊息要寫放行方式');
  }
  assert.match(verdict('npx --no-install shadcn init').message, /init.*改寫設定或整批覆蓋/);
  assert.match(verdict('npx --no-install shadcn add button -o').message, /覆蓋已經調好的元件/);
  assert.match(verdict('npx --no-install shadcn add -a').message, /一次裝上全部元件/);
});

test('驗收 2：執行的不是固定版本被擋下（shadcn@latest、沒寫版本又不在專案內）', () => {
  assert.equal(verdict('npx shadcn@latest add button').kind, 'block');
  assert.equal(verdict('npx shadcn add button', { cwd: '/elsewhere' }).kind, 'block');
  assert.match(verdict('npx shadcn@latest add button').message, /固定的 4\.24\.1/);
  assert.match(verdict('npx shadcn add button', { cwd: '/elsewhere' }).message, /不在專案內/);
});

test('驗收 3：npx、pnpm dlx、bunx、npm exec、專案內的執行檔、串接與 sh -c 都判斷得到', () => {
  const ids = [...rows('C').map((r) => r[0])];
  assert.ok(ids.length >= 90);
  for (const c of ['npx shadcn@latest init', 'pnpm dlx shadcn@latest init', 'bunx --bun shadcn@latest init', 'npm exec -- shadcn@latest init', './node_modules/.bin/shadcn init', 'true && npx shadcn@latest init', 'true; npx shadcn@latest init', "sh -c 'npx shadcn@latest init'"]) {
    assert.equal(verdict(c).kind, 'block', c);
  }
});

test('驗收 4：固定版本的 add <元件>、info、docs、search、view、--dry-run、--diff 照常可用；只是文字提到時不處理', () => {
  for (const c of ['add button', 'info', 'docs button', 'search @shadcn -q x', 'view @shadcn/button', 'add button --dry-run', 'add button --diff button.tsx']) {
    assert.equal(verdict(`npx --no-install shadcn ${c}`).kind, 'allow', c);
    assert.equal(verdict(`npx shadcn@4.24.1 ${c}`).kind, 'allow', c);
    assert.equal(verdict(`pnpm dlx shadcn@4.24.1 ${c}`).kind, 'block', c); // 只有 npx 有接受的分支
  }
  for (const r of rows('E')) assert.equal(run(r).kind, 'none', r[1]);
});

test('固定的版本讀自 package.json，不寫死在程式：換一個版本，同一個指令的結果跟著變', async () => {
  const { makeFs, projectFiles } = await import('./shadcn-kit-1365.mjs');
  const fsx = makeFs(projectFiles({ pkg: '9.9.9', locked: '9.9.9', installed: '9.9.9' }));
  assert.equal(checkShadcn('npx shadcn@9.9.9 info', { cwd: ROOT, fsx }).kind, 'allow');
  assert.equal(checkShadcn('npx shadcn@4.24.1 info', { cwd: ROOT, fsx }).kind, 'block');
  assert.equal(checkShadcn('npx shadcn info', { cwd: ROOT, fsx }).kind, 'allow');
});

test('不處理的指令不讀任何檔案（沒有 shadcn 的指令，零檔案存取）', () => {
  let reads = 0;
  const fsx = { read: () => (reads += 1, null), exists: () => (reads += 1, false) };
  for (const c of ['git status', 'npm test', 'npx vitest run', 'echo hello', 'cat docs/x.md | head']) assert.equal(checkShadcn(c, { cwd: ROOT, fsx }).kind, 'none');
  assert.equal(reads, 0);
});

test('不連網路：模組沒有匯入任何網路或子程序的模組', () => {
  const src = fs.readFileSync(path.join(HERE, 'shadcn-guard.mjs'), 'utf8');
  assert.doesNotMatch(src, /from '(?:node:)?(?:http|https|net|dns|child_process|tls|undici)'|\bfetch\(/);
});

// ---------- 閘門接線：checkpoint-gate 真的擋下 ----------
function runGate(command, { cwd, extra = {} } = {}) {
  const logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shadcn-gate-'));
  const event = { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, session_id: 's1365', cwd: cwd ?? process.cwd(), ...extra };
  const r = spawnSync(process.execPath, [path.join(HERE, 'checkpoint-gate.mjs')], {
    input: JSON.stringify(event),
    encoding: 'utf8',
    env: { ...process.env, SKILL_FLOW_LOG_DIR: logDir, SKILL_FLOW_ROOT: path.resolve(HERE, '../../..'), SKILL_FLOW_MAP: '' },
  });
  return { ...r, logDir };
}

test('閘門：npx shadcn@latest init 擋下，結束碼 2，stderr 有訊息與判斷紀錄', () => {
  const r = runGate('npx shadcn@latest init');
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /S2-11/);
  const files = fs.readdirSync(r.logDir).filter((f) => f.endsWith('.decisions.jsonl'));
  const lines = files.flatMap((f) => fs.readFileSync(path.join(r.logDir, f), 'utf8').trim().split('\n')).map((l) => JSON.parse(l));
  const rec = lines.find((l) => l.check === 'S2-11');
  assert.ok(rec, '要有 S2-11 的判斷紀錄');
  assert.equal(rec.action, 'block');
  assert.equal(rec.reason, 'shadcn-destructive-command');
  assert.ok(!JSON.stringify(rec).includes('init'), '紀錄不含指令全文');
});

test('閘門：[skip-flow] 放行一次，之後再擋', () => {
  const logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shadcn-skip-'));
  const env = { ...process.env, SKILL_FLOW_LOG_DIR: logDir, SKILL_FLOW_ROOT: path.resolve(HERE, '../../..'), SKILL_FLOW_MAP: '' };
  const base = { session_id: 'skip1365', cwd: process.cwd() };
  const prompt = spawnSync(process.execPath, [path.join(HERE, 'skip-flow.mjs')], { input: JSON.stringify({ ...base, hook_event_name: 'UserPromptSubmit', prompt: '[skip-flow] 這次要執行' }), encoding: 'utf8', env });
  assert.equal(prompt.status, 0, prompt.stderr);
  const ev = { ...base, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'npx shadcn@latest init' } };
  const first = spawnSync(process.execPath, [path.join(HERE, 'checkpoint-gate.mjs')], { input: JSON.stringify(ev), encoding: 'utf8', env });
  assert.equal(first.status, 0, first.stderr);
  const second = spawnSync(process.execPath, [path.join(HERE, 'checkpoint-gate.mjs')], { input: JSON.stringify(ev), encoding: 'utf8', env });
  assert.equal(second.status, 2, '放行只有一次');
});

function s211Records(dir) {
  return fs.readdirSync(dir).filter((f) => f.endsWith('.decisions.jsonl')).flatMap((f) => fs.readFileSync(path.join(dir, f), 'utf8').trim().split('\n').map((l) => JSON.parse(l))).filter((l) => l.check === 'S2-11');
}

test('閘門：固定版本的 info 放行並留一筆 allow 紀錄', () => {
  const r = runGate('npx --no-install shadcn info --json');
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(s211Records(r.logDir).map((x) => [x.action, x.reason]), [['allow', 'shadcn-allowed']]);
});

test('閘門：只是文字提到的指令放行並留一筆 text-only 紀錄', () => {
  const r = runGate('echo "npx shadcn@latest init"');
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(s211Records(r.logDir).map((x) => [x.action, x.reason]), [['allow', 'text-only']]);
});

test('閘門：指令沒有 shadcn 時不跑 S2-11，沒有 S2-11 紀錄', () => {
  const r = runGate('git status');
  assert.equal(r.status, 0);
  assert.deepEqual(s211Records(r.logDir), []);
});

test('對照表登記 S2-11 狀態 block，README 有這一列、寫明放行方式與已知漏掉的寫法', () => {
  const map = JSON.parse(fs.readFileSync(path.join(HERE, 'skill-map.json'), 'utf8'));
  assert.equal(map.checks['S2-11'].status, 'block');
  const readme = fs.readFileSync(path.join(HERE, 'README.md'), 'utf8');
  const row = readme.split('\n').find((l) => l.startsWith('| S2-11（#1365'));
  assert.ok(row, 'README 要有 S2-11 那一列');
  assert.match(row, /\[skip-flow\]/);
  assert.match(readme, /已知漏掉的寫法/);
});

// ---------- repo 外的例外：用真實檔案系統（真實路徑、符號連結、工作樹清單）----------
test('repo 外的例外：真實檔案系統，符號連結指回 repo、工作樹與上層資料夾被擋下，空白專案放行', () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'shadcn-outside-')));
  const mk = (p, text = '{}') => (fs.mkdirSync(path.dirname(p), { recursive: true }), fs.writeFileSync(p, text));
  const main = path.join(tmp, 'main');
  const wt = path.join(tmp, 'work', 'wt');
  mk(path.join(main, 'package.json'));
  mk(path.join(main, '.git', 'worktrees', 'wt', 'gitdir'), `${wt}/.git\n`);
  mk(path.join(wt, 'package.json'));
  mk(path.join(wt, '.git'), `gitdir: ${main}/.git/worktrees/wt\n`);
  const empty = path.join(tmp, 'empty');
  mk(path.join(empty, 'package.json'));
  fs.symlinkSync(main, path.join(tmp, 'link'));
  const run = (dir, rootDir) => checkShadcn(`npx -y shadcn@4.24.1 init -c ${dir}`, { cwd: tmp, rootDir, fsx: undefined });
  const withPin = (rootDir) => fs.writeFileSync(path.join(rootDir, 'package.json'), JSON.stringify({ devDependencies: { shadcn: '4.24.1' } }));
  withPin(main);
  withPin(wt);
  for (const rootDir of [main, wt]) {
    assert.equal(run(empty, rootDir).kind, 'allow', `空白專案（rootDir ${path.basename(rootDir)}）`);
    assert.equal(run(path.join(tmp, 'link'), rootDir).kind, 'block', '符號連結指回 repo');
    assert.equal(run(main, rootDir).kind, 'block', 'repo');
    assert.equal(run(wt, rootDir).kind, 'block', '工作樹');
    assert.equal(run(path.join(tmp, 'work'), rootDir).kind, 'block', '工作樹的上層');
    assert.equal(run(tmp, rootDir).kind, 'block', 'repo 的上層');
  }
  fs.rmSync(path.join(main, '.git', 'worktrees'), { recursive: true });
  assert.equal(run(empty, main).kind, 'block', '讀不到工作樹清單');
});

test('repo 外的例外：大小寫不同的路徑也比對得到（檔案系統不分大小寫時）', (t) => {
  const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'shadcn-case-')));
  const mk = (p, text = '{}') => (fs.mkdirSync(path.dirname(p), { recursive: true }), fs.writeFileSync(p, text));
  const main = path.join(tmp, 'Repo');
  mk(path.join(main, 'package.json'), JSON.stringify({ devDependencies: { shadcn: '4.24.1' } }));
  mk(path.join(main, '.git', 'worktrees', 'w', 'gitdir'), `${tmp}/w/.git\n`);
  const upper = path.join(tmp, 'REPO');
  if (!fs.existsSync(upper)) return t.skip('檔案系統區分大小寫：沒有「大小寫不同卻指向同一個資料夾」的情況，這個測試不適用');
  const r = checkShadcn(`npx -y shadcn@4.24.1 init -c ${upper}`, { cwd: tmp, rootDir: main });
  assert.equal(r.kind, 'block', '大小寫不同的 repo 路徑必須擋下');
});

test('repo 外的例外：.git/worktrees 的 gitdir 不是完整路徑時當作讀不到，擋下', () => {
  assert.equal(verdict('npx -y shadcn@4.24.1 init -c /ext/app', { fsx: FS.relativeGitdir }).kind, 'block');
  assert.equal(verdict('npx -y shadcn@4.24.1 init -c /ext/app').kind, 'allow');
});
