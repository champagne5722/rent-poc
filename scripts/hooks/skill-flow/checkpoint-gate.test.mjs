// #315 的測試：寫留言、關票、開 PR、圖的檔案四個檢查點。用固定事件樣本，不啟動 Claude Code，不呼叫 GitHub。
// 紀錄一律寫進暫存目錄。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { classifyComment, commentBodyHead, decideCheckpoint, detectCheckpoint } from './checkpoint-lib.mjs';
import { appendRecord, loadLogPath } from './lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const GATE = path.join(here, 'checkpoint-gate.mjs');
const REAL_MAP = JSON.parse(fs.readFileSync(path.join(here, 'skill-map.json'), 'utf8'));

const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `skill-flow-${name}-`));
const readJsonl = (file) => fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const withEnforce = (enforce) => ({ ...REAL_MAP, enforce });
const bash = (command, extra = {}) => ({ session_id: 's1', tool_name: 'Bash', tool_input: { command }, ...extra });
const edit = (file_path, extra = {}) => ({ session_id: 's1', tool_name: 'Edit', tool_input: { file_path }, ...extra });
const loaded = (...names) => ({ hasLoaded: (s) => names.includes(s) });
const comment = (body) => `gh issue comment 315 -R champagne5722/rent-poc --body "${body}"`;

test('對照表的 checkpoints 欄位：五個階段、標記、落點、略過規則齊全，enforce 是 true', () => {
  const cp = REAL_MAP.checkpoints;
  assert.equal(REAL_MAP.enforce, true);
  assert.deepEqual(cp.comment.stages.map((s) => s.name), ['定案', '對打收斂', '套框架', '審查', '回顧']);
  for (const s of cp.comment.stages) {
    assert.ok(s.marker.startsWith('【') && s.marker.endsWith('】'), s.name);
    assert.match(s.landing, /票上的一則留言/);
    for (const o of s.owners) assert.ok(REAL_MAP.skills.some((e) => e.name === o), `${s.name} 的 ${o} 不在 skills`);
  }
  assert.deepEqual(cp.comment.stages.filter((s) => s.skippable).map((s) => s.name), ['對打收斂', '套框架']);
  assert.match(cp.comment.skipNote, /方向已確定/);
  for (const o of [...cp.close.owners, ...cp.pr.owners, cp.diagram.owner]) assert.ok(REAL_MAP.skills.some((e) => e.name === o), o);
});

test('指令偵測：留言、關票、開 PR，引號內的字與 heredoc 內文不算', () => {
  assert.equal(detectCheckpoint('gh issue comment 1 --body x'), 'comment');
  assert.equal(detectCheckpoint('gh issue close 1 -R a/b'), 'close');
  assert.equal(detectCheckpoint('gh pr create --base dev --title t'), 'pr');
  assert.equal(detectCheckpoint('git push && gh pr create --fill'), 'pr');
  assert.equal(detectCheckpoint('gh api repos/a/b/issues/3/comments -f body=x'), 'comment');
  assert.equal(detectCheckpoint('gh api repos/a/b/issues/3 -X PATCH -f state=closed'), 'close');
  assert.equal(detectCheckpoint('gh api repos/a/b/pulls -X POST -f title=t'), 'pr');
  assert.equal(detectCheckpoint('gh api repos/a/b/issues/3/comments'), null, 'GET 不算');
  assert.equal(detectCheckpoint('gh api repos/a/b/issues/3 -X PATCH -f title=t'), null);
  assert.equal(detectCheckpoint('echo "gh issue close 1"'), null);
  assert.equal(detectCheckpoint('gh issue view 1'), null);
  assert.equal(detectCheckpoint('gh pr view 3'), null);
  assert.equal(detectCheckpoint(undefined), null);
  const heredoc = "gh issue comment 1 --body-file - <<'EOF'\n【定案】x\ngh issue close 1\ngh pr create\nEOF";
  assert.equal(detectCheckpoint(heredoc), 'comment');
});

test('留言內文開頭：行內、heredoc、檔案、讀不到', () => {
  assert.match(commentBodyHead('gh issue comment 1 --body "【定案】結論"'), /^【定案】/);
  assert.match(commentBodyHead("gh issue comment 1 -b '【審查】x'"), /^【審查】/);
  assert.match(commentBodyHead('gh issue comment 1 --body "$(cat <<\'EOF\'\n【回顧】x\nEOF\n)"'), /^【回顧】/);
  assert.match(commentBodyHead("gh issue comment 1 --body-file - <<'EOF'\n【定案】x\nEOF"), /^【定案】/);
  assert.match(commentBodyHead('gh api repos/a/b/issues/1/comments -f body="【定案】x"'), /^【定案】/);
  assert.equal(commentBodyHead('gh issue comment 1 --body-file note.md', { readFile: () => '  【套框架】x' }), '【套框架】x');
  assert.equal(commentBodyHead('gh issue comment 1 --body-file note.md', { readFile: () => { throw new Error('ENOENT'); } }), null);
  assert.equal(commentBodyHead('gh issue comment 1 --edit-last'), null);
});

test('classifyComment：階段標記、略過標記、沒有標記、未知標記', () => {
  const c = REAL_MAP.checkpoints.comment;
  assert.equal(classifyComment('【定案】x', c).stage.name, '定案');
  assert.deepEqual(classifyComment('【略過：套框架、對打收斂】方向已定', c), { kind: 'skip', skipTargets: ['套框架', '對打收斂'] });
  assert.equal(classifyComment('已合併 PR', c).kind, 'none');
  assert.equal(classifyComment('【亂寫】x', c).kind, 'none');
  assert.equal(classifyComment('留言中間提到【定案】', c).kind, 'none');
  assert.equal(classifyComment(null, c).kind, 'none');
});

for (const enforce of [true, false]) {
  const blocked = enforce ? 'block' : 'warn';
  const map = withEnforce(enforce);
  const label = `enforce=${enforce}`;

  // 寫留言：五個階段各自已載入與未載入
  const STAGE_CASES = [
    ['【定案】', '定案', ['grilling'], ['product-brainstorming']],
    ['【定案】', '定案', ['grill-with-docs'], []],
    ['【對打收斂】', '對打收斂', ['product-brainstorming'], ['grilling']],
    ['【套框架】', '套框架', ['jtbd'], ['grilling']],
    ['【套框架】', '套框架', ['blue-ocean'], []],
    ['【審查】', '審查', ['code-review'], ['retro']],
    ['【回顧】', '回顧', ['retro'], ['code-review']],
  ];
  for (const [marker, stage, ok, wrong] of STAGE_CASES) {
    test(`${label}：${marker} 留言，載入 ${ok[0]} 放行`, () => {
      assert.deepEqual(decideCheckpoint(bash(comment(`${marker}結論`)), map, loaded(...ok)), { action: 'allow' });
    });
    test(`${label}：${marker} 留言，沒載入負責的 skill ${enforce ? '擋下' : '只記錄'}（載入 ${wrong[0] ?? '無'}）`, () => {
      const r = decideCheckpoint(bash(comment(`${marker}結論`)), map, loaded(...wrong));
      assert.equal(r.action, blocked);
      assert.equal(r.checkpoint, 'comment');
      assert.equal(r.stage, stage);
      assert.match(r.message, /階段標記/);
    });
  }

  test(`${label}：沒有標記的留言放行並記一筆 no-stage-marker，即使什麼都沒載入`, () => {
    const r = decideCheckpoint(bash(comment('PR 已合併，票即將關閉')), map, loaded());
    assert.equal(r.action, 'note');
    assert.equal(r.reason, 'no-stage-marker');
  });

  test(`${label}：留言內文讀不到時${enforce ? '擋下' : '只記錄'}，原因是 body-unreadable（#1270）`, () => {
    const r = decideCheckpoint(bash('gh issue comment 1 --body-file nofile.md'), map, { ...loaded(), readFile: () => { throw new Error('x'); } });
    assert.equal(r.action, blocked);
    assert.equal(r.reason, 'body-unreadable');
  });

  // 略過階段
  for (const stage of ['套框架', '對打收斂']) {
    test(`${label}：方向已確定，略過「${stage}」不要求載入 skill`, () => {
      const r = decideCheckpoint(bash(comment(`【略過：${stage}】方向已確定`)), map, loaded());
      assert.equal(r.action, 'note');
      assert.equal(r.reason, 'stage-skipped');
    });
  }
  test(`${label}：兩個階段一起略過放行`, () => {
    assert.equal(decideCheckpoint(bash(comment('【略過：套框架、對打收斂】方向已確定')), map, loaded()).action, 'note');
  });
  for (const stage of ['定案', '審查', '回顧']) {
    test(`${label}：「${stage}」不得略過，${enforce ? '擋下' : '只記錄'}`, () => {
      const r = decideCheckpoint(bash(comment(`【略過：${stage}】`)), map, loaded());
      assert.equal(r.action, blocked);
      assert.equal(r.reason, 'stage-not-skippable');
    });
  }
  test(`${label}：略過清單混入不可略過的階段，${enforce ? '擋下' : '只記錄'}`, () => {
    assert.equal(decideCheckpoint(bash(comment('【略過：套框架、定案】')), map, loaded()).action, blocked);
  });

  // 關票
  for (const skill of ['wayfinder', 'implement', 'implement-spec', 'code-review']) {
    test(`${label}：關票前載入 ${skill}，放行`, () => {
      assert.deepEqual(decideCheckpoint(bash('gh issue close 315 -R champagne5722/rent-poc'), map, loaded(skill)), { action: 'allow' });
    });
  }
  test(`${label}：關票前沒載入負責的 skill，${enforce ? '擋下' : '只記錄'}`, () => {
    const r = decideCheckpoint(bash('gh issue close 315'), map, loaded('pr', 'grilling'));
    assert.equal(r.action, blocked);
    assert.equal(r.checkpoint, 'close');
    assert.match(r.message, /wayfinder/);
  });
  test(`${label}：用 gh api 關票，沒載入同樣處理`, () => {
    assert.equal(decideCheckpoint(bash('gh api repos/a/b/issues/3 -X PATCH -f state=closed'), map, loaded()).action, blocked);
    assert.deepEqual(decideCheckpoint(bash('gh api repos/a/b/issues/3 -X PATCH -f state=closed'), map, loaded('implement')), { action: 'allow' });
  });

  // 開 PR
  test(`${label}：開 PR 前載入 pr，放行`, () => {
    assert.deepEqual(decideCheckpoint(bash('gh pr create --base dev --title t --body "Closes #315"'), map, loaded('pr')), { action: 'allow' });
  });
  test(`${label}：開 PR 前沒載入 pr，${enforce ? '擋下' : '只記錄'}`, () => {
    const r = decideCheckpoint(bash('gh pr create --base dev --title t'), map, loaded('implement', 'code-review'));
    assert.equal(r.action, blocked);
    assert.equal(r.checkpoint, 'pr');
    assert.equal(r.skill, 'pr');
  });

  // 圖
  test(`${label}：改圖的來源檔或匯出檔，沒載入 diagram-design ${enforce ? '擋下' : '只記錄'}，載入放行`, () => {
    for (const f of ['docs/manual/assets/diagrams/a.html', '/r/docs/manual/assets/diagrams/a.svg', '/r/docs/manual/assets/diagrams/a.png']) {
      const r = decideCheckpoint(edit(f, { cwd: '/r' }), map, loaded());
      assert.equal(r.action, blocked, f);
      assert.equal(r.checkpoint, 'diagram');
      assert.deepEqual(decideCheckpoint(edit(f, { cwd: '/r' }), map, loaded('diagram-design')), { action: 'allow' }, f);
    }
  });
  test(`${label}：改其他檔案不受圖規則影響`, () => {
    assert.deepEqual(decideCheckpoint(edit('/r/src/lib/a.ts', { cwd: '/r' }), map, loaded()), { action: 'allow' });
    assert.deepEqual(decideCheckpoint(edit('/r/docs/manual/README.md', { cwd: '/r' }), map, loaded()), { action: 'allow' });
  });
}

test('其他 Bash 指令與缺少 checkpoints 欄位的對照表一律放行', () => {
  assert.deepEqual(decideCheckpoint(bash('npm test'), withEnforce(true), loaded()), { action: 'allow' });
  assert.deepEqual(decideCheckpoint(bash('gh pr create'), { enforce: true, skills: [] }, loaded()), { action: 'allow' });
  assert.deepEqual(decideCheckpoint(bash('gh issue close 1'), null, loaded()), { action: 'allow' });
});

// ---- 主控的路徑：載入任一個負責的 skill 後，留言、關票、開 PR 都做得到 ----
test('主控的流程：載入各自負責的 skill 後，結論留言、關票、開 PR 都放行（enforce=true）', () => {
  const map = withEnforce(true);
  const ctl = loaded('grilling', 'implement', 'pr');
  assert.equal(decideCheckpoint(bash(comment('【定案】x')), map, ctl).action, 'allow');
  assert.equal(decideCheckpoint(bash(comment('狀態更新')), map, ctl).action, 'note');
  assert.equal(decideCheckpoint(bash('gh issue close 1'), map, ctl).action, 'allow');
  assert.equal(decideCheckpoint(bash('gh pr create'), map, ctl).action, 'allow');
});

// ---- 腳本層：標準輸入、結束碼、紀錄、出錯放行 ----
function runGate({ enforce = false, skills = [], event, mapText, input, logDir = tmp('log') } = {}) {
  const mapFile = path.join(tmp('map'), 'map.json');
  fs.writeFileSync(mapFile, mapText ?? JSON.stringify(withEnforce(enforce)));
  for (const skill of skills) appendRecord(loadLogPath(logDir, 's1'), { type: 'load', skill, agent_id: null });
  const r = spawnSync('node', [GATE], {
    input: input ?? JSON.stringify(event),
    encoding: 'utf8',
    env: { ...process.env, SKILL_FLOW_MAP: mapFile, SKILL_FLOW_LOG_DIR: logDir },
  });
  return { ...r, logDir };
}
const decisions = (logDir) => readJsonl(path.join(logDir, 's1.decisions.jsonl'));

test('腳本：enforce=true，開 PR 未載入 pr，結束碼 2、stderr 有訊息、紀錄不含指令全文', () => {
  const secret = 'SECRET-TOKEN-123';
  const r = runGate({ enforce: true, event: bash(`gh pr create --title ${secret}`) });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /開 PR被擋下/);
  const [rec] = decisions(r.logDir);
  assert.equal(rec.type, 'checkpoint');
  assert.equal(rec.action, 'block');
  assert.equal(rec.checkpoint, 'pr');
  assert.ok(!JSON.stringify(rec).includes(secret));
});

test('腳本：enforce=false，同樣情況結束碼 0，只留一筆 warn 紀錄', () => {
  const r = runGate({ enforce: false, event: bash('gh issue close 315') });
  assert.equal(r.status, 0);
  assert.equal(decisions(r.logDir)[0].action, 'warn');
});

test('腳本：已載入放行，仍留一筆 allow 紀錄（#372：每個受檢查的操作都有紀錄）', () => {
  const r = runGate({ enforce: true, skills: ['pr'], event: bash('gh pr create') });
  assert.equal(r.status, 0);
  const recs = decisions(r.logDir);
  assert.equal(recs.length, 1);
  assert.deepEqual([recs[0].checkpoint, recs[0].action, recs[0].reason], ['pr', 'allow', 'loaded']);
});
test('腳本：其他指令不寫判斷紀錄', () => {
  const r = runGate({ enforce: true, event: bash('npm test') });
  assert.equal(r.status, 0);
  assert.ok(!fs.existsSync(path.join(r.logDir, 's1.decisions.jsonl')));
});

test('腳本：留言不含內文到紀錄，沒有標記的留言記 no-stage-marker 並放行', () => {
  const body = '私人內容-ABC';
  const r = runGate({ enforce: true, event: bash(comment(body)) });
  assert.equal(r.status, 0);
  const [rec] = decisions(r.logDir);
  assert.equal(rec.reason, 'no-stage-marker');
  assert.ok(!JSON.stringify(rec).includes(body));
});

test('腳本：子代理不能借主控的載入', () => {
  const logDir = tmp('log');
  appendRecord(loadLogPath(logDir, 's1'), { type: 'load', skill: 'pr', agent_id: null });
  const r = runGate({ enforce: true, logDir, event: bash('gh pr create', { agent_id: 'a1' }) });
  assert.equal(r.status, 2);
});

test('腳本出錯一律放行並留錯誤紀錄：標準輸入不是 JSON、對照表壞掉、對照表不存在', () => {
  const bad = runGate({ input: 'not json' });
  assert.equal(bad.status, 0);
  assert.match(readJsonl(path.join(bad.logDir, 'errors.jsonl'))[0].hook, /checkpoint-gate/);

  const broken = runGate({ enforce: true, mapText: '{壞掉', event: bash('gh pr create') });
  assert.equal(broken.status, 0);
  assert.match(broken.stderr, /已放行/);
  assert.equal(readJsonl(path.join(broken.logDir, 'errors.jsonl'))[0].type, 'error');

  const logDir = tmp('log');
  const missing = spawnSync('node', [GATE], {
    input: JSON.stringify(bash('gh pr create', { session_id: 's1' })),
    encoding: 'utf8',
    env: { ...process.env, SKILL_FLOW_MAP: path.join(logDir, 'nope.json'), SKILL_FLOW_LOG_DIR: logDir },
  });
  assert.equal(missing.status, 0);
  assert.equal(readJsonl(path.join(logDir, 'errors.jsonl')).length, 1);
});

test('腳本：判斷過程丟出例外也放行（tool_input 型別異常）', () => {
  const r = runGate({ enforce: true, event: { session_id: 's1', tool_name: 'Bash', tool_input: { command: 42 } } });
  assert.equal(r.status, 0);
});

test('腳本：事件沒有工具名稱時放行', () => {
  assert.equal(runGate({ enforce: true, event: { session_id: 's1' } }).status, 0);
});

test('.claude/settings.json 掛了 checkpoint-gate，且既有項目都還在', () => {
  const s = JSON.parse(fs.readFileSync(path.resolve(here, '../../../.claude/settings.json'), 'utf8'));
  const cmds = s.hooks.PreToolUse.flatMap((g) => g.hooks.map((h) => h.command)).join('\n');
  for (const name of ['guard-heavy.sh', 'protected-gate.mjs', 'dispatch-gate.mjs', 'completion-gate.sh', 'artifact-gate.mjs', 'checkpoint-gate.mjs']) assert.ok(cmds.includes(name), name);
  const mine = s.hooks.PreToolUse.find((g) => g.hooks.some((h) => h.command.includes('checkpoint-gate.mjs')));
  assert.equal(mine.matcher, 'Bash|Edit|Write|MultiEdit|NotebookEdit');
  assert.match(mine.hooks[0].command, /\|\| exit 0|exit 0/);
});
