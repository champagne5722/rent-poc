// #1413 的測試：位置判斷（createPlacementTracker）用小產生器組合巢狀結構，不只列舉寫法。
// 結構：函式三種寫法、大括號、if、for、while、until、case、select，單行與多行，深度 1 到 3。
// 位置：開票（或 git commit）在區塊裡、在區塊裡的第二個指令、區塊全部結束之後。已知答案：前兩個在區塊裡，第三個在最外層。
// 開票看 createOps 的 nested，提交檢查看 parseCommitCommand 的 problem 是不是 nested，兩邊用同一組命令。
// 產生的每個命令都用 bash -n 確認語法正確（分批檢查，失敗時列出出錯的命令）。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { createOps } from './basis-line-checks.mjs';
import { parseCommitCommand } from './commit-ops.mjs';

// 每種結構：open、close。BODY 放在 open 與 close 之間。單行用 "; " 連接，多行用換行。
const WRAPPERS = [
  ['函式 name(){', (b) => `mk(){ ${b}; }`],
  ['函式 function name {', (b) => `function mk { ${b}; }`],
  ['函式 function name() {', (b) => `function mk() { ${b}; }`],
  ['大括號', (b) => `{ ${b}; }`],
  ['if', (b) => `if true; then ${b}; fi`],
  ['for', (b) => `for i in 1; do ${b}; done`],
  ['while', (b) => `while true; do ${b}; done`],
  ['until', (b) => `until false; do ${b}; done`],
  ['case', (b) => `case a in a) ${b};; esac`],
  ['select', (b) => `select i in 1; do ${b}; done`],
];
const multi = (s) => s.replaceAll('; ', '\n');

const ISSUE = 'gh issue create --title x --body-file "$f"';
const COMMIT = 'git commit -m x';

/** 深度 depth 的所有結構組合。回傳 [{ name, wrap(b) }]。 */
function shapes(depth) {
  let acc = [{ name: '', wrap: (b) => b }];
  for (let d = 0; d < depth; d += 1) {
    acc = acc.flatMap((a) => WRAPPERS.map(([n, w]) => ({ name: `${a.name}${a.name ? ' > ' : ''}${n}`, wrap: (b) => a.wrap(w(b)) })));
  }
  return acc;
}

/** 位置：inside（區塊裡）、second（區塊裡的第二個指令）、after（區塊全部結束之後）。 */
const POSITIONS = [
  ['在區塊裡', (shape, x) => shape.wrap(x), true],
  ['區塊裡的第二個指令', (shape, x) => shape.wrap(`echo hi; ${x}`), true],
  ['區塊全部結束之後', (shape, x) => `${shape.wrap('echo hi')}; ${x}`, false],
];

const all = [];
for (const depth of [1, 2, 3]) {
  for (const shape of shapes(depth)) {
    for (const [pos, build, inside] of POSITIONS) {
      for (const style of ['單行', '多行']) {
        for (const [kind, x] of [['開票', ISSUE], ['commit', COMMIT]]) {
          const raw = build(shape, x);
          all.push({ depth, shape: shape.name, pos, style, kind, inside, command: style === '單行' ? raw : multi(raw) });
        }
      }
    }
  }
}

test('#1413 產生器：每個命令都通過 bash -n 的語法檢查', () => {
  const bad = [];
  for (let i = 0; i < all.length; i += 250) {
    const chunk = all.slice(i, i + 250);
    const r = spawnSync('bash', ['-n'], { input: chunk.map((c) => `${c.command}\n`).join('\n'), encoding: 'utf8' });
    if (r.status !== 0) {
      for (const c of chunk) {
        const one = spawnSync('bash', ['-n'], { input: `${c.command}\n`, encoding: 'utf8' });
        if (one.status !== 0) bad.push(`${c.shape} ${c.pos} ${c.style}: ${JSON.stringify(c.command)} ${one.stderr.trim()}`);
      }
    }
  }
  assert.deepEqual(bad.slice(0, 5), []);
  // 10 + 100 + 1000 種結構，各 3 種位置、2 種排版、2 種指令
  assert.equal(all.length, (10 + 100 + 1000) * 3 * 2 * 2);
});

test('#1413 產生器：開票在不在區塊裡，和已知答案相同（createOps 的 nested）', () => {
  const wrong = [];
  let n = 0;
  for (const c of all.filter((x) => x.kind === '開票')) {
    n += 1;
    const ops = createOps({ tool_name: 'Bash', tool_input: { command: c.command }, cwd: '/tmp' });
    if (ops.length !== 1 || ops[0].nested !== c.inside) wrong.push(`${c.shape}｜${c.pos}｜${c.style}｜ops=${ops.length} nested=${ops[0]?.nested}｜${JSON.stringify(c.command)}`);
  }
  assert.equal(n, (10 + 100 + 1000) * 3 * 2);
  assert.deepEqual(wrong.slice(0, 5), [], `${wrong.length} 筆和已知答案不同`);
});

test('#1413 產生器：同一組命令，提交檢查看 commit 在不在區塊裡，和已知答案相同', () => {
  const wrong = [];
  let n = 0;
  for (const c of all.filter((x) => x.kind === 'commit')) {
    n += 1;
    const r = parseCommitCommand(c.command, { cwd: '/tmp' });
    const commit = r.ops.find((o) => o.kind === 'commit');
    const nested = commit?.problem === 'nested';
    if (!commit || nested !== c.inside) wrong.push(`${c.shape}｜${c.pos}｜${c.style}｜problem=${commit?.problem}｜${JSON.stringify(c.command)}`);
  }
  assert.equal(n, (10 + 100 + 1000) * 3 * 2);
  assert.deepEqual(wrong.slice(0, 5), [], `${wrong.length} 筆和已知答案不同`);
});

// 被點名的寫法（稽核重現）
const NAMED = [
  ['函式第一個指令是 if', 'mk(){ if [ -z "$2" ]; then return 1; fi; gh issue create --title "$1" --body-file "$2"; }; mk x y.md', true],
  ['函式第一個指令是 for', 'mk(){ for i in 1; do echo $i; done; gh issue create --title "$1" --body-file "$2"; }; mk x y.md', true],
  ['function mk { if …; fi; gh … }', 'function mk { if [ -z "$2" ]; then return 1; fi; gh issue create --title "$1" --body-file "$2"; }; mk x y.md', true],
  ['function mk() { echo hi; } 之後的開票回到最外層', 'function mk() { echo hi; }; gh issue create --title x --body-file "$B"', false],
  ['function mk { echo hi; } 之後的開票回到最外層', 'function mk { echo hi; }; gh issue create --title x --body-file "$B"', false],
];
for (const [name, command, inside] of NAMED) {
  test(`#1413 位置：${name}`, () => {
    const ops = createOps({ tool_name: 'Bash', tool_input: { command }, cwd: '/tmp' });
    assert.equal(ops.length, 1);
    assert.equal(ops[0].nested, inside);
  });
}

test('#1413 位置（提交檢查）：function f() { …; }; git commit 不再被當成在函式裡（修正誤擋）', () => {
  for (const command of ['function f() { echo hi; }; git commit -m x', 'function f { echo hi; }; git commit -m x', 'f() { echo hi; }; git commit -m x']) {
    const commit = parseCommitCommand(command, { cwd: '/tmp' }).ops.find((o) => o.kind === 'commit');
    assert.notEqual(commit.problem, 'nested', command);
  }
  const inside = parseCommitCommand('f() { if true; then :; fi; git commit -m x; }', { cwd: '/tmp' }).ops.find((o) => o.kind === 'commit');
  assert.equal(inside.problem, 'nested');
});
