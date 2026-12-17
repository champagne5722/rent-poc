import type { AccountEmail, CaseCode, InquiryCode, MovableCode, OrgCode, PropertyCode, RepairCode, RequestCode, UnitCode } from './codes';
import { deriveSubleaseNotice } from '../../case-model';
import { getRule } from '../../my-todo/deadline-rules';
import { remainingDays, sortMyTodo, type MyTodoInput, type TodoGroup } from '../../my-todo/sort';
import { addDays, daysBetween, SPEC_BASE_DATE, type SpecDate } from './dates';
import { CASES, type ActionKey, type CaseRec } from './cases';
import { ACCOUNTS, ORGANIZATIONS } from './organizations';
import { PROPERTIES } from './properties';
import { INQUIRIES, LISTINGS } from './listings';
import { MOVABLES } from './movables';
import { REPAIRS } from './repairs';
import { REQUESTS } from './requests';
import { RECEIVABLES, type ReceivableRec } from './ledger';

// 規格第 4 節各畫面「必須看到」的內容，由資料推得。畫面的真正查詢由應用程式做；
// 這裡的函式只用來證明這組資料能支撐每一項驗收，規則也在這裡明寫：
//   · 案件列表：主辦組織看自己主辦的案件；屋主組織看自己物件上的全部案件；居間的經紀業者只看得到簽章任務
//   · 預設不顯示已結束與已放棄的案件
// 日期以參數 today 為準，種子平移後仍成立。

const ACCOUNT_LIST: readonly { email: AccountEmail; memberships: readonly { org: OrgCode; role: 'admin' | 'staff' | 'readonly' }[] }[] = ACCOUNTS;
const CASE_LIST: readonly CaseRec[] = CASES;
const PROPERTY_LIST: readonly { code: PropertyCode; org: OrgCode; status: string; units: readonly { code: UnitCode; vacantSince?: SpecDate }[] }[] = PROPERTIES;

/** 租約將到期的窗口取自 my-todo 的規則表（lease-expiring，60 日）。 */
export const EXPIRY_WARNING_DAYS = getRule('lease-expiring').soonWindowDays ?? 60;
/**
 * 規格 4.1 要 L-06d 的押金結算單進「期限將到」：結算期限在退租點交後 30 日，距今 13 日。
 * 規則表的預設是押金結算 7 日、窗口 7 日，組織得覆寫；示範資料的組織把窗口設成 14 日。
 */
export const SOON_WINDOW_OVERRIDES = { 'deposit-settlement-internal': 14 } as const;
export const SETTLEMENT_DEADLINE_DAYS = 30;
export const REPAIR_OVERDUE_DAYS = 14;
export const PARTIES_STUCK_DAYS = 7;
export const VACANCY_ATTENTION_DAYS = 30;
export const VACANCY_RISK_DAYS = 60;

const ENDED_STATES: ReadonlySet<CaseRec['state']> = new Set(['closed', 'expired', 'terminated', 'aborted']);

export function propertyOfUnit(unit: UnitCode): PropertyCode {
  return unit.split('/')[0] as PropertyCode;
}

// ---------- 案件列表（4.5） ----------

export function caseListFor(org: OrgCode, opts: { includeEnded?: boolean } = {}): CaseCode[] {
  const side = ORGANIZATIONS.find((o) => o.code === org)?.side;
  const visible = CASE_LIST.filter((c) => {
    if (!opts.includeEnded && ENDED_STATES.has(c.state)) return false;
    if (side === 'owner') return c.units.some((u) => PROPERTY_LIST.find((p) => p.code === propertyOfUnit(u))?.org === org);
    return c.host === org;
  });
  return visible.map((c) => c.code);
}

/** 居間的經紀業者只看得到這份簽章任務，看不到案件本身。 */
export function signingTasksFor(org: OrgCode): CaseCode[] {
  return CASE_LIST.filter((c) => c.kind === 'lease' && c.brokerage?.org === org && c.host !== org).map((c) => c.code);
}

// ---------- 收件（4.2） ----------

export type InboxItem = { kind: 'request'; code: RequestCode } | { kind: 'inquiry'; code: InquiryCode } | { kind: 'repair'; code: RepairCode };

export function inboxFor(org: OrgCode): InboxItem[] {
  const items: InboxItem[] = [];
  for (const r of REQUESTS) if (r.to === org && r.status === 'pending_operator') items.push({ kind: 'request', code: r.code });
  for (const i of INQUIRIES) {
    const listing = LISTINGS.find((l) => l.code === i.listing);
    if (listing?.lister === org && i.status === 'new') items.push({ kind: 'inquiry', code: i.code });
  }
  for (const r of REPAIRS) if (r.handler === org && r.status === 'reported') items.push({ kind: 'repair', code: r.code });
  return items;
}

// ---------- 資產列表（4.4） ----------

export function propertiesFor(org: OrgCode): { established: PropertyCode[]; underReview: PropertyCode[] } {
  const side = ORGANIZATIONS.find((o) => o.code === org)?.side;
  if (side === 'owner') {
    const own = PROPERTY_LIST.filter((p) => p.org === org);
    return {
      established: own.filter((p) => p.status === 'established').map((p) => p.code),
      underReview: own.filter((p) => p.status !== 'established').map((p) => p.code),
    };
  }
  const codes = new Set<PropertyCode>();
  for (const c of CASE_LIST) {
    if (c.host !== org || ENDED_STATES.has(c.state)) continue;
    for (const u of c.units) codes.add(propertyOfUnit(u));
  }
  return { established: [...codes], underReview: [] };
}

export function movablesFor(org: OrgCode, opts: { includeRetired?: boolean } = {}): MovableCode[] {
  return MOVABLES.filter((m) => m.org === org && (opts.includeRetired || m.status === 'in_use')).map((m) => m.code);
}

// ---------- 資產健康度（4.3） ----------

export type HealthLevel = 'on_track' | 'attention' | 'at_risk' | 'no_business';
export type HealthSignal =
  | 'receivable_overdue' | 'vacancy_over_60' | 'settlement_over_30'
  | 'lease_expiring' | 'vacancy_30_to_60' | 'repair_over_14' | 'parties_stuck' | 'collection_delivery_overdue';

const RISK_SIGNALS: ReadonlySet<HealthSignal> = new Set(['receivable_overdue', 'vacancy_over_60', 'settlement_over_30']);
type Billable = Extract<CaseRec, { kind: 'lease' | 'sublease' }>;

function isLeaseLike(c: CaseRec): c is Billable {
  return c.kind === 'lease' || c.kind === 'sublease';
}

/** 同一租賃單位上，另有草稿、簽署中或進行中的租賃或轉租案件，就算有續約或新案件。 */
export function hasSuccessorLease(c: Billable): boolean {
  return CASE_LIST.some(
    (o) => o.code !== c.code && isLeaseLike(o) && o.units.some((u) => c.units.includes(u)) && (o.state === 'draft' || o.state === 'signing' || o.state === 'active'),
  );
}

/** 租金逾期（rent-grace）：付款日加寬限天數的隔天起算。寬限天數由組織設定。 */
export function rentOverdueOn(r: ReceivableRec): SpecDate {
  return addDays(r.dueOn, r.graceDays);
}

export function isReceivableOverdue(r: ReceivableRec, today: SpecDate): boolean {
  return r.status === 'unpaid' && remainingDays(today, rentOverdueOn(r)) < 0;
}

/** 代收交付逾期（collected-funds-handover）：約定的交付日已過，還沒交付。 */
export function isDeliveryOverdue(r: ReceivableRec, today: SpecDate): boolean {
  return r.deliveryDueOn !== undefined && r.deliveredOn === undefined && remainingDays(today, r.deliveryDueOn) < 0;
}

/** 租賃單位的空置天數。有生效中的租約時為 null；沒有任何可推算的起日也是 null。 */
export function vacancyDays(unit: UnitCode, today: SpecDate): number | null {
  const prop = PROPERTY_LIST.find((p) => p.code === propertyOfUnit(unit));
  const rec = prop?.units.find((u) => u.code === unit);
  const onUnit = CASE_LIST.filter(isLeaseLike).filter((c) => c.units.includes(unit));
  const covering = onUnit.some(
    (c) => (c.state === 'active' || c.state === 'move_out') && c.termStart !== undefined && c.termEnd !== undefined && c.termStart <= today && today <= c.termEnd,
  );
  if (covering) return null;
  const ends = onUnit
    .filter((c) => (c.state === 'closed' || c.state === 'settling' || c.state === 'move_out') && c.termEnd !== undefined && c.termEnd <= today)
    .map((c) => c.termEnd as SpecDate);
  const starts = [...ends, ...(rec?.vacantSince ? [rec.vacantSince] : [])];
  if (starts.length === 0) return null;
  const since = starts.reduce((a, b) => (a > b ? a : b));
  return daysBetween(since, today);
}

export function propertyHealth(property: PropertyCode, today: SpecDate = SPEC_BASE_DATE): { level: HealthLevel; signals: HealthSignal[]; pendingOwnership: MovableCode[] } {
  const prop = PROPERTY_LIST.find((p) => p.code === property);
  const units = prop?.units.map((u) => u.code) ?? [];
  const cases = CASE_LIST.filter((c) => c.units.some((u) => units.includes(u)));
  const signals = new Set<HealthSignal>();

  for (const r of RECEIVABLES) {
    if (!cases.some((c) => c.code === r.case)) continue;
    if (isReceivableOverdue(r, today)) signals.add('receivable_overdue');
    if (isDeliveryOverdue(r, today)) signals.add('collection_delivery_overdue');
  }
  for (const unit of units) {
    const v = vacancyDays(unit, today);
    if (v !== null && v > VACANCY_RISK_DAYS) signals.add('vacancy_over_60');
    else if (v !== null && v >= VACANCY_ATTENTION_DAYS) signals.add('vacancy_30_to_60');
  }
  for (const c of cases) {
    if (!isLeaseLike(c)) continue;
    if (c.state === 'settling') {
      const out = c.moveOut;
      if (out && out.status === 'confirmed' && daysBetween(out.on, today) > SETTLEMENT_DEADLINE_DAYS) signals.add('settlement_over_30');
    }
    if (c.state === 'active' && c.termEnd !== undefined) {
      const left = daysBetween(today, c.termEnd);
      const successor = hasSuccessorLease(c);
      if (left >= 0 && left <= EXPIRY_WARNING_DAYS && !successor) signals.add('lease_expiring');
    }
  }
  for (const r of REPAIRS) {
    if (!cases.some((c) => c.code === r.case)) continue;
    if (r.status !== 'completed' && daysBetween(r.reportedOn, today) > REPAIR_OVERDUE_DAYS) signals.add('repair_over_14');
  }
  for (const c of cases) {
    if (c.state === 'draft' && c.step === 2 && daysBetween(c.createdOn, today) > PARTIES_STUCK_DAYS) signals.add('parties_stuck');
  }

  const pendingOwnership = MOVABLES.filter((m) => m.holding.form === 'unknown' && m.unit !== null && units.includes(m.unit)).map((m) => m.code);
  const hasBusiness = cases.some((c) => !ENDED_STATES.has(c.state));
  let level: HealthLevel;
  if ([...signals].some((s) => RISK_SIGNALS.has(s))) level = 'at_risk';
  else if (signals.size > 0) level = 'attention';
  else level = hasBusiness ? 'on_track' : 'no_business';
  return { level, signals: [...signals], pendingOwnership };
}

// ---------- 我的待辦（4.1） ----------
// 排序與分組呼叫 my-todo 的 sortMyTodo（已逾期、期限將到、輪到我、等別人）。這裡只把資料換成它的輸入。

export type TodoRef =
  | { kind: 'case'; code: CaseCode }
  | { kind: 'request'; code: RequestCode }
  | { kind: 'inquiry'; code: InquiryCode }
  | { kind: 'repair'; code: RepairCode };
export interface TodoItem {
  bucket: TodoGroup;
  ref: TodoRef;
  reason: TodoReason;
  /** 期限與依據。沒有對應規則的待辦（收件、簽署）是 null。 */
  deadline: { ruleKey: MyTodoInput['ruleKey']; dueOn: SpecDate | null; remainingDays: number | null } | null;
  /** 應收期別的待辦才有：是哪一期。 */
  receivable?: ReceivableRec;
}

/** 待辦的原因：案件的下一個動作，或由帳務、到期日、收件推得的事。 */
export type TodoReason =
  | ActionKey
  | 'receivable_overdue' | 'collection_delivery_overdue' | 'lease_expiring' | 'sublease_notice'
  | 'repair_inbox' | 'repair_in_progress' | 'repair_over_14'
  | 'request_inbox' | 'request_pending' | 'owner_confirm' | 'new_inquiry';

/** 沒有對應期限規則的待辦（收件、簽署）用這一條；畫面不顯示它的名稱。 */
const GENERIC_RULE = 'signing-pending';

const ACTION_RULE: Partial<Record<ActionKey, MyTodoInput['ruleKey']>> = {
  send_for_signing: 'review-period',
  finish_settlement: 'deposit-settlement-internal',
  record_move_out: 'handover-settlement',
};

export function todoFor(email: AccountEmail, today: SpecDate = SPEC_BASE_DATE): TodoItem[] {
  const me = ACCOUNT_LIST.find((a) => a.email === email);
  if (!me) return [];
  const myOrgs = me.memberships.filter((m) => m.role !== 'readonly').map((m) => m.org);
  const inputs: MyTodoInput[] = [];
  const meta = new Map<string, Pick<TodoItem, 'ref' | 'reason' | 'receivable'>>();
  const add = (ref: TodoRef, reason: TodoReason, ruleKey: MyTodoInput['ruleKey'], waitingOnOthers: boolean, dueDate: string | null = null, receivable?: ReceivableRec) => {
    const id = `${ref.kind}:${ref.code}:${reason}:${inputs.length}`;
    inputs.push({ id, ruleKey, dueDate, waitingOnOthers });
    meta.set(id, { ref, reason, ...(receivable && { receivable }) });
  };
  const caseOf = (code: CaseCode) => CASE_LIST.find((c) => c.code === code);

  for (const r of RECEIVABLES) {
    const c = caseOf(r.case);
    if (!c || c.assignee !== email) continue;
    if (r.status === 'unpaid') add({ kind: 'case', code: c.code }, 'receivable_overdue', 'rent-grace', false, rentOverdueOn(r), r);
    if (r.deliveryDueOn !== undefined && r.deliveredOn === undefined) add({ kind: 'case', code: c.code }, 'collection_delivery_overdue', 'collected-funds-handover', false, r.deliveryDueOn, r);
  }

  for (const c of CASE_LIST) {
    const a = c.awaiting;
    if (a) {
      const ref: TodoRef = { kind: 'case', code: c.code };
      if (a.kind === 'host' && c.assignee === email) {
        add(ref, a.action, ACTION_RULE[a.action] ?? GENERIC_RULE, false, a.dueOn ?? null);
      } else if (a.kind === 'org') {
        if (myOrgs.includes(a.org)) add(ref, a.action, GENERIC_RULE, false);
        if (c.assignee === email) add(ref, a.action, GENERIC_RULE, true);
      } else if (a.kind === 'party' && c.assignee === email) {
        add(ref, a.action, GENERIC_RULE, true);
      }
    }
    // 到期前 60 日內才提醒（規則表 lease-expiring）。更早就列出來，會排在真正要做的事前面
    if (c.state === 'active' && isLeaseLike(c) && c.termEnd !== undefined && c.assignee === email && remainingDays(today, c.termEnd) <= EXPIRY_WARNING_DAYS && !hasSuccessorLease(c)) {
      add({ kind: 'case', code: c.code }, 'lease_expiring', 'lease-expiring', false, c.termEnd);
    }
    if (c.kind === 'sublease' && c.lessorNotice && c.assignee === email) {
      const notice = deriveSubleaseNotice(
        { effectiveOn: c.lessorNotice.effectiveOn, notifiedOn: c.lessorNotice.notifiedOn ?? null, lessorAcceptsElectronic: c.lessorNotice.lessorAcceptsElectronic ?? null },
        new Date(`${today}T04:00:00Z`),
      );
      if (notice && notice.state !== 'done') add({ kind: 'case', code: c.code }, 'sublease_notice', 'sublease-notify-lessor', false, notice.dueOn);
    }
  }

  for (const r of REPAIRS) {
    const c = caseOf(r.case);
    if (r.status === 'processing') {
      if (c?.assignee === email) add({ kind: 'repair', code: r.code }, daysBetween(r.reportedOn, today) > REPAIR_OVERDUE_DAYS ? 'repair_over_14' : 'repair_in_progress', GENERIC_RULE, false);
    } else if (r.status === 'reported' && myOrgs.includes(r.handler)) {
      add({ kind: 'repair', code: r.code }, 'repair_inbox', GENERIC_RULE, false);
    }
  }

  for (const rq of REQUESTS) {
    if (rq.status === 'pending_operator') {
      if (myOrgs.includes(rq.to)) add({ kind: 'request', code: rq.code }, 'request_inbox', GENERIC_RULE, false);
      if (myOrgs.includes(rq.submittedBy)) add({ kind: 'request', code: rq.code }, 'request_pending', GENERIC_RULE, true);
    } else if (rq.status === 'awaiting_owner_confirm' && 'assignee' in rq && rq.assignee === email) {
      add({ kind: 'request', code: rq.code }, 'owner_confirm', GENERIC_RULE, true);
    }
  }

  for (const i of INQUIRIES) {
    if (i.status !== 'new') continue;
    const listing = LISTINGS.find((l) => l.code === i.listing);
    if (!listing) continue;
    const mine = 'designatedBroker' in listing ? listing.designatedBroker === email : myOrgs.includes(listing.lister);
    if (mine) add({ kind: 'inquiry', code: i.code }, 'new_inquiry', GENERIC_RULE, false);
  }

  return sortMyTodo(inputs, { today, soonWindowOverrides: SOON_WINDOW_OVERRIDES }).flatMap((g) =>
    g.items.map((item) => ({
      bucket: g.group,
      ...meta.get(item.id)!,
      deadline: item.ruleKey === GENERIC_RULE ? null : { ruleKey: item.ruleKey, dueOn: item.remainingDays === null ? null : ((item.dueDate ?? null) as SpecDate | null), remainingDays: item.remainingDays },
    })),
  );
}
