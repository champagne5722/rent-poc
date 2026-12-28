// 規則的來源：直接從 asset-lifecycle 的 rules 段落取出來，不複製。
// 走查發現規則本身要改的地方列在 FIXES，每一處必須剛好對到一次；來源改了對不到時，打包就失敗。
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const from = resolve(dirname(fileURLToPath(import.meta.url)), '../../asset-lifecycle/資產走一輪-原型.html');
const FIXES = [
  // 搬走那天起就算空出來：誰在用、賣掉的結果、重新登記都從那天算，不等到隔天
  ['c.movedIn <= d && !(c.movedOut && c.movedOut < d)', 'c.movedIn <= d && !(c.movedOut && c.movedOut <= d)'],
  ['mine.filter((c) => c.movedOut && c.movedOut < d)', 'mine.filter((c) => c.movedOut && c.movedOut <= d)'],
  ['r.from > gone.movedOut && r.from <= d', 'r.from >= gone.movedOut && r.from <= d'],
  ["from: addDays(gone.movedOut, 1), caseId: gone.id", 'from: gone.movedOut, caseId: gone.id'],
  ['(c.movedOut && c.movedOut < d)) return { key: \'over\' }', '(c.movedOut && c.movedOut <= d)) return { key: \'over\' }'],
  ['if (!u || c.closedOn && c.movedOut < from) continue;', 'if (!u || c.movedOut && c.movedOut <= from) continue;'],
  // 借用沒有定日期（迄日記成 FOREVER）時，不要寫成過了期限
  ["(lendEnd(s, r) === FOREVER ? '，過了期限還沒還'", "(r.to === FOREVER ? '，沒有定到哪一天' : lendEnd(s, r) === FOREVER ? '，過了期限還沒還'"],
];

export function rulesSource() {
  const hit = readFileSync(from, 'utf8').match(/<script id="rules">\n([\s\S]*?)<\/script>/);
  if (!hit) throw new Error('上一份原型找不到 rules 段落');
  let code = hit[1].replace(/if \(typeof module !== 'undefined'\).*\n/, '');
  for (const [old, now] of FIXES) {
    if (code.split(old).length !== 2) throw new Error(`規則對不到要改的地方：${old}`);
    code = code.replace(old, () => now);
  }
  return `${code}\nexport { AssetRules };`;
}
