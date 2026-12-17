import type { CaseCode, OrgCode } from './codes';
import { addDays, SPEC_BASE_DATE, fromMs, toMs, type SpecDate } from './dates';
import { CASES, type CaseRec } from './cases';

// 帳務（規格 3.4）：Phase 1 只有人工登記。內容是應收期別、代收交付、押金台帳。
// 由案件產生（以規格基準日 D 為「今天」），之後和其他資料一起平移，所以相對關係不變。
// 應收期別的「付款日」是期別起日加 4 天，寬限 5 天；規格只寫 L-05e 的付款日是 12-05，其餘照同一規則補。

export const GRACE_DAYS = 5;
export const COLLECTION_DELIVERY_DAYS = 10;
export const PAYMENT_OFFSET_DAYS = 4;

export interface ReceivableRec {
  case: CaseCode;
  /** 第幾期，從 1 起算。 */
  index: number;
  periodStart: SpecDate;
  dueOn: SpecDate;
  graceDays: number;
  amount: number;
  status: 'paid' | 'unpaid';
  paidOn?: SpecDate;
  /** 代管案件由主辦組織代收，要在約定日前交付屋主。 */
  collectedBy?: OrgCode;
  deliveryDueOn?: SpecDate;
  deliveredOn?: SpecDate;
}

export interface DepositEntry {
  case: CaseCode;
  kind: 'received' | 'deduction' | 'refund' | 'off_system_transfer';
  amount: number;
  on: SpecDate;
  reason?: string;
  status: 'final' | 'draft' | 'signing';
}

function addMonths(date: SpecDate, months: number): SpecDate {
  const ms = toMs(date);
  const d = new Date(ms);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  d.setUTCDate(Math.min(day, 28));
  return fromMs(d.getTime());
}

// 規格的特例：L-05e 的 12 月期別未入帳；11 月期別代收未交付。
const UNPAID: ReadonlySet<string> = new Set(['L-05e|2026-12-01']);
const UNDELIVERED: ReadonlySet<string> = new Set(['L-05e|2026-11-01']);

type Billable = Extract<CaseRec, { kind: 'lease' | 'sublease' }>;

function isBillable(c: CaseRec): c is Billable {
  return (c.kind === 'lease' || c.kind === 'sublease') && (c.state === 'active' || c.state === 'move_out') && c.termStart !== undefined;
}

export function buildReceivables(cases: readonly CaseRec[], today: SpecDate): ReceivableRec[] {
  const out: ReceivableRec[] = [];
  for (const c of cases) {
    if (!isBillable(c) || c.rent === null || c.termStart === undefined) continue;
    for (let index = 1; ; index += 1) {
      const periodStart = addMonths(c.termStart, index - 1);
      const dueOn = addDays(periodStart, PAYMENT_OFFSET_DAYS);
      if (dueOn > today || (c.termEnd !== undefined && periodStart > c.termEnd)) break;
      const key = `${c.code}|${periodStart}`;
      const unpaid = UNPAID.has(key);
      const managed = c.kind === 'lease' && c.operatingMode === 'managed';
      const rec: ReceivableRec = {
        case: c.code, index, periodStart, dueOn, graceDays: GRACE_DAYS, amount: c.rent,
        status: unpaid ? 'unpaid' : 'paid',
        ...(unpaid ? {} : { paidOn: addDays(dueOn, -1) }),
        ...(managed && !unpaid
          ? {
              collectedBy: c.host,
              deliveryDueOn: addDays(dueOn, COLLECTION_DELIVERY_DAYS),
              ...(UNDELIVERED.has(key) ? {} : { deliveredOn: addDays(dueOn, COLLECTION_DELIVERY_DAYS - 1) }),
            }
          : {}),
      };
      out.push(rec);
    }
  }
  return out;
}

const DEPOSIT_EVENTS: readonly DepositEntry[] = [
  { case: 'L-06a', kind: 'deduction', amount: 3500, on: '2026-09-05', reason: '清潔費', status: 'final' },
  { case: 'L-06a', kind: 'refund', amount: 38500, on: '2026-09-10', status: 'final' },
  { case: 'L-06c', kind: 'refund', amount: 26000, on: '2026-04-10', status: 'final' },
  { case: 'L-06d', kind: 'deduction', amount: 1200, on: '2026-12-05', reason: '鑰匙遺失', status: 'draft' },
  { case: 'S-06a', kind: 'off_system_transfer', amount: 15000, on: '2026-11-30', reason: '押金轉入新約，系統外結算', status: 'final' },
  { case: 'S-06b', kind: 'refund', amount: 16000, on: '2026-12-10', status: 'signing' },
];

export function buildDepositLedger(cases: readonly CaseRec[], today: SpecDate): DepositEntry[] {
  const received: DepositEntry[] = [];
  for (const c of cases) {
    if (c.kind !== 'lease' && c.kind !== 'sublease') continue;
    if (c.deposit === null || c.termStart === undefined || c.termStart > today) continue;
    if (c.state === 'draft' || c.state === 'signing' || c.state === 'aborted') continue;
    received.push({ case: c.code, kind: 'received', amount: c.deposit, on: c.termStart, status: 'final' });
  }
  return [...received, ...DEPOSIT_EVENTS];
}

export const RECEIVABLES: readonly ReceivableRec[] = buildReceivables(CASES, SPEC_BASE_DATE);
export const DEPOSIT_LEDGER: readonly DepositEntry[] = buildDepositLedger(CASES, SPEC_BASE_DATE);
