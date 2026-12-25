// 查行程的命令會印出金鑰時，執行前擋下（#1646）。執行：node --test scripts/hooks/skill-flow/process-list-1646.test.mjs
// 縫有兩個：decideProcessList(command) 的判斷結果，以及掛鉤的入口（標準輸入 JSON 進、結束碼與 stderr 出）。
// 哪些寫法會印出環境變數，是 2026-12-26 在開發機（macOS）上逐一只數次數查的，不是照說明文件推的。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { decideProcessList } from '../guard-process-list.mjs';

const REPO = fileURLToPath(new URL('../../../', import.meta.url));

function runHook(payload) {
  const env = { ...process.env };
  delete env.CI;
  return spawnSync('sh', [path.join(REPO, 'scripts/hooks/guard-heavy.sh')], { input: JSON.stringify(payload), encoding: 'utf8', env, cwd: REPO });
}

const BLOCKED = [
  // pgrep 同時用 -f 與 -l
  'pgrep -fl "scripts/verify.sh"',
  'pgrep -lf verify.sh',
  'pgrep -f -l verify.sh',
  'pgrep -l -u miles -f npm',
  'pgrep -ilf npm',
  '/usr/bin/pgrep -fl node',
  // ps 沒有指定欄位：預設就印啟動參數
  'ps',
  'ps -A',
  'ps aux',
  'ps -ef',
  'ps -axj',
  'ps -p 123',
  'ps 123',
  // ps 的欄位含 command 或 args
  'ps -axo pid,command',
  'ps axo pid,command',
  'ps -axo pid,args',
  'ps -o pid= -o command= -p 123',
  'ps -opid,args -p 123',
  'ps -o "pid command" -p 123',
  'ps -o command=CMD -p 123',
  'ps -p 123 -o args',
  'ps -ax -O pid',
  'ps -o pid,comm -axf',
  // 環境變數
  'ps -E',
  'ps eww',
  'ps auxe',
  'ps -axE -o pid,command',
  // 位置
  'ps aux | grep node',
  'cd app && ps -ef',
  'git status; ps aux',
  'true || ps aux',
  'echo start\nps aux',
  '(ps aux)',
  '{ ps aux; }',
  'echo $(ps aux)',
  'echo "$(ps aux | head -1)"',
  'echo `ps aux`',
  'echo "`ps aux`"',
  'X="$(ps -o command= -p 1)"',
  'diff <(ps aux) before.txt',
  'for p in $(pgrep -f node); do ps -o command= -p "$p"; done',
  'for p in $(pgrep -fl node); do echo "$p"; done',
  'if ps aux | grep -q node; then echo y; fi',
  'while ! ps -ef; do :; done',
  'ps -o pid,comm -p 1; ps aux',
  'ps aux &',
  // 前綴與包裝
  'sudo ps aux',
  'sudo -u root ps aux',
  'time ps aux',
  'env LANG=C ps aux',
  'LANG=C ps aux',
  'command ps aux',
  'timeout 5 ps aux',
  'nice -n 5 ps aux',
  'pgrep -f node | xargs ps -o pid,command -p',
  'pgrep -f node | xargs -n 1 -I{} ps -p {} -o args',
  'pgrep -f node | xargs -r ps -o pid,command -p',
  'pgrep -f node | xargs -0rt ps -fp',
  'bash -c "ps aux"',
  "sh -lc 'cd x && pgrep -fl node'",
  'eval "ps aux"',
  "bash <<'EOF'\nps aux\nEOF",
  "bash -euo pipefail <<'EOF'\nps aux\nEOF",
  "bash -s arg <<'EOF'\nps aux\nEOF",
  // 輸出沒有丟掉
  'ps aux 2>/dev/null',
  'ps aux > /tmp/list.txt',
  'ps aux 2>&1 | head',
];

test('查行程的命令會印出環境變數時，在執行前擋下，訊息寫出改用的命令', async (t) => {
  for (const command of BLOCKED) {
    await t.test(`擋下：${JSON.stringify(command)}`, () => {
      const r = decideProcessList(command);
      assert.equal(r.block, true);
      assert.ok(r.message.includes('pgrep -f <字串>'), r.message);
      assert.ok(r.message.includes('ps -o pid,etime,comm -p <編號>'), r.message);
    });
  }
});

const ALLOWED = [
  // 改用的寫法
  'pgrep -f verify.sh',
  'ps -o pid,etime,comm -p 123',
  'ps -o pid,etime,comm -p $(pgrep -f verify.sh)',
  'ps -p $(pgrep -f verify.sh) -o pid,comm',
  'ps -p "$(pgrep -f verify.sh | head -1)" -o pid= -o comm=',
  'pgrep -f node | xargs ps -o pid,etime,comm -p',
  'pgrep -f node | xargs -r ps -o pid,comm -p',
  // 其他不印啟動參數的寫法
  'pgrep -l node',
  'pgrep -x node',
  'pgrep -g 123',
  'pgrep -d , -f node',
  'pgrep -u flower node',
  'pgrep -P 12 -l',
  'pkill -f "next dev"',
  'ps -axo pid,ppid,rss,etime,comm',
  'ps axo pid,comm',
  'ps -ef -o pid,comm',
  'ps -o pid,comm=command -p 1',
  'ps -axc',
  'ps auxc',
  'ps -axc -o pid,command',
  'ps -axE -o pid,comm',
  'ps -L',
  // 沒有輸出：只看結束碼
  'pgrep -fl node >/dev/null',
  'pgrep -flq node',
  'ps -p 123 > /dev/null 2>&1',
  'ps -p 123 &>/dev/null',
  // 只是提到
  'grep "pgrep -fl" docs/agents/environment.md',
  "rg 'ps aux' scripts",
  'grep -rn ps\\ aux docs',
  'git commit -m "擋下 ps aux 與 pgrep -fl"',
  'git commit -m "擋下 \\`ps aux\\`"',
  'echo "ps aux"',
  'echo ps aux',
  'command -v ps',
  'man ps',
  'which pgrep',
  "cat > note.md <<'EOF'\nps aux\npgrep -fl node\nEOF",
  'cat > note.md <<\\EOF\nps aux\nEOF',
  'gh issue comment 1 --body-file - <<EOF\nps aux\nEOF',
  "git commit -m \"$(cat <<'EOF'\n修正\n\nps aux 會印出金鑰\nEOF\n)\"",
  'ls # ps aux',
  // 名稱相近的命令與 repo 的腳本
  'npm run heavy:orphans',
  'scripts/heavy.sh lint npm run lint',
  'bash scripts/heavy-orphans.sh',
  'docker ps -a',
  'docker compose ps',
  'npm run ps',
  './ps.sh aux',
  '',
];

test('不會印出環境變數的寫法照舊放行', async (t) => {
  for (const command of ALLOWED) {
    await t.test(`放行：${JSON.stringify(command)}`, () => assert.deepEqual(decideProcessList(command), { block: false }));
  }
});

test('掛鉤的入口：主對話與子代理都會被擋，結束碼 2，stderr 寫出改用的命令', () => {
  const event = { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'pgrep -fl "scripts/verify.sh"' } };
  for (const who of [{}, { agent_id: 'a1', agent_type: 'implementer' }]) {
    const r = runHook({ ...event, ...who });
    assert.equal(r.status, 2, r.stderr);
    assert.ok(r.stderr.includes('ps -o pid,etime,comm -p <編號>'));
  }
});

test('掛鉤的入口：安全的寫法放行，重命令的檢查照舊', () => {
  const run = (command) => runHook({ tool_name: 'Bash', tool_input: { command } });
  assert.equal(run('pgrep -f verify.sh').status, 0);
  assert.equal(run('npx vitest run').status, 2);
});

test('專案設定對每個 Bash 命令都執行這個掛鉤，不分主對話與子代理', () => {
  const { hooks } = JSON.parse(fs.readFileSync(path.join(REPO, '.claude/settings.json'), 'utf8'));
  assert.ok(hooks.PreToolUse.some((e) => e.matcher === 'Bash' && e.hooks.some((h) => h.command.includes('guard-heavy.sh'))));
});

test('殘留行程清單的腳本本身沒有用會印出環境變數的寫法', () => {
  const orphans = fs.readFileSync(path.join(REPO, 'scripts/heavy-orphans.sh'), 'utf8');
  assert.deepEqual(decideProcessList(orphans), { block: false });
});
