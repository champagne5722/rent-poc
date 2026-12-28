import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

// #1721：寫案件的帳，上鎖順序固定是「案件、押金台帳」。規則的正本在 src/lib/ledger/README.md 的「鎖的順序」。
//
// 為什麼要守：結案、取消應收期別、續約結束都先鎖案件列。寫分錄的流程如果先鎖押金台帳、之後才等案件
// （第二階段的分錄觸發器會鎖案件列，db/staged/ledger_guards_phase2.sql），兩個交易會互等，資料庫中止其中一個。
// 更糟的是完全不鎖案件：案件狀態在鎖外讀，同時送出的結案先成立時，款項會寫進已結案的案件。
//
// 這個測試掃原始碼，新的寫分錄入口或新的押金台帳鎖出現時會失敗，要求登記「案件由誰鎖」：
// - self：這個檔自己鎖。鎖案件的呼叫必須出現在鎖押金台帳之前（依原始碼的先後）。
// - caller：由呼叫端鎖。列出的每個呼叫端檔案都必須有鎖案件的呼叫。
// 掃原始碼分不出執行時的先後，所以另有執行時的測試：receipt-settlement-race.pg.test.ts「案件被別的交易鎖住時…」。

const SRC = join(__dirname, '..', '..'); // src/
const LEDGER_DIR = __dirname;

type CaseLock = { by: 'self' } | { by: 'caller'; callers: string[] };

/** 寫分錄的檔（呼叫 postJournal 或 reverseJournal），以及案件由誰鎖。路徑相對於 src/。 */
const JOURNAL_WRITERS: Record<string, CaseLock> = {
  'lib/ledger/confirm-receipt.ts': { by: 'self' },
  // 取消應收期別與它的呼叫端：terminateCasePeriods 先 lockCase，才呼叫 cancelPeriodsAfterTermination
  'lib/ledger/period-release.ts': { by: 'caller', callers: ['lib/case-ledger/terminate.ts'] },
};

/** 鎖押金台帳列（FOR UPDATE）的檔，以及案件由誰鎖。 */
const DEPOSIT_LEDGER_LOCKERS: Record<string, CaseLock> = {
  'lib/ledger/confirm-receipt.ts': { by: 'self' },
};

const CASE_LOCK = /\b(lockCase|lockReceiptCase)\(/;
// 同一段 SQL 字串內（到反引號為止）出現 FOR UPDATE。字串裡可以有單引號（例如 current_setting('app.org_id', true)）
const DEPOSIT_LEDGER_LOCK = /org\.deposit_ledgers\b[^`]*?\bFOR UPDATE\b/;
const JOURNAL_WRITE = /\b(postJournal|reverseJournal)\(/;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'node_modules' ? [] : sourceFiles(path);
    return /\.(ts|tsx|mjs)$/.test(name) && !/\.test\.|test-kit|-suite\./.test(name) ? [path] : [];
  });
}
const rel = (file: string) => relative(SRC, file).split(sep).join('/');
const read = (file: string) => readFileSync(join(SRC, file), 'utf8');
/** 去掉註解，免得說明文字裡的 FOR UPDATE 或函式名稱被當成程式。 */
const code = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

function problemsOf(file: string, lock: CaseLock, before: RegExp | null): string[] {
  if (lock.by === 'caller') {
    return lock.callers.filter((caller) => !CASE_LOCK.test(code(read(caller)))).map((caller) => `${file}：登記由 ${caller} 鎖案件，但它沒有 lockCase`);
  }
  const source = code(read(file));
  const lockAt = source.search(CASE_LOCK);
  if (lockAt < 0) return [`${file}：登記自己鎖案件，但沒有 lockCase 或 lockReceiptCase`];
  const laterAt = before ? source.search(before) : -1;
  return laterAt >= 0 && laterAt < lockAt ? [`${file}：鎖案件必須在鎖押金台帳之前`] : [];
}

describe('寫案件的帳：先鎖案件，再鎖押金台帳', () => {
  const all = sourceFiles(SRC).map(rel);

  it('寫分錄的檔都登記了案件由誰鎖', () => {
    const writers = all.filter((f) => f.startsWith('lib/ledger/') && f !== 'lib/ledger/post.ts' && JOURNAL_WRITE.test(code(read(f))));
    expect(writers.filter((f) => !(f in JOURNAL_WRITERS)), '新的寫分錄入口：在 JOURNAL_WRITERS 登記案件由誰鎖（self 或 caller）').toEqual([]);
    expect(Object.keys(JOURNAL_WRITERS).filter((f) => !writers.includes(f)), '登記表裡已經不寫分錄的檔，拿掉').toEqual([]);
  });

  it('鎖押金台帳的檔都登記了案件由誰鎖', () => {
    const lockers = all.filter((f) => DEPOSIT_LEDGER_LOCK.test(code(read(f))));
    expect(lockers.filter((f) => !(f in DEPOSIT_LEDGER_LOCKERS)), '新的押金台帳鎖：在 DEPOSIT_LEDGER_LOCKERS 登記案件由誰鎖，而且案件必須先鎖').toEqual([]);
    expect(Object.keys(DEPOSIT_LEDGER_LOCKERS).filter((f) => !lockers.includes(f)), '登記表裡已經不鎖押金台帳的檔，拿掉').toEqual([]);
  });

  it('登記的每一個檔：案件真的有人鎖，而且在押金台帳之前', () => {
    const problems = [
      ...Object.entries(JOURNAL_WRITERS).flatMap(([file, lock]) => problemsOf(file, lock, DEPOSIT_LEDGER_LOCK)),
      ...Object.entries(DEPOSIT_LEDGER_LOCKERS).flatMap(([file, lock]) => problemsOf(file, lock, DEPOSIT_LEDGER_LOCK)),
    ];
    expect([...new Set(problems)]).toEqual([]);
  });

  it('偵測規則本身有效', () => {
    expect(DEPOSIT_LEDGER_LOCK.test('SELECT status FROM org.deposit_ledgers WHERE case_id = $1 FOR UPDATE')).toBe(true);
    expect(DEPOSIT_LEDGER_LOCK.test('SELECT status FROM org.deposit_ledgers WHERE case_id = $1')).toBe(false);
    expect(DEPOSIT_LEDGER_LOCK.test("SELECT status FROM org.deposit_ledgers WHERE case_id = $1 AND org_id = current_setting('app.org_id', true) FOR UPDATE")).toBe(true);
    expect(CASE_LOCK.test('await lockCase(tx, caseId)')).toBe(true);
    expect(JOURNAL_WRITE.test('await postJournal(tx, input)')).toBe(true);
    // 順序反過來會被抓到
    const reversed = 'await tx.query(`SELECT 1 FROM org.deposit_ledgers WHERE case_id = $1 FOR UPDATE`); await lockCase(tx, id);';
    expect(reversed.search(DEPOSIT_LEDGER_LOCK) < reversed.search(CASE_LOCK)).toBe(true);
    // 註解不算
    expect(CASE_LOCK.test(code('// 先 lockCase(tx)\nconst x = 1;'))).toBe(false);
  });
});
