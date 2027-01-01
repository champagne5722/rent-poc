// 只給測試用：固定重現「甲停在半路，乙接手，甲繼續，丙再來」的順序，不靠運氣。
//   node interleave.mjs <有 takeLock 的模組>
// 鎖檔先放成上一次被強制關掉留下的樣子。甲拿鎖的每一個動作前都試著停一次，讓乙來拿；甲之後的每一個動作前再停一次，讓丙來拿。
// 印出試了幾種順序、最多同時有幾個拿到，以及第一個出事的順序。
import child from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

let onStep = null;
for (const [api, names] of [[fs, ['openSync', 'closeSync', 'readFileSync', 'writeFileSync', 'renameSync', 'linkSync', 'rmSync']], [child, ['spawnSync']]]) for (const name of names) {
  const real = api[name];
  api[name] = (...args) => { onStep?.(name); return real(...args); };
}
syncBuiltinESMExports();
const { takeLock } = await import(pathToFileURL(path.resolve(process.argv[2])));

/** 甲在第 first 個動作前停下讓乙來，在第 second 個動作前停下讓丙來。回傳誰拿到了，與甲做了哪些動作。 */
function play(first, second) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lock-'));
  const file = path.join(dir, 'lock');
  fs.writeFileSync(file, JSON.stringify({ pid: 999999999, token: '上一次被強制關掉的', at: Date.now() - 36e5 }));
  const got = [];
  const held = [];
  const steps = [];
  const come = (who) => { const hook = onStep; onStep = null; const lock = takeLock(file); if (lock !== null) { got.push(who); held.push(lock); } onStep = hook; };
  onStep = (name) => { steps.push(name); if (steps.length === first) come('乙'); if (steps.length === second) come('丙'); };
  const lock = takeLock(file);
  onStep = null;
  if (lock !== null) { got.push('甲'); held.push(lock); }
  // 三個都還沒放開：這時候再來一個也不該拿到
  come('丁');
  for (const h of held) if (typeof h === 'number') fs.closeSync(h);
  fs.rmSync(dir, { recursive: true, force: true });
  return { got, steps };
}

const total = play(0, 0).steps.length;
const result = { orders: 0, most: 0, none: 0, worst: null };
for (let first = 1; first <= total; first += 1) for (let second = first; second <= total + 4; second += 1) {
  const { got, steps } = play(first, second);
  result.orders += 1;
  if (!got.length) result.none += 1;
  if (got.length > result.most) { result.most = got.length; result.worst = got.length > 1 ? `甲停在 ${steps[first - 1]} 前，乙來；甲停在 ${steps[second - 1]} 前，丙來：${got.join('、')}都拿到` : null; }
}
console.log(JSON.stringify(result));
