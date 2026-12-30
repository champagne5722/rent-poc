import { appendAudit } from '../audit';
import { getDepositBalance, getDepositLedger, listPeriods, locateDeposit, type DepositAccount } from '../case-ledger/reads';
import { taiwanDate } from '../cases';
import { addDays } from '../contracts/renewal-draft';
import { getDepositCollected, getPrepaidBalance, listAllocations, lockDepositLedger, recordDepositTransfer, settleDepositLedger } from '../ledger/receipts';
import { notify } from '../notifications';
import { assertPaymentAccountsInOrg } from '../payment-accounts';
import { newUlid } from '../pg/ulid';
import type { OrgTx } from '../pg/with-tx';
import { outstandingAmount } from '../receivables';
import { actForCurrentHandler } from './acting-handler';
import { lockCase } from './case-lock';
import { dispatch } from './dispatch';
import { pendingTerminationOf, type PendingTerminationReader } from './renewal-pending-termination';

// 新約起租日到了：自動結束上一件案件，押金轉入續約案件（#1557，規格 #1553「上一件案件的結束」與「押金轉入」）。
//
// 兩個入口共用同一個函式：
//   每日排程（jobs/timers/renewal-settlement.ts）     起租日當天或漏跑之後
//   續約案件簽完的當下（activation.ts）                簽完時起租日已過（含當天）
//
// 規則：
// - 結束的條件：續約案件生效中、今天不早於新約起租日、上一件案件生效中、兩件是同一個租賃單位、
//   上一件到新約起租日前一天的每一天都有應收期別而且都收足。上一件在退租中就不處理：屋主已經發起退租，照退租流程走
//   （雙方同意提前終止也是在發起退租時登記，#1786）。
// - 保守的條件，成立時先不結束、押金不動，並通知屋主原因：上一件還有預收租金；續約案件自己走不下去
//   （已在退租中、結算中或已結案，或在起租之前就確定終止）；上一件已有還沒走完的終止。
//   上一件自己也是續約案件、更早的一件還沒結案時也先不結束，但不另外通知：擋住的是更早的那一件，它有自己的通知。
//   「已有終止而案件還在生效中」現在沒有資料，接點在 renewal-pending-termination.ts。
// - 押金在誰的帳戶必須算得出來，而且不在業者的帳戶；續約案件已經登錄過押金時不再轉一次。
//   條件不確定時一律不結束、不轉，由每日排程通知屋主要核對什麼（noticeRenewalHold）。結案與轉押金都不能回復。
// - 全部寫入在同一個交易：押金轉出、上一件結案、台帳結清、押金轉入、通知、稽核。任何一步失敗就全部回滾，帳不會只動一半。
// - 只做一次：先鎖住兩件案件，再讀狀態。第二個執行等第一個提交，看到上一件已結案就停下。唯一鍵是第二道防線。
// - 不符合條件時什麼都不寫，回原因碼。每天都會再看一次，所以收足租金之後的下一次執行就會結束。
// - 上鎖順序：上一件案件（經手紀錄、合約、案件）、上一件的押金台帳、續約案件、續約案件的押金台帳、收款帳戶、稽核鏈。
//   押金台帳在稽核鏈之前，和入帳確認（confirmReceipt）相同。簽完的當下由 lockSourceBeforeActivation 先鎖，因為案件生效就會寫稽核。
// - 兩件案件必須在同一個組織。在不同組織時不處理（cross_org_unsupported）：兩個組織的帳要在同一個交易寫，
//   得在換組織前提前觸發延後的帳務檢查，而正式程式不得改約束的檢查時機（#1793，src/lib/pg/set-constraints.guard.test.ts）。
//   現在的續約連結（org.case_renewals）只連得到同一個組織，正式入口不會遇到。哪兩件是一對只由 renewalPairOf 與 listDuePairs 回答；
//   連結放寬時（#1594）改這兩處，並先決定兩個組織的帳怎麼寫（各自一個交易，或資料庫函式）。assess 裡「不同組織」的分支留到那時候用，現在走不到。

/**
 * 續約時押金怎麼處理。只有這一個設定值，不得另外寫死：
 *   carry_over              沿用：上一件的押金餘額轉入續約案件
 *   return_and_recollect    退還後重收：上一件的押金沒有退完時不結束，退完之後結束，續約案件重新登錄押金
 */
export type RenewalDepositMode = 'carry_over' | 'return_and_recollect';
export const RENEWAL_DEPOSIT_MODE: RenewalDepositMode = 'carry_over';

export const RENEWAL_SETTLED_NOTICE_KIND = 'case.renewal_settled';
export const RENEWAL_HOLD_NOTICE_KIND = 'case.renewal_on_hold';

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
  /** 上一件已有還沒走完的終止，案件還在生效中（接點：renewal-pending-termination.ts）。照終止的流程走，不當成續約結束。 */
  | 'source_termination_pending'
  /** 續約案件自己走不下去：已在退租中、結算中或已結案，或在新約起租日之前就確定終止。押金不得轉進去。 */
  | 'renewal_not_continuing'
  /** 上一件自己也是續約案件，而它的上一件還沒結案。一件一件依序結束，押金才會一路轉過來。 */
  | 'earlier_case_open'
  /** 上一件還有沒抵充的預收租金。結案之後沒有入口能處理。 */
  | 'prepaid_rent_remaining'
  /** 兩件不是同一個租賃單位的租賃案件，或有一件沒有租賃單位。 */
  | 'unit_mismatch'
  /** 上一件有未收足的租金：已到期的，或新約起租日之前的期別（付款日還沒到也算）。 */
  | 'rent_outstanding'
  /** 上一件的租期內有日子沒有應收期別，不知道租金收足了沒有。 */
  | 'receivables_missing'
  /** 上一件到期之後、新約起租之前有空檔，而這段期間沒有應收期別，不知道租金收足了沒有。 */
  | 'gap_without_receivables'
  /** 設定是退還後重收，而上一件的押金還沒退完。 */
  | 'deposit_not_returned'
  /** 上一件還有押金，續約案件也已經登錄過押金：可能是同一筆。 */
  | 'renewal_deposit_exists'
  /** 上一件的押金有一部分在業者的帳戶。 */
  | 'deposit_held_by_manager'
  /** 從分錄看不出押金在哪個帳戶。 */
  | 'deposit_location_unclear'
  /** 續約案件的組織沒有能用的收款帳戶，或不知道是哪一個。 */
  | 'renewal_account_unavailable'
  /** 兩件案件在不同組織。現在不支援：兩個組織的帳不能在同一個交易寫（#1793），等 #1594 決定做法。 */
  | 'cross_org_unsupported'
  /** 續約案件沒有能收押金的台帳。 */
  | 'renewal_ledger_unavailable';

export type RenewalSettlement =
  | { settled: false; hold: RenewalHold }
  /** transferId：兩邊共用的押金移轉編號。沒有轉入押金時是 null。endedOn：新約起租日。 */
  | { settled: true; sourceCaseId: string; endedOn: string; transferred: number; transferId: string | null };

interface SettleOptions {
  depositMode?: RenewalDepositMode;
  /** 只給測試換掉接點。正式入口都不傳，用 renewal-pending-termination.ts 的那一個。 */
  pendingTermination?: PendingTerminationReader;
}

/** 續約案件在這些狀態時，這份續約已經在結束或已經結束。草稿、簽署中與放棄不算：續約還沒成立，上一件照原本的租約走。 */
const RENEWAL_ENDING_STATES = ['move_out', 'settling', 'closed'];

/** 續約案件和上一件案件是哪一對。只讀目前組織的續約連結。不是續約案件時回 null。 */
export async function renewalPairOf(tx: OrgTx, renewalCaseId: string): Promise<RenewalPair | null> {
  const { rows } = await tx.query<{ org_id: string; source_case_id: string }>(
    `SELECT org_id, source_case_id FROM org.case_renewals WHERE org_id = current_setting('app.org_id', true) AND case_id = $1`,
    [renewalCaseId],
  );
  return rows[0] ? { renewalOrgId: rows[0].org_id, renewalCaseId, sourceOrgId: rows[0].org_id, sourceCaseId: rows[0].source_case_id } : null;
}

/** 起租日已到、上一件還在生效中的每一對。續約案件是生效中，或已經在結束（要通知屋主押金沒有轉）。 */
async function listDuePairs(tx: OrgTx, today: string): Promise<RenewalPair[]> {
  const { rows } = await tx.query<{ org_id: string; case_id: string; source_case_id: string }>(
    `SELECT r.org_id, r.case_id, r.source_case_id
       FROM org.case_renewals r
       JOIN org.cases n ON n.org_id = r.org_id AND n.id = r.case_id
       JOIN org.cases s ON s.org_id = r.org_id AND s.id = r.source_case_id
      WHERE r.org_id = current_setting('app.org_id', true) AND (n.state = 'active' OR n.state = ANY($2::text[])) AND s.state = 'active' AND n.term_start <= $1::date
      ORDER BY n.term_start, r.case_id`,
    [today, RENEWAL_ENDING_STATES],
  );
  return rows.map((r) => ({ renewalOrgId: r.org_id, renewalCaseId: r.case_id, sourceOrgId: r.org_id, sourceCaseId: r.source_case_id }));
}

/** 起租日已到、上一件還在生效中的續約案件，與現在不能結束的原因（能結束時是 null）。只讀，不上鎖。today 是台灣日期。 */
export async function listStartedRenewals(tx: OrgTx, today: string): Promise<{ caseId: string; hold: RenewalHold | null }[]> {
  const started: { caseId: string; hold: RenewalHold | null }[] = [];
  for (const pair of await listDuePairs(tx, today)) {
    const result = await assess(tx, pair, today, { lock: false, depositMode: RENEWAL_DEPOSIT_MODE, pendingTermination: pendingTerminationOf });
    started.push({ caseId: pair.renewalCaseId, hold: 'hold' in result ? result.hold : null });
  }
  return started;
}

/**
 * 在這件案件所在的組織、以它現在的經手方執行 fn，結束後還原（ADR-0122 決議 6）。
 * 呼叫端已經確認兩件案件在同一個組織，這裡換的只有經手方；不提前觸發延後的帳務檢查（#1793）。
 */
async function inCaseOrg<T>(tx: OrgTx, orgId: string, caseId: string, fn: () => Promise<T>, options: { act: boolean } = { act: true }): Promise<T> {
  const { rows } = await tx.query<{ org: string; actor: string; actor_case: string }>(
    `SELECT current_setting('app.org_id', true) AS org, coalesce(current_setting('app.actor_org_id', true), '') AS actor, coalesce(current_setting('app.actor_case_id', true), '') AS actor_case`,
  );
  const before = rows[0];
  const switchTo = async (org: string, actor: string, actorCase: string) => {
    await tx.query(`SELECT set_config('app.org_id', $1, true), set_config('app.actor_org_id', $2, true), set_config('app.actor_case_id', $3, true)`, [org, actor, actorCase]);
  };
  if (options.act) {
    await switchTo(orgId, '', '');
    await actForCurrentHandler(tx, { kind: 'case', id: caseId });
  } else if (orgId !== before.org) {
    await switchTo(orgId, before.actor, before.actor_case);
  }
  let result: T;
  try {
    result = await fn();
  } catch (error) {
    // 呼叫端得接住錯誤再用同一個交易：組織一定要還原。資料庫錯誤之後交易已中止，還原會再失敗，不蓋掉原本的錯誤
    await switchTo(before.org, before.actor, before.actor_case).catch(() => undefined);
    throw error;
  }
  await switchTo(before.org, before.actor, before.actor_case);
  return result;
}

interface CaseRow {
  state: string;
  title: string;
  case_kind: string;
  rental_unit_id: string | null;
  term_start: string | null;
  term_end: string | null;
}

async function readCase(tx: OrgTx, caseId: string): Promise<CaseRow | null> {
  const { rows } = await tx.query<CaseRow>(
    `SELECT state, title, case_kind, rental_unit_id, to_char(term_start, 'YYYY-MM-DD') AS term_start, to_char(term_end, 'YYYY-MM-DD') AS term_end
       FROM org.cases WHERE id = $1 AND org_id = current_setting('app.org_id', true)`,
    [caseId],
  );
  return rows[0] ?? null;
}

/** 上一件案件那一側的事實。 */
interface SourceFacts {
  title: string;
  /** 押金在哪些帳戶。加總就是上一件的押金餘額。 */
  accounts: DepositAccount[];
  /** 上一件曾經收過押金（餘額是 0 時，用來分辨「沒登錄過」與「已經退完」）。 */
  everCollected: boolean;
}

interface Ready {
  termStart: string;
  source: SourceFacts;
  /** 續約案件那一側記在哪些帳戶。同一個組織時和上一件相同，不同組織時是續約案件那個組織自己的帳戶。 */
  renewalAccounts: DepositAccount[];
  /** 續約案件已經登錄過押金。 */
  renewalCollected: boolean;
  /** 續約契約約定的押金。沒有台帳時是 null。 */
  renewalExpected: number | null;
  /** 不同組織時，押金改記到的帳戶名稱。 */
  movedToAccount: string | null;
}

type Held = { hold: RenewalHold };
const isHeld = (value: object): value is Held => 'hold' in value;

/**
 * 能不能結束。lock 為 true 時鎖住續約案件與它的押金台帳，之後讀到的就是提交時的樣子；
 * 上一件案件與它的押金台帳由呼叫端（settleRenewalPair）先鎖，所以兩件之間固定先上一件。
 */
async function assess(
  tx: OrgTx,
  pair: RenewalPair,
  today: string,
  { lock, depositMode, pendingTermination }: { lock: boolean; depositMode: RenewalDepositMode; pendingTermination: PendingTerminationReader },
): Promise<Ready | Held> {
  // <T,> 的逗號是給上鎖順序的守門看的：它把每個檔當成 TSX 解析，<T>( 會被當成標籤，之後的函式就分不開
  if (pair.sourceOrgId !== pair.renewalOrgId) return { hold: 'cross_org_unsupported' };
  const inSource = <T,>(fn: () => Promise<T>) => inCaseOrg(tx, pair.sourceOrgId, pair.sourceCaseId, fn, { act: lock });
  const inRenewal = <T,>(fn: () => Promise<T>) => inCaseOrg(tx, pair.renewalOrgId, pair.renewalCaseId, fn, { act: lock });
  const renewal = await inRenewal(async () => {
    if (lock) await lockCase(tx, pair.renewalCaseId);
    const row = await readCase(tx, pair.renewalCaseId);
    return row && { ...row, terminatesOn: (await pendingTermination(tx, pair.renewalCaseId))?.terminationDate ?? null };
  });
  if (!renewal || (renewal.state !== 'active' && !RENEWAL_ENDING_STATES.includes(renewal.state))) return { hold: 'renewal_not_active' };
  const termStart = renewal.term_start;
  if (termStart === null || today < termStart) return { hold: 'not_started' };

  const source = await inSource(async (): Promise<SourceFacts | Held> => {
    const row = await readCase(tx, pair.sourceCaseId);
    if (row?.state !== 'active') return { hold: 'source_not_active' };
    if (await pendingTermination(tx, pair.sourceCaseId)) return { hold: 'source_termination_pending' };
    if (renewal.state !== 'active' || (renewal.terminatesOn !== null && renewal.terminatesOn < termStart)) return { hold: 'renewal_not_continuing' };
    if (await earlierCaseOpen(tx, pair.sourceCaseId)) return { hold: 'earlier_case_open' };
    if (row.case_kind !== 'lease' || renewal.case_kind !== 'lease' || row.rental_unit_id === null || row.rental_unit_id !== renewal.rental_unit_id) return { hold: 'unit_mismatch' };
    const rent = await rentHold(tx, pair.sourceCaseId, row, termStart, today);
    if (rent) return { hold: rent };
    if ((await getPrepaidBalance(tx, pair.sourceCaseId)) !== 0) return { hold: 'prepaid_rent_remaining' };

    const balance = await getDepositBalance(tx, pair.sourceCaseId);
    if (depositMode === 'return_and_recollect' && balance !== 0) return { hold: 'deposit_not_returned' };
    const accounts = await holdingAccounts(tx, pair.sourceCaseId, balance);
    if (!Array.isArray(accounts)) return accounts;
    return {
      title: row.title,
      accounts,
      everCollected: (await getDepositCollected(tx, pair.sourceCaseId)) > 0,
    };
  });
  if (isHeld(source)) return source;

  return inRenewal(async (): Promise<Ready | Held> => {
    if (lock) await lockDepositLedger(tx, pair.renewalCaseId);
    const ledger = await getDepositLedger(tx, pair.renewalCaseId);
    const ready: Ready = {
      termStart,
      source,
      renewalAccounts: [],
      renewalCollected: (await getDepositCollected(tx, pair.renewalCaseId)) > 0,
      renewalExpected: ledger?.expectedAmount ?? null,
      movedToAccount: null,
    };
    if (source.accounts.length === 0) return ready;
    if (ledger?.status !== 'open') return { hold: 'renewal_ledger_unavailable' };
    if (ready.renewalCollected) return { hold: 'renewal_deposit_exists' };
    if (pair.sourceOrgId === pair.renewalOrgId) {
      // 押金留在原本的帳戶。這件案件不能用那個帳戶時（換手之後），資料庫會擋下分錄
      const { rows } = await tx.query<{ usable: boolean }>('SELECT org.account_usable_for_case(a, $2) AS usable FROM unnest($1::text[]) AS a', [source.accounts.map((a) => a.paymentAccountId), pair.renewalCaseId]);
      return rows.every((r) => r.usable) ? { ...ready, renewalAccounts: source.accounts } : { hold: 'renewal_account_unavailable' };
    }
    // 不同組織：上一件組織的帳戶編號不得寫進這個組織，押金改記到這個組織自己的帳戶（ADR-0015 決議 9）。
    // 現在走不到：不同組織在最前面就擋下（cross_org_unsupported）。留給 #1594。
    const own = await ownDepositAccount(tx, pair.renewalCaseId, lock);
    if (!own) return { hold: 'renewal_account_unavailable' };
    return { ...ready, renewalAccounts: [{ paymentAccountId: own.id, amount: totalOf(source.accounts) }], movedToAccount: own.name };
  });
}

/** 這件案件自己也是續約案件，而它的上一件還沒結案。 */
async function earlierCaseOpen(tx: OrgTx, caseId: string): Promise<boolean> {
  const earlier = await renewalPairOf(tx, caseId);
  if (!earlier) return false;
  return inCaseOrg(tx, earlier.sourceOrgId, earlier.sourceCaseId, async () => (await readCase(tx, earlier.sourceCaseId))?.state !== 'closed', { act: false });
}

/** 鎖住上一件案件與它的押金台帳。 */
async function lockSource(tx: OrgTx, pair: RenewalPair): Promise<void> {
  await inCaseOrg(tx, pair.sourceOrgId, pair.sourceCaseId, async () => {
    await lockCase(tx, pair.sourceCaseId);
    await lockDepositLedger(tx, pair.sourceCaseId);
  });
}

const totalOf = (accounts: DepositAccount[]) => accounts.reduce((sum, a) => sum + a.amount, 0);

/** 上一件的租金有沒有不能結束的原因。押金與新約起租日之後才開始、還沒到期的期別不算（規格 #1553）。 */
async function rentHold(tx: OrgTx, caseId: string, row: CaseRow, termStart: string, today: string): Promise<RenewalHold | null> {
  const periods = await listPeriods(tx, caseId);
  const allocations = await listAllocations(tx, caseId);
  // 到期日當天就算到期。已經住完、付款日還沒到的期別也算：結束之後就沒有人追這一期
  if (periods.some((p) => (p.dueDate <= today || p.periodStart < termStart) && outstandingAmount(p, allocations) > 0)) return 'rent_outstanding';
  // 從上一件的起日到新約起租日前一天，每一天都必須有應收期別。沒有的那幾天，系統不知道租金收了沒有
  if (row.term_start === null || row.term_end === null) return 'receivables_missing';
  let uncovered = row.term_start;
  for (const p of periods.filter((p) => p.state === 'active').sort((a, b) => (a.periodStart < b.periodStart ? -1 : 1))) {
    if (p.periodStart > uncovered) break;
    if (p.periodEnd >= uncovered) uncovered = addDays(p.periodEnd, 1);
  }
  if (uncovered >= termStart) return null;
  // 租期內缺期別是契約缺欄位；租期之後的空檔由 #1558 補應收
  return uncovered <= row.term_end ? 'receivables_missing' : 'gap_without_receivables';
}

/** 押金餘額在哪些帳戶。看不出來、或有一部分在業者的帳戶時回原因。 */
async function holdingAccounts(tx: OrgTx, caseId: string, balance: number): Promise<DepositAccount[] | Held> {
  if (balance === 0) return [];
  const { accounts, certain } = await locateDeposit(tx, caseId);
  const total = totalOf(accounts);
  if (accounts.length > 0) {
    const { rows } = await tx.query<{ holder_kind: string }>('SELECT holder_kind FROM org.payment_accounts WHERE id = ANY($1::text[])', [accounts.map((a) => a.paymentAccountId)]);
    if (rows.some((r) => r.holder_kind === 'manager')) return { hold: 'deposit_held_by_manager' };
    if (rows.length !== accounts.length) return { hold: 'deposit_location_unclear' };
  }
  if (!certain || balance < 0 || total < balance) return { hold: 'deposit_location_unclear' };
  if (total === balance) return accounts;
  // 扣抵只減負債、不動帳戶，所以帳戶的合計大於餘額，多的部分已經是出租人的錢。只有一個帳戶時不轉那一部分；有好幾個時看不出扣哪一個
  return accounts.length === 1 ? [{ ...accounts[0], amount: balance }] : { hold: 'deposit_location_unclear' };
}

/** 續約案件的組織自己的收款帳戶：案件預設的押金帳戶，沒有設定時取唯一能用的那一個。業者持有的不算。 */
async function ownDepositAccount(tx: OrgTx, caseId: string, lock: boolean): Promise<{ id: string; name: string } | null> {
  const { rows } = await tx.query<{ id: string; name: string; is_default: boolean }>(
    `SELECT a.id, a.name, a.id IS NOT DISTINCT FROM k.default_deposit_account_id AS is_default
       FROM org.cases k JOIN org.payment_accounts a ON a.org_id = k.org_id
      WHERE k.id = $1 AND k.org_id = current_setting('app.org_id', true) AND a.deactivated_at IS NULL AND a.holder_kind <> 'manager'
        AND org.account_usable_for_case(a.id, k.id)`,
    [caseId],
  );
  const own = rows.find((r) => r.is_default) ?? (rows.length === 1 ? rows[0] : null);
  if (!own) return null;
  return !lock || (await assertPaymentAccountsInOrg(tx, [own.id], { caseId })).ok ? { id: own.id, name: own.name } : null;
}

/** 結束上一件案件並轉入押金。tx 的組織脈絡是續約案件所在的組織。now 是處理當下的時間。 */
export async function settleRenewal(tx: OrgTx, renewalCaseId: string, now: Date, options: SettleOptions = {}): Promise<RenewalSettlement> {
  const pair = await renewalPairOf(tx, renewalCaseId);
  return pair ? settleRenewalPair(tx, pair, now, options) : { settled: false, hold: 'not_a_renewal' };
}

/**
 * 同 settleRenewal，由呼叫端給哪兩件案件是一對。呼叫端必須確認這兩件真的是續約關係。
 * 兩件在不同組織時不處理，什麼都不鎖、不寫（cross_org_unsupported，見檔頭）。
 */
export async function settleRenewalPair(tx: OrgTx, pair: RenewalPair, now: Date, options: SettleOptions = {}): Promise<RenewalSettlement> {
  if (pair.sourceOrgId !== pair.renewalOrgId) return { settled: false, hold: 'cross_org_unsupported' };
  // 先鎖上一件案件，再鎖它的押金台帳，之後才判斷與寫帳（鎖的順序見 src/lib/ledger/README.md，由 lock-order.guard.test.ts 守）。
  // 寫在這個函式裡而不是包進別的函式：守門掃原始碼，要在寫分錄的同一個函式看得到 lockCase。
  await inCaseOrg(tx, pair.sourceOrgId, pair.sourceCaseId, async () => {
    await lockCase(tx, pair.sourceCaseId);
    await lockDepositLedger(tx, pair.sourceCaseId);
  });
  const ready = await assess(tx, pair, taiwanDate(now), {
    lock: true,
    depositMode: options.depositMode ?? RENEWAL_DEPOSIT_MODE,
    pendingTermination: options.pendingTermination ?? pendingTerminationOf,
  });
  if ('hold' in ready) return { settled: false, hold: ready.hold };

  const { termStart } = ready;
  const transferred = totalOf(ready.source.accounts);
  const transferId = transferred > 0 ? newUlid() : null;

  await inCaseOrg(tx, pair.sourceOrgId, pair.sourceCaseId, async () => {
    if (transferId) await recordDepositTransfer(tx, { caseId: pair.sourceCaseId, direction: 'out', transferId, accounts: ready.source.accounts, effectiveDate: termStart });
    await settleDepositLedger(tx, pair.sourceCaseId);
    const closed = await dispatch(tx, pair.sourceCaseId, { type: 'renewal_effective', effectiveDate: termStart }, { now });
    if (!closed.ok) throw new Error(`上一件案件 ${pair.sourceCaseId} 不接受因續約結案`);
  });

  await inCaseOrg(tx, pair.renewalOrgId, pair.renewalCaseId, async () => {
    if (transferId) await recordDepositTransfer(tx, { caseId: pair.renewalCaseId, direction: 'in', transferId, accounts: ready.renewalAccounts, effectiveDate: termStart });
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

const yuan = (n: number) => `${n.toLocaleString('zh-TW')} 元`;

function settledNotice(ready: Ready, transferred: number): { title: string; body: string } {
  const { source } = ready;
  return { title: '上一件案件已因續約結束', body: `上一件案件「${source.title}」在 ${ready.termStart} 因續約結束。${depositNote(ready, transferred)}` };
}

function depositNote(ready: Ready, transferred: number): string {
  if (transferred > 0) {
    const account = ready.movedToAccount ? `押金記在收款帳戶「${ready.movedToAccount}」，請核對款項確實在這個帳戶。` : '';
    return `押金 ${yuan(transferred)}已轉入續約案件。${account}`;
  }
  if (ready.renewalCollected) return '上一件案件沒有押金餘額，沒有押金轉入。續約案件已經登錄的押金不變。';
  if (ready.source.everCollected) return '上一件案件的押金餘額是 0 元，沒有押金轉入。';
  if (ready.renewalExpected === 0) return '上一件案件沒有登錄過押金，續約契約也沒有約定押金。';
  return '上一件案件沒有登錄過押金，沒有押金轉入。已經收過的押金，必須在續約案件登錄。';
}

/**
 * 不能結束時請屋主核對什麼。沒有列的原因是正常的等待或已經處理完，不通知
 * （earlier_case_open 也不通知：擋住的是更早的那一件，那一件有自己的通知）。
 * stuck：系統裡沒有能排除的入口，等下去不會好，屋主必須動手。next：這個原因自己的下一步，沒有時用共用的那一句。
 */
const HOLD_NOTICES: Partial<Record<RenewalHold, { check: string; stuck?: true; next?: string }>> = {
  source_termination_pending: { check: '上一件案件已登記終止，不會當成續約結束。請照退租流程處理，並核對這份續約還要不要。', stuck: true },
  renewal_not_continuing: {
    check: '續約案件已在退租中或已結束，或在新約起租日之前就確定終止，這份續約走不下去，所以押金留在上一件案件。請核對承租人是不是要搬走。',
    stuck: true,
    next: '這種情況系統不會自己恢復。承租人要搬走時，請在上一件案件發起退租，走完結案；續約案件還在退租中而且要繼續時，取消它的退租之後，系統會照一般的條件處理。',
  },
  unit_mismatch: { check: '兩件案件的租賃單位不同，或有一件沒有租賃單位。請核對續約案件是不是同一間房子。', stuck: true },
  rent_outstanding: { check: '上一件案件還有沒收足的租金。請核對並登錄收到的租金，收足之後系統會自動結束上一件案件。' },
  prepaid_rent_remaining: { check: '結案之後這筆錢沒有地方能處理，所以先不結束，押金也先不轉。請和承租人核對這筆錢要退還還是抵租金。', stuck: true },
  receivables_missing: { check: '上一件案件的租期內有應收期別沒有建立，系統不知道租金收足了沒有。請自己核對上一件案件的租金收足了沒有。', stuck: true },
  gap_without_receivables: { check: '上一件案件到期之後、新約起租之前有空檔，這段期間沒有應收期別。請自己核對這段期間的租金收了沒有。', stuck: true },
  renewal_deposit_exists: { check: '上一件案件還有押金，續約案件也已經登錄過押金。請核對是不是同一筆押金登錄了兩次，押金不要再登錄一次。', stuck: true },
  deposit_held_by_manager: { check: '上一件案件的押金有一部分還在業者的收款帳戶。請核對業者是否已經把押金交付給出租人。' },
  deposit_location_unclear: { check: '從上一件案件的紀錄看不出押金現在在哪個收款帳戶。請核對押金的收取、交付、退還與扣抵。', stuck: true },
  renewal_account_unavailable: { check: '續約案件沒有能記押金的收款帳戶，或有好幾個而沒有設定預設的押金帳戶。請登錄收款帳戶並設為續約案件預設的押金帳戶。' },
  renewal_ledger_unavailable: { check: '續約案件的押金已經結清，不能再轉入。請核對續約案件的押金。', stuck: true },
  deposit_not_returned: { check: '上一件案件的押金還沒退完。退完之後系統會自動結束上一件案件。' },
};

/** 這個原因要不要通知屋主核對。 */
export const needsOwnerCheck = (hold: RenewalHold): boolean => HOLD_NOTICES[hold] !== undefined;

/** 通知屋主：上一件案件沒有自動結束，要核對什麼。只寫通知，不改案件與帳。同一個原因只通知一次由計時器的冪等鍵負責。 */
export async function noticeRenewalHold(tx: OrgTx, renewalCaseId: string, hold: RenewalHold): Promise<void> {
  const notice = HOLD_NOTICES[hold];
  if (!notice) return;
  await actForCurrentHandler(tx, { kind: 'case', id: renewalCaseId });
  const pair = hold === 'prepaid_rent_remaining' ? await renewalPairOf(tx, renewalCaseId) : null;
  const amount = pair ? `上一件案件還有預收租金 ${yuan(await inCaseOrg(tx, pair.sourceOrgId, pair.sourceCaseId, () => getPrepaidBalance(tx, pair.sourceCaseId)))}。` : '';
  const next = notice.next ?? (notice.stuck ? '這種情況系統不會自己恢復。核對之後，請在上一件案件發起退租，走完結案。' : '不想等系統處理時，得在上一件案件發起退租。');
  await notify(tx, {
    kind: RENEWAL_HOLD_NOTICE_KIND,
    title: '續約已起租，上一件案件還沒結束',
    body: `系統沒有結束上一件案件，也沒有轉入押金。${amount}${notice.check}${next}`,
    linkPath: `/cases/${renewalCaseId}`,
  });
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

/**
 * 合約或文件簽完、寫案件與稽核之前呼叫：先鎖上一件案件與它的押金台帳。
 * 案件生效會鎖稽核鏈；之後才等案件或押金台帳，會和正在登錄上一件入帳的交易互等（它先鎖案件與押金台帳，再等稽核鏈）。
 * 不是續約案件時只查一次。跨組織的續約連結開放時（#1594），續約案件那個組織的收款帳戶也要在這裡先鎖。
 */
export async function lockSourceBeforeActivation(tx: OrgTx, caseId: string): Promise<void> {
  const pair = await renewalPairOf(tx, caseId);
  if (pair) await attempt(tx, caseId, () => lockSource(tx, pair));
}

/** 續約案件生效的當下呼叫。起租日還沒到時什麼都不做。 */
export async function settleRenewalOnActivation(tx: OrgTx, caseId: string, processedAt: Date): Promise<void> {
  if ((await renewalPairOf(tx, caseId)) !== null) await attempt(tx, caseId, () => settleRenewal(tx, caseId, processedAt));
}
