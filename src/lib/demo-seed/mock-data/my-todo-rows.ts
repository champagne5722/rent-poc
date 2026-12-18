import { BUSINESS_DEFINITIONS, type CaseKind } from '../../case-model';
import { getRule } from '../../my-todo/deadline-rules';
import type { MyTodoBasis, MyTodoFact, MyTodoRow } from '../../my-todo/row';
import { CASES, contractNameOf, type ActionKey, type CaseRec } from './cases';
import type { AccountEmail, OrgCode, PartyCode, PropertyCode, TenantCode, UnitCode } from './codes';
import { offsetForRunDate, shiftDate, SPEC_BASE_DATE, type SpecDate } from './dates';
import { INQUIRIES, LISTINGS } from './listings';
import { ORGANIZATIONS } from './organizations';
import { PARTIES, TENANTS } from './parties';
import { PROPERTIES } from './properties';
import { REPAIRS } from './repairs';
import { REQUESTS } from './requests';
import { propertyOfUnit, todoFor, type TodoItem, type TodoReason } from './views';

// 「我的待辦」頁的列（#871）：把示範資料的待辦換成畫面文字。只有純函式，不連資料庫。
// 資料庫接上後，由讀資料庫的程式產生同一種 MyTodoRow，頁面不用改。
// 分組與排序由 my-todo 的 sortMyTodo 決定；列的文字不得出現示範資料的內部代號（例如 L-05e）。

/** 示範資料規格 4.1 的八個帳號，加上一個沒有待辦的唯讀帳號（看空狀態）。 */
export const DEMO_TODO_ACCOUNTS = [
  { email: 'a.pm1@example.com', label: '安家租賃管理：a.pm1' },
  { email: 'd.pm@example.com', label: '全方位租賃：d.pm' },
  { email: 'b.pm@example.com', label: '好室包租：b.pm' },
  { email: 'c.broker@example.com', label: '大城不動產經紀：c.broker' },
  { email: 'lin@example.com', label: '林小姐（屋主）：lin' },
  { email: 'chen.ming@example.com', label: '陳家（屋主）：chen.ming' },
  { email: 'haoju.admin@example.com', label: '好居投資（屋主）：haoju.admin' },
  { email: 'e.partner1@example.com', label: '小日子租賃工作室：e.partner1' },
  { email: 'accountant@example.com', label: '鄭小姐（唯讀）：accountant' },
] as const satisfies readonly { email: AccountEmail; label: string }[];

export function resolveDemoTodoAccount(value: string | undefined): AccountEmail {
  return DEMO_TODO_ACCOUNTS.find((a) => a.email === value)?.email ?? DEMO_TODO_ACCOUNTS[0].email;
}

const CASE_LIST: readonly CaseRec[] = CASES;

const REQUEST_NAME: Record<(typeof REQUESTS)[number]['kind'], string> = {
  management: '委託管理申請',
  master_lease: '住宅包租申請',
  letting_mandate: '委託租賃申請',
};

export const CASE_ACTION: Record<ActionKey, (kind: CaseKind) => string> = {
  confirm_parties: () => '確認當事人',
  complete_party_info: () => '補齊當事人資料',
  prepare_contract: (kind) => `準備${contractNameOf(kind)}`,
  fill_delivery_date: () => '填寫契約的交付日',
  send_for_signing: (kind) => `送簽${contractNameOf(kind)}`,
  sign: (kind) => `簽署${contractNameOf(kind)}`,
  consent: () => '簽署共有人同意書',
  ops_review: () => '核對共有人同意書與法定代理證明',
  provide_authorization: () => '提供授權文件',
  finish_settlement: () => '完成押金結算單',
  sign_settlement: () => '簽署押金結算單',
  record_move_out: () => '記錄退租點交',
};

const DERIVED_ACTION: Record<Exclude<TodoReason, ActionKey>, string> = {
  receivable_overdue: '處理未入帳的租金',
  collection_delivery_overdue: '交付代收的租金給委託人',
  lease_expiring: '決定續約或退租',
  sublease_notice: '書面通知出租人已轉租',
  repair_inbox: '回應報修',
  repair_in_progress: '完成修繕',
  repair_over_14: '完成修繕（報修已超過 14 天）',
  request_inbox: '決定是否接受申請',
  request_pending: '決定是否接受申請',
  owner_confirm: '確認代辦申請',
  new_inquiry: '回覆詢問',
};

const isActionKey = (reason: TodoReason): reason is ActionKey => reason in CASE_ACTION;

export function orgName(code: OrgCode): string {
  return ORGANIZATIONS.find((o) => o.code === code)!.name;
}

export function personName(code: PartyCode | TenantCode | 'ops'): string {
  if (code === 'ops') return orgName('OPS');
  return [...PARTIES, ...TENANTS].find((p) => p.code === code)!.name;
}

export function propertyAddress(code: PropertyCode): string {
  const p = PROPERTIES.find((x) => x.code === code)!;
  return `${p.city}${p.district}${p.address}`;
}

/** 物件的寫法：一個租賃單位時寫到單位，多個單位時寫件數，整戶不另外寫。 */
export function unitsPlace(units: readonly UnitCode[]): string {
  const address = propertyAddress(propertyOfUnit(units[0]));
  if (units.length > 1) return `${address}，${units.length} 個租賃單位`;
  const unit = PROPERTIES.flatMap((p) => [...p.units]).find((u) => u.code === units[0])!;
  return unit.kind === 'whole' ? address : `${address}，${unit.label}`;
}

const money = (amount: number) => `NT$ ${amount.toLocaleString('en-US')}`;

/** 可簽日是「最早可以簽的日子」，不是截止日，所以不寫剩幾天到期。 */
function dueTextOf(deadline: NonNullable<TodoItem['deadline']>, signableOn: SpecDate | undefined): string | null {
  const days = deadline.remainingDays;
  if (deadline.ruleKey === 'review-period') {
    if (days === null) return signableOn && signableOn <= SPEC_BASE_DATE ? '已可簽' : null;
    return days > 0 ? `${days} 天後可簽` : '已可簽';
  }
  if (days === null) return null;
  if (days < 0) return `逾期 ${-days} 天`;
  return days === 0 ? '今天到期' : `剩 ${days} 天`;
}

function basisOf(deadline: TodoItem['deadline']): MyTodoBasis | null {
  if (!deadline) return null;
  const rule = getRule(deadline.ruleKey);
  return {
    label: rule.label,
    origin: rule.origin,
    originLabel: rule.originLabel,
    legalBasis: rule.origin === 'statutory' ? rule.legalBasis : [],
    startPoint: rule.startPoint,
    note: (rule.origin === 'org-default' ? rule.rationale : rule.note) ?? null,
  };
}

/** 案件的對方當事人，稱謂取自業務定義。還沒有對象時不列。 */
export function counterpartyFacts(c: CaseRec): MyTodoFact[] {
  const title = (relation: string) => BUSINESS_DEFINITIONS[c.kind].seats.find((s) => s.relation === relation)!.title;
  switch (c.kind) {
    case 'lease':
      return c.lessee ? [{ label: title('lessee'), value: personName(c.lessee) }] : [];
    case 'sublease':
      return c.sublessee ? [{ label: title('lessee'), value: personName(c.sublessee) }] : [];
    case 'master_lease':
      return [{ label: title('lessor'), value: personName(c.lessor) }];
    default:
      return [{ label: title('mandator'), value: c.owners.map(personName).join('、') }];
  }
}

type Described = Pick<MyTodoRow, 'subject' | 'place' | 'facts'> & { waitingFor: string | null; kindOfCase?: CaseKind };

/** day：把規格日期平移到實際的日期。 */
function describeCase(item: TodoItem, c: CaseRec, day: (d: SpecDate) => SpecDate): Described {
  const facts: MyTodoFact[] = [{ label: '主辦', value: orgName(c.host) }, ...counterpartyFacts(c)];
  if (item.receivable) {
    facts.push({ label: '租金', value: money(item.receivable.amount) }, { label: '付款日', value: day(item.receivable.dueOn) });
    if (item.reason === 'receivable_overdue') facts.push({ label: '寬限天數', value: `${item.receivable.graceDays} 天` });
  }
  if (c.termStart && c.termEnd) facts.push({ label: '期間', value: `${day(c.termStart)} 至 ${day(c.termEnd)}` });
  if (c.delivery?.deliveredOn) facts.push({ label: '契約交付日', value: day(c.delivery.deliveredOn) });
  // 送簽的待辦已經用期限欄寫可簽日，不重複
  if (c.delivery?.signableOn && item.reason !== 'send_for_signing') facts.push({ label: '可簽日', value: day(c.delivery.signableOn) });
  facts.push({ label: '建立日期', value: day(c.createdOn) });

  const a = c.awaiting;
  const waitingFor = !a || a.kind === 'host' ? null : a.kind === 'org' ? orgName(a.org) : personName(a.party);
  return { subject: BUSINESS_DEFINITIONS[c.kind].caseName, place: unitsPlace(c.units), facts, waitingFor, kindOfCase: c.kind };
}

function describe(item: TodoItem, day: (d: SpecDate) => SpecDate): Described {
  const { ref } = item;
  switch (ref.kind) {
    case 'case':
      return describeCase(item, CASE_LIST.find((c) => c.code === ref.code)!, day);
    case 'request': {
      const r = REQUESTS.find((x) => x.code === ref.code)!;
      const proxyFor = 'proxyFor' in r ? personName(r.proxyFor) : null;
      return {
        subject: REQUEST_NAME[r.kind],
        place: r.properties.length > 0 ? r.properties.map(propertyAddress).join('、') : '物件尚未登錄',
        waitingFor: item.reason === 'owner_confirm' ? proxyFor : orgName(r.to),
        facts: [
          { label: '送出的組織', value: orgName(r.submittedBy) },
          ...(proxyFor ? [{ label: '代辦的屋主', value: proxyFor }] : []),
          { label: '受理的組織', value: orgName(r.to) },
          { label: '送出日期', value: day(r.submittedOn) },
        ],
      };
    }
    case 'inquiry': {
      const i = INQUIRIES.find((x) => x.code === ref.code)!;
      return {
        subject: '詢問',
        place: unitsPlace([LISTINGS.find((l) => l.code === i.listing)!.unit]),
        waitingFor: null,
        facts: [
          { label: '詢問人', value: i.name },
          { label: '內容', value: i.message },
          { label: '收到日期', value: day(i.receivedOn) },
        ],
      };
    }
    case 'repair': {
      const r = REPAIRS.find((x) => x.code === ref.code)!;
      const c = CASE_LIST.find((x) => x.code === r.case)!;
      return {
        subject: '修繕紀錄',
        place: unitsPlace(c.units),
        waitingFor: null,
        facts: [
          { label: '報修內容', value: r.description },
          { label: '回報管道', value: r.channel === 'link' ? '報修連結' : '電話' },
          { label: '報修日期', value: day(r.reportedOn) },
          ...counterpartyFacts(c),
        ],
      };
    }
  }
}

/**
 * 一個示範帳號在 today 看到的列，順序就是畫面的順序。
 * 待辦一律以規格基準日計算，再把日期平移到 today，所以哪一天打開，剩餘天數都相同。
 */
export function demoTodoRows(email: AccountEmail, today: SpecDate): MyTodoRow[] {
  const offset = offsetForRunDate(today);
  const day = (d: SpecDate) => shiftDate(d, offset);
  return todoFor(email, SPEC_BASE_DATE).map((item, index) => {
    const { kindOfCase, waitingFor, ...described } = describe(item, day);
    const code = item.ref.code;
    const signableOn = item.ref.kind === 'case' ? CASE_LIST.find((c) => c.code === code)?.delivery?.signableOn : undefined;
    const dueOn = item.deadline?.ruleKey === 'review-period' ? (item.deadline.dueOn ?? signableOn) : item.deadline?.dueOn;
    return {
      id: `${item.ref.kind}-${index}`,
      caseId: item.ref.kind === 'case' ? code : null,
      group: item.bucket,
      kind: item.ref.kind,
      ...described,
      action: isActionKey(item.reason) ? CASE_ACTION[item.reason](kindOfCase!) : DERIVED_ACTION[item.reason],
      waitingFor: item.bucket === 'waiting' ? waitingFor : null,
      dueLabel: item.deadline?.ruleKey === 'review-period' ? '可簽日' : '期限',
      dueDate: dueOn ? day(dueOn) : null,
      dueText: item.deadline ? dueTextOf(item.deadline, signableOn) : null,
      basis: basisOf(item.deadline),
    };
  });
}
