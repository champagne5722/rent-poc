import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getDepositBalance, listDepositAccounts, listPeriods } from '../case-ledger';
import { addDays } from '../contracts/renewal-draft';
import { taiwanDate } from '../cases';
import { postDepositHistoryForTest } from '../ledger/test-kit';
import { renewalSettlementTimer } from '../jobs/timers/renewal-settlement';
import { confirmReceipt, getDepositCollected, listAllocations } from '../ledger/receipts';
import { registerPaymentAccount } from '../payment-accounts';
import { openSignedCaseLedger } from '../pg/signed-contract-test-kit';
import { newUlid } from '../pg/ulid';
import type { OrgTx } from '../pg/with-tx';
import { outstandingAmount } from '../receivables';
import { actForCurrentHandler } from './acting-handler';
import { handOver, type CaseCustodiesEnv } from './case-custodies-suite';
import { pendingTerminationOf, type PendingTerminationReader } from './renewal-pending-termination';
import { onContractOutcomeForCase } from './contract-subscription';
import { attachContract, createContractForTest } from './renewal-settlement-test-kit';
import { listStartedRenewals, noticeRenewalHold, settleRenewal, settleRenewalPair, type RenewalHold, type RenewalPair } from './renewal-settlement';

// 新約起租日到了，自動結束上一件案件並轉入押金（#1557）。PGlite 與真實 PostgreSQL 共用這一份。只給測試用。
// 接縫是 settleRenewal 與 listStartedRenewals，看的是案件狀態、分錄、押金移轉、通知與稽核的筆數。連線是 app_rw，RLS、觸發器與延後檢查的限制都生效。
// 日期都相對於今天：資料庫不收離現在太遠的時間（#909）。

const DEPOSIT = 40_000;
const RENT = 20_000;

interface PairOptions {
  /** 新約起租日距離今天幾天。負數是已經過了。 */
  startIn?: number;
  /** 登錄多少押金。0 是沒有登錄過。 */
  deposit?: number;
  /** 上一件的租金有沒有收足。 */
  rentPaid?: boolean;
  /** 上一件的迄日到新約起租日之間空幾天。 */
  gapDays?: number;
  sourceState?: string;
  renewalState?: string;
  /** 續約案件在哪個組織。預設和上一件同一個。不同組織時不建續約連結。 */
  renewalOrg?: string;
  /** 續約案件的租賃單位。預設和上一件同一個。other：另一個單位。none：沒有單位。 */
  renewalUnit?: 'other' | 'none';
  /** 上一件的契約缺付款日，所以沒有切應收期別。 */
  noPeriods?: boolean;
  /** 上一件最後一期的付款日在今天之後幾天，而且只收足其他期別。 */
  lastDueIn?: number;
}

export interface RenewalSettlementEnv extends CaseCustodiesEnv {
  /** 再執行一次 migration 0640 印件數的那一段，回四個件數。只有真實 PostgreSQL 給。 */
  launchCounts?(): Promise<number[]>;
}

/** `concurrentConnections`：每個交易各自一條連線。兩個執行真正同時進行的案例只在真實 PostgreSQL 執行。 */
export function describeRenewalSettlement(label: string, open: () => Promise<RenewalSettlementEnv>, options: { concurrentConnections?: boolean } = {}): void {
  describe(label, () => {
    let env: RenewalSettlementEnv;
    const partyId = newUlid();
    const accounts: string[] = [];
    const today = () => taiwanDate(new Date());

    const inOrg = <T,>(orgId: string, fn: (tx: OrgTx) => Promise<T>) => env.withTx({ kind: 'org', orgId, system: true }, fn);
    /** 以案件現在經手方的身分讀。SQL 的 $1 是組織，$2 是案件，之後是 extra。 */
    const read = <T,>(orgId: string, caseId: string, sql: string, extra: unknown[] = []) =>
      inOrg(orgId, async (tx) => {
        await actForCurrentHandler(tx, { kind: 'case', id: caseId });
        return (await tx.query<T>(sql, [orgId, caseId, ...extra])).rows;
      });

    beforeAll(async () => {
      env = await open();
      await env.asOwner((query) => query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'renewal-settlement@example.com', '測試屋主')`, [partyId]));
      for (const name of ['甲帳戶', '乙帳戶']) {
        const registered = await env.withTx({ kind: 'org', orgId: env.orgA, partyId }, (tx) =>
          registerPaymentAccount(tx, { name, holderKind: 'other', holderName: '測試屋主', method: 'bank', bankCode: '812', accountLast4: accounts.length === 0 ? '0123' : '0456' }, partyId),
        );
        if (!registered.ok) throw new Error('登錄收款帳戶失敗');
        accounts.push(registered.id);
      }
    }, 120_000);
    afterAll(() => env?.close());

    const receiveIn = async (tx: OrgTx, caseId: string, purpose: 'security_deposit' | 'rent', amount: number, paymentAccountId = accounts[0]) => {
      const result = await confirmReceipt(tx, { source: 'manual', externalId: newUlid(), caseId, purpose, amount, valueDate: today(), paymentAccountId, recordedByPartyId: partyId, onBehalf: false, acknowledgeHolderWarning: true });
      if (!result.ok) throw new Error(`入帳失敗：${JSON.stringify(result.failure)}`);
    };
    const receive = (caseId: string, purpose: 'security_deposit' | 'rent', amount: number, paymentAccountId?: string) =>
      env.withTx({ kind: 'org', orgId: env.orgA, partyId }, (tx) => receiveIn(tx, caseId, purpose, amount, paymentAccountId));
    /** 上一件的押金退還或扣抵。 */
    const post = (caseId: string, eventType: 'deposit_returned' | 'deposit_deducted', payload: Record<string, unknown>) =>
      inOrg(env.orgA, (tx) => postDepositHistoryForTest(tx, eventType, caseId, today(), payload));

    /** 一個新的租賃單位，兩個組織各有一列物件指向它。單位的來源守門不是這裡要測的。 */
    async function newUnit(): Promise<string> {
      const [anchorId, unitId] = [newUlid(), newUlid()];
      await env.asOwner(async (query) => {
        await query('INSERT INTO registry.anchors (id) VALUES ($1)', [anchorId]);
        await query(`INSERT INTO registry.rental_units (id, anchor_id, suffix, unit_type) VALUES ($1, $2, '0000', 'whole')`, [unitId, anchorId]);
        await query('ALTER TABLE org.properties DISABLE TRIGGER properties_a_origin_guard');
        for (const orgId of [env.orgA, env.orgB]) {
          await query(`SELECT set_config('app.org_id', $1, true)`, [orgId]);
          await query(`INSERT INTO org.properties (id, org_id, rental_unit_id, name, address) VALUES ($1, $2, $3, '物件', '地址')`, [newUlid(), orgId, unitId]);
        }
        await query('ALTER TABLE org.properties ENABLE TRIGGER properties_a_origin_guard');
      });
      return unitId;
    }

    /** 直接寫一個收款帳戶。manager 是代管業者持有。 */
    async function account(orgId: string, holderKind: 'manager' | 'other' = 'other'): Promise<string> {
      const id = newUlid();
      await inOrg(orgId, (tx) =>
        tx.query(
          `INSERT INTO org.payment_accounts (id, org_id, name, holder_kind, holder_party_id, holder_name, account_kind, bank_code, account_last4) VALUES ($1, $2, '測試帳戶', $3, $4, '測試持有人', 'general', '812', '7890')`,
          [id, orgId, holderKind, holderKind === 'manager' ? partyId : null],
        ),
      );
      return id;
    }

    /** 上一件的帳戶之間交付款項（代收交付）。 */
    const handFunds = (caseId: string, from: string, to: string, amount: number) =>
      inOrg(env.orgA, (tx) => postDepositHistoryForTest(tx, 'funds_handed_over', caseId, today(), { fromPaymentAccountId: from, toPaymentAccountId: to, amount }));

    /** 換掉接點（renewal-pending-termination.ts）：當成這幾件案件已有還沒走完的終止，終止日是 daysFromToday 天後。 */
    const terminating = (caseIds: string[], daysFromToday: number): PendingTerminationReader => async (_tx, caseId) =>
      caseIds.includes(caseId) ? { terminationDate: addDays(today(), daysFromToday) } : null;
    const settleWith = (p: RenewalPair, pendingTermination: PendingTerminationReader) =>
      inOrg(p.renewalOrgId, (tx) => settleRenewal(tx, p.renewalCaseId, new Date(), { pendingTermination }));

    /** 續約案件今天再續約一次，回第三件的編號。 */
    async function renewAgain(first: RenewalPair): Promise<string> {
      const third = newUlid();
      const [{ unit }] = await read<{ unit: string }>(env.orgA, first.renewalCaseId, 'SELECT rental_unit_id AS unit FROM org.cases WHERE org_id = $1 AND id = $2');
      // 直接寫成生效中：簽署的把關與租期重疊的檢查不是這裡要測的
      await env.asOwner(async (query) => {
        await query(`SELECT set_config('app.org_id', $1, true)`, [env.orgA]);
        await query('ALTER TABLE org.cases DISABLE TRIGGER USER');
        await query(`INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title, term_start, term_end, rental_unit_id) VALUES ($1, $2, 'lease', 'active', 'self_managed', '某某路 3 樓', $3, $4, $5)`, [third, env.orgA, today(), addDays(today(), 364), unit]);
        await query('ALTER TABLE org.cases ENABLE TRIGGER USER');
      });
      await inOrg(env.orgA, async (tx) => {
        await openSignedCaseLedger(tx, third, { deposit: DEPOSIT, startDate: today(), endDate: addDays(today(), 364), payDay: 5, rent: RENT });
        await tx.query(`INSERT INTO org.case_renewals (org_id, case_id, source_case_id) VALUES ($1, $2, $3)`, [env.orgA, third, first.renewalCaseId]);
      });
      return third;
    }

    /** 還沒收足的租金。before 有值時只算這一天之前開始的期別。 */
    const owedOf = (caseId: string, before = '9999-12-31') =>
      inOrg(env.orgA, async (tx) => {
        const allocations = await listAllocations(tx, caseId);
        return (await listPeriods(tx, caseId)).filter((x) => x.periodStart < before).reduce((sum, x) => sum + outstandingAmount(x, allocations), 0);
      });
    /** 把還沒收足的租金剛好收足，不留預收。 */
    const payAll = async (caseId: string, before?: string) => receive(caseId, 'rent', await owedOf(caseId, before));

    /** 不能結束時通知的內文。 */
    const holdNoticeOf = async (caseId: string, hold: RenewalHold) => {
      await inOrg(env.orgA, (tx) => noticeRenewalHold(tx, caseId, hold));
      const rows = await read<{ body: string }>(env.orgA, caseId, `SELECT body FROM org.notifications WHERE org_id = $1 AND kind = 'case.renewal_on_hold' AND link_path = '/cases/' || $2`);
      return rows.map((n) => n.body).join('\n');
    };

    /** 上一件與續約案件，都在生效中、都已開帳務。 */
    async function pair(o: PairOptions = {}): Promise<RenewalPair & { start: string }> {
      const [sourceCaseId, renewalCaseId] = [newUlid(), newUlid()];
      const renewalOrgId = o.renewalOrg ?? env.orgA;
      const start = addDays(today(), o.startIn ?? 0);
      const sourceEnd = addDays(start, -1 - (o.gapDays ?? 0));
      const sourceStart = addDays(sourceEnd, -80);
      const unitId = await newUnit();
      const renewalUnit = o.renewalUnit === 'none' ? null : o.renewalUnit === 'other' ? await newUnit() : unitId;
      const insert = (tx: OrgTx, id: string, state: string, from: string, to: string, unit: string | null) =>
        tx.query(
          `INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title, term_start, term_end, rental_unit_id) VALUES ($1, current_setting('app.org_id', true), 'lease', $2, 'self_managed', '某某路 3 樓', $3, $4, $5)`,
          [id, state, from, to, unit],
        );
      // 先寫續約案件：上一件已到期還沒點交，直接寫入時同一個單位不能再簽
      await inOrg(renewalOrgId, async (tx) => {
        await insert(tx, renewalCaseId, o.renewalState ?? 'active', start, addDays(start, 364), renewalUnit);
        if (o.renewalState !== 'signing') await openSignedCaseLedger(tx, renewalCaseId, { deposit: DEPOSIT, startDate: start, endDate: addDays(start, 364), payDay: 5, rent: RENT });
      });
      const periods = await inOrg(env.orgA, async (tx) => {
        await insert(tx, sourceCaseId, o.sourceState ?? 'active', sourceStart, sourceEnd, unitId);
        const opened = await openSignedCaseLedger(tx, sourceCaseId, { deposit: DEPOSIT, startDate: sourceStart, endDate: sourceEnd, payDay: o.noPeriods ? null : 5, rent: RENT });
        if (renewalOrgId === env.orgA) await tx.query(`INSERT INTO org.case_renewals (org_id, case_id, source_case_id) VALUES ($1, $2, $3)`, [env.orgA, renewalCaseId, sourceCaseId]);
        return opened.opened ? opened.periodCount : 0;
      });
      // 已結案的案件不登錄入帳：結案之後不得再有新的分錄（#1781），這些案例也用不到上一件的帳
      if (o.sourceState === 'closed') return { renewalOrgId, renewalCaseId, sourceOrgId: env.orgA, sourceCaseId, start };
      if (o.deposit !== 0) await receive(sourceCaseId, 'security_deposit', o.deposit ?? DEPOSIT);
      if (o.lastDueIn !== undefined) {
        const [{ others }] = await env.asOwner(async (query) => {
          await query(`SELECT set_config('app.org_id', $1, true)`, [env.orgA]);
          await query('ALTER TABLE org.receivable_periods DISABLE TRIGGER USER');
          await query(`UPDATE org.receivable_periods SET due_date = $2 WHERE case_id = $1 AND period_end = $3`, [sourceCaseId, addDays(today(), o.lastDueIn!), sourceEnd]);
          await query('ALTER TABLE org.receivable_periods ENABLE TRIGGER USER');
          return (await query<{ others: string }>(`SELECT sum(amount)::text AS others FROM org.receivable_periods WHERE case_id = $1 AND period_end <> $2`, [sourceCaseId, sourceEnd])).rows;
        });
        await receive(sourceCaseId, 'rent', Number(others));
      } else if (o.rentPaid !== false && periods > 0) await payAll(sourceCaseId);
      return { renewalOrgId, renewalCaseId, sourceOrgId: env.orgA, sourceCaseId, start };
    }

    const settle = (p: RenewalPair) => inOrg(p.renewalOrgId, (tx) => settleRenewal(tx, p.renewalCaseId, new Date()));
    const stateOf = async (orgId: string, caseId: string) => (await read<{ state: string }>(orgId, caseId, 'SELECT state FROM org.cases WHERE org_id = $1 AND id = $2'))[0].state;
    const balanceOf = (orgId: string, caseId: string) => inOrg(orgId, (tx) => getDepositBalance(tx, caseId));
    const transfersOf = (orgId: string, caseId: string) =>
      read<{ direction: string; transfer_id: string; amount: string }>(orgId, caseId, 'SELECT direction, transfer_id, amount::text AS amount FROM org.deposit_transfers WHERE org_id = $1 AND case_id = $2');
    const countOf = async (orgId: string, caseId: string, from: string) => Number((await read<{ n: string }>(orgId, caseId, `SELECT count(*)::text AS n FROM ${from}`))[0].n);
    /** 結案、押金移轉、分錄與通知各有幾筆。 */
    async function counts(p: RenewalPair) {
      return {
        closed: await countOf(p.sourceOrgId, p.sourceCaseId, `org.case_events WHERE org_id = $1 AND case_id = $2 AND type = 'closed'`),
        out: await countOf(p.sourceOrgId, p.sourceCaseId, `org.ledger_journals WHERE org_id = $1 AND case_id = $2 AND business_event_type = 'deposit_transferred_out'`),
        in: await countOf(p.renewalOrgId, p.renewalCaseId, `org.ledger_journals WHERE org_id = $1 AND case_id = $2 AND business_event_type = 'deposit_transferred_in'`),
        notices: await countOf(p.renewalOrgId, p.renewalCaseId, `org.notifications WHERE org_id = $1 AND kind = 'case.renewal_settled' AND link_path = '/cases/' || $2`),
      };
    }
    const NOTHING = { closed: 0, out: 0, in: 0, notices: 0 };
    const ONCE = { closed: 1, out: 1, in: 1, notices: 1 };

    describe('什麼時候結束', () => {
      it('起租日前一天不結束，當天結束', async () => {
        const early = await pair({ startIn: 1 });
        expect(await settle(early)).toEqual({ settled: false, hold: 'not_started' });
        expect((await inOrg(env.orgA, (tx) => listStartedRenewals(tx, today()))).map((r) => r.caseId)).not.toContain(early.renewalCaseId);
        expect(await stateOf(env.orgA, early.sourceCaseId)).toBe('active');
        expect(await counts(early)).toEqual(NOTHING);

        const due = await pair({ startIn: 0 });
        expect(await inOrg(env.orgA, (tx) => listStartedRenewals(tx, today()))).toContainEqual({ caseId: due.renewalCaseId, hold: null });
        expect(await settle(due)).toMatchObject({ settled: true, sourceCaseId: due.sourceCaseId, transferred: DEPOSIT });
        expect(await stateOf(env.orgA, due.sourceCaseId)).toBe('closed');
        expect(await stateOf(env.orgA, due.renewalCaseId)).toBe('active');
      });

      it('漏跑三天後執行一次：結案事件、分錄的生效日都是新約起租日，結束來源是續約', async () => {
        const p = await pair({ startIn: -3 });
        expect(await settle(p)).toMatchObject({ settled: true, endedOn: p.start });
        const [event] = await read<{ payload: unknown }>(env.orgA, p.sourceCaseId, `SELECT payload FROM org.case_events WHERE org_id = $1 AND case_id = $2 AND type = 'closed'`);
        expect(event.payload).toEqual({ endSource: 'renewal', endedOn: p.start });
        const journals = await read<{ on: string }>(
          env.orgA,
          p.sourceCaseId,
          `SELECT to_char(effective_date, 'YYYY-MM-DD') AS on FROM org.ledger_journals WHERE org_id = $1 AND business_event_type LIKE 'deposit_transferred_%' AND case_id IN ($2, $3)`,
          [p.renewalCaseId],
        );
        expect(journals).toEqual([{ on: p.start }, { on: p.start }]);
      });

      it('有到期未收足的租金：不結束，上一件仍生效中；收足之後的下一次執行就結束', async () => {
        const p = await pair({ rentPaid: false });
        expect(await settle(p)).toEqual({ settled: false, hold: 'rent_outstanding' });
        expect(await stateOf(env.orgA, p.sourceCaseId)).toBe('active');
        expect(await counts(p)).toEqual(NOTHING);
        expect(await balanceOf(env.orgA, p.sourceCaseId)).toBe(DEPOSIT);
        await payAll(p.sourceCaseId);
        expect(await settle(p)).toMatchObject({ settled: true });
      });

      // 退租中的案件不由這裡結束。雙方同意提前終止（#1786）也是在發起退租時登記，案件當下就進退租中，走的是同一條
      it.each(['move_out', 'settling', 'closed'])('上一件是 %s（屋主已發起退租或已結案）：不處理，押金不動，每日排程也不列', async (sourceState) => {
        const p = await pair({ sourceState });
        expect(await settle(p)).toEqual({ settled: false, hold: 'source_not_active' });
        expect(await stateOf(env.orgA, p.sourceCaseId)).toBe(sourceState);
        expect(await counts(p)).toEqual(NOTHING);
        // 已結案的那一件沒有登錄過押金（pair 不對已結案的案件入帳）
        expect([await balanceOf(env.orgA, p.sourceCaseId), await balanceOf(env.orgA, p.renewalCaseId)]).toEqual([sourceState === 'closed' ? 0 : DEPOSIT, 0]);
        const fires = await inOrg(env.orgA, (tx) => renewalSettlementTimer.scan(tx, today()));
        expect(fires.filter((f) => f.subjectId === p.renewalCaseId)).toEqual([]);
      });

      it.each(['draft', 'signing', 'aborted'])('續約案件是 %s（續約還沒成立）：不結束上一件，也不通知', async (renewalState) => {
        const p = await pair({ renewalState });
        expect(await settle(p)).toEqual({ settled: false, hold: 'renewal_not_active' });
        expect(await counts(p)).toEqual(NOTHING);
        const fires = await inOrg(env.orgA, (tx) => renewalSettlementTimer.scan(tx, today()));
        expect(fires.filter((f) => f.subjectId === p.renewalCaseId)).toEqual([]);
      });

      it('上一件到期後到起租前有空檔，而空檔沒有應收期別：先不結束', async () => {
        const p = await pair({ gapDays: 20 });
        expect(await settle(p)).toEqual({ settled: false, hold: 'gap_without_receivables' });
        expect(await counts(p)).toEqual(NOTHING);
      });

      it('已住完但付款日在今天之後的那一期還沒收足：不結束；收足之後就結束', async () => {
        const p = await pair({ lastDueIn: 5 });
        expect(await settle(p)).toEqual({ settled: false, hold: 'rent_outstanding' });
        expect(await counts(p)).toEqual(NOTHING);
        await payAll(p.sourceCaseId);
        expect(await settle(p)).toMatchObject({ settled: true });
      });

      it('該有應收期別卻一期都沒有：不知道租金收足了沒有，不結束', async () => {
        const p = await pair({ noPeriods: true });
        expect(await settle(p)).toEqual({ settled: false, hold: 'receivables_missing' });
        expect(await counts(p)).toEqual(NOTHING);
      });

      it('租期中間少一期：不結束', async () => {
        const p = await pair();
        await env.asOwner(async (query) => {
          await query(`SELECT set_config('app.org_id', $1, true)`, [env.orgA]);
          await query('ALTER TABLE org.receivable_periods DISABLE TRIGGER USER');
          await query(`UPDATE org.receivable_periods SET state = 'cancelled' WHERE id = (SELECT id FROM org.receivable_periods WHERE case_id = $1 ORDER BY period_key OFFSET 1 LIMIT 1)`, [p.sourceCaseId]);
          await query('ALTER TABLE org.receivable_periods ENABLE TRIGGER USER');
        });
        expect(await settle(p)).toEqual({ settled: false, hold: 'receivables_missing' });
      });

      it.each(['other', 'none'] as const)('兩件的租賃單位不同或沒有單位（%s）：不結束', async (renewalUnit) => {
        const p = await pair({ renewalUnit });
        expect(await settle(p)).toEqual({ settled: false, hold: 'unit_mismatch' });
        expect(await counts(p)).toEqual(NOTHING);
      });

      it.each(['move_out', 'settling', 'closed'])('續約案件自己走不下去（%s）：不結束上一件，押金不轉進去，每日排程通知屋主一次', async (renewalState) => {
        const p = await pair({ renewalState });
        expect(await settle(p)).toEqual({ settled: false, hold: 'renewal_not_continuing' });
        expect(await stateOf(env.orgA, p.sourceCaseId)).toBe('active');
        expect(await counts(p)).toEqual(NOTHING);
        expect([await balanceOf(env.orgA, p.sourceCaseId), await balanceOf(env.orgA, p.renewalCaseId)]).toEqual([DEPOSIT, 0]);
        // 每日排程看得到這一對，而且列為要通知的原因
        const fires = await inOrg(env.orgA, (tx) => renewalSettlementTimer.scan(tx, today()));
        expect(fires.filter((f) => f.subjectId === p.renewalCaseId).map((f) => f.event)).toEqual(['renewal_hold_renewal_not_continuing']);
        const body = await holdNoticeOf(p.renewalCaseId, 'renewal_not_continuing');
        expect(body).toContain('這份續約走不下去');
        expect(body).toContain('押金留在上一件案件');
        expect(body).toContain('請在上一件案件發起退租');
        expect(body).toContain('取消它的退租');
      });

      it('續約案件的退租取消了（回到生效中）：下一次執行照一般的條件結束上一件，押金轉入', async () => {
        const p = await pair({ renewalState: 'move_out' });
        expect(await settle(p)).toEqual({ settled: false, hold: 'renewal_not_continuing' });
        // 直接改回生效中：取消退租的入口與它的把關不是這裡要測的
        await env.asOwner(async (query) => {
          await query(`SELECT set_config('app.org_id', $1, true)`, [env.orgA]);
          await query('ALTER TABLE org.cases DISABLE TRIGGER USER');
          await query(`UPDATE org.cases SET state = 'active' WHERE id = $1`, [p.renewalCaseId]);
          await query('ALTER TABLE org.cases ENABLE TRIGGER USER');
        });
        expect(await settle(p)).toMatchObject({ settled: true, transferred: DEPOSIT });
        expect([await balanceOf(env.orgA, p.sourceCaseId), await balanceOf(env.orgA, p.renewalCaseId)]).toEqual([0, DEPOSIT]);
      });

      it('續約案件在退租中，但新約起租日還沒到：先不通知，到了那一天才列出來', async () => {
        const p = await pair({ renewalState: 'move_out', startIn: 2 });
        expect(await settle(p)).toEqual({ settled: false, hold: 'not_started' });
        const fires = await inOrg(env.orgA, (tx) => renewalSettlementTimer.scan(tx, today()));
        expect(fires.filter((f) => f.subjectId === p.renewalCaseId)).toEqual([]);
      });

      it('續約案件走不下去，而上一件已經結案：不處理，也不通知', async () => {
        const p = await pair({ renewalState: 'settling', sourceState: 'closed' });
        expect(await settle(p)).toEqual({ settled: false, hold: 'source_not_active' });
        const fires = await inOrg(env.orgA, (tx) => renewalSettlementTimer.scan(tx, today()));
        expect(fires.filter((f) => f.subjectId === p.renewalCaseId)).toEqual([]);
      });

      describe('接點：案件還在生效中，但已有還沒走完的終止（renewal-pending-termination.ts）', () => {
        it('現在沒有這種資料：接點回 null，照一般的條件結束', async () => {
          const p = await pair();
          expect(await inOrg(env.orgA, (tx) => pendingTerminationOf(tx, p.sourceCaseId))).toBeNull();
          expect(await settle(p)).toMatchObject({ settled: true, transferred: DEPOSIT });
        });

        it('接點回報上一件已有終止：不當成續約結束，押金不轉，通知請屋主照退租流程處理', async () => {
          const p = await pair();
          expect(await settleWith(p, terminating([p.sourceCaseId], -10))).toEqual({ settled: false, hold: 'source_termination_pending' });
          expect(await stateOf(env.orgA, p.sourceCaseId)).toBe('active');
          expect(await counts(p)).toEqual(NOTHING);
          expect(await balanceOf(env.orgA, p.sourceCaseId)).toBe(DEPOSIT);
          const body = await holdNoticeOf(p.renewalCaseId, 'source_termination_pending');
          expect(body).toContain('上一件案件已登記終止');
          expect(body).toContain('系統不會自己恢復');
        });

        it('接點回報續約案件在新約起租日之前就終止：不結束上一件，押金不轉進走不下去的續約', async () => {
          const p = await pair();
          expect(await settleWith(p, terminating([p.renewalCaseId], -10))).toEqual({ settled: false, hold: 'renewal_not_continuing' });
          expect(await stateOf(env.orgA, p.sourceCaseId)).toBe('active');
          expect(await counts(p)).toEqual(NOTHING);
          expect(await balanceOf(env.orgA, p.sourceCaseId)).toBe(DEPOSIT);
        });

        it('接點回報續約案件的終止日在新約起租日當天或之後：續約已經起租，照一般的條件結束上一件', async () => {
          const onStart = await pair();
          expect(await settleWith(onStart, terminating([onStart.renewalCaseId], 0))).toMatchObject({ settled: true, transferred: DEPOSIT });
          const later = await pair();
          expect(await settleWith(later, terminating([later.renewalCaseId], 30))).toMatchObject({ settled: true, transferred: DEPOSIT });
        });

        // 寫給接上 #1603（一方通知終止）的人：
        // 1. 改 renewal-pending-termination.ts 的 pendingTerminationOf，讀有效的終止通知，回傳它的終止日。
        // 2. 把這一項換成真的測試：用 #1603 的正式入口登記一筆已送達的終止通知（不要直接寫表），不傳 pendingTermination，
        //    走 settle(p) 與每日排程，預期和上面兩項相同（source_termination_pending、renewal_not_continuing），
        //    而且上一件仍是生效中、沒有押金移轉、通知只有一則。
        // 3. 通知被更正或撤回之後，下一次每日排程必須照一般的條件結束。
        // 4. 終止通知的登記與每日排程同時進行時誰先誰後，在真實 PostgreSQL 走正式入口測（照 case-renewal-settlement.pg.test.ts 的寫法）。
        // 只在 PGlite 那一次登記這項待辦：真實 PostgreSQL 的測試檔不得有跳過或待辦的測試（scripts/ci/check-pg-tests-ran.mjs）
        if (!options.concurrentConnections) it.todo('#1603 併入後：上一件或續約案件有有效的終止通知時不自動結束，用真的終止通知資料測');
      });

      it('上一件還有預收租金：不結束也不轉押金，通知寫出金額與為什麼先不動', async () => {
        const p = await pair();
        await receive(p.sourceCaseId, 'rent', 5_000);
        expect(await settle(p)).toEqual({ settled: false, hold: 'prepaid_rent_remaining' });
        expect(await stateOf(env.orgA, p.sourceCaseId)).toBe('active');
        expect(await counts(p)).toEqual(NOTHING);
        const body = await holdNoticeOf(p.renewalCaseId, 'prepaid_rent_remaining');
        expect(body).toContain('預收租金 5,000 元');
        expect(body).toContain('押金');
      });

      it('A→B→C，A 還沒結束：B 也先不結束，A 結束之後 B 才結束，押金一路轉到 C', async () => {
        const first = await pair({ startIn: -40, rentPaid: false });
        const third = await renewAgain(first);
        const settleThird = () => inOrg(env.orgA, (tx) => settleRenewal(tx, third, new Date()));
        expect(await settle(first)).toEqual({ settled: false, hold: 'rent_outstanding' });
        expect(await settleThird()).toEqual({ settled: false, hold: 'earlier_case_open' });
        expect(await stateOf(env.orgA, first.renewalCaseId)).toBe('active');
        await payAll(first.sourceCaseId);
        expect(await settle(first)).toMatchObject({ settled: true, transferred: DEPOSIT });
        await payAll(first.renewalCaseId, today());
        expect(await settleThird()).toMatchObject({ settled: true, transferred: DEPOSIT });
        expect(await balanceOf(env.orgA, third)).toBe(DEPOSIT);
      });

      it.each(['unit_mismatch', 'receivables_missing', 'renewal_deposit_exists'] as const)('%s 不會自己恢復：通知寫明要在上一件發起退租，不寫成等一下就好', async (hold) => {
        const p = await pair();
        const body = await holdNoticeOf(p.renewalCaseId, hold);
        expect(body).toContain('系統不會自己恢復');
        expect(body).toContain('發起退租');
        expect(body).not.toContain('不想等');
      });

      it('不是續約的案件：不處理', async () => {
        const p = await pair();
        expect(await settle({ ...p, renewalCaseId: p.sourceCaseId })).toEqual({ settled: false, hold: 'not_a_renewal' });
      });
    });

    describe('押金', () => {
      it('轉入前後兩件加總相同、上一件餘額 0；兩件各一筆分錄，用同一個編號連起來；台帳結清', async () => {
        const p = await pair({ deposit: 35_000 });
        const before = (await balanceOf(env.orgA, p.sourceCaseId)) + (await balanceOf(env.orgA, p.renewalCaseId));
        const result = await settle(p);
        expect(result).toMatchObject({ settled: true, transferred: 35_000 });
        expect(await balanceOf(env.orgA, p.sourceCaseId)).toBe(0);
        expect(await balanceOf(env.orgA, p.renewalCaseId)).toBe(before);
        const [out] = await transfersOf(env.orgA, p.sourceCaseId);
        const [into] = await transfersOf(env.orgA, p.renewalCaseId);
        expect(out).toMatchObject({ direction: 'out', amount: '35000' });
        expect(into).toEqual({ direction: 'in', amount: '35000', transfer_id: out.transfer_id });
        expect(await inOrg(env.orgA, (tx) => getDepositCollected(tx, p.renewalCaseId))).toBe(35_000);
        const ledgers = await read<{ case_id: string; status: string }>(env.orgA, p.sourceCaseId, 'SELECT case_id, status FROM org.deposit_ledgers WHERE org_id = $1 AND case_id IN ($2, $3)', [p.renewalCaseId]);
        expect(Object.fromEntries(ledgers.map((l) => [l.case_id, l.status]))).toEqual({ [p.sourceCaseId]: 'settled', [p.renewalCaseId]: 'open' });
      });

      it('每個科目的兩件合計：收款帳戶不變，借貸平衡', async () => {
        const p = await pair({ deposit: 30_000 });
        await receive(p.sourceCaseId, 'security_deposit', 10_000, accounts[1]);
        const bankTotals = () =>
          read<{ account: string; net: string }>(
            env.orgA,
            p.sourceCaseId,
            `SELECT account, sum(debit - credit)::text AS net FROM org.ledger_entries WHERE org_id = $1 AND case_id IN ($2, $3) AND account LIKE 'asset.bank.%' GROUP BY 1 ORDER BY 1`,
            [p.renewalCaseId],
          );
        const before = await bankTotals();
        expect(await settle(p)).toMatchObject({ settled: true, transferred: 40_000 });
        expect(await bankTotals()).toEqual(before);
        // 押金在哪個帳戶，跟著到續約案件：之後的持有人檢查與退還要用
        expect(await inOrg(env.orgA, (tx) => listDepositAccounts(tx, p.renewalCaseId))).toEqual(
          [{ paymentAccountId: accounts[0], amount: 30_000 }, { paymentAccountId: accounts[1], amount: 10_000 }].sort((a, b) => (a.paymentAccountId < b.paymentAccountId ? -1 : 1)),
        );
        expect(await inOrg(env.orgA, (tx) => listDepositAccounts(tx, p.sourceCaseId))).toEqual([]);
        const [{ net }] = await read<{ net: string }>(env.orgA, p.sourceCaseId, 'SELECT sum(debit - credit)::text AS net FROM org.ledger_entries WHERE org_id = $1 AND case_id IN ($2, $3)', [p.renewalCaseId]);
        expect(net).toBe('0');
      });

      it('沒有登錄過押金：照樣結束，不寫分錄與移轉，通知請屋主在續約案件登錄', async () => {
        const p = await pair({ deposit: 0 });
        expect(await settle(p)).toMatchObject({ settled: true, transferred: 0, transferId: null });
        expect(await stateOf(env.orgA, p.sourceCaseId)).toBe('closed');
        expect(await counts(p)).toEqual({ closed: 1, out: 0, in: 0, notices: 1 });
        const [notice] = await read<{ body: string }>(env.orgA, p.renewalCaseId, `SELECT body FROM org.notifications WHERE org_id = $1 AND link_path = '/cases/' || $2`);
        expect(notice.body).toContain('必須在續約案件登錄');
      });

      it('因移轉而餘額 0：結案不帶未結原因，不產出退還證明', async () => {
        const p = await pair();
        await settle(p);
        const [event] = await read<{ payload: Record<string, unknown> }>(env.orgA, p.sourceCaseId, `SELECT payload FROM org.case_events WHERE org_id = $1 AND case_id = $2 AND type = 'closed'`);
        expect(Object.keys(event.payload).sort()).toEqual(['endSource', 'endedOn']);
        expect(await countOf(env.orgA, p.sourceCaseId, `org.ledger_journals WHERE org_id = $1 AND case_id = $2 AND business_event_type NOT IN ('receipt_confirmed', 'deposit_transferred_out')`)).toBe(0);
        expect(await countOf(env.orgA, p.sourceCaseId, 'org.case_settlements WHERE org_id = $1 AND case_id = $2')).toBe(0);
      });

      it('設定是「退還後重收」：押金沒退完不結束，沒有押金就結束', async () => {
        const mode = { depositMode: 'return_and_recollect' } as const;
        const held = await pair();
        expect(await inOrg(env.orgA, (tx) => settleRenewal(tx, held.renewalCaseId, new Date(), mode))).toEqual({ settled: false, hold: 'deposit_not_returned' });
        expect(await counts(held)).toEqual(NOTHING);
        const returned = await pair({ deposit: 0 });
        expect(await inOrg(env.orgA, (tx) => settleRenewal(tx, returned.renewalCaseId, new Date(), mode))).toMatchObject({ settled: true, transferId: null });
      });

      it('續約案件已登錄押金，上一件也還有押金：不結束，也不再轉入，押金不會變成兩倍', async () => {
        const p = await pair({ startIn: -10 });
        await receive(p.renewalCaseId, 'security_deposit', DEPOSIT);
        expect(await settle(p)).toEqual({ settled: false, hold: 'renewal_deposit_exists' });
        expect(await counts(p)).toEqual(NOTHING);
        expect(await balanceOf(env.orgA, p.renewalCaseId)).toBe(DEPOSIT);
        expect(await balanceOf(env.orgA, p.sourceCaseId)).toBe(DEPOSIT);
      });

      it('續約案件已登錄押金，上一件沒有押金餘額：照樣結束，不轉押金', async () => {
        const p = await pair({ deposit: 0 });
        await receive(p.renewalCaseId, 'security_deposit', DEPOSIT);
        expect(await settle(p)).toMatchObject({ settled: true, transferred: 0 });
        expect(await balanceOf(env.orgA, p.renewalCaseId)).toBe(DEPOSIT);
      });

      it('業者收的押金已交付給屋主：押金算在屋主的帳戶，轉入後業者帳戶是 0', async () => {
        const [manager, owner] = [await account(env.orgA, 'manager'), await account(env.orgA)];
        const p = await pair({ deposit: 0 });
        await receive(p.sourceCaseId, 'security_deposit', DEPOSIT, manager);
        await handFunds(p.sourceCaseId, manager, owner, DEPOSIT);
        expect(await inOrg(env.orgA, (tx) => listDepositAccounts(tx, p.sourceCaseId))).toEqual([{ paymentAccountId: owner, amount: DEPOSIT }]);
        expect(await settle(p)).toMatchObject({ settled: true, transferred: DEPOSIT });
        expect(await inOrg(env.orgA, (tx) => listDepositAccounts(tx, p.renewalCaseId))).toEqual([{ paymentAccountId: owner, amount: DEPOSIT }]);
        const nets = await read<{ account: string; net: string }>(env.orgA, p.sourceCaseId, `SELECT account, sum(debit - credit)::text AS net FROM org.ledger_entries WHERE org_id = $1 AND case_id = $2 AND account IN ($3, $4) GROUP BY 1`, [`asset.bank.${manager}`, `asset.bank.${owner}`]);
        expect(nets.map((n) => n.net)).toEqual(['0', '0']);
      });

      it('業者還拿著押金（沒有交付，或只交付一部分）：不結束，不轉', async () => {
        const [manager, owner] = [await account(env.orgA, 'manager'), await account(env.orgA)];
        const p = await pair({ deposit: 0 });
        await receive(p.sourceCaseId, 'security_deposit', DEPOSIT, manager);
        expect(await settle(p)).toEqual({ settled: false, hold: 'deposit_held_by_manager' });
        await handFunds(p.sourceCaseId, manager, owner, 10_000);
        expect(await settle(p)).toEqual({ settled: false, hold: 'deposit_held_by_manager' });
        expect(await counts(p)).toEqual(NOTHING);
        await handFunds(p.sourceCaseId, manager, owner, 30_000);
        expect(await settle(p)).toMatchObject({ settled: true, transferred: DEPOSIT });
      });

      it('同一個帳戶收過租金也收過押金，只交付一部分：看不出交付的是哪一筆，不結束', async () => {
        const owner = await account(env.orgA);
        const p = await pair();
        await handFunds(p.sourceCaseId, accounts[0], owner, 20_000);
        expect(await settle(p)).toEqual({ settled: false, hold: 'deposit_location_unclear' });
        expect(await counts(p)).toEqual(NOTHING);
      });

      it('曾經部分退還：轉入剩下的餘額。退還走別的帳戶時也對得起來', async () => {
        for (const from of [0, 1]) {
          const p = await pair();
          await post(p.sourceCaseId, 'deposit_returned', { paymentAccountId: accounts[from], amount: 10_000 });
          expect(await settle(p)).toMatchObject({ settled: true, transferred: 30_000 });
          expect(await balanceOf(env.orgA, p.sourceCaseId)).toBe(0);
          expect(await balanceOf(env.orgA, p.renewalCaseId)).toBe(30_000);
        }
      });

      it('曾經部分扣抵：只有一個帳戶時轉入餘額；押金分在兩個帳戶時看不出扣哪一個，不結束', async () => {
        const one = await pair();
        await post(one.sourceCaseId, 'deposit_deducted', { amount: 10_000 });
        expect(await settle(one)).toMatchObject({ settled: true, transferred: 30_000 });
        const two = await pair({ deposit: 20_000 });
        await receive(two.sourceCaseId, 'security_deposit', 20_000, accounts[1]);
        await post(two.sourceCaseId, 'deposit_deducted', { amount: 10_000 });
        expect(await settle(two)).toEqual({ settled: false, hold: 'deposit_location_unclear' });
      });

      it('收過押金但已全數退還：照樣結束，不轉，通知寫餘額是 0 元', async () => {
        const p = await pair();
        await post(p.sourceCaseId, 'deposit_returned', { paymentAccountId: accounts[0], amount: DEPOSIT });
        expect(await settle(p)).toMatchObject({ settled: true, transferred: 0 });
        const [notice] = await read<{ body: string }>(env.orgA, p.renewalCaseId, `SELECT body FROM org.notifications WHERE org_id = $1 AND link_path = '/cases/' || $2`);
        expect(notice.body).toContain('押金餘額是 0 元');
      });

      it('續約再續約（A→B→C）：轉入的押金再轉一次，C 拿到全部，A 與 B 都是 0', async () => {
        const first = await pair({ startIn: -40 });
        expect(await settle(first)).toMatchObject({ settled: true });
        // B 提前續約成 C，C 今天起租
        const third = await renewAgain(first);
        await payAll(first.renewalCaseId, today());
        expect(await inOrg(env.orgA, (tx) => settleRenewal(tx, third, new Date()))).toMatchObject({ settled: true, transferred: DEPOSIT });
        expect([await balanceOf(env.orgA, first.sourceCaseId), await balanceOf(env.orgA, first.renewalCaseId), await balanceOf(env.orgA, third)]).toEqual([0, 0, DEPOSIT]);
      });

      it('移轉紀錄只增不改；金額和分錄對不上時資料庫擋下', async () => {
        const p = await pair();
        await settle(p);
        await expect(inOrg(env.orgA, (tx) => tx.query('UPDATE org.deposit_transfers SET amount = 1 WHERE case_id = $1', [p.sourceCaseId]))).rejects.toMatchObject({ code: '42501' });
        const other = await pair();
        const [{ id }] = await read<{ id: string }>(env.orgA, other.sourceCaseId, `SELECT id FROM org.ledger_journals WHERE org_id = $1 AND case_id = $2 LIMIT 1`);
        await expect(
          inOrg(env.orgA, (tx) => tx.query(`INSERT INTO org.deposit_transfers (id, org_id, case_id, direction, transfer_id, amount, journal_id) VALUES ($1, $2, $3, 'out', $4, 1, $5)`, [newUlid(), env.orgA, other.sourceCaseId, newUlid(), id])),
        ).rejects.toMatchObject({ constraint: 'deposit_transfers_match_journal' });
      });
    });

    describe('只做一次', () => {
      it('同一天執行兩次：結案、押金紀錄與通知都只有一筆', async () => {
        const p = await pair();
        expect(await settle(p)).toMatchObject({ settled: true });
        expect(await settle(p)).toEqual({ settled: false, hold: 'source_not_active' });
        expect(await counts(p)).toEqual(ONCE);
        expect(await balanceOf(env.orgA, p.renewalCaseId)).toBe(DEPOSIT);
      });

      it('中途失敗：全部回滾，之後再執行仍只做一次', async () => {
        const p = await pair();
        await expect(
          inOrg(env.orgA, async (tx) => {
            await settleRenewal(tx, p.renewalCaseId, new Date());
            throw new Error('模擬提交前失敗');
          }),
        ).rejects.toThrow('模擬提交前失敗');
        expect(await counts(p)).toEqual(NOTHING);
        expect(await balanceOf(env.orgA, p.sourceCaseId)).toBe(DEPOSIT);
        expect(await settle(p)).toMatchObject({ settled: true });
        expect(await counts(p)).toEqual(ONCE);
      });

      it.runIf(options.concurrentConnections)('兩個執行同時進行：後到的等先到的提交，結案、押金紀錄與通知都只有一筆', async () => {
        const p = await pair();
        let release!: () => void;
        const gate = new Promise<void>((resolve) => (release = resolve));
        let entered!: () => void;
        const first = new Promise<void>((resolve) => (entered = resolve));
        const a = inOrg(env.orgA, async (tx) => {
          const result = await settleRenewal(tx, p.renewalCaseId, new Date());
          entered();
          await gate;
          return result;
        });
        await first;
        let done = false;
        const b = settle(p).finally(() => (done = true));
        await new Promise((resolve) => setTimeout(resolve, 300));
        expect(done).toBe(false);
        release();
        expect(await a).toMatchObject({ settled: true });
        expect(await b).toEqual({ settled: false, hold: 'source_not_active' });
        expect(await counts(p)).toEqual(ONCE);
        expect((await balanceOf(env.orgA, p.sourceCaseId)) + (await balanceOf(env.orgA, p.renewalCaseId))).toBe(DEPOSIT);
      });

      it.runIf(options.concurrentConnections)('結束的同時登錄押金：等結束提交後被擋下，兩件加總不變', async () => {
        const p = await pair();
        const settling = inOrg(env.orgA, async (tx) => {
          const result = await settleRenewal(tx, p.renewalCaseId, new Date());
          await new Promise((resolve) => setTimeout(resolve, 300));
          return result;
        });
        await new Promise((resolve) => setTimeout(resolve, 100));
        const late = receive(p.sourceCaseId, 'security_deposit', 1_000).then(() => 'accepted', () => 'refused');
        expect(await settling).toMatchObject({ settled: true });
        const accepted = (await late) === 'accepted';
        // 先登錄的跟著轉走，後登錄的被擋下：兩種順序都不會有錢留在已結束的案件
        expect(await balanceOf(env.orgA, p.sourceCaseId)).toBe(0);
        expect(await balanceOf(env.orgA, p.renewalCaseId)).toBe(DEPOSIT + (accepted ? 1_000 : 0));
      });
    });

    describe('上線當下起租日早就過了的既有續約', () => {
      const daily = () => inOrg(env.orgA, (tx) => renewalSettlementTimer.scan(tx, today()));
      const holdNotices = (p: RenewalPair) => countOf(env.orgA, p.renewalCaseId, `org.notifications WHERE org_id = $1 AND kind = 'case.renewal_on_hold' AND link_path = '/cases/' || $2`);

      it('沒有疑慮的照規則結束；兩件都有押金的不動，列為請屋主核對，通知說明核對什麼', async () => {
        const clean = await pair({ startIn: -40 });
        const twice = await pair({ startIn: -40 });
        await receive(twice.renewalCaseId, 'security_deposit', DEPOSIT);
        const fires = await daily();
        expect(fires).toContainEqual({ subjectId: clean.renewalCaseId, event: 'renewal_started', date: today() });
        const hold = fires.find((f) => f.subjectId === twice.renewalCaseId)!;
        // 日期固定：明天再掃還是同一把鍵，不會每天通知
        expect(hold).toEqual({ subjectId: twice.renewalCaseId, event: 'renewal_hold_renewal_deposit_exists', date: '2000-01-01' });
        for (const fire of [fires.find((f) => f.subjectId === clean.renewalCaseId)!, hold]) await inOrg(env.orgA, async (tx) => void (await renewalSettlementTimer.fire(tx, fire)));
        expect(await stateOf(env.orgA, clean.sourceCaseId)).toBe('closed');
        expect(await stateOf(env.orgA, twice.sourceCaseId)).toBe('active');
        expect(await balanceOf(env.orgA, twice.renewalCaseId)).toBe(DEPOSIT);
        expect([await holdNotices(clean), await holdNotices(twice)]).toEqual([0, 1]);
        const [notice] = await read<{ body: string }>(env.orgA, twice.renewalCaseId, `SELECT body FROM org.notifications WHERE org_id = $1 AND link_path = '/cases/' || $2`);
        expect(notice.body).toContain('同一筆押金登錄了兩次');
      });

      it('掃描之後條件改好了：照新的情況結束，不發核對的通知', async () => {
        const p = await pair({ rentPaid: false });
        const fire = (await daily()).find((f) => f.subjectId === p.renewalCaseId)!;
        expect(fire.event).toBe('renewal_hold_rent_outstanding');
        await payAll(p.sourceCaseId);
        await inOrg(env.orgA, async (tx) => void (await renewalSettlementTimer.fire(tx, fire)));
        expect(await stateOf(env.orgA, p.sourceCaseId)).toBe('closed');
        expect(await holdNotices(p)).toBe(0);
      });

      it.runIf(options.concurrentConnections)('migration 在已經有續約資料的資料庫再執行不會失敗，並印出四個件數', async () => {
        const [due, twice, prepaid, ending] = await env.launchCounts!();
        await pair({ startIn: -10 });
        await pair({ startIn: 3 });
        const both = await pair({ startIn: -10 });
        await receive(both.renewalCaseId, 'security_deposit', DEPOSIT);
        const overpaid = await pair({ startIn: -10 });
        await receive(overpaid.sourceCaseId, 'rent', 5_000);
        await pair({ startIn: -10, renewalState: 'move_out' });
        await pair({ startIn: -10, renewalState: 'aborted' });
        await pair({ startIn: -10, sourceState: 'move_out' });
        expect(await env.launchCounts!()).toEqual([due + 3, twice + 1, prepaid + 1, ending + 1]);
      });
    });

    // 真實 PostgreSQL 才有兩條連線。登錄入帳先鎖押金台帳，再鎖稽核鏈；續約簽完的交易必須照同一個順序，否則兩邊互等
    it.runIf(options.concurrentConnections)('續約簽完的同時對上一件登錄租金：兩邊都成功，不互等，帳對得起來', async () => {
      const p = await pair({ renewalState: 'signing', rentPaid: false });
      const contractId = await inOrg(env.orgA, async (tx) => {
        const id = await createContractForTest(tx, p.renewalCaseId, { startDate: p.start, endDate: addDays(p.start, 364), deposit: DEPOSIT, rent: RENT });
        await attachContract(tx, p.renewalCaseId, id);
        await tx.query(`UPDATE org.contracts SET status = 'completed' WHERE id = $1`, [id]);
        return id;
      });
      let locked!: () => void;
      const owed = await owedOf(p.sourceCaseId);
      const holding = new Promise<void>((resolve) => (locked = resolve));
      let proceed!: () => void;
      const gate = new Promise<void>((resolve) => (proceed = resolve));
      const receipt = env.withTx({ kind: 'org', orgId: env.orgA, partyId }, async (tx) => {
        // confirmReceipt 的第一步。先停在這裡，讓簽完的交易走到要等這把鎖的地方
        await tx.query('SELECT 1 FROM org.deposit_ledgers WHERE case_id = $1 FOR UPDATE', [p.sourceCaseId]);
        locked();
        await gate;
        await receiveIn(tx, p.sourceCaseId, 'rent', owed);
      });
      await holding;
      const signing = inOrg(env.orgA, (tx) => onContractOutcomeForCase(tx, contractId, { type: 'completed' }));
      await new Promise((resolve) => setTimeout(resolve, 500));
      proceed();
      const [received, signed] = await Promise.allSettled([receipt, signing]);
      expect([received, signed].map((r) => (r.status === 'rejected' ? String(r.reason) : 'ok'))).toEqual(['ok', 'ok']);
      // 入帳先提交，簽完的交易接著看到租金收足，當下就結束
      expect(await stateOf(env.orgA, p.sourceCaseId)).toBe('closed');
      expect(await counts(p)).toEqual(ONCE);
      expect(await balanceOf(env.orgA, p.renewalCaseId)).toBe(DEPOSIT);
    });

    describe('兩件案件在不同組織（#1584 的例外、ADR-0015 決議 9）', () => {
      const settlePair = (p: RenewalPair) => inOrg(p.renewalOrgId, (tx) => settleRenewalPair(tx, p, new Date()));
      let ownAccount = '';

      it('兩個組織各寫一筆，同一個編號；重複執行只做一次；兩個組織加總不變', async () => {
        const p = await pair({ renewalOrg: env.orgB });
        await env.asOwner((query) => handOver(query, { orgId: env.orgA, caseId: p.sourceCaseId, to: env.orgB }));
        // 新組織還沒有自己的收款帳戶：不轉，不結束
        expect(await settlePair(p)).toEqual({ settled: false, hold: 'renewal_account_unavailable' });
        expect(await counts(p)).toEqual(NOTHING);
        ownAccount = await account(env.orgB);
        expect(await settlePair(p)).toMatchObject({ settled: true, transferred: DEPOSIT });
        // 新組織的分錄用新組織自己的帳戶，看不到舊組織的帳戶編號
        const banks = await read<{ account: string }>(env.orgB, p.renewalCaseId, `SELECT account FROM org.ledger_entries WHERE org_id = $1 AND case_id = $2 AND account LIKE 'asset.bank.%'`);
        expect(banks).toEqual([{ account: `asset.bank.${ownAccount}` }]);
        expect(await settlePair(p)).toEqual({ settled: false, hold: 'source_not_active' });
        expect(await counts(p)).toEqual(ONCE);
        const [out] = await transfersOf(env.orgA, p.sourceCaseId);
        const [into] = await transfersOf(env.orgB, p.renewalCaseId);
        expect([out.direction, into.direction]).toEqual(['out', 'in']);
        expect(into.transfer_id).toBe(out.transfer_id);
        expect(await balanceOf(env.orgB, p.renewalCaseId)).toBe(DEPOSIT);
        const [left] = await read<{ net: string }>(env.orgA, p.sourceCaseId, `SELECT coalesce(sum(credit - debit), 0)::text AS net FROM org.ledger_entries WHERE org_id = $1 AND account = 'liability.deposit.' || $2::text`);
        expect(left.net).toBe('0');
      });

      it('前一手業者讀不到新案件，也讀不到轉出與轉入的紀錄、通知與稽核', async () => {
        const p = await pair({ renewalOrg: env.orgB });
        await env.asOwner((query) => handOver(query, { orgId: env.orgA, caseId: p.sourceCaseId, to: env.orgB }));
        expect(await settlePair(p)).toMatchObject({ settled: true });
        await env.withTx({ kind: 'org', orgId: env.orgA }, async (tx) => {
          const ids = [p.sourceCaseId, p.renewalCaseId];
          for (const table of ['org.deposit_transfers', 'org.ledger_journals', 'org.ledger_entries', 'org.case_events']) {
            expect((await tx.query(`SELECT 1 FROM ${table} WHERE case_id = ANY($1)`, [ids])).rows, table).toEqual([]);
          }
          expect((await tx.query('SELECT 1 FROM org.cases WHERE id = ANY($1)', [ids])).rows).toEqual([]);
          expect((await tx.query('SELECT 1 FROM org.notifications WHERE link_path = $1', [`/cases/${p.renewalCaseId}`])).rows).toEqual([]);
        });
      });

      it('新組織有好幾個收款帳戶：沒有設定預設時不知道記在哪一個，不轉；設定之後轉到預設的那一個', async () => {
        const p = await pair({ renewalOrg: env.orgB });
        await env.asOwner((query) => handOver(query, { orgId: env.orgA, caseId: p.sourceCaseId, to: env.orgB }));
        const chosen = await account(env.orgB);
        expect(await settlePair(p)).toEqual({ settled: false, hold: 'renewal_account_unavailable' });
        expect(await counts(p)).toEqual(NOTHING);
        await inOrg(env.orgB, (tx) => tx.query('UPDATE org.cases SET default_deposit_account_id = $2 WHERE id = $1', [p.renewalCaseId, chosen]));
        expect(await settlePair(p)).toMatchObject({ settled: true, transferred: DEPOSIT });
        const banks = await read<{ account: string }>(env.orgB, p.renewalCaseId, `SELECT account FROM org.ledger_entries WHERE org_id = $1 AND case_id = $2 AND account LIKE 'asset.bank.%'`);
        expect(banks).toEqual([{ account: `asset.bank.${chosen}` }]);
      });
    });

    it('承租人與別的組織讀不到兩件案件的關係：續約連結、移轉編號、結束來源', async () => {
      const p = await pair();
      const tenant = newUlid();
      await env.asOwner(async (query) => {
        await query('INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, $3)', [tenant, `${tenant.toLowerCase()}@example.com`, '測試承租人']);
        await query(`SELECT set_config('app.org_id', $1, true)`, [env.orgA]);
        for (const caseId of [p.sourceCaseId, p.renewalCaseId]) {
          await query(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation) VALUES ($1, $2, $3, $4, 'lessee')`, [newUlid(), env.orgA, caseId, tenant]);
        }
      });
      await settle(p);
      for (const ctx of [{ kind: 'party', partyId: tenant } as const, { kind: 'org', orgId: env.orgB } as const]) {
        await env.withTx(ctx as never, async (tx: OrgTx) => {
          expect((await tx.query('SELECT 1 FROM org.deposit_transfers WHERE case_id IN ($1, $2)', [p.sourceCaseId, p.renewalCaseId])).rows, ctx.kind).toEqual([]);
          expect((await tx.query('SELECT 1 FROM org.case_renewals')).rows, ctx.kind).toEqual([]);
        });
      }
      // 承租人讀得到自己案件的分錄，分錄裡沒有另一件案件的編號，也沒有移轉編號
      const [{ transfer_id }] = await transfersOf(env.orgA, p.sourceCaseId);
      await env.withTx({ kind: 'party', partyId: tenant } as never, async (tx: OrgTx) => {
        const { rows } = await tx.query<{ row: string }>(
          `SELECT row_to_json(j)::text || coalesce((SELECT string_agg(row_to_json(e)::text, '') FROM org.ledger_entries e WHERE e.journal_id = j.id), '') AS row FROM org.ledger_journals j WHERE j.case_id = $1`,
          [p.renewalCaseId],
        );
        expect(rows.length).toBeGreaterThan(0);
        for (const { row } of rows) {
          expect(row).not.toContain(p.sourceCaseId);
          expect(row).not.toContain(transfer_id);
        }
      });
    });
  });
}
