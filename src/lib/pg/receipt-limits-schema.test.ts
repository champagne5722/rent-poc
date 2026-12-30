import { cpSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PGlite, type PGliteInterface } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { pgliteDriver } from './drivers';
import type { SqlExecutor } from './executor';
import { confirmReceipt } from '../ledger/receipts';
import { normalizeEmail } from '../signing-module/progress';
import { insertSignedEvent } from './signed-contract-test-kit';
import { databaseDay, insertDepositTransferIn, insertRawReceipt, seedLedgerCase, seedLedgerOrg, type LedgerCaseOptions, type LedgerTestOrg, type RawReceipt } from './receipt-limits-test-kit';
import { migrate } from './migrate';
import { createTestDb, MIGRATIONS_DIR, type TestDb } from './test-harness';
import { newUlid } from './ulid';
import { createWithTx, type OrgTx, type WithTx } from './with-tx';

// #1721：入帳日期與押金上限的資料庫規則（migration 0622），用原始 SQL 寫入，不經 confirmReceipt。
// 第一段是裝好之後擋不擋得住；第二段是裝在已經有不符資料的資料庫上：不得失敗、不改寫、印出筆數，失敗了能重跑。
// 並行在 src/app/api/cases/case-receipts-limits.pg.test.ts。

const LIMITS = '0622_receipt_limits.sql';
const OLD_LEASE: LedgerCaseOptions = { term: { start: '2023-03-01', end: '2024-02-29' } };

const actions = (withTx: WithTx, org: LedgerTestOrg) => {
  const inOrg = <T>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: org.orgId }, fn);
  return {
    inOrg,
    newCase: (options: LedgerCaseOptions = {}) => inOrg((tx) => seedLedgerCase(tx, org.orgId, options)),
    raw: (caseId: string, valueDate: string, over: Partial<RawReceipt> = {}) => inOrg((tx) => insertRawReceipt(tx, { caseId, accountId: org.accountId, valueDate, ...over })),
    transferIn: (tx: OrgTx, caseId: string, amount: number) => insertDepositTransferIn(tx, { caseId, accountId: org.accountId, amount }),
    day: (offset = 0) => inOrg((tx) => databaseDay(tx, offset)),
    violations: async () =>
      Object.fromEntries(
        (await inOrg((tx) => tx.query<{ category: string; verdict: string; n: string }>('SELECT category, verdict, n::text AS n FROM org.receipt_limit_violations()'))).rows.map((r) => [r.category, [r.verdict, Number(r.n)]]),
      ),
  };
};
/** 各類的筆數，沒寫的是 0。 */
const counts = (n: { future?: number; early?: number; over?: number; journal?: number; noSigning?: number; noTermStart?: number; casesNoSigning?: number } = {}) => ({
  value_date_after_recorded_day: ['mismatch', n.future ?? 0],
  value_date_before_lease: ['mismatch', n.early ?? 0],
  deposit_over_expected: ['mismatch', n.over ?? 0],
  journal_mismatch: ['mismatch', n.journal ?? 0],
  signing_date_missing: ['unknown', n.noSigning ?? 0],
  term_start_missing: ['unknown', n.noTermStart ?? 0],
  case_signing_date_missing: ['unknown', n.casesNoSigning ?? 0],
});
/** 有簽約日（登記的 2026-11-10），缺付款日所以沒有應收期別，案件也沒有租期。 */
const noTermStart = (org: LedgerTestOrg): LedgerCaseOptions => ({ terms: { payDay: null }, signing: { method: 'paper', signedOn: '2026-11-10', partyId: org.partyId } });

describe('資料庫擋下填錯的入帳（#1721）', () => {
  let testDb: TestDb;
  let db: PGliteInterface;
  let org: LedgerTestOrg;
  let a: ReturnType<typeof actions>;

  beforeAll(async () => {
    testDb = await createTestDb();
  }, 120_000);
  afterAll(() => testDb.close());
  beforeEach(async () => {
    db = await testDb.fresh();
    const withTx = createWithTx(pgliteDriver(db));
    org = await seedLedgerOrg(db, withTx);
    a = actions(withTx, org);
  });
  const refusedBy = (constraint: string) => ({ code: '23514', constraint });

  it('入帳日：明天擋下，今天可以；下限前一天擋下，當天可以', async () => {
    const caseId = await a.newCase(OLD_LEASE);
    await expect(a.raw(caseId, await a.day(1))).rejects.toMatchObject(refusedBy('receipt_confirmations_value_date_not_future'));
    await expect(a.raw(caseId, '2023-02-28')).rejects.toMatchObject(refusedBy('receipt_confirmations_value_date_not_before_lease'));
    await a.raw(caseId, await a.day());
    await a.raw(caseId, '2023-03-01', { purpose: 'rent' });
    expect(await a.violations()).toEqual(counts());
  });

  it('沒有簽約日的紀錄：擋下', async () => {
    const caseId = await a.newCase({ signing: null });
    await expect(a.raw(caseId, '2026-11-08')).rejects.toMatchObject(refusedBy('receipt_confirmations_signing_date_known'));
    // 一筆入帳都沒有，仍數得到這件案件；簽好的案件不算
    await a.newCase();
    expect(await a.violations()).toEqual(counts({ casesNoSigning: 1 }));
  });

  it('押金：剛好等於約定金額可以，再多 1 元擋下；租金不受限制', async () => {
    const caseId = await a.newCase();
    await a.raw(caseId, '2026-11-08', { amount: 60000 });
    await expect(a.raw(caseId, '2026-11-08', { amount: 1 })).rejects.toMatchObject(refusedBy('receipt_confirmations_deposit_within_expected'));
    await a.raw(caseId, '2026-11-08', { amount: 999999, purpose: 'rent' });
    expect(await a.violations()).toEqual(counts());
  });

  describe('提交時驗整筆，不看寫入順序（#1793 盲審必改 1）', () => {
    const DEPOSIT = refusedBy('receipt_confirmations_deposit_within_expected');
    const MISMATCH = refusedBy('receipt_confirmations_journal_matches');

    it('先寫入帳確認、再補押金明細：多 1 元擋下，剛好可以', async () => {
      const caseId = await a.newCase();
      await expect(a.raw(caseId, '2026-11-08', { amount: 60001, confirmationFirst: true })).rejects.toMatchObject(DEPOSIT);
      await a.raw(caseId, '2026-11-08', { amount: 60000, confirmationFirst: true });
      expect(await a.violations()).toEqual(counts());
    });

    it('入帳確認和分錄對不起來：擋下，不論差在用途、金額、收款帳戶、科目或日期，也不看寫入順序（#1793 第二次盲審必改 1）', async () => {
      const caseId = await a.newCase(OLD_LEASE);
      const deposit = `liability.deposit.${caseId}`;
      const cases: Record<string, Partial<RawReceipt>> = {
        '用途押金，分錄記租金': { amount: 60001, credit: `income.rent.${caseId}` },
        '用途租金，分錄記押金': { amount: 100, purpose: 'rent', credit: deposit },
        '分錄多 1 元': { amount: 100, journalAmount: 101 },
        '分錄少 1 元': { amount: 100, journalAmount: 99 },
        '分錄進了別的收款帳戶': { journalAccountId: newUlid() },
        '分錄貸記扣抵收入': { purpose: 'rent', credit: `income.deduction.${caseId}` },
        '分錄貸記別件案件的租金': { purpose: 'rent', credit: `income.rent.${newUlid()}` },
        '分錄不是入帳': { eventType: 'deposit_transferred_in' },
        '分錄的銀行日是明天': { journalDate: await a.day(1) },
        '分錄的銀行日在租約之前': { journalDate: '1900-01-01' },
        '分錄的銀行日是界線內的另一天': { journalDate: '2023-03-02' },
      };
      for (const [label, over] of Object.entries(cases))
        for (const confirmationFirst of [false, true])
          await expect(a.raw(caseId, '2023-03-01', { ...over, confirmationFirst }), label).rejects.toMatchObject(MISMATCH);
      expect(await a.violations()).toEqual(counts());
    });

    it('只有入帳的分錄、沒有入帳確認：擋下，押金與租金都一樣', async () => {
      const caseId = await a.newCase();
      await expect(a.raw(caseId, await a.day(1), { amount: 60001, journalOnly: true })).rejects.toMatchObject(MISMATCH);
      await expect(a.raw(caseId, '2026-11-08', { purpose: 'rent', journalOnly: true })).rejects.toMatchObject(MISMATCH);
    });

    it('租金超過應收、一部分記預收：走正式的入帳配置，一樣算對得起來', async () => {
      const caseId = await a.newCase();
      // 三期各 30,000 元，收 100,000 元：90,000 元配給應收，10,000 元記預收
      const received = await a.inOrg((tx) =>
        confirmReceipt(tx, { source: 'manual', externalId: newUlid(), caseId, purpose: 'rent', amount: 100000, valueDate: '2026-11-08', paymentAccountId: org.accountId, recordedByPartyId: org.partyId, onBehalf: false }),
      );
      expect(received.ok).toBe(true);
      const credits = await a.inOrg((tx) => tx.query(`SELECT account, sum(credit)::int AS credit FROM org.ledger_entries WHERE case_id = $1 AND credit > 0 GROUP BY account ORDER BY account`, [caseId]));
      expect(credits.rows).toEqual([
        { account: `income.rent.${caseId}`, credit: 90000 },
        { account: `liability.prepaid_rent.${caseId}`, credit: 10000 },
      ]);
      expect(await a.violations()).toEqual(counts());
    });

    it('續約轉入、分次收款照常；同一個交易轉入又登錄時，先後不影響結果', async () => {
      const separate = await a.newCase({ terms: { deposit: 80000 } });
      await a.inOrg((tx) => a.transferIn(tx, separate, 60000));
      await expect(a.raw(separate, '2026-11-08', { amount: 20001 })).rejects.toMatchObject(DEPOSIT);
      await a.raw(separate, '2026-11-08', { amount: 15000 });
      await a.raw(separate, '2026-11-08', { amount: 5000 });

      for (const receiptFirst of [true, false]) {
        const caseId = await a.newCase({ terms: { deposit: 80000 } });
        const both = (amount: number) =>
          a.inOrg(async (tx) => {
            const receive = () => insertRawReceipt(tx, { caseId, accountId: org.accountId, valueDate: '2026-11-08', amount });
            if (receiptFirst) await receive();
            await a.transferIn(tx, caseId, 60000);
            if (!receiptFirst) await receive();
          });
        await expect(both(20001)).rejects.toMatchObject(DEPOSIT);
        await both(20000);
      }
      // 轉入本身不受限制：約定 4 萬，轉入 6 萬
      const lowered = await a.newCase({ terms: { deposit: 40000 } });
      await a.inOrg((tx) => a.transferIn(tx, lowered, 60000));
    });

    it('讀不到最新餘額的隔離等級：押金直接拒絕，租金照常', async () => {
      const caseId = await a.newCase();
      const at = async (level: string, purpose: 'security_deposit' | 'rent') => {
        await db.exec(`BEGIN ISOLATION LEVEL ${level}`);
        try {
          await db.query(`SELECT set_config('app.org_id', $1, true)`, [org.orgId]);
          await insertRawReceipt(db as unknown as OrgTx, { caseId, accountId: org.accountId, valueDate: '2026-11-08', purpose });
          await db.exec('COMMIT');
        } catch (error) {
          await db.exec('ROLLBACK');
          throw error;
        }
      };
      for (const level of ['REPEATABLE READ', 'SERIALIZABLE']) {
        await expect(at(level, 'security_deposit'), level).rejects.toMatchObject(refusedBy('receipt_confirmations_deposit_reads_latest'));
        await at(level, 'rent');
      }
      await at('READ COMMITTED', 'security_deposit');
    });
  });

  it('有簽約日、沒有租約開始日：簽約日起可以，早於簽約日擋下並說缺租約開始日（#1793 盲審必改 2）', async () => {
    const caseId = await a.newCase(noTermStart(org));
    await a.raw(caseId, '2026-11-10');
    await expect(a.raw(caseId, '2026-11-09')).rejects.toMatchObject(refusedBy('receipt_confirmations_term_start_known'));
  });
});

describe('簽署人的 Email：寫入時由資料庫正規化（#1793）', () => {
  it('去掉的空白字元和程式的 normalizeEmail 完全相同', async () => {
    const testDb = await createTestDb();
    try {
      // 每一個 JavaScript 當成空白的字元，加上兩個看起來像空白但不去掉的
      const blanks = Array.from({ length: 0xffff }, (_, i) => String.fromCharCode(i + 1)).filter((c) => c.trim() === '');
      expect(blanks.length).toBeGreaterThan(20);
      const raw = ['', ...blanks, '\u0085', '\u200B'].map((c) => `${c}Signer@Example.com${c}`);
      const stored = await createWithTx(pgliteDriver(await testDb.fresh()))({ kind: 'control' }, async (tx) => {
        for (const [i, email] of raw.entries()) await tx.query(`SELECT control.inbox_insert($1, 'mock', $2, $1, 'signed', $3, NULL, now())`, [newUlid(), i.toString(16).padStart(64, '0'), email]);
        return (await tx.query<{ event_email: string }>('SELECT event_email FROM control.inbox_messages ORDER BY body_sha256')).rows;
      });
      expect(stored).toEqual(raw.map((email) => ({ event_email: normalizeEmail(email) })));
    } finally {
      await testDb.close();
    }
  }, 120_000);
});

describe('裝在已經有不符資料的資料庫上（#1721）', () => {
  let db: PGlite;
  let a: ReturnType<typeof actions>;
  let before: string;
  let oldDir: string;
  let overpaid: string;
  let huge: string;
  let unnormalized: string;
  let inboxBefore: Record<string, unknown>[];
  const inbox = () => asPostgres(async () => (await db.query<{ row: Record<string, unknown> }>('SELECT to_jsonb(m) AS row FROM control.inbox_messages m ORDER BY id')).rows.map((r) => r.row));
  const notices: string[] = [];
  const executor: SqlExecutor = {
    query: ((sql: string, params?: unknown[]) => db.query(sql, params)) as SqlExecutor['query'],
    exec: (sql) => db.exec(sql, { onNotice: (notice) => void notices.push(notice.message ?? '') }),
  };
  const asPostgres = async <T>(fn: () => Promise<T>) => {
    await db.exec('RESET ROLE');
    try {
      return await fn();
    } finally {
      await db.exec('SET ROLE app_rw');
    }
  };
  const install = () => asPostgres(() => migrate(executor, { dir: MIGRATIONS_DIR, runAs: 'app_owner' }));
  /** 全部帳務資料的內容。 */
  const snapshot = () =>
    asPostgres(async () =>
      JSON.stringify(
        await Promise.all(
          ['receipt_confirmations', 'ledger_journals', 'ledger_entries', 'deposit_ledgers'].map(async (table) => (await db.query(`SELECT to_jsonb(t) AS row FROM org.${table} t ORDER BY id`)).rows),
        ),
      ),
    );
  const installed = () =>
    asPostgres(async () => ({
      trigger: (await db.query(`SELECT 1 FROM pg_trigger WHERE tgname IN ('receipt_confirmations_limits', 'ledger_journals_receipt_matches', 'inbox_messages_normalize_email', 'signers_normalize_email')`)).rows.length,
      function: (await db.query(`SELECT 1 FROM pg_proc WHERE proname IN ('case_receipt_floor', 'receipt_limit_violations', 'receipt_journal_matches', 'signer_own_signed_at', 'contract_signed_on', 'normalize_signing_email')`)).rows.length,
      policy: (await db.query(`SELECT 1 FROM pg_policies WHERE policyname = 'inventory_read'`)).rows.length,
    }));

  beforeAll(async () => {
    oldDir = mkdtempSync(path.join(os.tmpdir(), 'receipt-limits-migrate-'));
    for (const name of readdirSync(MIGRATIONS_DIR)) if (name < LIMITS) cpSync(path.join(MIGRATIONS_DIR, name), path.join(oldDir, name));
    db = new PGlite();
    await db.waitReady;
    await migrate(db, { dir: oldDir, runAs: 'app_owner' });
    await db.exec('SET ROLE app_rw');
    const withTx = createWithTx(pgliteDriver(db));
    const org = await seedLedgerOrg(db, withTx);
    a = actions(withTx, org);
    const other = actions(withTx, await seedLedgerOrg(db, withTx));

    // 兩個組織合計：晚於登錄當天 1 筆、早於下限 3 筆、超收 2 件、分錄對不起來 3 筆、缺簽約日 4 筆、缺租約開始日 1 筆，其餘正常。
    // 缺簽約日的案件 5 件：有入帳的 3 件，還沒有入帳的 2 件（兩個組織各 1 件）
    const normal = await a.newCase(OLD_LEASE);
    await a.raw(normal, '2023-03-01');
    await a.raw(normal, '2099-01-01', { purpose: 'rent' });
    await a.raw(normal, '1900-01-01', { purpose: 'rent' });
    overpaid = await a.newCase();
    await a.raw(overpaid, '2026-11-08', { amount: 180000 });
    const unsigned = await a.newCase({ signing: null });
    await a.raw(unsigned, '2026-11-08');
    await a.raw(unsigned, '1900-01-01');
    await other.raw(await other.newCase(OLD_LEASE), '2023-02-28');
    // 新租約：2026-10-20 簽、2026-11-01 起租。簽約前一天不符，簽約到起租之間正常
    const newLease = await a.newCase({ signing: { method: 'paper', signedOn: '2026-10-20', partyId: org.partyId } });
    await a.raw(newLease, '2026-10-19', { purpose: 'rent' });
    await a.raw(newLease, '2026-10-25', { purpose: 'rent' });
    // 2026-11-10 簽，不知道何時起租：簽約前的那一筆分不清，簽約當天的正常
    const unknownStart = await a.newCase(noTermStart(org));
    await a.raw(unknownStart, '2026-11-05', { purpose: 'rent' });
    await a.raw(unknownStart, '2026-11-10', { purpose: 'rent' });
    await a.raw(normal, '2023-03-05', { purpose: 'rent', journalDate: '2023-03-06' });
    // 金額不同，以及只有分錄、沒有入帳確認
    await a.raw(normal, '2023-03-05', { purpose: 'rent', journalAmount: 101 });
    await a.raw(normal, '2023-03-05', { purpose: 'rent', journalOnly: true });
    // 修正前的線上簽署：全部完成的事件先到，簽署時間填的是完成時間，沒有當事人自己的事件。不算簽約日
    // 點點簽與模擬服務商用同一個判斷
    for (const provider of ['dottedsign', 'mock'] as const) await a.raw(await a.newCase({ signing: { provider, events: false } }), '2026-11-08');
    await a.newCase({ signing: { provider: 'dottedsign', events: false } });
    // 更新之前寫入的 Email 沒有正規化：簽署人與事件的大小寫、前後空白不同，仍是同一個人
    unnormalized = await a.newCase({ signing: { provider: 'dottedsign', events: false } });
    await a.inOrg(async (tx) => {
      const { rows } = await tx.query<{ ref: string; position: number; signed_at: Date }>(
        `SELECT t.provider_task_ref AS ref, g.position, g.signed_at FROM org.signers g JOIN org.sign_tasks t ON t.id = g.sign_task_id JOIN org.contracts c ON c.id = t.subject_id WHERE c.case_id = $1 ORDER BY g.position`,
        [unnormalized],
      );
      // 事件時間精確到毫秒，簽署時間也改成同一個值
      for (const [row, signer, event] of [[rows[0], 'Signer0@Example.com', 'signer0@example.com\t'], [rows[1], ' signer1@example.com', '\u3000SIGNER1@example.com\r\n']] as const) {
        await tx.query(`UPDATE org.signers SET email = $2, signed_at = $3 WHERE email = $4 AND sign_task_id = (SELECT id FROM org.sign_tasks WHERE provider_task_ref = $1)`, [row.ref, signer, row.signed_at, `signer${row.position}@example.com`]);
        await insertSignedEvent(tx, { provider: 'dottedsign', taskRef: row.ref, email: event, at: row.signed_at });
      }
    });
    await other.newCase({ signing: null });
    // 1,025 列各 2^53 - 1 元：每一列都在欄位上限內，合計超過 bigint
    huge = await a.newCase();
    await a.inOrg((tx) => insertHugeDeposit(tx, huge, org.accountId));
    before = await snapshot();
    inboxBefore = await inbox();
  }, 300_000);
  afterAll(async () => {
    await db.close();
    rmSync(oldDir, { recursive: true, force: true });
  });

  it('中途失敗：整個檔回滾，沒有留下一半的規則', async () => {
    await asPostgres(() => db.exec(`CREATE FUNCTION org.receipt_check_limits() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$`));
    await expect(install()).rejects.toThrow(/already exists/);
    expect(await installed()).toEqual({ trigger: 0, function: 0, policy: 0 });
    await asPostgres(() => db.exec('DROP FUNCTION org.receipt_check_limits()'));
    notices.length = 0;
  });

  it('重跑成功：不因為既有的不符資料失敗，印出合計筆數，分不清的寫分不清', async () => {
    expect(await install()).toContain(LIMITS);
    expect(notices.filter((line) => line.startsWith('入帳既有資料盤點'))).toEqual([
      '入帳既有資料盤點（不符）：入帳日晚於登錄當天的入帳 1 筆（只列出，不改寫）',
      '入帳既有資料盤點（不符）：入帳日早於簽約日與租約開始日的入帳 3 筆（只列出，不改寫）',
      '入帳既有資料盤點（不符）：押金餘額超過約定金額的案件 2 筆（只列出，不改寫）',
      '入帳既有資料盤點（不符）：入帳確認和分錄對不起來的入帳 3 筆（只列出，不改寫）',
      '入帳既有資料盤點（分不清）：案件沒有簽約日的紀錄，無法判斷入帳日的入帳 4 筆（只列出，不改寫）',
      '入帳既有資料盤點（分不清）：入帳日早於簽約日、案件沒有租約開始日的紀錄，無法判斷的入帳 1 筆（只列出，不改寫）',
      '入帳既有資料盤點（分不清）：已開帳但沒有簽約日的紀錄、之後不能登錄入帳的案件（含還沒有入帳的） 5 筆（只列出，不改寫）',
    ]);
    expect(await installed()).toEqual({ trigger: 4, function: 6, policy: 0 });
  });

  it('既有的帳一筆都沒有改寫；同一個算法隨時能再數一次，只數自己組織的', async () => {
    expect(await snapshot()).toBe(before);
    expect(await a.violations()).toEqual(counts({ future: 1, early: 2, over: 2, journal: 3, noSigning: 4, noTermStart: 1, casesNoSigning: 4 }));
  });

  it('既有的 Email 正規化成比對用的值，原本的值留著，事件的其他欄位不變；同一個人的事件對得到，入帳照收（#1793）', async () => {
    const after = await inbox();
    const changed = after.filter((r) => r.event_email_original !== null);
    expect(changed.map((r) => [r.event_email_original, r.event_email])).toEqual([['signer0@example.com\t', 'signer0@example.com'], ['\u3000SIGNER1@example.com\r\n', 'signer1@example.com']]);
    expect(after.map((r) => ({ ...r, event_email: r.event_email_original ?? r.event_email, event_email_original: undefined }))).toEqual(inboxBefore.map((r) => ({ ...r, event_email_original: undefined })));
    const signers = await a.inOrg((tx) => tx.query(`SELECT email, email_original FROM org.signers WHERE email_original IS NOT NULL ORDER BY position`));
    expect(signers.rows).toEqual([{ email: 'signer0@example.com', email_original: 'Signer0@Example.com' }, { email: 'signer1@example.com', email_original: ' signer1@example.com' }]);
    await a.raw(unnormalized, await a.day());
  });

  it('既有的超收案件：不得再登錄押金，租金照常能登錄', async () => {
    await expect(a.raw(overpaid, '2026-11-08', { amount: 1 })).rejects.toMatchObject({ constraint: 'receipt_confirmations_deposit_within_expected' });
    await a.raw(overpaid, '2026-11-08', { purpose: 'rent' });
  });

  it('押金合計超過 bigint 的案件：照規則擋下押金，不是算不出來的錯誤（#1793 盲審必改 3）', async () => {
    await expect(a.raw(huge, '2026-11-08', { amount: 1 })).rejects.toMatchObject({ constraint: 'receipt_confirmations_deposit_within_expected' });
  });

  it('再跑一次：沒有待執行的 migration', async () => {
    expect(await install()).toEqual([]);
  });
});

/** 一筆借貸平衡的押金分錄，借貸各 1,025 列，每列是欄位的上限 2^53 - 1。 */
async function insertHugeDeposit(tx: OrgTx, caseId: string, accountId: string): Promise<void> {
  const journalId = newUlid();
  await tx.query(
    `INSERT INTO org.ledger_journals (id, org_id, case_id, business_event_type, business_event_id, effective_date)
     VALUES ($1, current_setting('app.org_id', true), $2, 'deposit_transferred_in', $2, '2026-11-01')`,
    [journalId, caseId],
  );
  await tx.query(
    `INSERT INTO org.ledger_entries (id, org_id, case_id, journal_id, line_no, account, debit, credit)
     SELECT lpad(n::text, 26, '0'), current_setting('app.org_id', true), $1, $2, n,
            CASE WHEN n <= 1025 THEN 'asset.bank.' || $3 ELSE 'liability.deposit.' || $1 END,
            CASE WHEN n <= 1025 THEN 9007199254740991 ELSE 0 END, CASE WHEN n <= 1025 THEN 0 ELSE 9007199254740991 END
       FROM generate_series(1, 2050) AS n`,
    [caseId, journalId, accountId],
  );
}
