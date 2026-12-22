// #1270 的測試：流程檢查認得出每一則階段留言，不受送出方式與開頭排版影響。
// 接縫：decideCheckpoints（閘門的判斷）、checkpoint-gate.mjs（真的執行 hook），以及各檢查對外的入口。
// 留言樣本是改寫過的，不含對話原文。紀錄寫進暫存目錄，不連線。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { extractProofActivities } from './activity.mjs';
import { answerOf, isAnswerOnlyComment } from './atlas-checks.mjs';
import { commentBodies, commentKinds } from './basis-checks.mjs';
import { classifyComment, commentBodyHead, decideCheckpoints, detectCheckpoint } from './checkpoint-lib.mjs';
import { auditProblem } from './ci-spec-audit.mjs';
import { startsWithMarker } from './comment-lib.mjs';
import { detectBoundaries } from './context-notice.mjs';
import { auditStatus } from './decision-audit-checks.mjs';
import { commentsFromDecision } from './decision-audit-input.mjs';
import { finalCommentOps } from './final-comment-checks.mjs';
import { decisionLogPath } from './lib.mjs';
import { commentTexts, isCommentCommand } from './matt-files.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const REAL_MAP = JSON.parse(fs.readFileSync(path.join(here, 'skill-map.json'), 'utf8'));
const MAP = { ...REAL_MAP, enforce: true };
const STAGES = REAL_MAP.checkpoints.comment;
const API = 'repos/a/b/issues/5/comments';
const tmp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-1270-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const bash = (command, cwd) => ({ session_id: 's1270', hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, ...(cwd ? { cwd } : {}) });
const decide = (command, { files = {}, loaded = [], map = MAP } = {}) =>
  decideCheckpoints(bash(command, '/w'), map, {
    hasLoaded: (s) => loaded.includes(s),
    readFile: (p) => {
      if (p in files) return files[p];
      throw new Error('ENOENT');
    },
  });
const blockedAs = (command, stage, opts) => {
  const [r] = decide(command, opts);
  assert.equal(r.action, 'block', command);
  assert.equal(r.reason, 'skill-not-loaded', command);
  assert.equal(r.stage, stage, command);
};
const unreadable = (command, opts) => {
  const [r] = decide(command, opts);
  assert.equal(r.action, 'block', command);
  assert.equal(r.reason, 'body-unreadable', command);
  return r;
};
function runGate(t, event, env = {}) {
  const logDir = tmp(t);
  const r = spawnSync(process.execPath, [path.join(here, 'checkpoint-gate.mjs')], { input: JSON.stringify(event), encoding: 'utf8', env: { ...process.env, SKILL_FLOW_LOG_DIR: logDir, ...env } });
  const file = decisionLogPath(logDir, event.session_id);
  return { status: r.status, stderr: r.stderr, records: fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [] };
}

// ---- 兩種真實的寫法 ----

test('#1270 真實寫法一：定案留言以「## 【定案】」開頭、用檔案送出，沒有載入 skill 時 hook 擋下', (t) => {
  const dir = tmp(t);
  fs.writeFileSync(path.join(dir, 'final.md'), '## 【定案】列表的排序\n\n照建議做。\n');
  const r = runGate(t, bash('gh issue comment 1053 -R a/b --body-file final.md', dir));
  assert.equal(r.status, 2);
  assert.match(r.stderr, /階段「定案」的結論留言被擋下/);
  assert.equal(r.records.find((x) => x.type === 'checkpoint').reason, 'skill-not-loaded');
});

test('#1270 真實寫法二：審查留言用 gh pr comment 送出，沒有載入 skill 時 hook 擋下', (t) => {
  const dir = tmp(t);
  fs.writeFileSync(path.join(dir, 'review.md'), '【審查】必改 2 項\n');
  const r = runGate(t, bash('gh pr comment 1267 -R a/b --body-file review.md', dir));
  assert.equal(r.status, 2);
  assert.match(r.stderr, /階段「審查」的結論留言被擋下/);
});

// ---- 開頭的排版 ----

for (const head of ['## 【定案】x', '###### 【定案】x', '##【定案】x', '**【定案】x**', '__【定案】__x', '***【定案】***', '> 【定案】x', '> ## **【定案】** x', '\n\n  ## 【定案】x', '﻿【定案】x']) {
  test(`#1270 開頭是 ${JSON.stringify(head)} 時仍算定案留言`, () => {
    assert.equal(classifyComment(head, STAGES).stage?.name, '定案');
    assert.equal(startsWithMarker(head, '【定案】'), true);
  });
}
for (const body of ['照【定案】留言做', '「【定案】」開頭的留言已補', '`【定案】` 的寫法', '- 【定案】留言已補', '* 【定案】留言已補', '已處理。\n\n> 【定案】先前的內容', '## 進度\n【定案】已送出']) {
  test(`#1270 ${JSON.stringify(body)} 不算階段留言`, () => {
    assert.equal(classifyComment(body, STAGES).kind, 'none');
  });
}
test('#1270 略過標記前面有標題符號時仍算略過', () => {
  assert.deepEqual(classifyComment('## 【略過：套框架】方向已定', STAGES), { kind: 'skip', skipTargets: ['套框架'] });
});

// ---- 送出的指令 ----

test('#1270 PR 的留言與審查用同一套檢查', () => {
  for (const cmd of [
    'gh pr comment 7 --body "【審查】x"',
    'gh pr review 7 --comment --body "## 【審查】x"',
    'gh pr review 7 -cb "【審查】x"',
    'gh pr review --approve -b "【審查】x" 7',
    'gh -R a/b pr comment 7 -b "【審查】x"',
    'gh api repos/a/b/pulls/7/reviews -f event=COMMENT -f body="【審查】x"',
    'gh api repos/a/b/pulls/7/comments -f body="【審查】x" -f path=a.ts',
  ]) blockedAs(cmd, '審查');
  assert.equal(decide('gh pr comment 7 --body "【審查】x"', { loaded: ['code-review'] })[0].reason, 'loaded');
});

test('#1270 gh pr review 沒有本文時（只按核准）不擋下', () => {
  const [r] = decide('gh pr review 7 --approve');
  assert.equal(r.action, 'note');
  assert.equal(r.reason, 'no-stage-marker');
});

test('#1270 編輯既有留言，新內文帶標記時也檢查；刪除留言不算', () => {
  blockedAs('gh issue comment 5 --edit-last --body "【回顧】x"', '回顧');
  blockedAs('gh pr comment 5 --edit-last --body "【審查】x"', '審查');
  blockedAs('gh api -X PATCH repos/a/b/issues/comments/99 -f body="## 【定案】x"', '定案');
  blockedAs('gh api --method=PATCH /repos/a/b/pulls/comments/99 -f body="【審查】x"', '審查');
  blockedAs('gh api -XPUT repos/a/b/pulls/7/reviews/3 -f body="【審查】x"', '審查');
  assert.equal(detectCheckpoint('gh api -X DELETE repos/a/b/issues/comments/99'), null);
  assert.equal(detectCheckpoint('gh issue comment 5 --delete-last --yes'), null);
  assert.equal(detectCheckpoint('gh api repos/a/b/issues/comments/99'), null, '讀取不算');
  assert.equal(detectCheckpoint('gh api -X GET repos/a/b/issues/5/comments -f per_page=100'), null, '帶參數的讀取不算');
});

test('#1270 換行接續、迴圈與票號是變數的寫法也認得', () => {
  blockedAs('gh api \\\n  --method POST \\\n  repos/a/b/issues/5/comments \\\n  -f body="【定案】x"', '定案');
  blockedAs('for n in 1 2; do gh issue comment $n --body "【定案】x"; done', '定案');
  blockedAs('gh api "repos/a/b/issues/$N/comments" -f body="【定案】x"', '定案');
});

test('#1270 標題或字串裡提到留言指令，不算留言', () => {
  assert.equal(detectCheckpoint('gh issue create --title "gh pr comment 沒檢查" --body x'), null);
  assert.equal(detectCheckpoint('gh pr create --title "修正 issue comment 的判斷"'), 'pr');
  assert.equal(detectCheckpoint('echo "gh pr comment 1 --body x"'), null);
  assert.equal(detectCheckpoint('git commit -m "gh pr review 的本文"'), null);
});

// ---- 內文的來源 ----

const NOTE = { '/w/n.md': '## 【定案】x' };
const JSON_NOTE = { '/w/n.json': JSON.stringify({ body: '## 【定案】x' }) };
for (const [name, cmd, files] of [
  ['--body-file', 'gh issue comment 5 --body-file n.md', NOTE],
  ['--body-file=', 'gh issue comment 5 --body-file=n.md', NOTE],
  ['-F 檔案', 'gh issue comment 5 -F "n.md"', NOTE],
  ['-F 檔案（pr review）', 'gh pr review 5 -c -F n.md', NOTE],
  ['標準輸入：heredoc', "gh issue comment 5 -F - <<'EOF'\n## 【定案】x\nEOF"],
  ['標準輸入：重導向', 'gh issue comment 5 --body-file - < n.md', NOTE],
  ['標準輸入：here-string', 'gh issue comment 5 -F - <<< "【定案】x"'],
  ['標準輸入：cat 管線', 'cat n.md | gh issue comment 5 --body-file -', NOTE],
  ['標準輸入：printf 管線', "printf '%s\\n' '【定案】x' | gh issue comment 5 -F -"],
  ['標準輸入：echo 管線換行', 'echo "【定案】x" |\n  gh pr comment 5 -F -'],
  ['標準輸入：cat heredoc 管線', "cat <<'EOF' | gh issue comment 5 -F -\n【定案】x\nEOF"],
  ['--body "$(cat 檔案)"', 'gh issue comment 5 --body "$(cat n.md)"', NOTE],
  ['--body "$(< 檔案)"', 'gh issue comment 5 --body "$(< n.md)"', NOTE],
  ['--body "$(printf 多行)"', `gh issue comment 5 --body "$(printf '【定案】x (一)\n\n%s\n' "第二段；
第三段")"`],
  ['--body $\'…\'', "gh issue comment 5 --body $'## 【定案】x\\n第二行'"],
  ['gh api -F body=@檔案', `gh api ${API} -F body=@n.md`, NOTE],
  ['gh api --field body=@檔案', `gh api ${API} --field "body=@n.md"`, NOTE],
  ['gh api -F body=@-', `cat n.md | gh api ${API} -F body=@-`, NOTE],
  ['gh api --input 檔案', `gh api ${API} --input n.json`, JSON_NOTE],
  ['gh api --input=檔案（編輯）', 'gh api -X PATCH repos/a/b/issues/comments/9 --input=n.json', JSON_NOTE],
  ['gh api --input -', `gh api ${API} --input - <<'EOF'\n{"body":"## 【定案】x"}\nEOF`],
  ['同一個指令指定的變數：路徑', 'F=/w/n.md; gh issue comment 5 --body-file "$F"', NOTE],
  ['同一個指令指定的變數：內文', 'BODY="$(cat n.md)"\ngh issue comment 5 --body "$BODY"', NOTE],
  ['同一個指令先寫檔', "cat > t.md <<'EOF'\n【定案】x\nEOF\ngh pr comment 5 -F t.md"],
  ['同一個指令用 echo 寫檔再附加', "echo '## 【定案】x' > t.md\ncat >> t.md <<'EOF'\n內容\nEOF\ngh issue comment 5 -F t.md"],
  ['資料夾是變數，寫檔與送出同一個指令', "cat > \"$D/t.md\" <<'EOF'\n【定案】x\nEOF\ngh issue comment 5 -F \"$D/t.md\""],
]) {
  test(`#1270 內文來源 ${name}：讀得到，擋下沒載入 skill 的定案留言`, () => blockedAs(cmd, '定案', { files }));
}

test('#1270 -f body=@檔案 送出的就是那串字，不是檔案內容', () => {
  assert.equal(commentBodyHead(`gh api ${API} -f body=@n.md`, { readFile: () => '【定案】x' }), '@n.md');
});

test('#1270 --body 之後的旗標不算內文', () => {
  assert.equal(commentBodyHead('gh issue comment 5 --body "已合併" --repo a/b', { limit: Infinity }), '已合併');
});

// ---- 內文讀不到 ----

test('#1270 內文讀不到時擋下，訊息寫出讀得到的寫法', () => {
  for (const cmd of [
    'gh issue comment 5 --body-file nofile.md',
    'gh issue comment 5 --body-file "$NOTE"',
    'gh pr comment 5 --body "$BODY"',
    'gh issue comment 5 --body "## $TITLE"',
    'gh issue comment 5 --body "【$STAGE】x"',
    'gh issue comment 5 --body "$(node make.mjs)"',
    'node make.mjs | gh issue comment 5 --body-file -',
    'node make.mjs > n.md && gh issue comment 5 --body-file n.md',
    `gh api ${API} -F body=@nofile.md`,
    `gh api ${API} --input nofile.json`,
    `gh api ${API} --input - <<'EOF'\n不是 JSON\nEOF`,
  ]) {
    const r = unreadable(cmd, { files: NOTE });
    assert.match(r.message, /--body-file/);
    assert.match(r.message, /寫檔與送出/);
  }
});

test('#1270 變數或子指令只在內文中間時，讀得到開頭，不擋下', () => {
  for (const cmd of ['gh issue comment 5 --body "已合併 $SHA"', 'gh issue comment 5 --body "合併位置：$(git rev-parse HEAD)"']) {
    assert.equal(decide(cmd)[0].reason, 'no-stage-marker', cmd);
  }
  blockedAs('gh issue comment 5 --body "【定案】$X"', '定案');
});

test('#1270 enforce 是 false 時，內文讀不到只記錄', () => {
  const [r] = decide('gh issue comment 5 --body "$BODY"', { map: { ...MAP, enforce: false } });
  assert.equal(r.action, 'warn');
});

// ---- 各檢查共用同一個判斷 ----

const HEADED = '## 【定案】x\n圖的答案：不畫。使用者原話：「不用」\n';
test('#1270 定案檢查、依據段、對話長度提示：認得標題開頭與 PR 留言', (t) => {
  const cmd = "gh pr comment 5 -F - <<'EOF'\n## 【定案】x\nEOF";
  assert.equal(finalCommentOps(bash(cmd)).length, 1);
  assert.deepEqual(commentKinds(commentBodies(bash(cmd))[0]), ['定案']);
  assert.deepEqual(detectBoundaries(bash(cmd)), ['comment-final']);
  assert.equal(isCommentCommand(bash(cmd)), true);
  const dir = tmp(t);
  fs.writeFileSync(path.join(dir, 'n.json'), JSON.stringify({ body: '見 ask-matt/SKILL.md' }));
  assert.match(commentTexts(`gh api ${API} --input n.json`, { cwd: dir })[0], /ask-matt\/SKILL\.md/);
});

test('#1270 票上既有的留言：圖的答案、補記、決定查核都認得標題開頭', () => {
  assert.deepEqual(answerOf([{ body: HEADED }]), { decisions: 1, answer: 'none' });
  assert.equal(isAnswerOnlyComment({ body: `${HEADED}這則留言只補記，不改任何決定。` }), true);
  assert.equal(commentsFromDecision([{ body: '前文' }, { body: HEADED }]).noDecision, false);
  const audit = { body: '## 【決定查核】\n查的對象：規格 #9\n摘要值：0123456789ab', createdAt: '2026-12-02T00:00:00Z' };
  assert.equal(auditStatus([audit], 'spec', 9, 'x').found, 1);
  assert.equal(auditProblem({ number: 9, createdAt: '2026-12-01T00:00:00Z', comments: [audit] }), null);
});

test('#1270 活動紀錄：標題開頭的定案與回顧都記；PR 的留言不算票的留言；編輯時記留言編號', () => {
  const kinds = (command) => extractProofActivities(bash(command), MAP);
  assert.deepEqual(kinds('gh issue comment 5 --body "## 【定案】x"'), [{ kind: 'comment-issue', issue: 5 }, { kind: 'decision-comment', issue: 5 }]);
  assert.deepEqual(kinds('gh pr comment 5 --body "## 【回顧】x"'), [{ kind: 'retro-comment' }]);
  assert.deepEqual(kinds('gh api -X PATCH repos/a/b/issues/comments/99 -f body="【回顧】x"'), [{ kind: 'retro-comment', commentId: '99' }]);
  assert.deepEqual(kinds('gh issue comment 5 --body "照【定案】與【回顧】做"'), [{ kind: 'comment-issue', issue: 5 }]);
});

test('#1270 只有 comment-lib.mjs 比對階段標記，其他檢查不各自比對', () => {
  const own = /startsWith\(\s*(?:[A-Z_]*MARK(?:ER)?\b|s\.marker|['"`]【)|indexOf\(\s*(?:[A-Z_]*MARK(?:ER)?\b|['"`]【)|\/[^/\n]*【(?:定案|對打收斂|套框架|審查|回顧|決定查核|查核)】[^/\n]*\/[a-z]*\.(?:test|exec)/;
  const bad = fs
    .readdirSync(here)
    .filter((f) => f.endsWith('.mjs') && !f.endsWith('.test.mjs') && f !== 'comment-lib.mjs')
    .filter((f) => own.test(fs.readFileSync(path.join(here, f), 'utf8')));
  assert.deepEqual(bad, []);
});

// ---- 試跑的模組 ----

test('#1270 試跑模組：認得前面指令寫過的檔案；檔案已不在的留言不算擋下；讀不到的寫法算擋下', async (t) => {
  const { check: trial, stats } = (await import('./trial-check-checkpoint-comment.mjs')).createCheck();
  const { trialRun } = await import('./trial-run.mjs');
  const dir = tmp(t);
  const now = Date.parse('2026-12-06T12:00:00Z');
  const line = (minute, name, input) => JSON.stringify({ type: 'assistant', sessionId: 'sess-t', cwd: '/gone', timestamp: `2026-12-06T10:0${minute}:00Z`, message: { role: 'assistant', content: [{ type: 'tool_use', id: `t${minute}`, name, input }] } });
  const lines = [
    line(0, 'Write', { file_path: '/gone/a.md', content: '## 【定案】x' }),
    line(1, 'Bash', { command: 'gh issue comment 5 --body-file a.md' }),
    line(2, 'Bash', { command: "cat > b.md <<'EOF'\n【審查】x\nEOF" }),
    line(3, 'Bash', { command: 'gh pr comment 5 --body-file b.md' }),
    line(4, 'Bash', { command: 'gh issue comment 5 --body-file c.md' }),
    line(5, 'Bash', { command: 'gh issue comment 5 --body "$BODY"' }),
    line(6, 'Bash', { command: 'gh issue comment 5 --body "已合併"' }),
  ];
  fs.writeFileSync(path.join(dir, 'sess-t.jsonl'), `${lines.join('\n')}\n`);
  const r = await trialRun(trial, { dir, now });
  assert.deepEqual(r.byReason, { 'skill-not-loaded': 2, 'body-unreadable': 1 });
  assert.equal(stats['file-gone'], 1);
});
