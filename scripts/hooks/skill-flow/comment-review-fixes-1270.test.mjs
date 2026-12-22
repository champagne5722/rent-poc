// #1270 審查後的修正：printf 不會停、讀檔沒有上限、改寫檔案的指令、未加引號的 heredoc 指定、互動式送出、
// 共用判斷函式、試跑模組不在 import 時留狀態、巢狀太深、內文取自正確的陳述。
// 會卡住的情況在子行程裡跑，設逾時。暫存目錄在測試結束時清掉。
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { classifyComment, commentBodyHead, decideCheckpoints } from './checkpoint-lib.mjs';
import { findOperations } from './command-ops.mjs';
import { READ_LIMIT, readFileHead } from './shell-text.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const MAP = { ...JSON.parse(fs.readFileSync(path.join(here, 'skill-map.json'), 'utf8')), enforce: true };
const tmp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-1270r-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const bash = (command, cwd = '/w') => ({ session_id: 's', tool_name: 'Bash', tool_input: { command }, cwd });
const decide = (command, { files = {}, cwd = '/w', readFile } = {}) =>
  decideCheckpoints(bash(command, cwd), MAP, {
    hasLoaded: () => false,
    readFile:
      readFile ??
      ((p) => {
        if (p in files) return files[p];
        throw new Error('ENOENT');
      }),
  });

/** 在子行程判斷，逾時代表卡住。回傳每個指令第一筆結果的原因。 */
function decideInChild(commands, cwd, timeout = 8000) {
  const script = `import { decideCheckpoints } from ${JSON.stringify(path.join(here, 'checkpoint-lib.mjs'))};
import fs from 'node:fs';
const map = { ...JSON.parse(fs.readFileSync(${JSON.stringify(path.join(here, 'skill-map.json'))}, 'utf8')), enforce: true };
const out = ${JSON.stringify(commands)}.map((command) => decideCheckpoints({ session_id: 's', tool_name: 'Bash', tool_input: { command }, cwd: ${JSON.stringify(cwd)} }, map, { hasLoaded: () => false })[0]?.reason ?? 'none');
process.stdout.write(JSON.stringify(out));`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', timeout });
  assert.equal(r.signal, null, `卡住超過 ${timeout} ms`);
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

test('#1270 審查 1：printf 的格式含 %%s、%%b 時會結束', (t) => {
  const dir = tmp(t);
  const out = decideInChild([`printf '%%s\\n' x > ${dir}/a.txt`, `X="$(printf '%%s' y)"`, `gh issue comment 5 --body "$(printf '%%s' x)"`, `printf '%%b%s' a b > ${dir}/b.txt`], dir);
  assert.deepEqual(out, ['none', 'none', 'no-stage-marker', 'none']);
});

test('#1270 審查 2：裝置檔、具名管道不讀；大檔只讀開頭', (t) => {
  const dir = tmp(t);
  execFileSync('mkfifo', [path.join(dir, 'pipe')]);
  const big = path.join(dir, 'big.md');
  fs.writeFileSync(big, `## 【定案】x\n${'a'.repeat(READ_LIMIT * 3)}`);
  const out = decideInChild(['cat /dev/zero > /dev/null', `echo x >> ${dir}/pipe`, `npm test | tee -a ${big}`, 'gh issue comment 5 --body-file /dev/zero', `gh issue comment 5 --body-file ${dir}/pipe`, `gh issue comment 5 --body-file ${big}`], dir);
  assert.deepEqual(out, ['none', 'none', 'none', 'body-unreadable', 'body-unreadable', 'skill-not-loaded']);
  const head = Buffer.byteLength(readFileHead(big));
  assert.ok(head <= READ_LIMIT + 3 && head > READ_LIMIT - 8, `讀了 ${head} 位元組`);
  assert.equal(readFileHead('/dev/zero'), null);
});

test('#1270 審查 2：同一個指令裡同一個檔只讀一次', () => {
  let reads = 0;
  const readFile = (p) => {
    if (p !== '/w/n.md') throw new Error('ENOENT');
    reads += 1;
    return '【定案】x';
  };
  const [r] = decide('cat n.md > a.md; cat n.md >> b.md; gh issue comment 5 --body-file n.md', { readFile });
  assert.equal(r.reason, 'skill-not-loaded');
  assert.equal(reads, 1);
});

test('#1270 審查 3：同一個指令用 cp、mv、sed -i、ln、install、rsync 改寫的檔，內容不明，擋下', () => {
  const files = { '/w/final.md': '【定案】x', '/w/n.md': '沒有標記' };
  for (const cmd of ['cp final.md n.md', 'cp -f final.md /w/n.md', 'mv final.md n.md', "sed -i '' 's/a/b/' n.md", 'sed -i.bak s/a/b/ n.md', 'ln -sf final.md n.md', 'install -m 644 final.md n.md', 'rsync -a final.md n.md', 'cp final.md .']) {
    const target = cmd.endsWith(' .') ? 'final.md' : 'n.md';
    const [r] = decide(`${cmd} && gh issue comment 5 --body-file ${target}`, { files });
    assert.equal(r.reason, 'body-unreadable', cmd);
  }
  assert.equal(decide('cp final.md other.md && gh issue comment 5 --body-file n.md', { files })[0].reason, 'no-stage-marker');
});

test('#1270 審查 4：NAME=$(cat <<EOF … EOF) 之後用 --body "$NAME"，讀得到', () => {
  for (const tag of ['EOF', "'EOF'"]) {
    const [r] = decide(`BODY=$(cat <<${tag}\n## 【定案】x\nEOF\n)\ngh issue comment 5 --body "$BODY"`);
    assert.equal(r.reason, 'skill-not-loaded', tag);
  }
  assert.equal(decide('BODY=$(cat <<EOF\n$X 【定案】\nEOF\n)\ngh issue comment 5 --body "$BODY"')[0].reason, 'body-unreadable');
});

test('#1270 審查 5：用瀏覽器或編輯器寫內文、只有 --edit-last 時放行並記錄，原因代號另立', () => {
  for (const cmd of ['gh issue comment 5 --web', 'gh issue comment 5 -w', 'gh pr comment 5 --editor', 'gh issue comment 5 -e', 'gh issue comment 5 --edit-last', 'gh pr review 5 --comment --editor']) {
    const [r] = decide(cmd);
    assert.equal(r.action, 'note', cmd);
    assert.equal(r.reason, 'body-interactive', cmd);
    assert.equal(r.message, undefined, cmd);
  }
  assert.equal(decide('gh issue comment 5 --edit-last --body "$X"')[0].reason, 'body-unreadable');
});

test('#1270 審查 6：略過標記與開頭判斷都用共用函式，comment-lib.mjs 以外不得呼叫 stripDecoration', () => {
  assert.deepEqual(classifyComment('> **【略過：套框架】** x', MAP.checkpoints.comment), { kind: 'skip', skipTargets: ['套框架'] });
  const bad = fs
    .readdirSync(here)
    .filter((f) => f.endsWith('.mjs') && !f.endsWith('.test.mjs') && f !== 'comment-lib.mjs')
    .filter((f) => /stripDecoration|【略過/.test(fs.readFileSync(path.join(here, f), 'utf8')));
  assert.deepEqual(bad, []);
});

test('#1270 審查 7：試跑模組 import 時不註冊 exit 事件，狀態由入口建立', () => {
  const script = `const before = process.listenerCount('exit');
const mod = await import(${JSON.stringify(path.join(here, 'trial-check-checkpoint-comment.mjs'))});
const a = mod.createCheck(); const b = mod.createCheck();
process.stdout.write(JSON.stringify({ added: process.listenerCount('exit') - before, fresh: a.stats !== b.stats, id: a.check.id, hasDefault: 'default' in mod }));`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', timeout: 8000 });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), { added: 0, fresh: true, id: 'checkpoint-comment', hasDefault: false });
});

test('#1270 審查 8：$( 與雙引號巢狀太深時當作讀不到，不丟出例外', () => {
  const deep = `gh issue comment 5 --body "${'$(echo "'.repeat(4000)}x${'")'.repeat(4000)}"`;
  const [r] = decide(deep);
  assert.equal(r.reason, 'body-unreadable');
});

test('#1270 審查 9：沒有傳 heredoc 時，內文取自送出的那個陳述', () => {
  assert.equal(commentBodyHead('cd /w && gh issue comment 5 --body "【定案】y"'), '【定案】y');
  assert.equal(commentBodyHead("cd /w\ngh issue comment 5 --body-file - <<'EOF'\n【回顧】z\nEOF"), '【回顧】z');
  assert.equal(findOperations('cd /w && gh issue comment 5 --body x', () => 'x').length, 2);
});
