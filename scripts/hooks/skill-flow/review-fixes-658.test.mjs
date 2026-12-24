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
    .filter((f) => f.endsWith('.mjs') && !f.endsWith('.test.mjs') && !f.endsWith('.fixture.mjs') && f !== 'command-ops.mjs')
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

// ---------- 第 7 條：covered-by-s1-06 的包裝只有一個函式 ----------
test('第 7 條：S2-01、S2-03 是 block 時回報 covered-by-s1-06；包裝的形狀只寫一次', async () => {
  const { createStopChecks } = await import('./stop-checks.mjs');
  const checks = createStopChecks();
  const blockMap = { checks: { 'S2-01': { status: 'block' }, 'S2-03': { status: 'block' }, 'S2-07': { status: 'block' } } };
  for (const id of ['S2-01', 'S2-03']) {
    const c = checks.find((x) => x.id === id);
    assert.ok(c, id);
    assert.deepEqual(await c.evaluate({}, { map: blockMap }), { violation: false, reason: 'covered-by-s1-06' });
  }
  assert.ok(checks.some((x) => x.id === 'S2-07'));
  assert.equal(read('stop-checks.mjs').split("reason: 'covered-by-s1-06'").length - 1, 1);
});

// ---------- 第 8 條：README 檢查表的狀態與對照表一致 ----------
const checkTableRows = () => {
  const lines = read('README.md').split('\n');
  const start = lines.findIndex((l) => l.startsWith('| 編號'));
  const rows = [];
  for (let i = start + 2; i < lines.length && lines[i].startsWith('|'); i += 1) rows.push(lines[i]);
  return rows;
};

test('第 8 條：檢查表每一列都寫狀態，值和 skill-map.json 的 checks 一致；對照表的每道檢查都有一列', () => {
  const seen = new Set();
  for (const row of checkTableRows()) {
    const head = row.split(' | ')[0];
    const m = head.match(/^\| (\S+?)（([^）]*)）/);
    assert.ok(m, `第一欄的格式不對：${head.slice(0, 40)}`);
    const [, id, inner] = m;
    const registered = REAL_MAP.checks[id];
    if (registered) {
      seen.add(id);
      const status = inner.match(/狀態 (block|log-only)/)?.[1];
      assert.equal(status, registered.status, `${id} 的狀態：README 寫 ${status}，對照表是 ${registered.status}`);
    } else {
      assert.match(inner, /沒有狀態/, `${id} 不在對照表的 checks，必須寫「沒有狀態」`);
    }
  }
  assert.deepEqual(Object.keys(REAL_MAP.checks).filter((id) => !seen.has(id)), [], '對照表的檢查在 README 找不到列');
});

// ---------- 第 13 條：outputTools 與 stopChecks.progressTools 列的寫試算表工具一致 ----------
test('第 13 條：outputTools 的「寫進度表」列與 progressTools 逐條相同', () => {
  const fromOutput = REAL_MAP.outputTools.tools.filter((t) => t.kind === '寫進度表').map((t) => t.match);
  const fromStop = REAL_MAP.stopChecks.progressTools;
  assert.deepEqual([...fromOutput].sort(), [...fromStop].sort());
  for (const name of ['mcp__1a59c906-04da-521d-bda7-7f71b9f9e01c__update', 'mcp__1a59c906-04da-521d-bda7-7f71b9f9e01c__batch', 'mcp__549ab070-2536-4d52-86cf-73f88fc43b45__update_values', 'mcp__549ab070-2536-4d52-86cf-73f88fc43b45__append_values', 'mcp__549ab070-2536-4d52-86cf-73f88fc43b45__update_formulas', 'mcp__549ab070-2536-4d52-86cf-73f88fc43b45__update_spreadsheet', 'ArtifactData']) {
    assert.ok(fromOutput.some((m) => new RegExp(m).test(name)), `outputTools 沒有涵蓋 ${name}`);
    assert.ok(fromStop.some((m) => new RegExp(m).test(name)), `progressTools 沒有涵蓋 ${name}`);
  }
});
