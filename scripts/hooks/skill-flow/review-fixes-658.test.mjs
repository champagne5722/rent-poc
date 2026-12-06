// 整合分支 spec-658 的審查修正（第 5 到 14 條）的測試。第 4 條在 gh-lib.test.mjs。
// 紀錄一律寫進暫存目錄（SKILL_FLOW_LOG_DIR），不寫進 repo。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { findOperations, findOperationsOrWhole } from './command-ops.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (f) => fs.readFileSync(path.join(here, f), 'utf8');
const REAL_MAP = JSON.parse(read('skill-map.json'));

// ---------- 第 5 條：findOperations 的備案只有一份 ----------
test('第 5 條：findOperations 丟錯時退回整串比對，只回傳一個操作', () => {
  let calls = 0;
  const classify = (t) => {
    calls += 1;
    if (calls === 1) throw new Error('切不開');
    return t.includes('gh issue close') ? 'close' : null;
  };
  const ops = findOperationsOrWhole('gh issue close 5', classify, { cwd: '/tmp' });
  assert.equal(ops.length, 1);
  assert.deepEqual({ kind: ops[0].kind, text: ops[0].text, heredoc: ops[0].heredoc, cwd: ops[0].cwd }, { kind: 'close', text: 'gh issue close 5', heredoc: null, cwd: '/tmp' });
  assert.equal(findOperationsOrWhole('echo hi', () => null, { cwd: '/tmp' }).length, 0);
  // 沒丟錯時和 findOperations 一樣
  const same = findOperationsOrWhole('cd /tmp && gh issue close 5', (t) => (t.startsWith('gh issue close') ? 'close' : null), { cwd: '/' });
  assert.deepEqual(same.map((o) => [o.kind, o.cwd]), findOperations('cd /tmp && gh issue close 5', (t) => (t.startsWith('gh issue close') ? 'close' : null), { cwd: '/' }).map((o) => [o.kind, o.cwd]));
});

test('第 5 條：備案的寫法只出現在 command-ops.mjs', () => {
  const offenders = fs
    .readdirSync(here)
    .filter((f) => f.endsWith('.mjs') && !f.endsWith('.test.mjs') && f !== 'command-ops.mjs')
    .filter((f) => /heredoc: null, cwd(?::[^,}]+)?, written: new Map\(\)/.test(read(f)));
  assert.deepEqual(offenders, []);
});

// ---------- 第 6 條：檢查點閘門用 findOperations 判斷 git push ----------
const PUSH_DEV = 'git push origin dev';
const gateRun = (command) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-658-'));
  const mapFile = path.join(dir, 'map.json');
  fs.writeFileSync(mapFile, JSON.stringify({ ...REAL_MAP, enforce: true, checks: { ...REAL_MAP.checks, 'S2-04': { status: 'block' } } }));
  const r = spawnSync(process.execPath, [path.join(here, 'checkpoint-gate.mjs')], {
    input: JSON.stringify({ session_id: 's658', hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, cwd: dir }),
    encoding: 'utf8',
    env: { ...process.env, SKILL_FLOW_LOG_DIR: dir, SKILL_FLOW_MAP: mapFile },
  });
  const file = path.join(dir, 's658.decisions.jsonl');
  const records = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  return { r, records };
};

test('第 6 條：heredoc 內文含推送到 dev 的寫檔指令，放行，也不跑 S2-04（不留 S2-04 的紀錄）', () => {
  const commands = [
    `cat > notes.md <<'EOF'\n不要執行 ${PUSH_DEV}\nEOF`,
    `cat > notes.md <<EOF\n${PUSH_DEV}\nEOF\necho done`,
    `gh issue comment 5 -R champagne5722/rent-poc --body-file - <<'EOF'\n不得 ${PUSH_DEV}\nEOF`,
  ];
  for (const command of commands) {
    const { r, records } = gateRun(command);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(records.filter((x) => x.check === 'S2-04'), [], '寫檔指令不該跑 S2-04');
  }
});

test('第 6 條：真的推送到 dev 仍擋下，heredoc 之後的推送也擋下，推送到功能分支放行', () => {
  assert.equal(gateRun(PUSH_DEV).r.status, 2);
  assert.equal(gateRun(`cat > notes.md <<'EOF'\n內文\nEOF\n${PUSH_DEV}`).r.status, 2);
  assert.equal(gateRun('git push origin feature/x').r.status, 0);
});
