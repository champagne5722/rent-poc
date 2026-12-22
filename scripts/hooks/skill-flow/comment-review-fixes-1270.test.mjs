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

// ---------- #1270 複查（commit 2d8cefaf2）----------

test('#1270 複查必改 1：$( ) 裡不只一個陳述或有管線、分號時，內文維持讀不到', () => {
  const files = { '/w/note.json': '{"body":"## 【定案】x"}', '/w/draft.md': '說明\n說明\n## 【定案】z\n', '/w/n.md': '## 【定案】n' };
  for (const sub of ['cat note.json | jq -r .body', "cat draft.md | sed '1,2d'", 'echo; cat n.md', 'cat n.md; echo', 'cat n.md && echo', 'cat n.md\necho']) {
    const [r] = decide(`BODY=$(${sub})\ngh issue comment 5 --body "$BODY"`, { files });
    assert.equal(r.reason, 'body-unreadable', sub);
    assert.equal(r.action, 'block', sub);
  }
  // 單一陳述照常讀得到
  for (const cmd of ['BODY=$(cat n.md)\ngh issue comment 5 --body "$BODY"', 'BODY=$(\ncat n.md\n)\ngh issue comment 5 --body "$BODY"', 'export BODY=$(cat n.md)\ngh issue comment 5 --body "$BODY"']) {
    assert.equal(decide(cmd, { files })[0].reason, 'skill-not-loaded', cmd);
  }
});

test('#1270 複查必改 2：do、then、{、sudo、command 與路徑開頭的 cp 同樣當作改寫檔案', () => {
  const files = { '/w/body.md': '舊內容沒有標記', '/w/c-5.md': '## 【定案】x', '/w/n.md': '舊內容沒有標記' };
  for (const cp of ['cp "c-$n.md" body.md', '/bin/cp "c-$n.md" body.md', 'command cp "c-$n.md" body.md', 'sudo cp "c-$n.md" body.md', 'env X=1 cp "c-$n.md" body.md', 'mv "c-$n.md" body.md']) {
    const [r] = decide(`for n in 5 6; do ${cp}; gh issue comment "$n" --body-file body.md; done`, { files });
    assert.equal(r.reason, 'body-unreadable', cp);
  }
  assert.equal(decide('for n in 5 6; do sed -i "" s/a/b/ n.md; gh issue comment "$n" --body-file n.md; done', { files })[0].reason, 'body-unreadable');
  assert.equal(decide('{ cp c-5.md n.md; gh issue comment 5 --body-file n.md; }', { files })[0].reason, 'body-unreadable');
});

test('#1270 複查必改 2：do、then 之後的 echo 寫檔與變數指定讀得到，不誤擋', () => {
  const files = {};
  const a = decide('for n in 5 6; do echo "進度 $n" > n.md; gh issue comment "$n" --body-file n.md; done', { files });
  assert.deepEqual([a[0].reason, a[0].action], ['no-stage-marker', 'note']);
  const b = decide('if true; then BODY="已完成"; gh issue comment 5 --body "$BODY"; fi');
  assert.deepEqual([b[0].reason, b[0].action], ['no-stage-marker', 'note']);
  assert.equal(decide('if true; then BODY="## 【定案】x"; gh issue comment 5 --body "$BODY"; fi')[0].reason, 'skill-not-loaded');
  assert.equal(decide('for n in 5; do printf "## 【定案】%s" "$n" > n.md; gh issue comment 5 --body-file n.md; done')[0].reason, 'skill-not-loaded');
});

test('#1270 複查建議 1：旗標與值黏在一起（-b"$BODY"）時不當作互動式', () => {
  for (const cmd of ['gh issue comment 5 --edit-last -b"$BODY"', 'gh issue comment 5 --edit-last -F"$F"', 'gh issue comment 5 -w -b"$BODY"']) {
    const [r] = decide(cmd);
    assert.equal(r.reason, 'body-unreadable', cmd);
  }
  assert.equal(decide('gh issue comment 5 --edit-last')[0].reason, 'body-interactive');
});

test('#1270 複查建議 2：rsync、cp -r 複製資料夾之後，資料夾底下的檔案內容不明', (t) => {
  const dir = tmp(t);
  fs.mkdirSync(path.join(dir, 'src'));
  fs.mkdirSync(path.join(dir, 'notes'));
  const files = { [`${dir}/notes/n.md`]: '舊內容沒有標記', [`${dir}/src/n.md`]: '## 【定案】s' };
  for (const cmd of ['rsync -a src/ notes/', 'cp -R src/ notes/', 'cp -r src notes', 'cp -r src fresh', 'mv src notes']) {
    const target = cmd.endsWith('fresh') ? 'fresh/src/n.md' : cmd.startsWith('mv') ? 'notes/src/n.md' : 'notes/n.md';
    const [r] = decide(`${cmd} && gh issue comment 5 --body-file ${target}`, { files, cwd: dir });
    assert.equal(r.reason, 'body-unreadable', cmd);
  }
  // 沒有動到的資料夾照常讀
  assert.equal(decide('rsync -a src/ other/ && gh issue comment 5 --body-file notes/n.md', { files, cwd: dir })[0].reason, 'no-stage-marker');
});

test('#1270 複查建議 3：perl 的 -M、-I、-e 等不是 -i，不當作改檔', () => {
  const files = { '/w/n.md': '## 【定案】x' };
  for (const cmd of ["perl -Mstrict -ne 'print' n.md", "perl -MList::Util -e 1 n.md", 'perl -I lib -ne 1 n.md', "perl -ne 'print' n.md"]) {
    assert.equal(decide(`${cmd}; gh issue comment 5 --body-file n.md`, { files })[0].reason, 'skill-not-loaded', cmd);
  }
  for (const cmd of ["perl -pi -e 's/a/b/' n.md", "perl -i.bak -pe 's/a/b/' n.md", "perl -p -i -e 's/a/b/' n.md", "perl -Mstrict -pi -e 's/a/b/' n.md"]) {
    assert.equal(decide(`${cmd}; gh issue comment 5 --body-file n.md`, { files })[0].reason, 'body-unreadable', cmd);
  }
});

test('#1270 複查建議 4：擋下訊息的常見原因提到 cp、mv、sed -i', () => {
  const [r] = decide('gh issue comment 5 --body "$X"');
  assert.equal(r.reason, 'body-unreadable');
  assert.match(r.message, /cp/);
  assert.match(r.message, /mv/);
  assert.match(r.message, /sed -i/);
});

test('#1270 第三輪必改：if、case、while、for 結束之後，裡面改過的變數與檔案讀不到', () => {
  const blocked = [
    'if true; then BODY="【審查】通過"; else BODY="檢查未過"; fi; gh pr comment 5 --body "$BODY"',
    'if true; then BODY="【審查】通過"; fi; gh pr comment 5 --body "$BODY"',
    'case x in a) BODY="【審查】通過";; *) BODY="檢查未過";; esac; gh pr comment 5 --body "$BODY"',
    'while false; do BODY="【審查】通過"; done; gh pr comment 5 --body "$BODY"',
    'for f in a b; do BODY="$f"; done; gh pr comment 5 --body "$BODY"',
    'if true; then echo "【審查】通過" > n.md; else echo 檢查未過 > n.md; fi; gh pr comment 5 --body-file n.md',
    'if true; then if true; then BODY=x; fi; fi; BODY2=1; gh pr comment 5 --body "$BODY"',
  ];
  for (const cmd of blocked) assert.equal(decide(cmd)[0].reason, 'body-unreadable', cmd);
  // 同一個分支裡先改再留言，照內容判斷
  assert.equal(decide('if true; then BODY="【定案】x"; gh pr comment 5 --body "$BODY"; fi')[0].reason, 'skill-not-loaded');
  assert.equal(decide('if true; then echo "【定案】x" > n.md; gh pr comment 5 --body-file n.md; fi')[0].reason, 'skill-not-loaded');
  // 區塊之外的變數照常
  assert.equal(decide('BODY="【定案】x"; if true; then echo hi; fi; gh pr comment 5 --body "$BODY"')[0].reason, 'skill-not-loaded');
});

test('#1270 第三輪建議 1：cp -r 之後的寫入優先；寫入之後的 cp -r 仍使內容不明', () => {
  const files = { '/w/out/n.md': '舊的' };
  assert.equal(decide('cp -r a out; echo "【定案】x" > out/n.md; gh issue comment 5 --body-file out/n.md', { files })[0].reason, 'skill-not-loaded');
  assert.equal(decide('echo "【定案】x" > out/n.md; cp -r a out; gh issue comment 5 --body-file out/n.md', { files })[0].reason, 'body-unreadable');
});

test('#1270 第三輪建議 2：do 前綴的 NAME=$(cat 檔) 讀得到', () => {
  const files = { '/w/c.md': '【定案】x' };
  assert.equal(decide('for f in a; do BODY=$(cat c.md); gh issue comment 5 --body "$BODY"; done', { files })[0].reason, 'skill-not-loaded');
  assert.equal(decide('while true; do BODY=$(cat c.md); gh issue comment 5 --body "$BODY"; done', { files })[0].reason, 'skill-not-loaded');
});

test('#1270 第四輪必改：cp -r 之後用 >> 附加，附加前的內容讀不到；較晚的 > 寫入優先', (t) => {
  const dir = tmp(t);
  fs.mkdirSync(path.join(dir, 'tpl'));
  const files = { [`${dir}/tpl/n.md`]: '## 【定案】x', [`${dir}/out/n.md`]: '## 【定案】舊' };
  const run = (cmd) => decide(cmd, { files, cwd: dir })[0].reason;
  assert.equal(run('cp -r tpl/. out; echo "補充" >> out/n.md; gh issue comment 5 --body-file out/n.md'), 'body-unreadable');
  assert.equal(run('cp -r tpl out; echo "補充" | tee -a out/tpl/n.md >/dev/null; gh issue comment 5 --body-file out/tpl/n.md'), 'body-unreadable');
  assert.equal(run('cp -r tpl/. out; echo "【定案】新" > out/n.md; echo "補充" >> out/n.md; gh issue comment 5 --body-file out/n.md'), 'skill-not-loaded');
});

test('#1270 第四輪 1：case 的樣式名稱叫 done、fi、esac 時不當作區塊結束', () => {
  for (const name of ['done', 'fi']) {
    const cmd = `case $s in open) BODY="A";; ${name}) BODY="B";; esac; gh pr comment 5 --body "$BODY"`;
    assert.equal(decide(cmd)[0].reason, 'body-unreadable', name);
  }
});

test('#1270 第四輪 2：同一行的 else if 清掉外層前一分支的值', () => {
  assert.equal(decide('if a; then BODY="【定案】x"; else if b; then echo; fi; gh pr comment 5 --body "$BODY"; fi')[0].reason, 'body-unreadable');
});

test('#1270 第四輪 3：case 的後一個分支看不到前一個分支的值', () => {
  assert.equal(decide('case $s in a) BODY="【定案】x";; b) gh pr comment 5 --body "$BODY";; esac')[0].reason, 'body-unreadable');
  assert.equal(decide('case $s in a) BODY="【定案】x"; gh pr comment 5 --body "$BODY";; esac')[0].reason, 'skill-not-loaded');
  assert.equal(decide('case $s in a) A=1; B=$(cat c.md); gh pr comment 5 --body "$B";; esac', { files: { '/w/c.md': '【定案】x' } })[0].reason, 'skill-not-loaded');
});
