import { caseModel, SPINE_STEPS, SPINE_STEP_LABELS } from '../../case-model';
import { caseNameOf, deriveDetailParts } from '../../case-detail/derive';
import type { CaseDetailDeadline, CaseDetailItem, CaseDetailPrerequisite, CaseDetailView } from '../../case-detail/view';
import { statusPresentation } from '../../status-presentation';
import { factsOf, SPEC_NOW } from './case-facts';
import { orgOfAccount, DEMO_CASE_ACCOUNTS } from './case-list-rows';
import { ACCOUNTS } from './organizations';
import { CASES, type CaseRec } from './cases';
import { CONTRACTS } from './contracts';
import type { AccountEmail, OrgCode } from './codes';
import { offsetForRunDate, shiftDate, type SpecDate } from './dates';
import { CASE_ACTION, counterpartyFacts, DEMO_TODO_ACCOUNTS, demoTodoRows, orgName, personName, propertyAddress, unitsPlace } from './my-todo-rows';
import { caseListFor, propertyOfUnit } from './views';

// 新版案件詳情的資料（#874）：把示範資料的案件換成畫面要的形狀。只有純函式，不連資料庫。
// 看得到哪些案件由 views.ts 的 caseListFor 決定（規格 4.5），和案件列表相同；
// 步驟、前提、文件項目、狀態與原因由 case-model 推導，這裡只負責換成文字。
// 前提屬於別家業者時只寫生效與否（ADR-0106 決議 3）。文字不得出現示範資料的內部代號。

const ACCOUNT_LIST: readonly { email: AccountEmail; canLogin: boolean; memberships: readonly { org: OrgCode }[] }[] = ACCOUNTS;

/** 案件列表與我的待辦的示範帳號合在一起：從任一頁點進來，帳號都留得住。 */
export const DEMO_DETAIL_ACCOUNTS: readonly { email: AccountEmail; label: string }[] = [
  ...DEMO_CASE_ACCOUNTS,
  ...DEMO_TODO_ACCOUNTS.filter((t) => !DEMO_CASE_ACCOUNTS.some((c) => c.email === t.email)),
  // 前兩份清單沒有的組織成員：王家、黃家、張家這類屋主，不然他們的案件沒有帳號打得開
  ...ACCOUNT_LIST.filter((a) => a.canLogin && a.memberships.length > 0 && ![...DEMO_CASE_ACCOUNTS, ...DEMO_TODO_ACCOUNTS].some((d) => d.email === a.email)).map((a) => ({
    email: a.email,
    label: `${orgName(a.memberships[0].org)}：${a.email.split('@')[0]}`,
  })),
];

export function resolveDemoDetailAccount(value: string | undefined): AccountEmail {
  return DEMO_DETAIL_ACCOUNTS.find((a) => a.email === value)?.email ?? DEMO_DETAIL_ACCOUNTS[0].email;
}

const CASE_LIST: readonly CaseRec[] = CASES;

function visibleCodes(email: AccountEmail): ReadonlySet<string> {
  const org = orgOfAccount(email);
  return new Set(org ? caseListFor(org, { includeEnded: true }) : []);
}

/** 看得到這件案件的示範帳號，換帳號時只列這些。 */
export function detailAccountsFor(code: string): { email: AccountEmail; label: string }[] {
  return DEMO_DETAIL_ACCOUNTS.filter((a) => visibleCodes(a.email).has(code));
}

function awaitingOf(c: CaseRec): { headline: string; owner: string } | null {
  const a = c.awaiting;
  if (!a) return null;
  const owner = a.kind === 'host' ? orgName(c.host) : a.kind === 'org' ? orgName(a.org) : personName(a.party);
  return { headline: CASE_ACTION[a.action](c.kind), owner };
}

function nextStepOf(c: CaseRec, waiting: readonly string[], items: readonly CaseDetailItem[]): CaseDetailView['nextStep'] {
  if (c.state === 'aborted') return { headline: '案件已放棄', owner: null, tone: 'neutral' };
  if (waiting.length > 0) return { headline: `等${waiting.join('、')}生效`, owner: null, tone: 'warning' };
  const awaiting = awaitingOf(c);
  if (awaiting) return { ...awaiting, tone: 'progress' };
  if (c.state === 'active') return { headline: '生效中，沒有待處理的項目', owner: null, tone: 'success' };
  if (c.step === 6) return { headline: '案件已結束', owner: null, tone: 'neutral' };
  const open = items.find((i) => i.status !== 'done' && i.next);
  return open ? { headline: `${open.title}：${open.next}`, owner: null, tone: 'progress' } : { headline: '沒有待處理的項目', owner: null, tone: 'neutral' };
}

/**
 * 這件案件目前待辦的期限與依據（#900）。取自承辦人的「我的待辦」列，文字與推導就是那一份，不另寫一套；
 * 示範資料沒有「檢視者自己的待辦」這個關係，所以每個帳號看到的都是承辦人的列。同一條規則、同一個日期出現多列時只寫一次。
 */
function deadlinesOf(c: CaseRec, today: SpecDate): CaseDetailDeadline[] {
  const seen = new Set<string>();
  return demoTodoRows(c.assignee, today).flatMap((r) => {
    const key = `${r.basis?.label}|${r.dueDate}`;
    if (r.caseId !== c.code || !r.basis || seen.has(key)) return [];
    seen.add(key);
    return [{ dueLabel: r.dueLabel, dueDate: r.dueDate, dueText: r.dueText, basis: r.basis }];
  });
}

function detailOf(c: CaseRec, email: AccountEmail, day: (d: SpecDate) => SpecDate, today: SpecDate): CaseDetailView {
  const facts = factsOf(c);
  const otherOperator = new Set(c.links.filter((l) => CASE_LIST.find((x) => x.code === l.prerequisite)!.host !== c.host).map((l) => l.kind));
  const parts = deriveDetailParts({ facts, now: SPEC_NOW, day: (d) => day(d as SpecDate), otherOperator });
  const blockers = caseModel.deriveBlockers(facts);

  const visible = visibleCodes(email);
  const prerequisites: CaseDetailPrerequisite[] = c.links.map((link, index) => {
    const pre = CASE_LIST.find((x) => x.code === link.prerequisite)!;
    const effective = facts.prerequisites[index].effective;
    if (pre.host !== c.host) return { own: false, caseName: caseNameOf(pre.kind), effective };
    return { own: true, caseName: caseNameOf(pre.kind), effective, stateLabel: statusPresentation('case', pre.state).label, caseId: visible.has(pre.code) ? pre.code : null };
  });
  // 前提還沒有連結的案件：寫出還缺哪一種
  for (const b of blockers.filter((x) => !x.linked)) {
    prerequisites.push({ own: true, caseName: caseNameOf(b.caseKind), effective: false, stateLabel: '還沒有連結前提案件', caseId: null });
  }

  // 示範資料裡有合約詳情的案件，合約那一項連到文件頁（#875）；其他項目還沒有文件頁
  const hasContractPage = CONTRACTS.some((r) => r.case === c.code);
  const withDocument = (i: CaseDetailItem): CaseDetailItem => ({ ...i, documentId: hasContractPage && i.requirementKey.endsWith('.contract') ? c.code : null });
  const state = statusPresentation('case', c.state);
  const { step, stepNumber, progress } = parts;
  const factList = [
    { label: '狀態', value: state.label },
    { label: '步驟', value: `${SPINE_STEP_LABELS[step]}（第 ${stepNumber}／${SPINE_STEPS.length} 步）` },
    { label: '案件種類', value: caseNameOf(c.kind) },
    { label: '物件', value: propertyAddress(propertyOfUnit(c.units[0])) },
    { label: '主辦', value: orgName(c.host) },
    ...counterpartyFacts(c),
    ...(c.termStart && c.termEnd ? [{ label: '期間', value: `${day(c.termStart)} 至 ${day(c.termEnd)}` }] : []),
    { label: '到簽約的進度', value: progress.total > 0 ? `${progress.done}/${progress.total}` : '沒有要算的項目' },
    { label: '建立時間', value: day(c.createdOn) },
  ];

  return {
    id: c.code,
    title: unitsPlace(c.units),
    kind: c.kind,
    caseName: caseNameOf(c.kind),
    state: c.state,
    stateLabel: state.label,
    stateTone: state.tone,
    step,
    stepNumber,
    host: orgName(c.host),
    nextStep: nextStepOf(c, parts.waiting, parts.signingItems),
    prerequisites,
    progress,
    signingItems: parts.signingItems.map(withDocument),
    otherItems: parts.otherItems.map(withDocument),
    deadlines: deadlinesOf(c, today),
    facts: factList,
  };
}

/**
 * 一個示範帳號看一件案件的詳情；這個帳號看不到時回 null。
 * 狀態以規格基準日推導，日期再平移到 today，所以哪一天打開，看到的步驟與進度都相同。
 */
export function demoCaseDetail(email: AccountEmail, code: string, today: SpecDate): CaseDetailView | null {
  if (!visibleCodes(email).has(code)) return null;
  const c = CASE_LIST.find((x) => x.code === code);
  if (!c) return null;
  const offset = offsetForRunDate(today);
  return detailOf(c, email, (d) => shiftDate(d, offset), today);
}
