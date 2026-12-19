import { BUSINESS_DEFINITIONS, caseModel, deriveSigningProgress, type CaseKind } from '../../case-model';
import { CASE_STATUS_CLASS, type CaseListRow } from '../../case-list/row';
import { factsOf, SPEC_NOW } from './case-facts';
import { CASES, type CaseRec } from './cases';
import type { AccountEmail, OrgCode } from './codes';
import { offsetForRunDate, shiftDate, type SpecDate } from './dates';
import { counterpartyFacts, orgName, propertyAddress, unitsPlace } from './my-todo-rows';
import { ACCOUNTS } from './organizations';
import { caseListFor, propertyOfUnit } from './views';

// 新版案件列表的列（#872）：把示範資料的案件換成畫面的列。只有純函式，不連資料庫。
// 看得到哪些案件由 views.ts 的 caseListFor 決定（規格 4.5）；步驟、前提、文件項目與進度由 case-model 推導。
// 列的文字不得出現示範資料的內部代號（例如 L-05e）。

/** 示範資料規格 4.5 的六個帳號。 */
export const DEMO_CASE_ACCOUNTS = [
  { email: 'a.admin@example.com', label: '安家租賃管理：a.admin' },
  { email: 'b.admin@example.com', label: '好室包租：b.admin' },
  { email: 'd.admin@example.com', label: '全方位租賃：d.admin' },
  { email: 'c.admin@example.com', label: '大城不動產經紀：c.admin' },
  { email: 'chen.ming@example.com', label: '陳家（屋主）：chen.ming' },
  { email: 'lin@example.com', label: '林小姐（屋主）：lin' },
] as const satisfies readonly { email: AccountEmail; label: string }[];

export function resolveDemoCaseAccount(value: string | undefined): AccountEmail {
  return DEMO_CASE_ACCOUNTS.find((a) => a.email === value)?.email ?? DEMO_CASE_ACCOUNTS[0].email;
}

const CASE_LIST: readonly CaseRec[] = CASES;
const ACCOUNT_LIST: readonly { email: AccountEmail; memberships: readonly { org: OrgCode }[] }[] = ACCOUNTS;

export function orgOfAccount(email: AccountEmail): OrgCode | null {
  return ACCOUNT_LIST.find((a) => a.email === email)?.memberships[0]?.org ?? null;
}

const caseNameOf = (kind: string) => BUSINESS_DEFINITIONS[kind as CaseKind]?.caseName ?? kind;

function rowOf(c: CaseRec, day: (d: SpecDate) => SpecDate, viewer: OrgCode): CaseListRow {
  const facts = factsOf(c);
  const items = caseModel.deriveDocumentItems(facts, SPEC_NOW);
  const counterparts = counterpartyFacts(c);
  const factList = [{ label: '主辦', value: orgName(c.host) }, ...counterparts];
  if (c.termStart && c.termEnd) factList.push({ label: '期間', value: `${day(c.termStart)} 至 ${day(c.termEnd)}` });
  factList.push({ label: '建立日期', value: day(c.createdOn) });
  return {
    id: c.code,
    title: unitsPlace(c.units),
    property: propertyAddress(propertyOfUnit(c.units[0])),
    kind: c.kind,
    state: c.state,
    statusClass: CASE_STATUS_CLASS[c.state],
    step: caseModel.deriveSpineStep(facts),
    blockedBy: caseModel.deriveBlockers(facts).map((b) => caseNameOf(b.caseKind)),
    progress: deriveSigningProgress(items),
    host: orgName(c.host),
    termStart: c.termStart ? day(c.termStart) : null,
    termEnd: c.termEnd ? day(c.termEnd) : null,
    // 別組織主辦的案件讀不到文件資料（和資料庫的列一致）
    documentStates: c.host === viewer ? facts.documents.flatMap((d) => (d.subject ? [d.subject.state] : [])) : [],
    keywords: [BUSINESS_DEFINITIONS[c.kind].caseName, ...counterparts.map((f) => f.value)].join(' '),
    facts: factList,
    documents: items.filter((i) => i.status !== 'not_applicable' && i.step !== 'ongoing').map((i) => ({ title: i.title, status: i.status, required: i.required })),
  };
}

/**
 * 一個示範帳號看得到的全部案件（含已結束；預設檢視由列表元件過濾）。
 * 狀態以規格基準日推導，日期再平移到 today，所以哪一天打開，看到的步驟與進度都相同。
 */
export function demoCaseRows(email: AccountEmail, today: SpecDate): CaseListRow[] {
  const org = orgOfAccount(email);
  if (!org) return [];
  const offset = offsetForRunDate(today);
  const day = (d: SpecDate) => shiftDate(d, offset);
  const visible = new Set(caseListFor(org, { includeEnded: true }));
  return CASE_LIST.filter((c) => visible.has(c.code)).map((c) => rowOf(c, day, org));
}
