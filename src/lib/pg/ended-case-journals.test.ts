import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { PGliteInterface } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ALL_STATES, TERMINAL_CASE_STATES } from '../access/actions/rules';
import { recordSettlement } from '../case-settlement/record';
import { LEASE_CASE_STATES } from '../cases';
import { confirmReceipt } from '../ledger/confirm-receipt';
import { pgliteDriver } from './drivers';
import { insertRawJournal, seedLedgerCase, seedLedgerOrg, setCaseState, type LedgerTestOrg } from './ledger-test-kit';
import { asRole, createTestDb, MIGRATIONS_DIR, type TestDb } from './test-harness';
import { newUlid } from './ulid';
import { createWithTx, type OrgTx, type WithTx } from './with-tx';

// 已結束的案件不得新增分錄（#1781）：migration 0625 的規則與 0626 的盤點。寫入都從 app_rw 發出，用原始 SQL，
// 測的是資料庫自己的規則，不經應用程式的檢查。並行的行為在 src/app/api/cases/case-closed-ledger.pg.test.ts（真實 PostgreSQL）。

let testDb: TestDb;
let db: PGliteInterface;
let withTx: WithTx;
let org: LedgerTestOrg;

beforeAll(async () => {
  testDb = await createTestDb();
});
afterAll(() => testDb.close());
beforeEach(async () => {
  db = await testDb.fresh();
  withTx = createWithTx(pgliteDriver(db));
  org = await seedLedgerOrg(db, withTx);
});

const inOrg = <T>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: org.orgId, partyId: org.partyId }, fn);
const newCase = (state = 'active') => inOrg((tx) => seedLedgerCase(tx, org.orgId, { state }));

const writeJournal = (tx: OrgTx, caseId: string, audit = false) => insertRawJournal(tx, { orgId: org.orgId, caseId, accountId: org.accountId, audit });
const journalCount = async (caseId: string) =>
  (await inOrg((tx) => tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM org.ledger_journals WHERE case_id = $1`, [caseId]))).rows[0].n;
const NOT_ENDED = { code: '23514', constraint: 'ledger_journals_case_not_ended' };

it('控制組：測試連線是 app_rw', async () => {
  expect((await db.query<{ u: string }>('SELECT current_user AS u')).rows[0].u).toBe('app_rw');
});

describe('已結束的案件不得新增分錄（migration 0625）', () => {
  it('每一種案件狀態：終態擋下，其餘放行；終態的清單和動作表的 TERMINAL_CASE_STATES 相同', async () => {
    for (const state of LEASE_CASE_STATES) {
      const caseId = await newCase(state);
      const attempt = inOrg((tx) => writeJournal(tx, caseId));
      if (TERMINAL_CASE_STATES.includes(state)) await expect(attempt, state).rejects.toMatchObject(NOT_ENDED);
      else await expect(attempt, state).resolves.toBeUndefined();
      expect(await journalCount(caseId), state).toBe(TERMINAL_CASE_STATES.includes(state) ? 0 : 1);
    }
    // 委託管理案件的終態
    for (const state of ALL_STATES.filter((s) => !(LEASE_CASE_STATES as readonly string[]).includes(s))) {
      const caseId = newUlid();
      await inOrg((tx) => tx.query(`INSERT INTO org.cases (id, org_id, case_kind, state, title) VALUES ($1, $2, 'management', $3, '委託管理案件')`, [caseId, org.orgId, state]));
      expect(TERMINAL_CASE_STATES, state).toContain(state);
      await expect(inOrg((tx) => writeJournal(tx, caseId)), state).rejects.toMatchObject(NOT_ENDED);
    }
  });

  it('同一個交易內結束兩件案件並寫分錄：先後都可以；交易結束後再寫就擋下', async () => {
    const [first, second] = [await newCase(), await newCase()];
    await inOrg(async (tx) => {
      await writeJournal(tx, first);
      await setCaseState(tx, first, 'closed');
      await setCaseState(tx, second, 'closed');
      await writeJournal(tx, second);
      await writeJournal(tx, first);
    });
    expect([await journalCount(first), await journalCount(second)]).toEqual([2, 1]);
    for (const caseId of [first, second]) await expect(inOrg((tx) => writeJournal(tx, caseId))).rejects.toMatchObject(NOT_ENDED);
  });

  it('SAVEPOINT：釋放後仍算同一個交易；退回之後記號跟著消失', async () => {
    const [released, rolledBack, closedBefore] = [await newCase(), await newCase(), await newCase('closed')];
    await inOrg(async (tx) => {
      await tx.query('SAVEPOINT s');
      await setCaseState(tx, released, 'closed');
      await tx.query('RELEASE SAVEPOINT s');
      await writeJournal(tx, released);
      const before = (await tx.query(`SELECT current_setting('app.ledger_ending', true) AS v`)).rows;
      await tx.query('SAVEPOINT s');
      await setCaseState(tx, rolledBack, 'closed');
      await tx.query('ROLLBACK TO SAVEPOINT s');
      expect((await tx.query(`SELECT current_setting('app.ledger_ending', true) AS v`)).rows).toEqual(before);
    });
    expect(await journalCount(released)).toBe(1);
    await expect(inOrg((tx) => writeJournal(tx, closedBefore))).rejects.toMatchObject(NOT_ENDED);
  });

  it('別的組織的案件：和沒有這條規則時一樣被擋下，不透露那件案件結束了沒有', async () => {
    const other = await seedLedgerOrg(db, withTx);
    const [open, ended] = await withTx({ kind: 'org', orgId: other.orgId }, async (tx) => [await seedLedgerCase(tx, other.orgId), await seedLedgerCase(tx, other.orgId, { state: 'closed' })]);
    const codeOf = (caseId: string) =>
      inOrg((tx) => writeJournal(tx, caseId)).then(
        () => 'written',
        (e: { code?: string; constraint?: string }) => `${e.code} ${e.constraint ?? ''}`,
      );
    const codes = [await codeOf(open), await codeOf(ended)];
    expect(codes[0]).not.toContain('ledger_journals_case_not_ended');
    expect(codes[1]).toBe(codes[0]);
  });
});

describe('既有資料的盤點（migration 0626）', () => {
  const SQL = readFileSync(path.join(MIGRATIONS_DIR, '0626_ended_case_journal_inventory.sql'), 'utf8');
  /** 和部署時相同：app_owner 的身分、一個交易。回傳印出的字。 */
  const inventory = async () => {
    const notices: string[] = [];
    await asRole(db, 'app_owner', () => db.exec(`BEGIN;\n${SQL}\nCOMMIT;`, { onNotice: (n) => void notices.push(n.message ?? '') }));
    return notices;
  };
  const report = (total: number, before: number, after: number, unclear: number) => [
    `已結束案件的分錄共 ${total} 筆（只列出，沒有改動）`,
    `能證實在結案之前寫入 ${before} 筆`,
    `能證實在結案之後才寫入 ${after} 筆`,
    `分不清先後 ${unclear} 筆`,
  ];
  /** 規則上線前的樣子：關掉觸發器寫，再打開。 */
  const beforeTheRule = async (fn: () => Promise<unknown>) => {
    await asRole(db, 'app_owner', () => db.query('ALTER TABLE org.ledger_journals DISABLE TRIGGER ledger_journals_case_guard'));
    await fn();
    await asRole(db, 'app_owner', () => db.query('ALTER TABLE org.ledger_journals ENABLE TRIGGER ledger_journals_case_guard'));
  };
  const receipt = (tx: OrgTx, caseId: string) =>
    confirmReceipt(tx, { source: 'manual', externalId: newUlid(), caseId, purpose: 'rent', amount: 100, valueDate: '2026-11-08', paymentAccountId: org.accountId, recordedByPartyId: org.partyId, onBehalf: false });
  const received = async (caseId: string) => expect((await inOrg((tx) => receipt(tx, caseId))).ok).toBe(true);
  const settle = (tx: OrgTx, caseId: string) =>
    recordSettlement(tx, { caseId, method: 'external', settledOn: '2026-01-15', note: '已在系統外結清', evidence: null, actorPartyId: org.partyId, path: 'host_org' });
  const everything = async () => {
    const rows: unknown[] = [];
    for (const table of ['org.cases', 'org.case_events', 'org.ledger_journals', 'org.ledger_entries', 'audit.events']) rows.push((await inOrg((tx) => tx.query(`SELECT * FROM ${table} t ORDER BY t::text`))).rows);
    return rows;
  };

  it('沒有已結束的案件：全部 0 筆', async () => {
    await received(await newCase());
    expect(await inventory()).toEqual(report(0, 0, 0, 0));
  });

  it('結案之前、之後、分不清各歸一類，加起來等於總數；資料一筆都沒有改，暫時的讀取政策沒有留下，能重跑', async () => {
    const normal = await newCase('settling');
    await received(normal);
    await received(normal);
    await inOrg((tx) => settle(tx, normal));

    // 結案之後才寫入：結案與入帳前後只差幾毫秒，靠時間猜不出來
    const late = await newCase('settling');
    await inOrg((tx) => settle(tx, late));
    // 同一個交易內結案並寫分錄：排在結案之後，但不是不符。時間相等，所以歸在分不清
    const together = await newCase('settling');
    // 沒有任何稽核與結案事件的舊資料
    const legacy = await newCase('closed');
    // 有結案的稽核，分錄沒有稽核
    const noJournalAudit = await newCase('settling');
    await inOrg((tx) => settle(tx, noJournalAudit));
    await beforeTheRule(async () => {
      await inOrg((tx) => writeJournal(tx, late, true));
      await inOrg(async (tx) => {
        await settle(tx, together);
        await writeJournal(tx, together, true);
      });
      await inOrg((tx) => writeJournal(tx, legacy));
      await inOrg((tx) => writeJournal(tx, noJournalAudit));
    });

    const data = await everything();
    expect(await inventory()).toEqual(report(6, 2, 1, 3));
    expect(await inventory()).toEqual(report(6, 2, 1, 3));
    expect(await everything()).toEqual(data);
    const leftover = await asRole(db, 'app_owner', () => db.query(`SELECT policyname FROM pg_policies WHERE policyname = 'inventory_read'`));
    expect(leftover.rows).toEqual([]);
  });

  it('結案的稽核與分錄的稽核不在同一條鏈（案件換過手）：分不清', async () => {
    const other = await seedLedgerOrg(db, withTx);
    const caseId = await newCase('settling');
    await received(caseId);
    await inOrg((tx) => setCaseState(tx, caseId, 'closed'));
    await withTx({ kind: 'org', orgId: other.orgId }, (tx) => tx.query(`SELECT audit.append('case.release', 'case', $1, '{}'::jsonb)`, [caseId]));
    expect(await inventory()).toEqual(report(1, 0, 0, 1));
  });
});
