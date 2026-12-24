// #1413 的測試：S2-05 依據行檢查的兩處判斷。判斷表在 README 的「S2-05 依據行檢查的判斷表（#1413）」。
// 一、決策紀錄：目前資料夾沒有、本機記錄的 origin/dev 有，通過；兩邊都沒有，擋下並寫明查過哪裡；讀不到 origin/dev 時照資料夾的結果。
// 二、開票寫在函式、for、while 等區塊裡面：本文讀不到時擋下；只是文字提到不擋；每個開票各自判斷（規則 A 到 E）。
// 三、經過真的 hook 行程（artifact-gate.mjs）的結束碼。
// 不連網路。git 倉庫建在暫存目錄，origin/dev 用本機的記錄代替。
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createBasisLineCheck, createOps, lookupAdr, mayCreateIssue } from './basis-line-checks.mjs';
import { GithubUnavailable } from './check-lib.mjs';
import { appendRecord, loadLogPath } from './lib.mjs';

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

// ---- 決策紀錄的查法 ----

test('#1413 git 查詢用完整的參照名稱 refs/remotes/origin/dev（不會被同名的本機分支或標籤取代）', () => {
  const dir = laggingRepo();
  let seen = null;
  lookupAdr('0119', { cwd: dir, gitRun: (args) => { seen = args; return '0119-new.md\n'; } });
  assert.deepEqual(seen, ['ls-tree', '--name-only', 'refs/remotes/origin/dev:docs/adr']);
});

test('#1413 本機有一個叫 origin/dev 的標籤也不影響：照 refs/remotes/origin/dev 查', () => {
  const dir = laggingRepo();
  git(dir, 'tag', 'origin/dev', 'HEAD'); // 標籤指到舊提交（沒有 ADR-0119）
  assert.equal(lookupAdr('0119', { cwd: dir }).found, true);
});

// ---- 開票的寫法（規則 A 到 E） ----

const dirWithBody = (content = body('依據的決定：沒有')) => {
  const dir = mk('basis-1413-ops-');
  fs.mkdirSync(path.join(dir, 'docs', 'adr'), { recursive: true });
  const f = path.join(dir, 'b.md');
  fs.writeFileSync(f, content);
  return { dir, f };
};

// 本文讀不到，而且在區塊裡：必須擋下（規則 D）
const NESTED = [
  ['函式（大括號）', () => 'mk(){ gh issue create --title "$1" --body-file "$2" | tail -1; } && T1=$(mk "x" y.md)'],
  ['函式（function 關鍵字）', () => 'function mk { gh issue create --title "$1" --body-file "$2"; }; mk x y.md'],
  ['for', () => 'for f in a; do gh issue create --title x --body-file "$f"; done'],
  ['for 多行（do 換行再 gh）', () => 'for f in a b\ndo\n  gh issue create --title x --body-file "$f"\ndone'],
  ['for 區塊裡的第二個指令（do echo; gh）', () => 'for f in a; do echo "$f"; gh issue create --title x --body-file "$f"; done'],
  ['for 裡 test && gh', () => 'for f in a; do test -f "$f" && gh issue create --title x --body-file "$f"; done'],
  ['for 裡的命令替換 N=$(gh …)', () => 'for f in a; do N=$(gh issue create --title x --body-file "$f"); echo $N; done'],
  ['while', () => 'while read f; do gh issue create --title x --body-file "$f"; done < l'],
  ['until 條件', () => 'until gh issue create --title x --body-file "$f"; do sleep 1; done'],
  ['if 條件', () => 'if gh issue create --title x --body-file "$f"; then echo ok; fi'],
  ['then 分支', () => 'if true; then gh issue create --title x --body-file "$f"; fi'],
  ['else 分支', () => 'if false; then echo no; else gh issue create --title x --body-file "$f"; fi'],
  ['大括號群組', () => '{ gh issue create --title x --body-file "$f"; }'],
  ['for 裡的 case 之後（do case … esac; gh …）', () => 'for f in a; do case $f in a) T=1;; esac; gh issue create --title x --body-file "$f"; done'],
  ['then 之後的 for 裡', () => 'if true; then for f in a; do gh issue create --title x --body-file "$f"; done; fi'],
  ['case 樣式', () => 'case a in a) gh issue create --title x --body-file "$f";; esac'],
  ['for 裡加 time 前綴', () => 'for f in a; do time gh issue create --title x --body-file "$f"; done'],
  ['for 裡加環境變數', () => 'for f in a; do GH_HOST=github.com gh issue create --title x --body-file "$f"; done'],
  ['for 裡的 gh api', () => 'for f in a; do gh api repos/o/r/issues -f title=x -F body=@"$f"; done'],
  ['for 裡 -R 在子指令之前', () => 'for f in a; do gh -R o/r issue create --title x --body-file "$f"; done'],
];

for (const [name, build] of NESTED) {
  test(`#1413 規則 D：開票寫在${name}、本文讀不到：擋下，訊息給直接開票的寫法`, async () => {
    const { dir } = dirWithBody();
    const r = await evaluate(createBasisLineCheck(issuesOk), build(), dir);
    assert.equal(r.violation, true, name);
    assert.equal(r.reason, 'nested-issue-create');
    assert.match(r.message, /S2-05/);
    assert.match(r.message, /gh issue create --title "<標題>" --body-file <本文檔案的完整路徑>/);
    assert.match(r.message, /依據的決定：/);
    assert.match(r.message, /整個指令沒有執行/);
  });
}

// 規則 E：最外層的前綴字、括號、管線不算在區塊裡
const TOP_LEVEL = [
  ['time 前綴', 'time gh issue create --title x --body-file "$f"'],
  ['! 前綴', '! gh issue create --title x --body-file "$f"'],
  ['環境變數前綴', 'GH_HOST=github.com gh issue create --title x --body-file "$f"'],
  ['子殼層', '(gh issue create --title x --body-file "$f")'],
  ['命令替換', 'N=$(gh issue create --title x --body-file "$f")'],
  ['管線', 'gh issue create --title x --body-file "$f" | tail -1'],
  ['迴圈結束之後', 'for f in a; do echo "$f"; done; gh issue create --title x --body-file "$f"'],
];
for (const [name, cmd] of TOP_LEVEL) {
  test(`#1413 規則 E：最外層（${name}）本文讀不到：照舊放行，訊息不會說寫在函式裡`, async () => {
    const { dir } = dirWithBody();
    const r = await evaluate(createBasisLineCheck(issuesOk), cmd, dir);
    assert.equal(r.violation, false);
    assert.equal(r.reason, 'body-unreadable');
  });
}

test('#1413 規則 E：最外層的 time 前綴不會讓訊息說寫在函式裡（本文讀得到而缺依據行時的訊息）', async () => {
  const { dir, f } = dirWithBody(body('沒有那一行'));
  const r = await evaluate(createBasisLineCheck(issuesOk), `time gh issue create --title x --body-file ${f}`, dir);
  assert.equal(r.reason, 'no-basis-line');
  assert.doesNotMatch(r.message, /函式/);
});

test('#1413 規則 C：開票寫在函式裡、本文寫死而且讀得到：有依據行通過', async () => {
  const { dir, f } = dirWithBody(body('依據的決定：沒有'));
  const r = await evaluate(createBasisLineCheck(issuesOk), `mk(){ gh issue create --title "$1" --body-file ${f}; }; mk x`, dir);
  assert.equal(r.violation, false);
  assert.equal(r.reason, 'basis-ok');
});

test('#1413 規則 C：開票寫在 for 裡、本文寫死而且讀得到、沒有依據行：擋下 no-basis-line', async () => {
  const { dir, f } = dirWithBody(body('沒有那一行'));
  const r = await evaluate(createBasisLineCheck(issuesOk), `for i in 1; do gh issue create --title x --body-file ${f}; done`, dir);
  assert.equal(r.violation, true);
  assert.equal(r.reason, 'no-basis-line');
});

test('#1413 規則 C：開票寫在迴圈裡，本文用 heredoc 寫死：照依據行判斷', async () => {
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

// ---- 規則 B：每個開票各自判斷 ----

const mapParent = { ...issuesOk, fetchParent: async () => ({ labels: ['wayfinder:map'] }) };

test('#1413 規則 B：寫在函式裡、帶 --parent 且上層是地圖：這一個放行（map-child）', async () => {
  const { dir, f } = dirWithBody();
  const r = await evaluate(createBasisLineCheck(mapParent), `mk(){ gh issue create --title "$1" --parent 610 --body-file "$2"; }; mk x ${f}`, dir);
  assert.equal(r.violation, false);
  assert.equal(r.reason, 'map-child');
});

test('#1413 規則 B：迴圈裡的地圖子票放行，最外層缺依據行的規格仍擋下', async () => {
  const { dir, f } = dirWithBody(body('沒有那一行'));
  const cmd = `for t in a; do gh issue create --parent 610 --title "$t" --body-file "$t.md"; done; gh issue create --title 規格 --body-file ${f}`;
  const r = await evaluate(createBasisLineCheck(mapParent), cmd, dir);
  assert.equal(r.violation, true);
  assert.equal(r.reason, 'no-basis-line');
});

test('#1413 規則 B：先寫的是地圖子票、後寫的子票在函式裡讀不到本文：擋下', async () => {
  const { dir, f } = dirWithBody();
  const cmd = `gh issue create --parent 610 --title a --body-file ${f}; mk(){ gh issue create --title "$1" --body-file "$2"; }`;
  const deps = { ...issuesOk, fetchParent: async () => ({ labels: ['wayfinder:map'] }) };
  const r = await evaluate(createBasisLineCheck(deps), cmd, dir);
  assert.equal(r.violation, true);
  assert.equal(r.reason, 'nested-issue-create');
});

test('#1413 規則 B：查不到上層票（github-unavailable）只讓那一個放行，另一個缺依據行仍擋下', async () => {
  const { dir, f } = dirWithBody(body('沒有那一行'));
  const deps = { ...issuesOk, fetchParent: async () => { throw new GithubUnavailable(); } };
  const cmd = `gh issue create --parent 610 --title a --body-file ${f}; gh issue create --title b --body-file ${f}`;
  const r = await evaluate(createBasisLineCheck(deps), cmd, dir);
  assert.equal(r.violation, true);
  assert.equal(r.reason, 'no-basis-line');
});

test('#1413 規則 B：只有一個開票而且查不到上層票：照舊丟 GithubUnavailable（放行並留紀錄）', async () => {
  const { dir, f } = dirWithBody(body('沒有那一行'));
  const deps = { ...issuesOk, fetchParent: async () => { throw new GithubUnavailable(); } };
  await assert.rejects(() => evaluate(createBasisLineCheck(deps), `gh issue create --parent 610 --title a --body-file ${f}`, dir), GithubUnavailable);
});

test('#1413 規則 B：最外層本文讀不到（body-unreadable）只讓那一個放行，另一個缺依據行仍擋下', async () => {
  const { dir, f } = dirWithBody(body('沒有那一行'));
  const cmd = `gh issue create --title a --body-file "$B"; gh issue create --title b --body-file ${f}`;
  const r = await evaluate(createBasisLineCheck(issuesOk), cmd, dir);
  assert.equal(r.violation, true);
  assert.equal(r.reason, 'no-basis-line');
});

test('#1413 規則 B：一個開票缺 ADR（兩邊都沒有）擋下，不因另一個在 map-child 而放行', async () => {
  const dir = laggingRepo();
  const bad = path.join(dir, 'bad.md');
  fs.writeFileSync(bad, body('依據的決定：ADR-0999'));
  const cmd = `for t in a; do gh issue create --parent 610 --title "$t" --body-file "$t.md"; done; gh issue create --title b --body-file ${bad}`;
  const r = await evaluate(createBasisLineCheck(mapParent), cmd, dir);
  assert.equal(r.violation, true);
  assert.equal(r.reason, 'basis-adr-not-found');
});

test('#1413 規則 B：一個開票找不到 docs/adr（放行並留紀錄）不讓另一個缺依據行的放行', async () => {
  const dir = mk('basis-1413-noadr-');
  const f = path.join(dir, 'b.md');
  fs.writeFileSync(f, body('依據的決定：ADR-0001'));
  const bad = path.join(dir, 'bad.md');
  fs.writeFileSync(bad, body('沒有那一行'));
  const r = await evaluate(createBasisLineCheck(issuesOk), `gh issue create --title a --body-file ${f}; gh issue create --title b --body-file ${bad}`, dir);
  assert.equal(r.violation, true);
  assert.equal(r.reason, 'no-basis-line');
});

// ---- 只是文字提到、不是開票 ----

const MENTIONS = [
  ['echo', 'echo "gh issue create --title x"'],
  ['printf 寫檔', `printf 'mk(){ gh issue create --title "$1" --body-file "$2"; }\\n' > /tmp/x.sh`],
  ['grep', 'grep -rn "gh issue create" scripts'],
  ['rg', "rg 'for f in a; do gh issue create' docs"],
  ['cat heredoc 寫檔', `cat > /tmp/x.sh <<'EOF'\nmk(){ gh issue create --title "$1" --body-file "$2"; }\nfor f in a; do gh issue create --body-file "$f"; done\nEOF`],
  ['git commit 訊息', 'git commit -m "改 for f in a; do gh issue create --title x; done 的判斷"'],
  ['迴圈裡的 echo', 'for f in a b; do echo gh issue create "$f"; done'],
  ['函式裡的 grep', 'f(){ grep "gh issue create" "$1"; }; f x'],
  ['gh issue comment 在迴圈裡', 'for n in 1 2; do gh issue comment "$n" --body "gh issue create"; done'],
  ['gh pr create 在函式裡', 'mk(){ gh pr create --title "$1" --body "issue create"; }; mk x'],
  ['gh issue list 在迴圈裡', 'for l in a; do gh issue list --label "$l" --search "create"; done'],
  ['gh api 的留言在迴圈裡', 'for n in 1; do gh api repos/o/r/issues/$n/comments -f body="x"; done'],
  ['gh issue create --help（最外層）', 'gh issue create --help'],
  ['gh issue create -h（迴圈裡）', 'for x in a; do gh issue create -h; done'],
  ['gh api -X GET 讀 issues', 'gh api -X GET repos/o/r/issues -f state=open'],
  ['gh api --method GET 讀 issues（迴圈裡）', 'for p in 1 2; do gh api --method GET repos/o/r/issues -f page="$p"; done'],
  ['gh api --method=GET', 'gh api --method=GET repos/o/r/issues -f state=open'],
  ['gh api -XGET', 'gh api -XGET repos/o/r/issues -F per_page=5'],
];

for (const [name, cmd] of MENTIONS) {
  test(`#1413 規則 A：只是文字提到或不是開票（${name}）：不擋`, async () => {
    const { dir } = dirWithBody();
    const r = await evaluate(createBasisLineCheck(issuesOk), cmd, dir);
    assert.equal(r.violation, false);
    assert.equal(r.reason, 'not-issue-create');
    assert.deepEqual(createOps({ tool_name: 'Bash', tool_input: { command: cmd }, cwd: dir }), []);
  });
}

test('#1413 gh issue create 的 --title 值剛好是 --help：仍是開票（值不算旗標）', async () => {
  const { dir } = dirWithBody();
  const r = await evaluate(createBasisLineCheck(issuesOk), 'for f in a; do gh issue create --title --help --body-file "$f"; done', dir);
  assert.equal(r.reason, 'nested-issue-create');
});

test('#1413 gh api 沒寫方法、帶 -f（預設是 POST）：仍是開票', async () => {
  const { dir } = dirWithBody();
  const r = await evaluate(createBasisLineCheck(issuesOk), 'for f in a; do gh api repos/o/r/issues -f title=x -F body=@"$f"; done', dir);
  assert.equal(r.reason, 'nested-issue-create');
});

test('#1413 最外層直接開票、本文是變數：仍然放行（body-unreadable，和以前相同）', async () => {
  const { dir } = dirWithBody();
  const r = await evaluate(createBasisLineCheck(issuesOk), 'gh issue create --title x --body-file "$B"', dir);
  assert.equal(r.violation, false);
  assert.equal(r.reason, 'body-unreadable');
});

// ---- 規則 1：artifact-gate 的前提 ----

test('#1413 mayCreateIssue：找開票的程式丟出例外時回傳 true（讓檢查自己出錯放行，不讓前提跳過）', () => {
  const event = { tool_name: 'Bash', tool_input: { command: 'gh issue create --title x' }, cwd: '/tmp' };
  assert.equal(mayCreateIssue(event, () => { throw new Error('boom'); }), true);
  assert.equal(mayCreateIssue(event, () => []), false);
  assert.equal(mayCreateIssue(event), true);
  assert.equal(mayCreateIssue({ tool_name: 'Bash', tool_input: { command: 'ls' } }), false);
  assert.equal(mayCreateIssue({ tool_name: 'Edit', tool_input: { command: 'gh issue create' } }), false);
});

// ---- 真的 hook 行程（artifact-gate.mjs）的結束碼 ----

const here = path.dirname(fileURLToPath(import.meta.url));
const GATE = process.env.BASIS_1413_GATE || path.join(here, 'artifact-gate.mjs'); // 環境變數只給「修正前的結束碼」比對用
const REAL_MAP = JSON.parse(fs.readFileSync(path.join(here, 'skill-map.json'), 'utf8'));

/** 假的 gh：issue view 回傳存在；graphql（查上層票）依 mode 回地圖、普通票或失敗。 */
function fakeGhDir(mode) {
  const dir = mk('basis-1413-gh-');
  const graphql = {
    map: '{"data":{"repository":{"issue":{"number":610,"body":"","labels":{"nodes":[{"name":"wayfinder:map"}]},"comments":{"nodes":[]},"parent":null}}}}',
    plain: '{"data":{"repository":{"issue":{"number":610,"body":"","labels":{"nodes":[]},"comments":{"nodes":[]},"parent":null}}}}',
  }[mode];
  const script = graphql === undefined ? '#!/bin/sh\nexit 1\n' : `#!/bin/sh\nif [ "$1" = "api" ] && [ "$2" = "graphql" ]; then echo '${graphql}'; exit 0; fi\nexit 0\n`;
  fs.writeFileSync(path.join(dir, 'gh'), script, { mode: 0o755 });
  return dir;
}

/** 跑真的 hook 行程。skill 是 null 時不載入任何 skill。回傳 { status, stderr }。 */
function hook(command, { skill = 'to-tickets', gh = 'plain', gate = GATE, cwd = process.cwd() } = {}) {
  const dir = mk('basis-1413-hook-');
  if (skill) appendRecord(loadLogPath(dir, 's1'), { type: 'load', skill, agent_id: null });
  const mapPath = path.join(dir, 'map.json');
  fs.writeFileSync(mapPath, JSON.stringify({ ...REAL_MAP, enforce: true, checks: { 'S2-05': { status: 'block' } } }));
  const env = { ...process.env, SKILL_FLOW_LOG_DIR: dir, SKILL_FLOW_MAP: mapPath, PATH: `${fakeGhDir(gh)}:${process.env.PATH}` };
  delete env.CI;
  const event = { session_id: 's1', hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, cwd };
  const r = spawnSync('node', [gate], { input: JSON.stringify(event), encoding: 'utf8', env });
  return { status: r.status, stderr: r.stderr, dir };
}

const files = () => {
  const { dir, f } = dirWithBody(body('沒有那一行'));
  const ok = path.join(dir, 'ok.md');
  fs.writeFileSync(ok, body('依據的決定：沒有'));
  return { dir, bad: f, ok };
};

const HOOK_BLOCKED = [
  ['單行函式', () => 'mk(){ gh issue create --title "$1" --body-file "$2"; }; mk x y.md'],
  ['單行 for', () => 'for f in a; do gh issue create --title x --body-file "$f"; done'],
  ['單行 while', () => 'while read f; do gh issue create --title x --body-file "$f"; done < l'],
  ['多行 for（do 換行再 gh）', () => 'for f in a b\ndo\n  gh issue create --title x --body-file "$f"\ndone'],
  ['區塊裡第二個指令（do echo; gh）', () => 'for f in a; do echo "$f"; gh issue create --title x --body-file "$f"; done'],
  ['區塊裡 test && gh', () => 'for f in a; do test -f "$f" && gh issue create --title x --body-file "$f"; done'],
  ['迴圈裡的 N=$(gh …)', () => 'for f in a; do N=$(gh issue create --title x --body-file "$f"); echo $N; done'],
  ['函式裡本文寫死但缺依據行', () => `mk(){ gh issue create --title x --body-file ${files().bad}; }; mk`],
];
for (const [name, build] of HOOK_BLOCKED) {
  test(`#1413 hook 行程：${name}，結束碼 2`, () => {
    const r = hook(build());
    assert.equal(r.status, 2, r.stderr);
    assert.match(r.stderr, /S2-05/);
  });
}

test('#1413 hook 行程：最外層本文讀不到，結束碼 0（和以前相同）', () => {
  assert.equal(hook('gh issue create --title x --body-file "$B"').status, 0);
});

test('#1413 hook 行程規則 E：最外層 time 前綴本文讀不到，結束碼 0', () => {
  assert.equal(hook('time gh issue create --title x --body-file "$f"').status, 0);
});

test('#1413 hook 行程規則 B：迴圈裡的地圖子票加最外層缺依據行的規格，結束碼 2', () => {
  const { bad } = files();
  const r = hook(`for t in a; do gh issue create --parent 610 --title "$t" --body-file "$t.md"; done; gh issue create --title 規格 --body-file ${bad}`, { gh: 'map' });
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /沒有「依據的決定：」/);
});

test('#1413 hook 行程規則 B：查不到上層票時，另一個缺依據行的開票仍結束碼 2', () => {
  const { bad } = files();
  const r = hook(`gh issue create --parent 610 --title a --body-file ${bad}; gh issue create --title b --body-file ${bad}`, { gh: 'down' });
  assert.equal(r.status, 2, r.stderr);
});

test('#1413 hook 行程規則 B：上層是地圖的單一子票，結束碼 0', () => {
  const { bad } = files();
  assert.equal(hook(`gh issue create --parent 610 --title a --body-file ${bad}`, { gh: 'map' }).status, 0);
});

test('#1413 hook 行程規則 B：只有一個開票而且查不到上層票，結束碼 0（放行並留紀錄）', () => {
  const { bad } = files();
  assert.equal(hook(`gh issue create --parent 610 --title a --body-file ${bad}`, { gh: 'down' }).status, 0);
});

test('#1413 hook 行程：gh issue create --help 帶缺依據行的本文，結束碼 0', () => {
  const { bad } = files();
  assert.equal(hook(`gh issue create --help --body-file ${bad}`).status, 0);
});

test('#1413 hook 行程：gh api -X GET 帶本文欄位，結束碼 0', () => {
  assert.equal(hook('gh api -X GET repos/o/r/issues -f body="沒有那一行"').status, 0);
});

test('#1413 hook 行程：沒載入 to-spec、to-tickets 時，函式裡的開票仍照「先載入 skill」的檢查擋下（單行 gh issue create）', () => {
  const r = hook('gh issue create --title x --body-file y.md', { skill: null });
  assert.equal(r.status, 2, r.stderr);
  assert.doesNotMatch(r.stderr, /S2-05/);
});

test('#1413 hook 行程：載入 skill 後，缺依據行的最外層開票結束碼 2（和以前相同）', () => {
  const { bad } = files();
  assert.equal(hook(`gh issue create --title x --body-file ${bad}`).status, 2);
});

// ---- 第 2 輪稽核：註解或重複的方法旗標不能讓真的開票被放行 ----

const STILL_CREATE = [
  ['註解裡有 --help', (f) => `gh issue create --title x --body-file ${f} # 旗標見 --help`],
  ['註解裡有 -h', (f) => `gh issue create --title x --body-file ${f} # 用 -h 看說明`],
  ['gh api 註解裡有 -X GET', (f) => `gh api repos/o/r/issues -f title=x -F body=@${f} # 不是 -X GET`],
  ['gh api 註解裡有 --method GET', (f) => `gh api repos/o/r/issues -f title=x -F body=@${f} # 不是 --method GET`],
  ['方法旗標兩次（-X GET … -X POST）', (f) => `gh api -X GET repos/o/r/issues -X POST -f title=x -F body=@${f}`],
  ['方法旗標兩次（--method GET … --method POST）', (f) => `gh api --method GET repos/o/r/issues --method POST -f title=x -F body=@${f}`],
  ['方法旗標兩次（-XGET … -X POST）', (f) => `gh api -XGET repos/o/r/issues -X POST -f title=x -F body=@${f}`],
];
for (const [name, build] of STILL_CREATE) {
  test(`#1413 保守判斷：${name}，仍是開票，缺依據行擋下`, async () => {
    const { dir, f } = dirWithBody(body('沒有那一行'));
    const r = await evaluate(createBasisLineCheck(issuesOk), build(f), dir);
    assert.equal(r.violation, true);
    assert.equal(r.reason, 'no-basis-line');
  });
  test(`#1413 hook 行程：${name}，缺依據行，結束碼 2`, () => {
    const { bad } = files();
    const r = hook(build(bad));
    assert.equal(r.status, 2, r.stderr);
    assert.match(r.stderr, /S2-05/);
  });
}

test('#1413 保守判斷：沒有 # 也只寫一次方法旗標時，--help 與 GET 照舊不算開票', async () => {
  const { dir } = dirWithBody();
  for (const cmd of ['gh issue create --help', 'gh api -X GET repos/o/r/issues -f state=open', 'gh api --method=GET repos/o/r/issues -f state=open']) {
    assert.equal((await evaluate(createBasisLineCheck(issuesOk), cmd, dir)).reason, 'not-issue-create', cmd);
  }
});

// ---- 第 2 輪稽核：函式或大括號的第一個指令是 if、for 等（hook 行程） ----

const HOOK_FIRST_BLOCK = [
  ['函式第一個指令是 if', 'mk(){ if [ -z "$2" ]; then return 1; fi; gh issue create --title "$1" --body-file "$2"; }; mk x y.md'],
  ['函式第一個指令是 for', 'mk(){ for i in 1; do echo $i; done; gh issue create --title "$1" --body-file "$2"; }; mk x y.md'],
  ['function mk { if …; fi; gh … }', 'function mk { if [ -z "$2" ]; then return 1; fi; gh issue create --title "$1" --body-file "$2"; }; mk x y.md'],
];
for (const [name, cmd] of HOOK_FIRST_BLOCK) {
  test(`#1413 hook 行程：${name}，結束碼 2`, () => {
    const r = hook(cmd);
    assert.equal(r.status, 2, r.stderr);
    assert.match(r.stderr, /S2-05/);
  });
}

test('#1413 hook 行程：function mk() { echo hi; } 之後的最外層開票，本文讀不到，結束碼 0（不再誤判成在函式裡）', () => {
  assert.equal(hook('function mk() { echo hi; }; gh issue create --title x --body-file "$B"').status, 0);
});

test('#1413 hook 行程：function mk() { echo hi; } 之後的最外層開票缺依據行，結束碼 2', () => {
  const { bad } = files();
  assert.equal(hook(`function mk() { echo hi; }; gh issue create --title x --body-file ${bad}`).status, 2);
});
