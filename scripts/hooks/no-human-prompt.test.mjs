// no-human-prompt 的測試。執行：node --test scripts/hooks/
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const settings = JSON.parse(fs.readFileSync(`${ROOT}/.claude/settings.json`, 'utf8'));
const entry = settings.hooks.PermissionRequest[0];

// 照設定檔裡真正掛的那一行跑，設定拿掉或路徑寫錯都會失敗
function run(payload, remote) {
  const env = { ...process.env };
  delete env.CLAUDE_CODE_REMOTE;
  if (remote) env.CLAUDE_CODE_REMOTE = 'true';
  const r = spawnSync('sh', ['-c', entry.hooks[0].command], {
    cwd: ROOT,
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
    assert.match(out.decision.message, /完整的實際路徑/);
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
