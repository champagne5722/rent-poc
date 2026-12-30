import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { describe, expect, it } from 'vitest';
import { lockOrderProblems as checkLockOrder, locksDepositLedger, type CaseLock, type LockRegistry } from './lock-order-test-kit';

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
// 這是防失手的輔助，不是證明：掃原始碼只比文字的先後，看不到執行時走哪一條路（案件鎖寫在條件式裡而被略過時照樣通過）。
// 所以每個鎖押金台帳的入口必須登記一項真實 PostgreSQL 的執行測試（runtimeTest），沒登記、或登記的那一項不存在就失敗。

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
    // 續約轉押金（#1557）：settleRenewalPair 先 lockCase 上一件、再鎖它的押金台帳，續約案件在 assess 裡照同樣順序鎖，之後才寫轉出與轉入
    'lib/ledger/deposit-transfer.ts': { by: 'caller', fn: 'recordDepositTransfer', callers: { 'lib/case-store/renewal-settlement.ts': { by: 'self' } } },
  },
  depositLedgerLockers: {
    'lib/ledger/confirm-receipt.ts': {
      by: 'self',
      runtimeTest: { file: 'app/api/cases/prepaid-termination-race.pg.test.ts', title: '上鎖順序：案件被別的交易鎖住時，入帳的 route 在案件這一關等，還沒有鎖押金台帳' },
    },
    // 續約轉押金（#1557）：這個檔有兩個函式碰押金台帳。lockDepositLedger 登記在這裡，三個呼叫它的函式都先 lockCase。
    // settleDepositLedger（把上一件的台帳記成結清）只在 settleRenewalPair 裡、鎖完之後呼叫；一個檔只能登記一個函式，它靠下面的執行測試守。
    'lib/ledger/deposit-transfer.ts': {
      by: 'caller',
      fn: 'lockDepositLedger',
      callers: {
        'lib/case-store/renewal-settlement.ts': {
          by: 'self',
          runtimeTest: { file: 'app/api/cases/case-renewal-settlement.pg.test.ts', title: '上鎖順序：上一件案件被別的交易鎖住時，每日排程在案件這一關等，還沒有鎖兩件的押金台帳' },
        },
      },
    },
  },
};

const SRC = join(__dirname, '..', '..'); // src/

const isTestFile = (name: string) => /\.test\.|test-kit|-suite\./.test(name);
/** src/ 底下的檔：路徑（相對於 src/）對內容。wantTests 決定拿測試檔還是正式程式。 */
function sourceFiles(dir: string, wantTests: boolean): Record<string, string> {
  return Object.fromEntries(
    readdirSync(dir).flatMap((name): [string, string][] => {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) return name === 'node_modules' ? [] : Object.entries(sourceFiles(path, wantTests));
      return /\.(ts|tsx|mjs)$/.test(name) && isTestFile(name) === wantTests ? [[relative(SRC, path).split(sep).join('/'), readFileSync(path, 'utf8')]] : [];
    }),
  );
}

describe('寫案件的帳：先鎖案件，再鎖押金台帳', () => {
  it('每個寫分錄的檔與每個押金台帳鎖都登記了，案件在原始碼裡先鎖，鎖押金台帳的入口都有執行測試', () => {
    expect(checkLockOrder(sourceFiles(SRC, false), REGISTRY, sourceFiles(SRC, true))).toEqual([]);
  });
});

describe('守門本身抓得到', () => {
  const RUNTIME = { file: 'app/api/x.pg.test.ts', title: '上鎖順序：案件被別的交易鎖住時' };
  const TESTS = { [RUNTIME.file]: `it('${RUNTIME.title}，在案件這一關等', async () => {});` };
  const NONE: LockRegistry = { journalWriters: {}, depositLedgerLockers: {} };
  const SELF: LockRegistry = { journalWriters: {}, depositLedgerLockers: { 'lib/x.ts': { by: 'self', runtimeTest: RUNTIME } } };
  /** 檢查假的原始碼。執行測試的檔固定是 TESTS。 */
  const lockOrderProblems = (files: Record<string, string>, registry: LockRegistry) => checkLockOrder(files, registry, TESTS);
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
    // 帶引號的識別字也是合法的 SQL（第二次盲審必改 5）
    ['UPDATE，表名帶引號', `UPDATE "org"."deposit_ledgers" SET status = 'settled' ${WHERE}`],
    ['UPDATE，只有表名帶引號', `UPDATE org."deposit_ledgers" SET status = 'settled' ${WHERE}`],
    ['DELETE，表名帶引號', `DELETE FROM "org"."deposit_ledgers" ${WHERE}`],
    ['FOR UPDATE，表名帶引號', `SELECT status FROM "org"."deposit_ledgers" ${WHERE} FOR UPDATE`],
    ['UPDATE，組織與表名之間有空白', `UPDATE "org" . "deposit_ledgers" SET status = 'settled' ${WHERE}`],
    ['FOR UPDATE OF，表名包在 ONLY (…) 裡', `SELECT d.id FROM ONLY ("org"."deposit_ledgers") AS d WHERE d.case_id = $1 FOR UPDATE OF d`],
    ['FOR UPDATE OF 帶引號的別名', `SELECT 1 FROM org.cases c JOIN "org"."deposit_ledgers" AS "d" ON d.case_id = c.id FOR UPDATE OF "d"`],
  ];

  it('上面的寫法都是 PostgreSQL 收的 SQL', async () => {
    const db = new PGlite();
    try {
      await db.exec(`CREATE SCHEMA org; CREATE TABLE org.cases (id text); CREATE TABLE org.deposit_ledgers (id text, org_id text, case_id text UNIQUE, status text, updated_at timestamptz)`);
      for (const [i, [name, sql]] of LOCKS.entries()) await expect(db.exec(`PREPARE q${i} AS ${sql}`), name).resolves.toBeDefined();
    } finally {
      await db.close();
    }
  });

  it.each(LOCKS)('沒登記的鎖（%s）：失敗，要求登記', (_name, sql) => {
    expect(lockOrderProblems({ 'lib/x.ts': fn(LOCK_CASE, query(sql)) }, NONE)).toEqual(['lib/x.ts：新的押金台帳鎖，沒有登記案件由誰鎖']);
  });

  it.each(LOCKS)('順序反過來（先 %s，後鎖案件）：失敗', (_name, sql) => {
    expect(lockOrderProblems({ 'lib/x.ts': fn(query(sql), LOCK_CASE) }, SELF)).toEqual(['lib/x.ts:2：run 鎖案件必須在鎖押金台帳之前']);
    expect(lockOrderProblems({ 'lib/x.ts': fn(query(sql)) }, SELF)).toEqual(['lib/x.ts:2：run 鎖押金台帳，但沒有先鎖案件']);
    expect(lockOrderProblems({ 'lib/x.ts': fn(LOCK_CASE, query(sql)) }, SELF)).toEqual([]);
  });

  it('自己寫 SQL 鎖案件不算：要求改成呼叫 lockCase', () => {
    const own = fn(query('SELECT state FROM org.cases WHERE id = $1 FOR UPDATE'), query(LOCKS[1][1]));
    expect(lockOrderProblems({ 'lib/x.ts': own }, SELF)).toEqual(['lib/x.ts:3：run 鎖押金台帳，但沒有先鎖案件']);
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

  it('帶引號的表名寫在一般字串裡（引號前有反斜線）也抓得到', () => {
    expect(lockOrderProblems({ 'lib/x.ts': fn(`await tx.query("UPDATE \\"org\\".\\"deposit_ledgers\\" SET status = 'settled' WHERE case_id = $1", [id]);`) }, NONE)).toEqual(['lib/x.ts：新的押金台帳鎖，沒有登記案件由誰鎖']);
  });

  // 守門是防失手的輔助，不是證明：它只看原始碼的文字先後，看不到執行時走哪一條路。
  // 這一項把看不到的情況寫成測試：哪天檢查器看得到了，這裡會失敗，提醒把這段說明改掉。
  it('看不到的情況：案件鎖寫在條件式裡（可能被略過），守門照樣通過。這種情況由每個入口的執行測試負責', () => {
    const skippable = fn('if (options.lock) {', LOCK_CASE, '}', query(LOCKS[0][1]));
    expect(lockOrderProblems({ 'lib/x.ts': skippable }, SELF)).toEqual([]);
  });

  it('每個鎖押金台帳的入口都要登記執行測試：沒登記、檔案不存在、找不到那一項都失敗', () => {
    const file = 'lib/x.ts';
    const source = { [file]: fn(LOCK_CASE, query(LOCKS[0][1])) };
    const registry = (runtimeTest?: { file: string; title: string }): LockRegistry => ({ journalWriters: {}, depositLedgerLockers: { [file]: { by: 'self', ...(runtimeTest ? { runtimeTest } : {}) } } });
    expect(lockOrderProblems(source, registry(RUNTIME))).toEqual([]);
    expect(lockOrderProblems(source, registry())).toEqual([`${file}：鎖押金台帳的入口沒有登記執行測試（真實 PostgreSQL，確認先在案件這一關等）`]);
    expect(lockOrderProblems(source, registry({ file: 'app/api/gone.pg.test.ts', title: '上鎖順序' }))).toEqual([`${file}：登記的執行測試 app/api/gone.pg.test.ts 不存在，或不是 .pg.test.ts`]);
    expect(lockOrderProblems(source, registry({ ...RUNTIME, title: '別的名稱' }))).toEqual([`${file}：登記的執行測試 ${RUNTIME.file} 裡找不到「別的名稱」`]);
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
    const registry = (callers: Record<string, CaseLock>): LockRegistry => ({ journalWriters: {}, depositLedgerLockers: { 'lib/x.ts': { by: 'caller', fn: 'lockIt', callers } } });
    const self: CaseLock = { by: 'self', runtimeTest: RUNTIME };
    const good = fn(LOCK_CASE, 'await lockIt(tx, id);');
    expect(lockOrderProblems(files(good), registry({ 'lib/caller.ts': self }))).toEqual([]);
    expect(lockOrderProblems(files(good), registry({}))).toEqual(['lib/caller.ts：呼叫 lockIt，沒有登記案件由誰鎖']);
    expect(lockOrderProblems(files(fn('await lockIt(tx, id);', LOCK_CASE)), registry({ 'lib/caller.ts': self }))).toEqual(['lib/caller.ts:2：run 鎖案件必須在呼叫 lockIt之前']);
    // 執行測試登記在自己鎖案件的那一層（呼叫端），少了也失敗
    expect(lockOrderProblems(files(good), registry({ 'lib/caller.ts': { by: 'self' } }))).toEqual(['lib/caller.ts：鎖押金台帳的入口沒有登記執行測試（真實 PostgreSQL，確認先在案件這一關等）']);
  });

  it('粗的規則：只讀、單純新增、註解不算；同一段 SQL 只鎖別的表也要登記', () => {
    expect(locksDepositLedger('SELECT status FROM org.deposit_ledgers WHERE case_id = $1')).toBe(false);
    expect(locksDepositLedger('INSERT INTO org.deposit_ledgers (id) VALUES ($1) ON CONFLICT DO NOTHING')).toBe(false);
    expect(locksDepositLedger('SELECT 1 FROM org.cases c JOIN org.deposit_ledgers d ON d.case_id = c.id FOR UPDATE OF c')).toBe(true);
    expect(lockOrderProblems({ 'lib/x.ts': `// SELECT 1 FROM org.deposit_ledgers FOR UPDATE\n/* UPDATE org.deposit_ledgers */\n${fn('return id;')}` }, NONE)).toEqual([]);
    // 註解裡的 lockCase 不能算成已經鎖了
    expect(lockOrderProblems({ 'lib/x.ts': fn('// await lockCase(tx, id);', query(LOCKS[0][1])) }, SELF)).toHaveLength(1);
  });
});
