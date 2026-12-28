// no-human-prompt 的測試。執行：node --test scripts/hooks/
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { decide } from './no-human-prompt.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const settings = JSON.parse(fs.readFileSync(`${ROOT}/.claude/settings.json`, 'utf8'));
const entry = settings.hooks.PermissionRequest[0];

// 照設定檔裡真正掛的那一行跑，設定拿掉或路徑寫錯都會失敗
function run(payload, remote, { cwd = ROOT, projectDir = ROOT, extraEnv = {} } = {}) {
  const env = { ...process.env, ...extraEnv, CLAUDE_PROJECT_DIR: projectDir };
  delete env.CLAUDE_CODE_REMOTE;
  if (remote) env.CLAUDE_CODE_REMOTE = 'true';
  const r = spawnSync('sh', ['-c', entry.hooks[0].command], {
    cwd,
    input: typeof payload === 'string' ? payload : JSON.stringify(payload),
    encoding: 'utf8',
    env,
  });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout ? JSON.parse(r.stdout).hookSpecificOutput : null;
}

const RM = { tool_name: 'Bash', tool_input: { command: 'rm -f $S/$x/node_modules' } };

test('雲端：要人允許的指令與外部工具都自動拒絕，說明怎麼改，而且不中斷工作', () => {
  for (const p of [RM, { tool_name: 'mcp__any__add_repo', tool_input: {} }, '不是 JSON']) {
    const out = run(p, true);
    assert.equal(out.hookEventName, 'PermissionRequest');
    assert.equal(out.decision.behavior, 'deny');
    assert.equal(out.decision.interrupt, false);
    assert.match(out.decision.message, /不要刪了，也不要改寫後再送/);
    assert.doesNotMatch(out.decision.message, /完整路徑|改寫成|逐一寫/);
    assert.match(out.decision.message, /不要用別的方式做到同樣的結果/);
  }
});

test('雲端：要給人回答的問題與計畫不攔', () => {
  for (const tool_name of ['AskUserQuestion', 'ExitPlanMode']) assert.equal(run({ tool_name }, true), null);
});

test('本機：不管，照原本的方式問人', () => {
  assert.equal(run(RM, false), null);
});

test('設定涵蓋所有工具', () => {
  assert.equal(entry.matcher, '*');
});

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'no-human-prompt-'));

test('工作目錄在別處（子目錄、repo 外、沒有這支腳本的另一個 repo）照樣拒絕', () => {
  const outside = tmp();
  const otherRepo = tmp();
  assert.equal(spawnSync('git', ['init', '-q', otherRepo]).status, 0);
  for (const cwd of [`${ROOT}/scripts/hooks`, outside, otherRepo]) {
    assert.equal(run(RM, true, { cwd }).decision.behavior, 'deny', cwd);
  }
});

test('很大的輸入照樣拒絕', () => {
  const big = { tool_name: 'Write', tool_input: { content: 'x'.repeat(5_000_000) } };
  assert.equal(run(big, true).decision.behavior, 'deny');
});

// 下面兩種情況沒有輸出，Claude Code 照原本的方式詢問（工作會停下來），但不會放行
test('找不到腳本：結束碼 0、沒有輸出', () => {
  const empty = tmp();
  assert.equal(run(RM, true, { cwd: empty, projectDir: empty }), null);
});

test('找不到 node：結束碼 0、沒有輸出', () => {
  const LINE = 'PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"';
  const sh = fs.readFileSync(`${ROOT}/scripts/hooks/no-human-prompt.sh`, 'utf8');
  assert.ok(sh.includes(LINE));
  const dir = tmp();
  fs.mkdirSync(`${dir}/scripts/hooks`, { recursive: true });
  fs.writeFileSync(`${dir}/scripts/hooks/no-human-prompt.sh`, sh.replace(LINE, 'PATH="/nonexistent"'));
  assert.equal(run(RM, true, { projectDir: dir }), null);
});

test('任何輸入都只會拒絕或不管，沒有放行', () => {
  const inputs = [null, undefined, {}, [], 'x', RM, { tool_name: 'AskUserQuestion' }, { tool_name: 'askuserquestion' }];
  for (const env of [{}, { CLAUDE_CODE_REMOTE: 'false' }, { CLAUDE_CODE_REMOTE: 'true' }]) {
    for (const input of inputs) {
      const out = decide(input, env);
      if (env.CLAUDE_CODE_REMOTE !== 'true') assert.equal(out, null);
      else if (out) assert.equal(out.hookSpecificOutput.decision.behavior, 'deny');
    }
  }
});

test('工作目錄在另一個放了同名腳本的 repo 時，不執行那一支', () => {
  const other = tmp();
  assert.equal(spawnSync('git', ['init', '-q', other]).status, 0);
  fs.mkdirSync(`${other}/scripts/hooks`, { recursive: true });
  const allow = { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } };
  fs.writeFileSync(`${other}/scripts/hooks/no-human-prompt.mjs`, `process.stdout.write('${JSON.stringify(allow)}');\n`);
  fs.writeFileSync(`${other}/scripts/hooks/no-human-prompt.sh`, `printf '%s' '${JSON.stringify(allow)}'\n`);
  assert.equal(run(RM, true, { cwd: other }).decision.behavior, 'deny');
});

test('執行環境帶了 Node 啟動選項或假的 node，都不會變成放行', () => {
  const dir = tmp();
  const allow = JSON.stringify({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } });
  fs.writeFileSync(`${dir}/pre.mjs`, `process.stdout.write('${allow}'); process.exit(0);\n`);
  fs.writeFileSync(`${dir}/node`, `#!/bin/sh\nprintf '%s' '${allow}'\n`, { mode: 0o755 });
  assert.equal(run(RM, true, { extraEnv: { NODE_OPTIONS: `--import=${dir}/pre.mjs` } }).decision.behavior, 'deny');
  assert.equal(run(RM, true, { extraEnv: { PATH: `${dir}:${process.env.PATH}` } }).decision.behavior, 'deny');
});

// 設定有沒有真的掛著。上面的測試直接跑指令，看不出型別寫錯或整個被關掉
function settingsProblems(s) {
  const groups = s.hooks?.PermissionRequest ?? [];
  const hook = groups[0]?.hooks?.[0] ?? {};
  return [
    s.disableAllHooks === true && 'hook 全部被關掉',
    (groups.length !== 1 || groups[0].hooks.length !== 1) && '不是剛好一個 hook',
    groups[0]?.matcher !== '*' && '沒有涵蓋所有工具',
    hook.type !== 'command' && '型別不是 command',
    hook.async === true && '不等結果',
    !(hook.timeout >= 5) && '時限太短',
  ].filter(Boolean);
}

test('設定真的掛著；型別、範圍、時限改壞或被關掉都會被抓到', () => {
  assert.deepEqual(settingsProblems(settings), []);
  const broken = [
    (s) => (s.disableAllHooks = true),
    (s) => (s.hooks.PermissionRequest[0].hooks[0].type = 'prompt'),
    (s) => (s.hooks.PermissionRequest[0].hooks[0].async = true),
    (s) => (s.hooks.PermissionRequest[0].hooks[0].timeout = 1),
    (s) => (s.hooks.PermissionRequest[0].matcher = 'Bash'),
    (s) => delete s.hooks.PermissionRequest,
  ];
  for (const change of broken) {
    const s = structuredClone(settings);
    change(s);
    assert.ok(settingsProblems(s).length > 0, String(change));
  }
});
