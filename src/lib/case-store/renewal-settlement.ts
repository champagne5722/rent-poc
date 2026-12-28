import { appendAudit } from '../audit';
import { getDepositBalance, listDepositAccounts, listPeriods } from '../case-ledger/reads';
import { taiwanDate } from '../cases';
import { getDepositCollected, getPrepaidBalance, listAllocations, lockDepositLedger, recordDepositTransfer, settleDepositLedger } from '../ledger/receipts';
import { notify } from '../notifications';
import { newUlid } from '../pg/ulid';
import type { OrgTx } from '../pg/with-tx';
import { outstandingAmount } from '../receivables';
import { actForCurrentHandler } from './acting-handler';
import { lockCase } from './case-lock';
import { dispatch } from './dispatch';

// 新約起租日到了：自動結束上一件案件，押金轉入續約案件（#1557，規格 #1553「上一件案件的結束」與「押金轉入」）。
//
// 兩個入口共用同一個函式：
//   每日排程（jobs/timers/renewal-settlement.ts）     起租日當天或漏跑之後
//   續約案件簽完的當下（activation.ts）                簽完時起租日已過（含當天）
//
// 規則：
// - 結束的條件：續約案件生效中、今天不早於新約起租日、上一件案件生效中、上一件沒有到期未收足的租金。
//   上一件在退租中就不處理：屋主已經發起退租，照退租流程走。
// - 全部寫入在同一個交易：押金轉出、上一件結案、台帳結清、押金轉入、通知、稽核。任何一步失敗就全部回滾，帳不會只動一半。
// - 只做一次：先鎖住兩件案件，再讀狀態。第二個執行等第一個提交，看到上一件已結案就停下。唯一鍵是第二道防線。
// - 不符合條件時什麼都不寫，回原因碼。每天都會再看一次，所以收足租金之後的下一次執行就會結束。
// - 上鎖順序：上一件案件（經手紀錄、合約、案件）、續約案件、兩件的押金台帳、稽核鏈。先舊後新，和更正承租人 Email 相同。
// - 兩件案件得在不同組織（ADR-0015 決議 9、#1584 的例外）：各自的資料寫在各自的組織，換組織前先讓延後檢查的限制檢查完。
//   現在的續約連結（org.case_renewals）只連得到同一個組織，所以哪兩件是一對只由 renewalPairOf 與 listDuePairs 回答，連結放寬時改這兩處。

/**
 * 續約時押金怎麼處理。只有這一個設定值，不得另外寫死：
 *   carry_over              沿用：上一件的押金餘額轉入續約案件
 *   return_and_recollect    退還後重收：上一件的押金沒有退完時不結束，退完之後結束，續約案件重新登錄押金
 */
export type RenewalDepositMode = 'carry_over' | 'return_and_recollect';
export const RENEWAL_DEPOSIT_MODE: RenewalDepositMode = 'carry_over';

export const RENEWAL_SETTLED_NOTICE_KIND = 'case.renewal_settled';

/** 一對案件，與它們各自所在的組織。 */
export interface RenewalPair {
  renewalOrgId: string;
  renewalCaseId: string;
  sourceOrgId: string;
  sourceCaseId: string;
}

export type RenewalHold =
  /** 不是續約案件。 */
  | 'not_a_renewal'
  /** 續約案件不是生效中。 */
  | 'renewal_not_active'
  /** 今天早於新約起租日，或沒有起租日。 */
  | 'not_started'
  /** 上一件不是生效中：已結案，或屋主已發起退租。 */
  | 'source_not_active'
  /** 上一件有到期未收足的租金。 */
  | 'rent_outstanding'
  /** 上一件到期之後、新約起租之前有空檔，而這段期間沒有應收期別，不知道租金收足了沒有。 */
  | 'gap_without_receivables'
  /** 設定是退還後重收，而上一件的押金還沒退完。 */
  | 'deposit_not_returned'
  /** 續約案件沒有能收押金的台帳。 */
  | 'renewal_ledger_unavailable';

export type RenewalSettlement =
  | { settled: false; hold: RenewalHold }
  /** transferId：兩邊共用的押金移轉編號。沒有轉入押金時是 null。endedOn：新約起租日。 */
  | { settled: true; sourceCaseId: string; endedOn: string; transferred: number; transferId: string | null };

interface SettleOptions {
  depositMode?: RenewalDepositMode;
}

/** 續約案件和上一件案件是哪一對。只讀目前組織的續約連結。不是續約案件時回 null。 */
export async function renewalPairOf(tx: OrgTx, renewalCaseId: string): Promise<RenewalPair | null> {
  const { rows } = await tx.query<{ org_id: string; source_case_id: string }>(
    `SELECT org_id, source_case_id FROM org.case_renewals WHERE org_id = current_setting('app.org_id', true) AND case_id = $1`,
    [renewalCaseId],
  );
  return rows[0] ? { renewalOrgId: rows[0].org_id, renewalCaseId, sourceOrgId: rows[0].org_id, sourceCaseId: rows[0].source_case_id } : null;
}

/** 起租日已到、兩件都在生效中的每一對。 */
async function listDuePairs(tx: OrgTx, today: string): Promise<RenewalPair[]> {
  const { rows } = await tx.query<{ org_id: string; case_id: string; source_case_id: string }>(
    `SELECT r.org_id, r.case_id, r.source_case_id
       FROM org.case_renewals r
       JOIN org.cases n ON n.org_id = r.org_id AND n.id = r.case_id
       JOIN org.cases s ON s.org_id = r.org_id AND s.id = r.source_case_id
      WHERE r.org_id = current_setting('app.org_id', true) AND n.state = 'active' AND s.state = 'active' AND n.term_start <= $1::date
      ORDER BY n.term_start, r.case_id`,
    [today],
  );
  return rows.map((r) => ({ renewalOrgId: r.org_id, renewalCaseId: r.case_id, sourceOrgId: r.org_id, sourceCaseId: r.source_case_id }));
}

/** 今天能結束上一件的續約案件編號。只讀，不上鎖。today 是台灣日期。 */
export async function listReadyRenewals(tx: OrgTx, today: string): Promise<string[]> {
  const ready: string[] = [];
  for (const pair of await listDuePairs(tx, today)) {
    if ('hold' in (await assess(tx, pair, today, { lock: false, depositMode: RENEWAL_DEPOSIT_MODE }))) continue;
    ready.push(pair.renewalCaseId);
  }
  return ready;
}

/**
 * 在這件案件所在的組織、以它現在的經手方執行 fn，結束後還原（ADR-0122 決議 6）。
 * 換組織前後都先讓延後檢查的限制檢查完：分錄的檢查比對 app.org_id，留到提交時會因為組織不同而失敗。
 */
async function inCaseOrg<T>(tx: OrgTx, orgId: string, caseId: string, fn: () => Promise<T>, options: { act: boolean } = { act: true }): Promise<T> {
  const { rows } = await tx.query<{ org: string; actor: string; actor_case: string }>(
    `SELECT current_setting('app.org_id', true) AS org, coalesce(current_setting('app.actor_org_id', true), '') AS actor, coalesce(current_setting('app.actor_case_id', true), '') AS actor_case`,
  );
  const before = rows[0];
  const switchTo = async (org: string, actor: string, actorCase: string) => {
    if (orgId !== before.org) {
      await tx.query('SET CONSTRAINTS ALL IMMEDIATE');
      await tx.query('SET CONSTRAINTS ALL DEFERRED');
    }
    await tx.query(`SELECT set_config('app.org_id', $1, true), set_config('app.actor_org_id', $2, true), set_config('app.actor_case_id', $3, true)`, [org, actor, actorCase]);
  };
  if (options.act) {
    await switchTo(orgId, '', '');
    await actForCurrentHandler(tx, { kind: 'case', id: caseId });
  } else if (orgId !== before.org) {
    await switchTo(orgId, before.actor, before.actor_case);
  }
  const result = await fn();
  await switchTo(before.org, before.actor, before.actor_case);
  return result;
}

interface CaseRow {
  state: string;
  title: string;
  term_start: string | null;
  term_end: string | null;
}

async function readCase(tx: OrgTx, caseId: string): Promise<CaseRow | null> {
  const { rows } = await tx.query<CaseRow>(
    `SELECT state, title, to_char(term_start, 'YYYY-MM-DD') AS term_start, to_char(term_end, 'YYYY-MM-DD') AS term_end
       FROM org.cases WHERE id = $1 AND org_id = current_setting('app.org_id', true)`,
    [caseId],
  );
  return rows[0] ?? null;
}

interface Ready {
  termStart: string;
  sourceTitle: string;
  /** 轉入的押金在哪些帳戶。加總就是上一件的押金餘額。 */
  accounts: { paymentAccountId: string; amount: number }[];
  /** 上一件曾經收過押金（餘額是 0 時，用來分辨「沒登錄過」與「已經退完」）。 */
  everCollected: boolean;
  /** 上一件還沒抵充的預收租金。 */
  prepaid: number;
}

/** 能不能結束。lock 為 true 時依固定順序鎖住兩件案件與押金台帳，之後讀到的就是提交時的樣子。 */
async function assess(tx: OrgTx, pair: RenewalPair, today: string, { lock, depositMode }: { lock: boolean; depositMode: RenewalDepositMode }): Promise<Ready | { hold: RenewalHold }> {
  const act = { act: lock };
  if (lock) await inCaseOrg(tx, pair.sourceOrgId, pair.sourceCaseId, () => lockCase(tx, pair.sourceCaseId));
  const renewal = await inCaseOrg(
    tx,
    pair.renewalOrgId,
    pair.renewalCaseId,
    async () => {
      if (lock) await lockCase(tx, pair.renewalCaseId);
      return readCase(tx, pair.renewalCaseId);
    },
    act,
  );
  if (renewal?.state !== 'active') return { hold: 'renewal_not_active' };
  const termStart = renewal.term_start;
  if (termStart === null || today < termStart) return { hold: 'not_started' };

  const source = await inCaseOrg(
    tx,
    pair.sourceOrgId,
    pair.sourceCaseId,
    async (): Promise<Ready | { hold: RenewalHold }> => {
      const row = await readCase(tx, pair.sourceCaseId);
      if (row?.state !== 'active') return { hold: 'source_not_active' };
      if (lock) await lockDepositLedger(tx, pair.sourceCaseId);

      const periods = await listPeriods(tx, pair.sourceCaseId);
      const allocations = await listAllocations(tx, pair.sourceCaseId);
      // 到期日當天就算到期。押金與還沒到期的期別不算（規格 #1553）
      if (periods.some((p) => p.dueDate <= today && outstandingAmount(p, allocations) > 0)) return { hold: 'rent_outstanding' };
      // 空檔的應收由 #1558 補上。補上之前系統不知道這段租金收了沒有，結束之後也不能回復，所以先不結束
      const lastCovered = periods.filter((p) => p.state === 'active').reduce((last, p) => (p.periodEnd > last ? p.periodEnd : last), row.term_end ?? '');
      if (row.term_end !== null && dayBefore(termStart) > lastCovered) return { hold: 'gap_without_receivables' };

      const balance = await getDepositBalance(tx, pair.sourceCaseId);
      if (depositMode === 'return_and_recollect' && balance !== 0) return { hold: 'deposit_not_returned' };
      return {
        termStart,
        sourceTitle: row.title,
        accounts: accountsHolding(balance, await listDepositAccounts(tx, pair.sourceCaseId)),
        everCollected: (await getDepositCollected(tx, pair.sourceCaseId)) > 0,
        prepaid: await getPrepaidBalance(tx, pair.sourceCaseId),
      };
    },
    act,
  );
  if ('hold' in source || source.accounts.length === 0) return source;

  const ledger = await inCaseOrg(
    tx,
    pair.renewalOrgId,
    pair.renewalCaseId,
    async () => {
      if (lock) return lockDepositLedger(tx, pair.renewalCaseId);
      return (await tx.query<{ status: string }>('SELECT status FROM org.deposit_ledgers WHERE case_id = $1', [pair.renewalCaseId])).rows[0]?.status ?? null;
    },
    act,
  );
  return ledger === 'open' ? source : { hold: 'renewal_ledger_unavailable' };
}

function dayBefore(date: string): string {
  const day = new Date(`${date}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() - 1);
  return day.toISOString().slice(0, 10);
}

/** 押金餘額分在哪些帳戶。扣抵只減負債、不動帳戶，所以帳戶的合計可能大於餘額，多的部分已經是出租人的錢，不轉。 */
function accountsHolding(balance: number, accounts: { paymentAccountId: string; amount: number }[]): { paymentAccountId: string; amount: number }[] {
  if (balance < 0) throw new Error('上一件案件的押金餘額是負數，不能移轉');
  let left = balance;
  const holding = accounts.flatMap((a) => {
    const amount = Math.min(a.amount, left);
    left -= amount;
    return amount > 0 ? [{ paymentAccountId: a.paymentAccountId, amount }] : [];
  });
  if (left !== 0) throw new Error('上一件案件的押金餘額和收款帳戶的合計對不上，不能移轉');
  return holding;
}

/** 結束上一件案件並轉入押金。tx 的組織脈絡是續約案件所在的組織。now 是處理當下的時間。 */
export async function settleRenewal(tx: OrgTx, renewalCaseId: string, now: Date, options: SettleOptions = {}): Promise<RenewalSettlement> {
  const pair = await renewalPairOf(tx, renewalCaseId);
  return pair ? settleRenewalPair(tx, pair, now, options) : { settled: false, hold: 'not_a_renewal' };
}

/**
 * 同 settleRenewal，由呼叫端給哪兩件案件是一對。兩件案件得在不同組織。
 * 呼叫端必須確認這兩件真的是續約關係：這個函式會換到上一件案件的組織寫入。
 */
export async function settleRenewalPair(tx: OrgTx, pair: RenewalPair, now: Date, options: SettleOptions = {}): Promise<RenewalSettlement> {
  const ready = await assess(tx, pair, taiwanDate(now), { lock: true, depositMode: options.depositMode ?? RENEWAL_DEPOSIT_MODE });
  if ('hold' in ready) return { settled: false, hold: ready.hold };

  const { termStart, accounts } = ready;
  const transferred = accounts.reduce((sum, a) => sum + a.amount, 0);
  const transferId = transferred > 0 ? newUlid() : null;

  await inCaseOrg(tx, pair.sourceOrgId, pair.sourceCaseId, async () => {
    if (transferId) await recordDepositTransfer(tx, { caseId: pair.sourceCaseId, direction: 'out', transferId, accounts, effectiveDate: termStart });
    await settleDepositLedger(tx, pair.sourceCaseId);
    const closed = await dispatch(tx, pair.sourceCaseId, { type: 'renewal_effective', effectiveDate: termStart }, { now });
    if (!closed.ok) throw new Error(`上一件案件 ${pair.sourceCaseId} 不接受因續約結案`);
  });

  await inCaseOrg(tx, pair.renewalOrgId, pair.renewalCaseId, async () => {
    if (transferId) await recordDepositTransfer(tx, { caseId: pair.renewalCaseId, direction: 'in', transferId, accounts, effectiveDate: termStart });
    await notify(tx, { kind: RENEWAL_SETTLED_NOTICE_KIND, ...settledNotice(ready, transferred), linkPath: `/cases/${pair.renewalCaseId}` });
    // payload 只放編號，不放金額：canonical 寫入後刪不掉（ADR-0019 決議 5）
    await appendAudit(tx, {
      action: 'case.renewal_settle',
      object: { type: 'case', id: pair.renewalCaseId },
      payload: { source_case_id: pair.sourceCaseId, case_id: pair.renewalCaseId, transfer_id: transferId },
    });
  });
  return { settled: true, sourceCaseId: pair.sourceCaseId, endedOn: termStart, transferred, transferId };
}

function settledNotice(ready: Ready, transferred: number): { title: string; body: string } {
  const yuan = (n: number) => `${n.toLocaleString('zh-TW')} 元`;
  const deposit =
    transferred > 0
      ? `押金 ${yuan(transferred)}已轉入續約案件。`
      : ready.everCollected
        ? '上一件案件的押金餘額是 0 元，沒有押金轉入。'
        : '上一件案件沒有登錄過押金，沒有押金轉入。已經收過的押金，必須在續約案件登錄。';
  const prepaid = ready.prepaid > 0 ? `上一件案件還有預收租金 ${yuan(ready.prepaid)}，沒有轉入，仍記在上一件案件。` : '';
  return { title: '上一件案件已因續約結束', body: `上一件案件「${ready.sourceTitle}」在 ${ready.termStart} 因續約結束。${deposit}${prepaid}` };
}

/** 在 SAVEPOINT 內執行。失敗時只回滾這一段並記 log：簽完是法律事實，不得因為結束上一件失敗而回滾（ADR-0016 決議 11），每日排程會再試。 */
async function attempt(tx: OrgTx, renewalCaseId: string, fn: () => Promise<unknown>): Promise<void> {
  await tx.query('SAVEPOINT renewal_settlement');
  try {
    await fn();
    await tx.query('RELEASE SAVEPOINT renewal_settlement');
  } catch (error) {
    await tx.query('ROLLBACK TO SAVEPOINT renewal_settlement');
    console.error(`[renewal-settlement] 續約案件 ${renewalCaseId} 簽完時沒能結束上一件，由每日排程再試：${error instanceof Error ? error.message : String(error)}`);
  }
}

/** 合約簽完、寫案件與稽核之前呼叫：先鎖上一件案件。稽核鏈鎖住之後才等案件，會和正在處理上一件的交易互等。不是續約案件時只查一次。 */
export async function lockSourceBeforeActivation(tx: OrgTx, caseId: string): Promise<void> {
  const pair = await renewalPairOf(tx, caseId);
  if (pair) await attempt(tx, caseId, () => inCaseOrg(tx, pair.sourceOrgId, pair.sourceCaseId, () => lockCase(tx, pair.sourceCaseId)));
}

/** 續約案件生效的當下呼叫。起租日還沒到時什麼都不做。 */
export async function settleRenewalOnActivation(tx: OrgTx, caseId: string, processedAt: Date): Promise<void> {
  if ((await renewalPairOf(tx, caseId)) !== null) await attempt(tx, caseId, () => settleRenewal(tx, caseId, processedAt));
}
