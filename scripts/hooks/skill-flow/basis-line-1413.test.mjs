// #1413 的測試：S2-05 依據行檢查的兩處判斷。判斷表在 README 的「S2-05 依據行檢查的判斷表（#1413）」。
// 一、決策紀錄：目前資料夾沒有、本機記錄的 origin/dev 有，通過；兩邊都沒有，擋下並寫明查過哪裡；讀不到 origin/dev 時照資料夾的結果。
// 二、開票寫在函式、for、while 等裡面：本文讀不到時擋下；只是文字提到不擋。
// 不連網路。git 倉庫建在暫存目錄，origin/dev 用本機的記錄代替。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createBasisLineCheck, createOps, lookupAdr } from './basis-line-checks.mjs';
import { GithubUnavailable } from './check-lib.mjs';

const mk = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const git = (cwd, ...args) =>
  execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', env: Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))) }).trim();

/** 資料夾停在舊提交（只有 ADR-0001），本機記錄的 origin/dev 在新提交（多了 ADR-0119）。 */
function laggingRepo({ withOriginDev = true } = {}) {
  const dir = mk('basis-1413-');
  git(dir, 'init', '-q', '-b', 'work');
  fs.mkdirSync(path.join(dir, 'docs', 'adr'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'docs', 'adr', '0001-old.md'), 'old');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'old');
  fs.writeFileSync(path.join(dir, 'docs', 'adr', '0119-new.md'), 'new');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'new');
  if (withOriginDev) git(dir, 'update-ref', 'refs/remotes/origin/dev', 'HEAD');
  git(dir, 'checkout', '-q', 'HEAD~1');
  return dir;
}

const body = (line) => `## What\n\n說明\n\n${line}\n`;
const ctx = { hasLoaded: () => true };
const evaluate = (check, command, cwd, c = ctx) => check.evaluate({ tool_name: 'Bash', tool_input: { command }, cwd, hook_event_name: 'PreToolUse' }, c);
const issuesOk = { issueExists: async () => true, fetchParent: async () => ({ labels: [] }) };

// ---- 決策紀錄 ----

test('#1413 A 目前資料夾有這份紀錄：通過，不呼叫 git', () => {
  const dir = laggingRepo();
  let calls = 0;
  const r = lookupAdr('0001', { cwd: dir, gitRun: () => { calls += 1; return ''; } });
  assert.equal(r.found, true);
  assert.equal(calls, 0);
});

test('#1413 B 資料夾落後、origin/dev 有這份紀錄：通過', async () => {
  const dir = laggingRepo();
  assert.equal(fs.existsSync(path.join(dir, 'docs', 'adr', '0119-new.md')), false);
  const f = path.join(dir, 'b.md');
  fs.writeFileSync(f, body('依據的決定：ADR-0119'));
  const check = createBasisLineCheck(issuesOk);
  const r = await evaluate(check, `gh issue create --title x --body-file ${f}`, dir);
  assert.equal(r.violation, false);
  assert.equal(r.reason, 'basis-ok');
});

test('#1413 C 兩邊都沒有：擋下，訊息寫明查過兩處並提醒 git fetch origin dev', async () => {
  const dir = laggingRepo();
  const f = path.join(dir, 'b.md');
  fs.writeFileSync(f, body('依據的決定：ADR-0999'));
  const r = await evaluate(createBasisLineCheck(issuesOk), `gh issue create --title x --body-file ${f}`, dir);
  assert.equal(r.violation, true);
  assert.equal(r.reason, 'basis-adr-not-found');
  assert.match(r.message, /目前資料夾的 docs\/adr/);
  assert.match(r.message, /origin\/dev/);
  assert.match(r.message, /git fetch origin dev/);
});

test('#1413 D 讀不到 origin/dev：照資料夾的結果擋下，訊息只寫查過資料夾，不提醒 fetch 以外的事', async () => {
  const dir = laggingRepo({ withOriginDev: false });
  const f = path.join(dir, 'b.md');
  fs.writeFileSync(f, body('依據的決定：ADR-0119'));
  const r = await evaluate(createBasisLineCheck(issuesOk), `gh issue create --title x --body-file ${f}`, dir);
  assert.equal(r.violation, true);
  assert.equal(r.reason, 'basis-adr-not-found');
  assert.match(r.message, /目前資料夾的 docs\/adr/);
  assert.match(r.message, /沒有查到 origin\/dev/);
  assert.match(r.message, /git fetch origin dev/);
});

test('#1413 D 資料夾有、與 origin/dev 無關的決策紀錄，讀不到 origin/dev 也通過（和以前相同）', () => {
  const dir = laggingRepo({ withOriginDev: false });
  assert.equal(lookupAdr('0001', { cwd: dir }).found, true);
});

test('#1413 E 找不到 docs/adr：丟 GithubUnavailable（放行，和以前相同）', () => {
  const dir = mk('basis-1413-none-');
  assert.throws(() => lookupAdr('0001', { cwd: dir }), GithubUnavailable);
});

test('#1413 git 呼叫清掉 GIT_ 開頭的環境變數：GIT_DIR 指到別處也查得到 origin/dev', () => {
  const dir = laggingRepo();
  const other = mk('basis-1413-other-');
  git(other, 'init', '-q');
  const saved = { GIT_DIR: process.env.GIT_DIR, GIT_INDEX_FILE: process.env.GIT_INDEX_FILE };
  process.env.GIT_DIR = path.join(other, '.git');
  process.env.GIT_INDEX_FILE = path.join(other, 'nope');
  try {
    assert.equal(lookupAdr('0119', { cwd: dir }).found, true);
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test('#1413 git 呼叫用 -c 以外的參數時，環境裡不帶 GIT_ 變數（注入的 gitRun 收到清過的環境）', () => {
  const dir = laggingRepo();
  process.env.GIT_WORK_TREE = '/nonexistent';
  let seen = null;
  try {
    lookupAdr('0119', { cwd: dir, gitRun: (args, opts) => { seen = opts.env; return ''; } });
  } finally {
    delete process.env.GIT_WORK_TREE;
  }
  assert.ok(seen);
  assert.equal(Object.keys(seen).some((k) => k.startsWith('GIT_')), false);
});

test('#1413 origin/dev 的檔名只比對編號開頭：0119 不會因為 01190-x 而通過', () => {
  const dir = laggingRepo();
  assert.equal(lookupAdr('011', { cwd: dir }).found, false);
});

// ---- 開票的寫法 ----

const dirWithBody = (content = body('依據的決定：沒有')) => {
  const dir = mk('basis-1413-ops-');
  fs.mkdirSync(path.join(dir, 'docs', 'adr'), { recursive: true });
  const f = path.join(dir, 'b.md');
  fs.writeFileSync(f, content);
  return { dir, f };
};

const NESTED = [
  ['函式（大括號）', (f) => `mk(){ gh issue create --title "$1" --body-file "$2" | tail -1; } && T1=$(mk "x" ${f})`],
  ['函式（function 關鍵字）', (f) => `function mk { gh issue create --title "$1" --body-file "$2"; }; mk x ${f}`],
  ['for', (f) => `for f in ${f}; do gh issue create --title x --body-file "$f"; done`],
  ['while', (f) => `while read f; do gh issue create --title x --body-file "$f"; done < ${f}`],
  ['until', (f) => `until gh issue create --title x --body-file "$f"; do sleep 1; done`],
  ['if', (f) => `if true; then gh issue create --title x --body-file "$f"; fi`],
  ['else', (f) => `if false; then echo no; else gh issue create --title x --body-file "$f"; fi`],
  ['大括號群組', (f) => `{ gh issue create --title x --body-file "$f"; }`],
  ['for 加前綴字', (f) => `for f in a; do time gh issue create --title x --body-file "$f"; done`],
  ['for 加環境變數', (f) => `for f in a; do GH_HOST=github.com gh issue create --title x --body-file "$f"; done`],
  ['for 加 gh api', (f) => `for f in a; do gh api repos/o/r/issues -f title=x -F body=@"$f"; done`],
  ['case', (f) => `case a in a) gh issue create --title x --body-file "$f";; esac`],
];

for (const [name, build] of NESTED) {
  test(`#1413 開票寫在${name}裡、本文讀不到：擋下，訊息給直接開票的寫法`, async () => {
    const { dir, f } = dirWithBody();
    const r = await evaluate(createBasisLineCheck(issuesOk), build(f), dir);
    // case 的樣式在以前就認得（陳述以 gh 開頭），本文讀不到時放行；這兩列結果不變
    if (name === 'case') {
      assert.equal(r.violation, false);
      assert.equal(r.reason, 'body-unreadable');
      return;
    }
    assert.equal(r.violation, true, name);
    assert.equal(r.reason, 'nested-issue-create');
    assert.match(r.message, /S2-05/);
    assert.match(r.message, /gh issue create --title "<標題>" --body-file <本文檔案的完整路徑>/);
    assert.match(r.message, /依據的決定：/);
    assert.match(r.message, /整個指令沒有執行/);
  });
}

test('#1413 開票寫在函式裡、本文寫死而且讀得到：照依據行判斷（有依據行通過）', async () => {
  const { dir, f } = dirWithBody(body('依據的決定：沒有'));
  const r = await evaluate(createBasisLineCheck(issuesOk), `mk(){ gh issue create --title "$1" --body-file ${f}; }; mk x`, dir);
  assert.equal(r.violation, false);
  assert.equal(r.reason, 'basis-ok');
});

test('#1413 開票寫在 for 裡、本文寫死而且讀得到、沒有依據行：擋下 no-basis-line', async () => {
  const { dir, f } = dirWithBody(body('沒有那一行'));
  const r = await evaluate(createBasisLineCheck(issuesOk), `for i in 1; do gh issue create --title x --body-file ${f}; done`, dir);
  assert.equal(r.violation, true);
  assert.equal(r.reason, 'no-basis-line');
});

test('#1413 開票寫在迴圈裡，本文用 heredoc 寫死：照依據行判斷', async () => {
  const { dir } = dirWithBody();
  const cmd = `for i in 1; do gh issue create --title x --body-file - <<'EOF'\n${body('依據的決定：沒有')}\nEOF\ndone`;
  const r = await evaluate(createBasisLineCheck(issuesOk), cmd, dir);
  assert.equal(r.violation, false);
  assert.equal(r.reason, 'basis-ok');
});

test('#1413 沒載入 to-spec、to-tickets：寫在函式裡的開票不檢查（例如 wayfinder 的地圖）', async () => {
  const { dir, f } = dirWithBody();
  const r = await evaluate(createBasisLineCheck(issuesOk), `mk(){ gh issue create --title "$1" --body-file "$2"; }; mk x ${f}`, dir, { hasLoaded: () => false });
  assert.equal(r.violation, false);
  assert.equal(r.reason, 'not-spec-or-ticket');
});

test('#1413 寫在函式裡、帶 --parent 且上層是地圖：不適用（map-child）', async () => {
  const { dir, f } = dirWithBody();
  const check = createBasisLineCheck({ ...issuesOk, fetchParent: async () => ({ labels: ['wayfinder:map'] }) });
  const r = await evaluate(check, `mk(){ gh issue create --title "$1" --parent 610 --body-file "$2"; }; mk x ${f}`, dir);
  assert.equal(r.violation, false);
  assert.equal(r.reason, 'map-child');
});

test('#1413 最外層直接開票、本文是變數：仍然放行（body-unreadable，和以前相同）', async () => {
  const { dir } = dirWithBody();
  const r = await evaluate(createBasisLineCheck(issuesOk), 'gh issue create --title x --body-file "$B"', dir);
  assert.equal(r.violation, false);
  assert.equal(r.reason, 'body-unreadable');
});

// ---- 只是文字提到 ----

const MENTIONS = [
  ['echo', () => 'echo "gh issue create --title x"'],
  ['printf 寫檔', () => `printf 'mk(){ gh issue create --title "$1" --body-file "$2"; }\\n' > /tmp/x.sh`],
  ['grep', () => 'grep -rn "gh issue create" scripts'],
  ['rg', () => "rg 'for f in a; do gh issue create' docs"],
  ['cat heredoc 寫檔', () => `cat > /tmp/x.sh <<'EOF'\nmk(){ gh issue create --title "$1" --body-file "$2"; }\nfor f in a; do gh issue create --body-file "$f"; done\nEOF`],
  ['git commit 訊息', () => 'git commit -m "改 for f in a; do gh issue create --title x; done 的判斷"'],
  ['迴圈裡的 echo', () => 'for f in a b; do echo gh issue create "$f"; done'],
  ['函式裡的 grep', () => 'f(){ grep "gh issue create" "$1"; }; f x'],
  ['gh issue comment 在迴圈裡', () => 'for n in 1 2; do gh issue comment "$n" --body "gh issue create"; done'],
  ['gh pr create 在函式裡', () => 'mk(){ gh pr create --title "$1" --body "issue create"; }; mk x'],
  ['gh issue list 在迴圈裡', () => 'for l in a; do gh issue list --label "$l" --search "create"; done'],
  ['gh api 的留言在迴圈裡', () => 'for n in 1; do gh api repos/o/r/issues/$n/comments -f body="x"; done'],
];

for (const [name, build] of MENTIONS) {
  test(`#1413 只是文字提到或不是開票（${name}）：不擋`, async () => {
    const { dir } = dirWithBody();
    const r = await evaluate(createBasisLineCheck(issuesOk), build(), dir);
    assert.equal(r.violation, false);
    assert.equal(r.reason, 'not-issue-create');
    assert.deepEqual(createOps({ tool_name: 'Bash', tool_input: { command: build() }, cwd: dir }), []);
  });
}

test('#1413 gh issue create 的全域旗標（-R owner/repo）在子指令之前，寫在迴圈裡也認得', async () => {
  const { dir } = dirWithBody();
  const r = await evaluate(createBasisLineCheck(issuesOk), 'for f in a; do gh -R o/r issue create --title x --body-file "$f"; done', dir);
  assert.equal(r.reason, 'nested-issue-create');
});
