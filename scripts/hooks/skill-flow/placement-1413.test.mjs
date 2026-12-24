// #1413 的測試：開票的位置判斷（placement.mjs）用小產生器組合巢狀結構，不只列舉寫法。
// 結構：函式三種寫法、大括號、if、for、while、until、case、select，單行與多行，深度 1 到 3。
// 位置：在區塊裡、區塊裡的第二個指令、內層區塊結束之後但仍在外層區塊裡（深度 2 以上）、全部區塊結束之後。已知答案：前三個在區塊裡，最後一個在最外層。
// 前綴：無、time、time -p、!、環境變數，放在區塊開頭與開票前面。語法不允許的組合（例如環境變數放在 for 前面）用 bash -n 濾掉並印出數量。
// 產生的每個命令都用 bash -n 確認語法正確。只測開票（createOps 的 nested）；提交檢查這張票沒有改，不在這裡測。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { createOps } from './basis-line-checks.mjs';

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
const PREFIXES = [['time', 'time '], ['time -p', 'time -p '], ['!', '! '], ['環境變數', 'FOO=1 ']];

/** 深度 depth 的所有結構組合：{ name, parts }，parts 由外到內。 */
function shapes(depth) {
  let acc = [{ name: '', parts: [] }];
  for (let d = 0; d < depth; d += 1) acc = acc.flatMap((a) => WRAPPERS.map(([n, w]) => ({ name: `${a.name}${a.name ? ' > ' : ''}${n}`, parts: [...a.parts, w] })));
  return acc;
}
const wrapAll = (parts, body) => parts.reduceRight((acc, w) => w(acc), body);

/** 區塊開頭前綴與外層結構的語法：對每個（前綴、最外層結構）用 bash -n 試一次，語法不允許的濾掉。 */
const bashOk = (cmd) => spawnSync('bash', ['-n'], { input: `${cmd}\n`, encoding: 'utf8' }).status === 0;
const blockPrefixOk = new Map();
let filteredPairs = 0;
let pairs = 0;
for (const [pn, p] of PREFIXES) {
  for (const [wn, w] of WRAPPERS) {
    pairs += 1;
    const ok = bashOk(`${p}${w('echo hi')}`);
    blockPrefixOk.set(`${pn}|${wn}`, ok);
    if (!ok) filteredPairs += 1;
  }
}

// 位置。第四個位置只在深度 2 以上有：內層區塊結束之後、仍在外層區塊裡。
const POSITIONS = [
  ['在區塊裡', (parts, x) => wrapAll(parts, x), true, 1],
  ['區塊裡的第二個指令', (parts, x) => wrapAll(parts, `echo hi; ${x}`), true, 1],
  ['內層區塊結束之後、仍在外層區塊裡', (parts, x) => wrapAll(parts.slice(0, -1), `${parts.at(-1)('echo hi')}; ${x}`), true, 2],
  ['區塊全部結束之後', (parts, x) => `${wrapAll(parts, 'echo hi')}; ${x}`, false, 1],
];

const all = [];
let droppedByBash = 0; // 前綴放在區塊開頭、語法不允許而濾掉的命令數
for (const depth of [1, 2, 3]) {
  for (const shape of shapes(depth)) {
    for (const [pos, build, inside, minDepth] of POSITIONS) {
      if (depth < minDepth) continue;
      // 前綴變體：沒有前綴；前綴在開票前面；前綴在最外層區塊開頭
      const variants = [['無', 'x', '', ISSUE], ...PREFIXES.flatMap(([pn, p]) => [[pn, 'x', '', `${p}${ISSUE}`], [pn, 'block', p, ISSUE]])];
      for (const [pn, where, blockPrefix, x] of variants) {
        for (const style of ['單行', '多行']) {
          if (where === 'block' && !blockPrefixOk.get(`${pn}|${WRAPPERS.find(([, w]) => w === shape.parts[0])[0]}`)) {
            droppedByBash += 1;
            continue;
          }
          const raw = `${blockPrefix}${build(shape.parts, x)}`;
          all.push({ depth, shape: shape.name, pos, style, prefix: pn, where, inside, command: style === '單行' ? raw : multi(raw) });
        }
      }
    }
  }
}

test('#1413 產生器：每個命令都通過 bash -n，並印出組合數與濾掉數', () => {
  const bad = [];
  for (let i = 0; i < all.length; i += 250) {
    const chunk = all.slice(i, i + 250);
    const r = spawnSync('bash', ['-n'], { input: chunk.map((c) => `${c.command}\n`).join('\n'), encoding: 'utf8' });
    if (r.status !== 0) {
      for (const c of chunk) if (!bashOk(c.command)) bad.push(`${c.shape}｜${c.pos}｜${c.style}｜${c.prefix}｜${JSON.stringify(c.command)}`);
    }
  }
  console.log(`產生器：結構 ${10 + 100 + 1000} 種（深度 1 到 3），前綴 5 種（含無），位置最多 4 種，排版 2 種；前綴放在區塊開頭的（前綴, 最外層結構）共 ${pairs} 種，語法不允許而濾掉 ${filteredPairs} 種，濾掉 ${droppedByBash} 個命令；實際測 ${all.length} 個命令`);
  assert.deepEqual(bad.slice(0, 5), []);
  assert.ok(filteredPairs > 0 && filteredPairs < pairs);
  assert.ok(all.length > 20000);
});

test('#1413 產生器：開票在不在區塊裡，和已知答案相同（createOps 的 nested）', () => {
  const wrong = [];
  for (const c of all) {
    const ops = createOps({ tool_name: 'Bash', tool_input: { command: c.command }, cwd: '/tmp' });
    if (ops.length !== 1 || ops[0].nested !== c.inside) wrong.push(`${c.shape}｜${c.pos}｜${c.style}｜前綴 ${c.prefix}（${c.where}）｜ops=${ops.length} nested=${ops[0]?.nested}｜${JSON.stringify(c.command)}`);
  }
  assert.deepEqual(wrong.slice(0, 5), [], `${wrong.length} 筆和已知答案不同`);
});

// 被點名的寫法
const NAMED = [
  ['函式第一個指令是 if', 'mk(){ if [ -z "$2" ]; then return 1; fi; gh issue create --title "$1" --body-file "$2"; }; mk x y.md', true],
  ['函式第一個指令是 for', 'mk(){ for i in 1; do echo $i; done; gh issue create --title "$1" --body-file "$2"; }; mk x y.md', true],
  ['function mk { if …; fi; gh … }', 'function mk { if [ -z "$2" ]; then return 1; fi; gh issue create --title "$1" --body-file "$2"; }; mk x y.md', true],
  ['function mk() { echo hi; } 之後的開票回到最外層', 'function mk() { echo hi; }; gh issue create --title x --body-file "$B"', false],
  ['function mk { echo hi; } 之後的開票回到最外層', 'function mk { echo hi; }; gh issue create --title x --body-file "$B"', false],
  ['迴圈裡 time -p 的大括號之後的開票（前綴與區塊只寫一份規則）', 'for f in a; do time -p { echo hi; }; gh issue create --title x --body-file "$f"; done', true],
  ['最外層 time -p 前綴的開票', 'time -p gh issue create --title x --body-file "$f"', false],
  ['迴圈裡 time -p 前綴的開票', 'for f in a; do time -p gh issue create --title x --body-file "$f"; done', true],
];
for (const [name, command, inside] of NAMED) {
  test(`#1413 位置：${name}`, () => {
    const ops = createOps({ tool_name: 'Bash', tool_input: { command }, cwd: '/tmp' });
    assert.equal(ops.length, 1);
    assert.equal(ops[0].nested, inside);
  });
}
