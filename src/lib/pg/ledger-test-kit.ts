import type { PGliteInterface } from '@electric-sql/pglite';
import { appendAudit } from '../audit';
import type { LeaseTerms } from '../case-ledger';
import { registerPaymentAccount } from '../payment-accounts';
import { openSignedCaseLedger } from './signed-contract-test-kit';
import { asRole } from './test-harness';
import { seedOrgMember } from './test-parties';
import { newUlid } from './ulid';
import type { OrgTx, WithTx } from './with-tx';

// 帳務測試共用的資料準備（#1721、#1781、#1784）。只給測試用：直接寫表把案件放到指定的狀態，不走案件的狀態機。
// 期別固定三期：2026-11、2026-12、2027-01 各 30000，到期日每月 5 日，押金約定 60000。

export const LEDGER_TEST_TERMS: LeaseTerms = { deposit: 60000, startDate: '2026-11-01', endDate: '2027-01-31', payDay: 5, rent: 30000 };

export interface LedgerTestOrg {
  orgId: string;
  /** 組織的成員，也是收款帳戶的持有人與入帳的登錄者。 */
  partyId: string;
  /** 出租人持有的銀行帳戶。 */
  accountId: string;
}

/** 建一個組織、一位成員與一個出租人持有的收款帳戶。db 是 PGlite 的連線（要用 app_owner 寫 control.orgs）。 */
export async function seedLedgerOrg(db: PGliteInterface, withTx: WithTx): Promise<LedgerTestOrg> {
  const orgId = newUlid();
  await asRole(db, 'app_owner', async () => {
    await db.query(`INSERT INTO control.orgs (id, name) VALUES ($1, '帳務測試組織')`, [orgId]);
  });
  return { orgId, ...(await seedLedgerMember(withTx, orgId)) };
}

/** 組織已存在時，只建成員與收款帳戶（真實 PostgreSQL 的測試用管理連線建組織）。 */
export async function seedLedgerMember(withTx: WithTx, orgId: string): Promise<{ partyId: string; accountId: string }> {
  const partyId = await seedOrgMember(withTx, orgId);
  const registered = await withTx({ kind: 'org', orgId }, (tx) =>
    registerPaymentAccount(tx, { name: '出租人的帳戶', holderKind: 'lessor', holderName: '某人', method: 'bank', bankCode: '812', accountLast4: '0123' }, partyId),
  );
  if (!registered.ok) throw new Error('登錄收款帳戶失敗');
  return { partyId, accountId: registered.id };
}

export interface LedgerCaseOptions {
  state?: string;
  terms?: Partial<LeaseTerms>;
  /** 案件上的租期。不傳時案件沒有租期，以應收期別的起訖為準。 */
  term?: { start: string; end: string };
}

/** 建一件自管租賃案件，簽好合約並開帳（押金台帳與應收期別）。 */
export async function seedLedgerCase(tx: OrgTx, orgId: string, options: LedgerCaseOptions = {}): Promise<string> {
  const caseId = newUlid();
  await tx.query(
    `INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title, term_start, term_end)
     VALUES ($1, $2, 'lease', $3, 'self_managed', '帳務測試案件', $4, $5)`,
    [caseId, orgId, options.state ?? 'active', options.term?.start ?? null, options.term?.end ?? null],
  );
  await openSignedCaseLedger(tx, caseId, { ...LEDGER_TEST_TERMS, ...options.terms });
  return caseId;
}

/** 直接改案件狀態。測試用，不寫案件事件。 */
export async function setCaseState(tx: OrgTx, caseId: string, state: string): Promise<void> {
  await tx.query(`UPDATE org.cases SET state = $2 WHERE id = $1 AND org_id = current_setting('app.org_id', true)`, [caseId, state]);
}

/**
 * 寫一筆發起退租或取消退租事件。資料庫只收前後 5 分鐘內的時間，`secondsFromNow` 在這個範圍內調整服務的時鐘。
 * `legacy` 是 true 時不帶寫入序號（migration 0630 之前的舊事件）：要先用 `withLegacyEvents` 拿掉「新事件必須有序號」的約束。
 */
export async function recordMoveOutEvent(
  tx: OrgTx,
  caseId: string,
  type: 'move_out_started' | 'move_out_cancelled',
  options: { payload?: Record<string, unknown>; id?: string; legacy?: boolean; secondsFromNow?: number } = {},
): Promise<void> {
  const [from, to] = type === 'move_out_started' ? ['active', 'move_out'] : ['move_out', 'active'];
  await tx.query(
    `INSERT INTO org.case_events (id, org_id, case_id, type, from_state, to_state, payload, occurred_at, seq)
     VALUES ($1, current_setting('app.org_id', true), $2, $3, $4, $5, $6::jsonb, now() + make_interval(secs => $7), CASE WHEN $8 THEN NULL ELSE nextval('org.case_events_seq') END)`,
    [options.id ?? newUlid(), caseId, type, from, to, JSON.stringify(options.payload ?? {}), options.secondsFromNow ?? 0, options.legacy ?? false],
  );
}

/**
 * 在 fn 裡可以寫沒有序號的舊事件：先拿掉「新事件必須有序號」的約束與序號的預設值，做完加回去（NOT VALID，不檢查既有的列，和 migration 相同）。
 * fn 裡走正式入口（發起退租、取消退租）寫的事件也沒有序號，就是 migration 0630 之前的格式。
 * `asOwner` 用 app_owner 執行一段 SQL。
 */
export async function withLegacyEvents<T>(asOwner: (sql: string) => Promise<unknown>, fn: () => Promise<T>): Promise<T> {
  await asOwner('ALTER TABLE org.case_events DROP CONSTRAINT IF EXISTS case_events_seq_present; ALTER TABLE org.case_events ALTER COLUMN seq DROP DEFAULT');
  try {
    return await fn();
  } finally {
    await asOwner(`ALTER TABLE org.case_events ALTER COLUMN seq SET DEFAULT nextval('org.case_events_seq'); ALTER TABLE org.case_events ADD CONSTRAINT case_events_seq_present CHECK (seq IS NOT NULL) NOT VALID`);
  }
}

/** 寫一筆發起退租事件，記下結束原因與終止日。id 不給時是新的 ULID。 */
export async function recordMoveOutStarted(tx: OrgTx, caseId: string, payload: Record<string, unknown>, id: string = newUlid()): Promise<void> {
  await recordMoveOutEvent(tx, caseId, 'move_out_started', { payload, id });
}

/** 寫一筆取消退租事件：案件回到生效中，之前記下的終止日不再有效。 */
export async function recordMoveOutCancelled(tx: OrgTx, caseId: string, id: string = newUlid()): Promise<void> {
  await recordMoveOutEvent(tx, caseId, 'move_out_cancelled', { id });
}

/** 案件提前終止並進到結算中：記下終止日，狀態改成結算中。 */
export async function moveToSettling(tx: OrgTx, caseId: string, terminationDate: string): Promise<void> {
  await recordMoveOutStarted(tx, caseId, { endReason: 'early_termination', terminationDate });
  await setCaseState(tx, caseId, 'settling');
}

export interface LedgerFacts {
  /** 科目的自然方向餘額。科目編碼裡的案件 ID 與帳戶 ID 換成固定字樣，兩件案件才比得起來。 */
  balances: Record<string, number>;
  /** 有效配置：期別鍵與金額，依期別鍵排序。 */
  activeAllocations: [string, number][];
  /** 期別的狀態。 */
  periods: [string, string][];
  /**
   * 依分錄生效日分開的科目淨額（只列不是 0 的），依日期排序。兩件案件這一欄相同，代表不論用哪一天截帳，餘額都相同。
   */
  byDate: [string, Record<string, number>][];
}

/** 案件的帳：科目餘額、有效配置、期別狀態。用來比對兩件案件的帳是不是一樣。 */
export async function ledgerFacts(tx: OrgTx, caseId: string): Promise<LedgerFacts> {
  const entries = await tx.query<{ account: string; net: string }>(
    `SELECT account, sum(credit - debit)::text AS net FROM org.ledger_entries WHERE case_id = $1 GROUP BY account`,
    [caseId],
  );
  const balances: Record<string, number> = {};
  for (const row of entries.rows) {
    const [kind, name] = row.account.split('.');
    const net = Number(row.net);
    balances[`${kind}.${name}`] = (balances[`${kind}.${name}`] ?? 0) + (kind === 'asset' ? -net : net);
  }
  const allocations = await tx.query<{ period_key: string; amount: string }>(
    `SELECT p.period_key, sum(a.amount)::text AS amount
       FROM org.receipt_allocations a JOIN org.receivable_periods p ON p.org_id = a.org_id AND p.id = a.period_id
      WHERE a.case_id = $1 AND a.active GROUP BY p.period_key ORDER BY p.period_key`,
    [caseId],
  );
  const periods = await tx.query<{ period_key: string; state: string }>(`SELECT period_key, state FROM org.receivable_periods WHERE case_id = $1 ORDER BY period_key`, [caseId]);
  const dated = await tx.query<{ day: string; account: string; net: string }>(
    `SELECT to_char(j.effective_date, 'YYYY-MM-DD') AS day, e.account, sum(e.credit - e.debit)::text AS net
       FROM org.ledger_entries e JOIN org.ledger_journals j ON j.org_id = e.org_id AND j.id = e.journal_id
      WHERE e.case_id = $1 GROUP BY 1, 2 ORDER BY 1, 2`,
    [caseId],
  );
  const byDate = new Map<string, Record<string, number>>();
  for (const row of dated.rows) {
    const [kind, name] = row.account.split('.');
    const net = Number(row.net);
    const day = byDate.get(row.day) ?? {};
    day[`${kind}.${name}`] = (day[`${kind}.${name}`] ?? 0) + (kind === 'asset' ? -net : net);
    byDate.set(row.day, day);
  }
  return {
    byDate: [...byDate.entries()]
      .map(([day, accounts]): [string, Record<string, number>] => [day, Object.fromEntries(Object.entries(accounts).filter(([, amount]) => amount !== 0))])
      .filter(([, accounts]) => Object.keys(accounts).length > 0),
    balances,
    activeAllocations: allocations.rows.map((r) => [r.period_key, Number(r.amount)]),
    periods: periods.rows.map((r) => [r.period_key, r.state]),
  };
}

/**
 * 直接用 SQL 寫一筆借貸相等的分錄（租金 100），模擬沒有先鎖案件的程式。
 * 事件類型不用 `receipt_confirmed`：那一種必須有入帳確認，提交時會先被 migration 0622 拒絕，測不到案件已結束的規則。
 * `audit` 是 true 時照正式流程另寫稽核事件，才比得出先後。
 */
export async function insertRawJournal(tx: OrgTx, input: { orgId: string; caseId: string; accountId: string; audit?: boolean }): Promise<void> {
  const id = newUlid();
  await tx.query(
    `INSERT INTO org.ledger_journals (id, org_id, case_id, business_event_type, business_event_id, effective_date) VALUES ($1, $2, $3, 'test_posting', $1, '2026-11-08')`,
    [id, input.orgId, input.caseId],
  );
  await tx.query(
    `INSERT INTO org.ledger_entries (id, org_id, case_id, journal_id, line_no, account, debit, credit) VALUES
       ($1, $2, $3, $4, 1, $5, 100, 0), ($6, $2, $3, $4, 2, 'income.rent.' || $3, 0, 100)`,
    [newUlid(), input.orgId, input.caseId, id, `asset.bank.${input.accountId}`, newUlid()],
  );
  if (input.audit) await appendAudit(tx, { action: 'ledger.entry', object: { type: 'case', id: input.caseId }, payload: { journal_id: id } });
}
