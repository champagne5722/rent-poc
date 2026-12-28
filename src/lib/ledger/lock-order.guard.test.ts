import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';
import { lockOrderProblems, locksCase, locksDepositLedger, type LockRegistry } from './lock-order-test-kit';

// #1784（#1721 拆出）：寫案件的帳，上鎖順序固定是「案件、押金台帳」。規則的正本在 src/lib/ledger/README.md 的「鎖的順序」。
//
// 為什麼要守：取消應收期別、結案、結束此案件都先鎖案件列。入帳確認不鎖案件的話，取消與入帳不會依序進行：
// 入帳算好的配置可能落在正要取消的期別上，租金就留在已取消的期別。順序反過來（先鎖押金台帳、之後才等案件）的話，
// 兩個交易會互等，資料庫中止其中一個。
//
// 這個測試掃原始碼，新的寫分錄入口或新的押金台帳鎖出現時會失敗，要求登記「案件由誰鎖」：
// - self：這個檔的每個函式自己鎖，而且在寫分錄、鎖押金台帳之前。
// - caller：由呼叫端鎖。寫出函式名稱與每一個呼叫端，呼叫端也照同一條規則檢查；沒登記的呼叫端會失敗。
// 新的入口沒登記就失敗，這是設計：例如續約轉押金（#1557）的 src/lib/ledger/deposit-transfer.ts 併進來時，
// 必須登記並確認它的呼叫端先鎖案件。怎麼判斷「鎖」寫在 lock-order-test-kit.ts 的檔頭。
// 掃原始碼分不出執行時的先後，所以另有執行時的測試：src/app/api/cases/prepaid-termination-race.pg.test.ts「上鎖順序：…」。

const REGISTRY: LockRegistry = {
  journalWriters: {
    'lib/ledger/confirm-receipt.ts': { by: 'self' },
    // 取消應收期別：terminateCasePeriods 先 lockCase，才呼叫 cancelPeriodsAfterTermination
    'lib/ledger/period-release.ts': {
      by: 'caller',
      fn: 'releasePeriodAllocations',
      callers: {
        'lib/case-ledger/open.ts': { by: 'caller', fn: 'cancelPeriodsAfterTermination', callers: { 'lib/case-ledger/terminate.ts': { by: 'self' } } },
      },
    },
  },
  depositLedgerLockers: {
    'lib/ledger/confirm-receipt.ts': { by: 'self' },
  },
};

const SRC = join(__dirname, '..', '..'); // src/

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'node_modules' ? [] : sourceFiles(path);
    return /\.(ts|tsx|mjs)$/.test(name) && !/\.test\.|test-kit|-suite\./.test(name) ? [path] : [];
  });
}

describe('寫案件的帳：先鎖案件，再鎖押金台帳', () => {
  it('每個寫分錄的檔與每個押金台帳鎖都登記了，而且案件真的先鎖', () => {
    const files = Object.fromEntries(sourceFiles(SRC).map((path) => [relative(SRC, path).split(sep).join('/'), readFileSync(path, 'utf8')]));
    expect(lockOrderProblems(files, REGISTRY)).toEqual([]);
  });
});

describe('守門本身抓得到', () => {
  const NONE: LockRegistry = { journalWriters: {}, depositLedgerLockers: {} };
  const SELF: LockRegistry = { journalWriters: {}, depositLedgerLockers: { 'lib/x.ts': { by: 'self' } } };
  const fn = (...body: string[]) => `export async function run(tx, id) {\n${body.join('\n')}\n}`;
  const query = (sql: string) => `await tx.query(\`${sql}\`, [id]);`;
  const LOCK_CASE = 'await lockCase(tx, id);';
  const WHERE = `WHERE case_id = $1 AND org_id = current_setting('app.org_id', true)`;
  /** 每一種會和別的列鎖衝突的寫法。 */
  const LOCKS: [string, string][] = [
    ['FOR UPDATE', `SELECT status FROM org.deposit_ledgers ${WHERE} FOR UPDATE`],
    ['FOR NO KEY UPDATE', `SELECT status FROM org.deposit_ledgers ${WHERE} FOR NO KEY UPDATE`],
    ['FOR SHARE', `SELECT status FROM org.deposit_ledgers ${WHERE} FOR SHARE`],
    ['FOR KEY SHARE', `SELECT status FROM org.deposit_ledgers ${WHERE} FOR KEY SHARE`],
    ['換行與小寫', `select status from org.deposit_ledgers ${WHERE}\n   for no key\n   update nowait`],
    ['FOR UPDATE OF 別名', `SELECT 1 FROM org.cases c JOIN org.deposit_ledgers d ON d.case_id = c.id FOR UPDATE OF d`],
    ['UPDATE', `UPDATE org.deposit_ledgers SET status = 'settled' ${WHERE}`],
    ['DELETE', `DELETE FROM org.deposit_ledgers ${WHERE}`],
    ['ON CONFLICT DO UPDATE', `INSERT INTO org.deposit_ledgers (id) VALUES ($1) ON CONFLICT (case_id) DO UPDATE SET updated_at = now()`],
  ];

  it.each(LOCKS)('沒登記的鎖（%s）：失敗，要求登記', (_name, sql) => {
    expect(lockOrderProblems({ 'lib/x.ts': fn(LOCK_CASE, query(sql)) }, NONE)).toEqual(['lib/x.ts：新的押金台帳鎖，沒有登記案件由誰鎖']);
  });

  it.each(LOCKS)('順序反過來（先 %s，後鎖案件）：失敗', (_name, sql) => {
    expect(lockOrderProblems({ 'lib/x.ts': fn(query(sql), LOCK_CASE) }, SELF)).toEqual(['lib/x.ts:2：run 鎖案件必須在鎖押金台帳之前']);
    expect(lockOrderProblems({ 'lib/x.ts': fn(query(sql)) }, SELF)).toEqual(['lib/x.ts:2：run 鎖押金台帳，但沒有先鎖案件']);
    expect(lockOrderProblems({ 'lib/x.ts': fn(LOCK_CASE, query(sql)) }, SELF)).toEqual([]);
  });

  it('後鎖案件用的是自己寫的 SQL，也抓得到', () => {
    const reversed = fn(query(LOCKS[1][1]), query('SELECT state FROM org.cases WHERE id = $1 FOR NO KEY UPDATE'));
    expect(lockOrderProblems({ 'lib/x.ts': reversed }, SELF)).toEqual(['lib/x.ts:2：run 鎖案件必須在鎖押金台帳之前']);
  });

  it('同一個檔的第一個函式先鎖案件，不能替第二個函式擔保', () => {
    const source = `${fn(LOCK_CASE, query(LOCKS[0][1]))}\nexport const second = async (tx, id) => {\n${query(LOCKS[1][1])}\n};`;
    expect(lockOrderProblems({ 'lib/x.ts': source }, SELF)).toEqual(['lib/x.ts:6：second 鎖押金台帳，但沒有先鎖案件']);
  });

  it('SQL 寫成一般字串、用 + 接起來、放在樣板的 ${} 裡，或放在函式外面：都抓得到', () => {
    expect(lockOrderProblems({ 'lib/x.ts': fn(`await tx.query('SELECT 1 FROM org.deposit_ledgers WHERE case_id = $1 FOR SHARE', [id]);`) }, NONE)).toHaveLength(1);
    expect(lockOrderProblems({ 'lib/x.ts': fn(`await tx.query('SELECT 1 FROM org.deposit_ledgers WHERE case_id = $1' + ' FOR SHARE', [id]);`) }, NONE)).toHaveLength(1);
    expect(lockOrderProblems({ 'lib/x.ts': fn('await tx.query(`SELECT 1 FROM org.deposit_ledgers WHERE case_id = $1 ${lock ? "FOR UPDATE" : ""}`, [id]);') }, NONE)).toHaveLength(1);
    const outside = `const SQL = \`${LOCKS[0][1]}\`;\n${fn(LOCK_CASE, 'await tx.query(SQL, [id]);')}`;
    expect(lockOrderProblems({ 'lib/x.ts': outside }, SELF)[0]).toContain('寫在函式外面');
  });

  it('寫分錄的檔：沒登記、沒有先鎖案件、登記過期都失敗', () => {
    const file = 'lib/ledger/new-entry.ts';
    const post = 'await postJournal(tx, { caseId: id });';
    expect(lockOrderProblems({ [file]: fn(LOCK_CASE, post) }, NONE)).toEqual([`${file}：新的寫分錄入口，沒有登記案件由誰鎖`]);
    const self: LockRegistry = { journalWriters: { [file]: { by: 'self' } }, depositLedgerLockers: {} };
    expect(lockOrderProblems({ [file]: fn(post, LOCK_CASE) }, self)).toEqual([`${file}:2：run 鎖案件必須在寫分錄之前`]);
    expect(lockOrderProblems({ [file]: fn(LOCK_CASE) }, self)).toEqual([`${file}：登記過期，沒有寫分錄`]);
    expect(lockOrderProblems({}, self)).toEqual([`${file}：登記過期，檔案不存在`]);
  });

  it('由呼叫端鎖：呼叫端沒登記、沒有先鎖案件都失敗', () => {
    const files = (caller: string) => ({ 'lib/x.ts': fn(query(LOCKS[1][1])).replace('run', 'lockIt'), 'lib/caller.ts': caller });
    const registry = (callers: Record<string, { by: 'self' }>): LockRegistry => ({ journalWriters: {}, depositLedgerLockers: { 'lib/x.ts': { by: 'caller', fn: 'lockIt', callers } } });
    const good = fn(LOCK_CASE, 'await lockIt(tx, id);');
    expect(lockOrderProblems(files(good), registry({ 'lib/caller.ts': { by: 'self' } }))).toEqual([]);
    expect(lockOrderProblems(files(good), registry({}))).toEqual(['lib/caller.ts：呼叫 lockIt，沒有登記案件由誰鎖']);
    expect(lockOrderProblems(files(fn('await lockIt(tx, id);', LOCK_CASE)), registry({ 'lib/caller.ts': { by: 'self' } }))).toEqual(['lib/caller.ts:2：run 鎖案件必須在呼叫 lockIt之前']);
  });

  it('不該算的不算：只讀、單純新增、只鎖別的表、註解', () => {
    expect(locksDepositLedger('SELECT status FROM org.deposit_ledgers WHERE case_id = $1')).toBe(false);
    expect(locksDepositLedger('INSERT INTO org.deposit_ledgers (id) VALUES ($1) ON CONFLICT DO NOTHING')).toBe(false);
    expect(locksDepositLedger('SELECT 1 FROM org.cases c JOIN org.deposit_ledgers d ON d.case_id = c.id FOR UPDATE OF c')).toBe(false);
    expect(lockOrderProblems({ 'lib/x.ts': `// SELECT 1 FROM org.deposit_ledgers FOR UPDATE\n/* UPDATE org.deposit_ledgers */\n${fn('return id;')}` }, NONE)).toEqual([]);
    // 註解裡的 lockCase 不能算成已經鎖了
    expect(lockOrderProblems({ 'lib/x.ts': fn('// await lockCase(tx, id);', query(LOCKS[0][1])) }, SELF)).toHaveLength(1);
    // 太弱的案件鎖不算
    expect(locksCase('SELECT 1 FROM org.cases WHERE id = $1 FOR KEY SHARE')).toBe(false);
    expect(locksCase('SELECT 1 FROM org.cases WHERE id = $1 FOR NO KEY UPDATE')).toBe(true);
  });
});
