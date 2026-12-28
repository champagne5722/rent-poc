import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { PGliteInterface } from '@electric-sql/pglite';
import { openCaseLedger, type LeaseTerms } from '../case-ledger';
import { registerPaymentAccount } from '../payment-accounts';
import { asRole } from './test-harness';
import { seedOrgMember } from './test-parties';
import { newUlid } from './ulid';
import type { OrgTx, WithTx } from './with-tx';

// 帳務測試共用的資料準備（#1721）。只給測試用：直接寫表把案件放到指定的狀態，不走案件的狀態機。
// 期別固定三期：2026-11、2026-12、2027-01 各 30000，到期日每月 5 日，押金約定 60000。

/**
 * 帳務防線第二階段的 SQL（db/staged/ledger_guards_phase2.sql）。還不是 migration，測試跑完 db/migrations/ 之後自己套。
 * 搬成 migration 之後，這個常數與套用的步驟一起拿掉。
 */
export const LEDGER_GUARDS_PHASE2_SQL = readFileSync(fileURLToPath(new URL('../../../db/staged/ledger_guards_phase2.sql', import.meta.url)), 'utf8');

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

/** 建一件自管租賃案件並開帳（押金台帳與應收期別）。 */
export async function seedLedgerCase(tx: OrgTx, orgId: string, options: LedgerCaseOptions = {}): Promise<string> {
  const caseId = newUlid();
  await tx.query(
    `INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title, term_start, term_end)
     VALUES ($1, $2, 'lease', $3, 'self_managed', '帳務測試案件', $4, $5)`,
    [caseId, orgId, options.state ?? 'active', options.term?.start ?? null, options.term?.end ?? null],
  );
  await openCaseLedger(tx, caseId, { ...LEDGER_TEST_TERMS, ...options.terms });
  return caseId;
}

/** 直接改案件狀態。測試用，不寫案件事件。 */
export async function setCaseState(tx: OrgTx, caseId: string, state: string): Promise<void> {
  await tx.query(`UPDATE org.cases SET state = $2 WHERE id = $1 AND org_id = current_setting('app.org_id', true)`, [caseId, state]);
}

/** 寫一筆發起退租事件，記下結束原因與終止日。資料庫只收前後 5 分鐘內的時間，所以用現在。 */
export async function recordMoveOutStarted(tx: OrgTx, caseId: string, payload: Record<string, unknown>): Promise<void> {
  await tx.query(
    `INSERT INTO org.case_events (id, org_id, case_id, type, from_state, to_state, payload, occurred_at)
     VALUES ($1, current_setting('app.org_id', true), $2, 'move_out_started', 'active', 'move_out', $3::jsonb, now())`,
    [newUlid(), caseId, JSON.stringify(payload)],
  );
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
  return {
    balances,
    activeAllocations: allocations.rows.map((r) => [r.period_key, Number(r.amount)]),
    periods: periods.rows.map((r) => [r.period_key, r.state]),
  };
}
