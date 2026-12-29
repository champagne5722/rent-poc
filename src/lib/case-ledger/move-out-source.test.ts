import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { PGliteInterface } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { moveOutEndSource } from '../case-end-source';
import { recordSettlement } from '../case-settlement/record';
import { settlementFailureResponse } from '../case-settlement/route-support';
import { confirmReceipt } from '../ledger/confirm-receipt';
import { pgliteDriver } from '../pg/drivers';
import { ledgerFacts, recordMoveOutEvent, seedLedgerCase, seedLedgerOrg, setCaseState, withLegacyEvents, type LedgerTestOrg } from '../pg/ledger-test-kit';
import { asRole, createTestDb, MIGRATIONS_DIR, type TestDb } from '../pg/test-harness';
import { newUlid } from '../pg/ulid';
import { createWithTx, type OrgTx, type WithTx } from '../pg/with-tx';
import { pendingCancellation } from './pending-cancellation';
import { readTermination, terminateCasePeriods } from './terminate';

// #1784 第二次盲審必改 1、2、3：哪一筆發起退租有效，只有一個判斷（資料庫函式 org.case_move_out，migration 0631）。
// 終止日、結束原因、結案事件的來源、租賃單位履歷都採它選的那一筆。
// 這裡驗函式本身的規則，以及結算、取消、履歷觸發器都照它走。走 route、有租賃單位的履歷列在
// src/app/api/cases/prepaid-termination-paths.route.test.ts。
// 期別：2026-11、2026-12、2027-01 各 30000。

const D1 = '2026-11-20';
const D2 = '2026-12-10';
const early = (terminationDate: string) => ({ endReason: 'early_termination', terminationDate });
/** 包租業者填的知悉日與系統算的通知期限：只記在事件裡，結案、帳與履歷都不用。 */
const known = (knownOn: string, subleaseNoticeDeadline: string) => ({ ...early(D1), endReasonText: '屋主收回自住', terminatedByLessor: true, knownOn, subleaseNoticeDeadline });
type Step = ['start', Record<string, unknown>] | ['cancel'];
type Written = { step: Step; legacy: boolean };

describe('哪一筆發起退租有效：單一來源（#1784）', () => {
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
  const asOwner = (sql: string) => asRole(db, 'app_owner', () => db.exec(sql));
  /**
   * 依寫入的先後寫事件。事件編號與服務的時鐘都故意和寫入的先後相反（先寫的編號比較大、時間比較晚），
   * 所以任何用編號或時間排序的讀法都會選錯。
   */
  async function write(caseId: string, events: Written[]): Promise<void> {
    const ids = events.map(() => newUlid()).sort().reverse();
    await withLegacyEvents(asOwner, async () => {
      for (const [i, { step, legacy }] of events.entries()) {
        await inOrg((tx) =>
          recordMoveOutEvent(tx, caseId, step[0] === 'start' ? 'move_out_started' : 'move_out_cancelled', { payload: step[1] ?? {}, id: ids[i], legacy, secondsFromNow: (events.length - i) * 30 }),
        );
      }
    });
  }
  const legacy = (...steps: Step[]): Written[] => steps.map((step) => ({ step, legacy: true }));
  const fresh = (...steps: Step[]): Written[] => steps.map((step) => ({ step, legacy: false }));
  const seeded = async (events: Written[], state = 'settling'): Promise<string> => {
    const caseId = await inOrg((tx) => seedLedgerCase(tx, org.orgId));
    await write(caseId, events);
    await inOrg((tx) => setCaseState(tx, caseId, state));
    return caseId;
  };
  const termination = (caseId: string) => inOrg((tx) => readTermination(tx, caseId));
  const receive = async (caseId: string, amount: number) => {
    const result = await inOrg((tx) =>
      confirmReceipt(tx, { source: 'manual', externalId: newUlid(), caseId, purpose: 'rent', amount, valueDate: '2026-11-08', paymentAccountId: org.accountId, recordedByPartyId: org.partyId, onBehalf: false }),
    );
    if (!result.ok) throw new Error(`入帳失敗：${result.failure.code}`);
  };
  const settle = (caseId: string) =>
    inOrg((tx) => recordSettlement(tx, { caseId, method: 'external', settledOn: '2026-01-15', note: '已在系統外結清', evidence: null, actorPartyId: org.partyId, path: 'host_org' }));
  const closedEvent = async (caseId: string) =>
    (await inOrg((tx) => tx.query<{ payload: Record<string, unknown> }>(`SELECT payload FROM org.case_events WHERE case_id = $1 AND type = 'closed'`, [caseId]))).rows[0]?.payload;
  const stateOf = async (caseId: string) => (await inOrg((tx) => tx.query<{ state: string }>(`SELECT state FROM org.cases WHERE id = $1`, [caseId]))).rows[0].state;

  describe('有寫入序號的事件：看寫入的先後，不看編號與時間', () => {
    it.each<[string, Step[], unknown]>([
      ['沒有發起退租', [], { kind: 'none' }],
      ['發起（提前終止）', [['start', early(D1)]], { kind: 'date', date: D1 }],
      ['發起（到期）', [['start', { endReason: 'expiry' }]], { kind: 'none' }],
      ['發起後取消退租', [['start', early(D1)], ['cancel']], { kind: 'none' }],
      ['取消退租後再發起，日期不同', [['start', early(D1)], ['cancel'], ['start', early(D2)]], { kind: 'date', date: D2 }],
      ['先登記到期，取消退租後改登記提前終止', [['start', { endReason: 'expiry' }], ['cancel'], ['start', early(D1)]], { kind: 'date', date: D1 }],
      ['提前終止，日期不存在', [['start', early('2026-02-30')]], { kind: 'invalid' }],
      ['提前終止，沒有日期', [['start', { endReason: 'early_termination' }]], { kind: 'invalid' }],
    ])('%s', async (_name, steps, expected) => {
      expect(await termination(await seeded(fresh(...steps)))).toEqual(expected);
    });
  });

  describe('上線前的舊事件沒有序號：能確定先後的照實判斷，確定不了的待人確認', () => {
    it.each<[string, Written[], unknown]>([
      // 發起與取消一定交替出現（發起只能從生效中、取消只能從退租中），所以次數相同時最後一筆是取消
      ['發起、取消各一次（取消的編號比較小）：最後一筆是取消，沒有終止日', legacy(['start', early(D1)], ['cancel']), { kind: 'none' }],
      ['只有一次發起', legacy(['start', early(D1)]), { kind: 'date', date: D1 }],
      ['發起兩次、取消一次，兩次記的內容相同：是哪一筆都一樣', legacy(['start', early(D1)], ['cancel'], ['start', early(D1)]), { kind: 'date', date: D1 }],
      ['發起兩次、取消一次，兩次的終止日不同：確定不了', legacy(['start', early(D1)], ['cancel'], ['start', early(D2)]), { kind: 'unconfirmed' }],
      ['發起兩次、取消一次，一次到期一次提前終止：確定不了', legacy(['start', { endReason: 'expiry' }], ['cancel'], ['start', early(D1)]), { kind: 'unconfirmed' }],
      ['三次發起、兩次取消，三次都相同', legacy(['start', early(D1)], ['cancel'], ['start', early(D1)], ['cancel'], ['start', early(D1)]), { kind: 'date', date: D1 }],
      // 比的是結案、帳與履歷採用的三項：結束原因、終止日、原因文字。其他附帶欄位（知悉日、通知期限、是不是屋主提前終止）不算
      ['只有知悉日與通知期限不同：同一個終止', legacy(['start', known('2026-11-03', '2026-11-08')], ['cancel'], ['start', known('2026-11-04', '2026-11-09')]), { kind: 'date', date: D1 }],
      ['只有「是不是屋主提前終止」不同：同一個終止', legacy(['start', { ...early(D1), terminatedByLessor: true }], ['cancel'], ['start', { ...early(D1), terminatedByLessor: false }]), { kind: 'date', date: D1 }],
      ['比較早的事件沒有附帶欄位：同一個終止', legacy(['start', { ...early(D1), endReasonText: '屋主收回自住' }], ['cancel'], ['start', known('2026-11-04', '2026-11-09')]), { kind: 'date', date: D1 }],
      ['兩次都是到期，附帶欄位不同：到期，沒有終止日', legacy(['start', { endReason: 'expiry' }], ['cancel'], ['start', { endReason: 'expiry', knownOn: null }]), { kind: 'none' }],
      ['兩次都沒有填原因，寫法不同：沒有終止日', legacy(['start', {}], ['cancel'], ['start', { endReason: null }]), { kind: 'none' }],
      ['一次沒有填原因、一次到期：確定不了', legacy(['start', {}], ['cancel'], ['start', { endReason: 'expiry' }]), { kind: 'unconfirmed' }],
      ['終止日相同、原因文字不同：確定不了', legacy(['start', { ...early(D1), endReasonText: '承租人調職' }], ['cancel'], ['start', { ...early(D1), endReasonText: '雙方合意終止' }]), { kind: 'unconfirmed' }],
      ['終止日相同、一次有原因文字一次沒有：確定不了', legacy(['start', early(D1)], ['cancel'], ['start', { ...early(D1), endReasonText: '承租人調職' }]), { kind: 'unconfirmed' }],
      ['兩次的終止日都不能用（缺漏、不存在的日期）：不論哪一筆都不能用', legacy(['start', { endReason: 'early_termination' }], ['cancel'], ['start', early('2026-02-30')]), { kind: 'invalid' }],
      ['一次的終止日不能用、一次能用：確定不了', legacy(['start', early('2026-02-30')], ['cancel'], ['start', early(D1)]), { kind: 'unconfirmed' }],
      ['只差附帶欄位的舊事件之後有新的取消退租：新的為準', [...legacy(['start', known('2026-11-03', '2026-11-08')], ['cancel'], ['start', known('2026-11-04', '2026-11-09')]), ...fresh(['cancel'])], { kind: 'none' }],
      ['取消比發起多（不該出現的資料）：確定不了', legacy(['cancel']), { kind: 'unconfirmed' }],
      ['舊事件之後有新的取消退租：新的一律比舊的晚', [...legacy(['start', early(D1)]), ...fresh(['cancel'])], { kind: 'none' }],
      ['舊事件確定不了，但之後有新的發起：以新的為準', [...legacy(['start', early(D1)], ['cancel'], ['start', early(D2)], ['cancel']), ...fresh(['start', early(D1)])], { kind: 'date', date: D1 }],
    ])('%s', async (_name, events, expected) => {
      expect(await termination(await seeded(events))).toEqual(expected);
    });

    it('發起、取消各一次：已取消的退租不會復活，結算不被待取消期別擋下', async () => {
      const caseId = await seeded(legacy(['start', early(D1)], ['cancel']));
      await receive(caseId, 90000);
      expect(await inOrg((tx) => pendingCancellation(tx, caseId))).toEqual({ kind: 'none' });
      expect((await settle(caseId)).ok).toBe(true);
      // 沒有有效的發起退租，結案事件不猜來源
      expect(await closedEvent(caseId)).not.toHaveProperty('endSource');
    });

    it('先後確定不了：取消應收期別拒絕（兩個日期都不收）、結算擋下並說明，帳不動，案件留在結算中', async () => {
      const caseId = await seeded(legacy(['start', early(D1)], ['cancel'], ['start', early(D2)]));
      await receive(caseId, 90000);
      const before = await inOrg((tx) => ledgerFacts(tx, caseId));
      for (const date of [D1, D2]) expect(await inOrg((tx) => terminateCasePeriods(tx, caseId, date))).toEqual({ ok: false, reason: 'termination_unconfirmed' });
      const settled = await settle(caseId);
      expect(settled).toMatchObject({ ok: false, failure: { reason: 'termination_date_unusable', problem: 'unconfirmed' } });
      if (settled.ok) throw new Error('不該成立');
      const body = (await settlementFailureResponse(settled.failure).json()) as { error: string; code: string };
      expect(body.code).toBe('termination_date_unusable');
      expect(body.error).toContain('先後');
      expect(body.error).toContain('待人確認');
      expect(await inOrg((tx) => ledgerFacts(tx, caseId))).toEqual(before);
      expect(await stateOf(caseId)).toBe('settling');
      expect(await inOrg((tx) => moveOutEndSource(tx, caseId))).toBeNull();
    });
  });

  it('舊事件只差附帶欄位，而終止日不在租期內：說的是不在租期內，不是先後確定不了', async () => {
    const late = (knownOn: string) => ({ ...early('2027-03-01'), knownOn });
    const caseId = await seeded(legacy(['start', late('2026-11-03')], ['cancel'], ['start', late('2026-11-04')]));
    expect(await settle(caseId)).toMatchObject({ ok: false, failure: { reason: 'termination_date_unusable', problem: 'out_of_term', terminationDate: '2027-03-01' } });
    expect(await stateOf(caseId)).toBe('settling');
  });

  describe('結案事件的來源和期別的判定採同一筆', () => {
    it('先登記到期、取消退租、再登記提前終止，後一筆的時間與編號都比較早：取消照提前終止，結案事件的來源也是提前終止', async () => {
      const caseId = await seeded(fresh(['start', { endReason: 'expiry' }], ['cancel'], ['start', early(D1)]));
      await receive(caseId, 90000);
      expect(await inOrg((tx) => moveOutEndSource(tx, caseId))).toBe('early_termination');
      expect(await inOrg((tx) => terminateCasePeriods(tx, caseId, D1))).toMatchObject({ ok: true, cancelledPeriods: ['2026-12', '2027-01'] });
      expect((await settle(caseId)).ok).toBe(true);
      expect(await closedEvent(caseId)).toMatchObject({ endSource: 'early_termination' });
    });

    it('先登記提前終止、取消退租、再登記到期：沒有要取消的期別，結案事件的來源是到期', async () => {
      const caseId = await seeded(fresh(['start', early(D1)], ['cancel'], ['start', { endReason: 'expiry' }]));
      expect(await inOrg((tx) => pendingCancellation(tx, caseId))).toEqual({ kind: 'none' });
      expect((await settle(caseId)).ok).toBe(true);
      expect(await closedEvent(caseId)).toMatchObject({ endSource: 'expiry' });
    });
  });

  describe('終止日不是存在的日期（既有異常）：寫入前就回明確說明', () => {
    const noPeriods = async (): Promise<string> => {
      const caseId = newUlid();
      await inOrg((tx) =>
        tx.query(`INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title, term_start, term_end) VALUES ($1, $2, 'lease', 'active', 'self_managed', '沒有期別的舊案件', '2026-01-01', '2026-12-31')`, [caseId, org.orgId]),
      );
      await write(caseId, fresh(['start', early('2026-02-30')]));
      await inOrg((tx) => setCaseState(tx, caseId, 'settling'));
      return caseId;
    };

    it.each<[string, () => Promise<string>]>([
      ['沒有生效的期別', noPeriods],
      ['有生效的期別', () => seeded(fresh(['start', early('2026-02-30')]))],
    ])('%s：結算擋下，回 termination_date_unusable，什麼都不寫', async (_name, seed) => {
      const caseId = await seed();
      const settled = await settle(caseId);
      expect(settled).toMatchObject({ ok: false, failure: { reason: 'termination_date_unusable', problem: 'missing' } });
      expect(await stateOf(caseId)).toBe('settling');
      expect(await inOrg((tx) => terminateCasePeriods(tx, caseId, D1))).toEqual({ ok: false, reason: 'no_termination_date' });
    });

    it('履歷的觸發器遇到這種日期也不報錯：結束原因照記，迄日維持租期迄日', async () => {
      const caseId = await noPeriods();
      // 不經過結算，直接寫結案事件：觸發器自己要安全
      await expect(
        inOrg((tx) =>
          tx.query(
            `INSERT INTO org.case_events (id, org_id, case_id, type, from_state, to_state, payload, occurred_at)
             VALUES ($1, current_setting('app.org_id', true), $2, 'closed', 'settling', 'closed', '{}'::jsonb, now())`,
            [newUlid(), caseId],
          ),
        ),
      ).resolves.toBeDefined();
    });
  });

  describe('部署時印出筆數（migration 0632），不改資料', () => {
    const notices = async () => {
      const count = readFileSync(path.join(MIGRATIONS_DIR, '0632_case_move_out_legacy_count.sql'), 'utf8');
      const out: string[] = [];
      await asRole(db, 'app_owner', () => db.exec(count, { onNotice: (n) => void out.push(n.message ?? '') }));
      return out;
    };

    it('空的資料庫印 0 件', async () => {
      expect(await notices()).toEqual(['發起與取消退租的先後確定不了、待人確認的案件 0 件（其中還沒結案 0 件），沒有改動', '終止日不是存在的日期的案件 0 件（其中還沒結案 0 件），沒有改動']);
    });

    it('只印筆數，不印案件編號；事件與帳都不變', async () => {
      const unconfirmed = await seeded(legacy(['start', early(D1)], ['cancel'], ['start', early(D2)]));
      await seeded(legacy(['start', early(D1)], ['cancel'], ['start', early(D2)]), 'closed');
      await seeded(fresh(['start', early('2026-02-30')]));
      await seeded(legacy(['start', early(D1)], ['cancel']));
      // 只差附帶欄位的不是待人確認，不算進筆數
      await seeded(legacy(['start', known('2026-11-03', '2026-11-08')], ['cancel'], ['start', known('2026-11-04', '2026-11-09')]));
      const before = await inOrg((tx) => tx.query(`SELECT id, seq, payload FROM org.case_events ORDER BY id`));
      const out = await notices();
      expect(out).toEqual(['發起與取消退租的先後確定不了、待人確認的案件 2 件（其中還沒結案 1 件），沒有改動', '終止日不是存在的日期的案件 1 件（其中還沒結案 1 件），沒有改動']);
      expect(out.join('\n')).not.toContain(unconfirmed);
      expect((await inOrg((tx) => tx.query(`SELECT id, seq, payload FROM org.case_events ORDER BY id`))).rows).toEqual(before.rows);
    });
  });

  it('新的事件一定有寫入序號：應用程式寫不出沒有序號的事件', async () => {
    const caseId = await inOrg((tx) => seedLedgerCase(tx, org.orgId));
    await expect(inOrg((tx) => recordMoveOutEvent(tx, caseId, 'move_out_started', { payload: early(D1), legacy: true }))).rejects.toThrow(/case_events_seq_present/);
  });
});
