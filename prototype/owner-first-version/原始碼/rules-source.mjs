// 規則的來源：直接從 asset-lifecycle 的 rules 段落取出來，不複製。
// 走查發現規則本身要改的地方列在 FIXES，每一處必須剛好對到一次；來源改了對不到時，打包就失敗。
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const from = resolve(dirname(fileURLToPath(import.meta.url)), '../../asset-lifecycle/資產走一輪-原型.html');
const FIXES = [
  // 搬走那天起就算空出來：誰在用、賣掉的結果、重新登記都從那天算，不等到隔天
  // 續約已經開始的，只看續約那一份
  ['c.movedIn <= d && !(c.movedOut && c.movedOut < d)', 'c.movedIn <= d && !(c.movedOut && c.movedOut <= d) && !startedNext(s, c, d)'],
  ['mine.filter((c) => c.movedOut && c.movedOut < d)', 'mine.filter((c) => c.movedOut && c.movedOut <= d)'],
  ['r.from > gone.movedOut && r.from <= d', 'r.from >= gone.movedOut && r.from <= d'],
  ["from: addDays(gone.movedOut, 1), caseId: gone.id", 'from: gone.movedOut, caseId: gone.id'],
  ['(c.movedOut && c.movedOut < d)) return { key: \'over\' }', '(c.movedOut && c.movedOut <= d)) return { key: \'over\' }'],
  ['if (!u || c.closedOn && c.movedOut < from) continue;', 'if (!u || c.movedOut && c.movedOut <= from) continue;'],
  // 續約簽好的房客一直住著：上一份到期不是「還沒搬」。上一份欠租時還不結束（#1557、#1558），那是另一件事
  ["  const signed = (s, type) =>", "  const nextOf = (s, c) => s.cases.find((x) => x.renewOf === c.id && x.stage === 'signed' && !x.rescindedOn && x.signedOn <= s.today);\n  const startedNext = (s, c, d) => { const n = nextOf(s, c); return n && n.movedIn && n.movedIn <= d ? n : undefined; };\n  const signed = (s, type) =>"],
  ["(c.movedIn && s.today > c.to ? FOREVER : c.to)", "(c.movedIn && s.today > c.to ? (nextOf(s, c) ? addDays(nextOf(s, c).from, -1) : FOREVER) : c.to)"],
  ["if (inside) return { kind: d > inside.to ? 'overdue' : 'leased', who: inside.who, to: inside.to,", "const next = inside && d > inside.to && nextOf(s, inside);\n    if (inside) return { kind: d > inside.to && !next ? 'overdue' : 'leased', who: inside.who, to: next ? next.to : inside.to,"],
  ["const o = leaseOutcome(s, c); return o.key === 'follow' || c.takenOver ? BUYER : SELLER; };", "const n = startedNext(s, c, s.transfer.date); if (n) return landlord(s, n); const o = leaseOutcome(s, c); return o.key === 'follow' || c.takenOver ? BUYER : SELLER; };"],
  ["    if (!c.movedIn || c.movedIn > d) return { key: 'await', label: '等買方同意', why: '簽了約，房客還沒入住' };", "    if (startedNext(s, c, d)) return { key: 'over' };\n    if (!c.movedIn || c.movedIn > d) return { key: 'await', label: '等買方同意', why: c.renewOf ? '續約簽好了，' + c.from + ' 才開始' : '簽了約，房客還沒入住' };"],
  ["why: '租期過了還沒搬，買方要不要接手，要問律師'", "why: nextOf(s, c) ? '上一份 ' + c.to + ' 到期，續約 ' + nextOf(s, c).from + ' 才開始，買方要不要接手，要問律師' : '租期過了還沒搬，買方要不要接手，要問律師'"],
  ["filter((c) => !c.movedOut && !c.closedOn && c.to >= s.today && (!s.transfer", "filter((c) => !c.movedOut && !c.closedOn && !nextOf(s, c) && c.to >= s.today && (!s.transfer"],
  // 過戶以前就記好「管到哪一天」，過戶之後仍然算數；委託已經到期的也不用再決定
  ["const mandateSettled = (s, c) => !!c.lastDay && (!s.transfer || !!c.endedAfterSale || c.lastDay < s.today);", "const mandateSettled = (s, c) => !!c.lastDay || mandateEnd(c) < s.today;"],
  // 借用沒有定日期（迄日記成 FOREVER）時，不要寫成過了期限
  ["(lendEnd(s, r) === FOREVER ? '，過了期限還沒還'", "(r.to === FOREVER ? '，沒有定到哪一天' : lendEnd(s, r) === FOREVER ? '，過了期限還沒還'"],
  // 有沒有抵押、有沒有查封看登記資料，不再寫死每一棟都有房貸
  ["(s.mortgageCleared && s.mortgageCleared <= s.today ? '房貸抵押已取消（塗銷），沒有查封' : '有房貸抵押，沒有查封')", "(!limitOf(s, 'mortgage') ? '沒有抵押' : s.mortgageCleared && s.mortgageCleared <= s.today ? '房貸抵押已取消（塗銷）' : '有房貸抵押') + (limitOf(s, 'seizure') ? '，有查封' : '，沒有查封')"],
  ['  const limits = (s) =>', "  const limitOf = (s, kind) => (s.title?.limits ?? []).some((x) => x.kind === kind);\n  const limits = (s) =>"],
  ["    add('mortgage', '房貸還清後", "    if (limitOf(s, 'mortgage')) add('mortgage', '房貸還清後"],
  ['這棟只有一張權狀，不能單獨賣一層', '這棟只有一個建號，不能單獨賣一層'],
  // 收支帳的類別照 #1587。押金自成一類，畫面上叫「要還或代收的錢」
  ["const CATS = ['租金', '代管費', '修繕', '稅', '保險', '押金', '買賣'];", "const CATS = ['買進', '改良', '賣出', '土地增值稅', '持有的收入', '持有的支出', '付給業者', '要還或代收的錢', '其他', '押金'];"],
];
/** 用詞照 GLOSSARY：承租人、出租人。上面的 FIXES 先套完，再整份換。 */
const WORDS = [['房東已換成買方', '出租人已換成買方'], ['買方會變成房東', '買方會變成出租人'], ['房東才換', '出租人才換'], ['通知房客房東換人', '通知承租人換出租人'], ['房客', '承租人'], ['房東', '出租人']];

export function rulesSource() {
  const hit = readFileSync(from, 'utf8').match(/<script id="rules">\n([\s\S]*?)<\/script>/);
  if (!hit) throw new Error('上一份原型找不到 rules 段落');
  let code = hit[1].replace(/if \(typeof module !== 'undefined'\).*\n/, '');
  for (const [old, now] of FIXES) {
    if (code.split(old).length !== 2) throw new Error(`規則對不到要改的地方：${old}`);
    code = code.replace(old, () => now);
  }
  for (const [old, now] of WORDS) code = code.replaceAll(old, now);
  return `${code}\nexport { AssetRules };`;
}
