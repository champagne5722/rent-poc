import type { OrgTx } from '../pg/with-tx';
import type { DepositLedger, DepositLedgerStatus, PeriodRecord } from './types';

// 押金台帳、押金餘額與應收期別的讀取（MIL-123）。查詢靠 RLS 篩選：主辦組織讀得到全部，
// 案件成員只讀得到 migration 0060_ledger 開放的關係（見 src/lib/pg/rls-cases/ledger.ts）。
// 金額欄位是 bigint，驅動可能回字串，一律轉 text 再轉 number 並檢查安全整數。

export function toMoney(value: string | number | bigint): number {
  const n = Number(value);
  if (!Number.isSafeInteger(n)) throw new RangeError(`金額超出安全整數範圍：${String(value)}`);
  return n;
}

interface LedgerRow {
  id: string;
  case_id: string;
  expected_amount: string;
  status: DepositLedgerStatus;
  created_at: Date;
}

/** 案件的押金台帳。案件還沒全員完成、或看不到這個案件時回 null。 */
export async function getDepositLedger(tx: OrgTx, caseId: string): Promise<DepositLedger | null> {
  const { rows } = await tx.query<LedgerRow>(
    `SELECT id, case_id, expected_amount::text AS expected_amount, status, created_at
       FROM org.deposit_ledgers WHERE case_id = $1`,
    [caseId],
  );
  const row = rows[0];
  if (!row) return null;
  return {
    id: row.id,
    caseId: row.case_id,
    expectedAmount: toMoney(row.expected_amount),
    status: row.status,
    createdAt: row.created_at.toISOString(),
  };
}

/**
 * 案件的押金餘額：`liability.deposit.{case}` 的貸方減借方，由 view org.deposit_balances 加總（ADR-0015 決議 6）。
 * 還沒有任何押金分錄時是 0。view 是 security_invoker，所以呼叫者讀不到的分錄不計入。
 */
export async function getDepositBalance(tx: OrgTx, caseId: string): Promise<number> {
  const { rows } = await tx.query<{ balance: string }>(
    `SELECT balance::text AS balance FROM org.deposit_balances WHERE case_id = $1`,
    [caseId],
  );
  return rows[0] ? toMoney(rows[0].balance) : 0;
}

export interface DepositAccount {
  paymentAccountId: string;
  amount: number;
}

interface BankLine {
  journal_id: string;
  id: string;
  amount: string;
  /** 這筆分錄的押金科目，貸方減借方。沒有押金科目時是 null。 */
  deposit: string | null;
  banks: number;
  /** 只在收款帳戶之間移動（代收交付、換收款帳戶），而且沒有被沖銷。 */
  moved: boolean;
}

/**
 * 押金現在在哪些收款帳戶、各多少：收取與轉入，減返還與轉出，再加上帳戶之間的交付（代收交付 funds_handed_over）。
 * 扣抵沒有動到帳戶，所以合計可能大於押金餘額。
 *
 * 一筆分錄只有一個帳戶時取押金科目的金額（同一筆入帳得含租金），有好幾個帳戶時（續約轉入）取各帳戶自己的金額。
 * 交付的分錄沒有寫交付的是押金還是租金，所以由帳戶收過什麼推：
 * - 交出的帳戶只收過押金：交付的就是押金。
 * - 交出的帳戶把押金和其他款項全部交出：押金全部跟著走。
 * - 其他情況看不出來，certain 是 false，那個帳戶的押金當成還留在原處。會動到錢的呼叫端必須停下。
 */
export async function locateDeposit(tx: OrgTx, caseId: string): Promise<{ accounts: DepositAccount[]; certain: boolean }> {
  const { rows } = await tx.query<BankLine>(
    `SELECT b.journal_id, substr(b.account, length('asset.bank.') + 1) AS id, (b.debit - b.credit)::text AS amount,
            j.deposit::text AS deposit, j.banks::int AS banks,
            j.banks = j.lines AND h.reverses_journal_id IS NULL
              AND NOT EXISTS (SELECT 1 FROM org.ledger_journals r WHERE r.org_id = h.org_id AND r.reverses_journal_id = h.id) AS moved
       FROM org.ledger_entries b
       JOIN org.ledger_journals h ON h.org_id = b.org_id AND h.id = b.journal_id
       JOIN (SELECT e.org_id, e.journal_id, count(*) AS lines, count(*) FILTER (WHERE e.account LIKE 'asset.bank.%') AS banks,
                    sum(e.credit - e.debit) FILTER (WHERE e.account = 'liability.deposit.' || $1) AS deposit
               FROM org.ledger_entries e WHERE e.case_id = $1 GROUP BY 1, 2) j
         ON j.org_id = b.org_id AND j.journal_id = b.journal_id
      WHERE b.case_id = $1 AND b.account LIKE 'asset.bank.%'
      ORDER BY b.journal_id`,
    [caseId],
  );
  // deposit：收進這個帳戶的押金淨額。other：其他款項淨額。given、taken：交付出去與收到的
  const accounts = new Map<string, { deposit: number; other: number; given: number; taken: number }>();
  for (const row of rows) {
    const account = accounts.get(row.id) ?? { deposit: 0, other: 0, given: 0, taken: 0 };
    accounts.set(row.id, account);
    const amount = toMoney(row.amount);
    if (row.deposit !== null) {
      const deposit = row.banks === 1 ? toMoney(row.deposit) : amount;
      account.deposit += deposit;
      account.other += amount - deposit;
    } else if (!row.moved) account.other += amount;
    else if (amount < 0) account.given -= amount;
    else account.taken += amount;
  }

  let certain = true;
  let moved = 0;
  let given = 0;
  const all = [...accounts.values()];
  for (const account of all) {
    given += account.given;
    // 收到又交出：不知道交出的是哪一筆
    if (account.given > 0 && account.taken > 0) certain = false;
    if (account.given === 0 || account.deposit <= 0) continue;
    if (account.other <= 0 && account.given <= account.deposit) moved += account.given;
    else if (account.given === account.deposit + account.other) moved += account.deposit;
    else certain = false;
  }
  const takers = all.filter((account) => account.taken > 0);
  // 交給好幾個帳戶時，只有交付的全部是押金才知道各拿到多少
  if (moved > 0 && takers.length > 1 && moved !== given) certain = false;
  if (certain && moved > 0) {
    for (const account of all) if (account.given > 0 && account.deposit > 0) account.deposit -= Math.min(account.given, account.deposit);
    for (const account of takers) account.deposit += takers.length === 1 ? moved : account.taken;
  }
  return {
    accounts: [...accounts]
      .filter(([, account]) => account.deposit > 0)
      .map(([paymentAccountId, account]) => ({ paymentAccountId, amount: account.deposit }))
      .sort((a, b) => (a.paymentAccountId < b.paymentAccountId ? -1 : 1)),
    certain,
  };
}

/** 同 locateDeposit，只回帳戶與金額。給只顯示、不動錢的呼叫端。 */
export async function listDepositAccounts(tx: OrgTx, caseId: string): Promise<DepositAccount[]> {
  return (await locateDeposit(tx, caseId)).accounts;
}

interface PeriodRow {
  id: string;
  case_id: string;
  period_key: string;
  period_start: string;
  period_end: string;
  due_date: string;
  amount: string;
  state: PeriodRecord['state'];
  overdue_at: Date | null;
}

/** 案件的全部應收期別，依期別鍵由舊到新。 */
export async function listPeriods(tx: OrgTx, caseId: string): Promise<PeriodRecord[]> {
  const { rows } = await tx.query<PeriodRow>(
    `SELECT id, case_id, period_key, to_char(period_start, 'YYYY-MM-DD') AS period_start,
            to_char(period_end, 'YYYY-MM-DD') AS period_end, to_char(due_date, 'YYYY-MM-DD') AS due_date,
            amount::text AS amount, state, overdue_at
       FROM org.receivable_periods WHERE case_id = $1 ORDER BY period_key`,
    [caseId],
  );
  return rows.map((row) => ({
    id: row.id,
    caseId: row.case_id,
    periodKey: row.period_key,
    periodStart: row.period_start,
    periodEnd: row.period_end,
    dueDate: row.due_date,
    amount: toMoney(row.amount),
    kind: 'rent',
    state: row.state,
    overdueAt: row.overdue_at ? row.overdue_at.toISOString() : null,
  }));
}
