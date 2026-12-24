import type { DetailConfirm, DetailItem, DetailSection, DetailState } from '@/components/reui/templates/DashboardDetailTemplate';
import type { PrototypeTemplateProps } from '@/components/reui/templates/PrototypeTemplate';
import { SEND_TEXT } from '@/components/contract-doc/SendActions';
import { abandonPanelView } from '@/lib/case-abandon-view';
import { caseNameOf, deriveDetailParts } from '@/lib/case-detail/derive';
import { memberFactsOf } from '@/lib/case-detail/member-facts';
import { CASE_TAB, type CaseTabKey } from '@/lib/case-detail-tabs';
import { caseDetailNextStep, memberNextStep } from '@/lib/case-detail/next-step';
import { CASE_TAB_PARAM, caseDetailTabs } from '@/lib/case-detail/tabs';
import type { CaseDetailDeadline, CaseDetailMember, CaseDetailPrerequisite, CaseDetailView, CaseMainAction } from '@/lib/case-detail/view';
import { BUSINESS_DEFINITIONS, SPINE_STEP_LABELS, SPINE_STEPS, caseModel, type CaseFacts, type CaseKind, type CaseState, type DocumentFacts } from '@/lib/case-model';
import type { CaseListRow } from '@/lib/case-list/row';
import { DOC_ACTION_LABELS, primaryDocAction, visibleDocActionKeys } from '@/lib/contract-doc/actions';
import { CASE_ABANDON_TEXT } from '@/lib/labels/case-abandon-labels';
import { CASE_MEMBER_RELATION_LABELS } from '@/lib/labels/case-labels';
import type { CaseMemberRelation } from '@/lib/cases';
import { draftDeadline } from '@/lib/my-todo/real-todo';
import { DESIGN_SYSTEM_HREF } from '@/lib/nav/design-system';
import { NAV_LABEL, backTo } from '@/lib/nav/labels';
import { statusPresentation, statusValues } from '@/lib/status-presentation';
import { CASES_PROTOTYPE_HREF, PROTOTYPE_CASES, PROTOTYPE_MARK, SELF_RENTAL_OWNER, SIGNED_DOCUMENTS, casesPrototypeHref, longCases, prototypeShell, viewerOfCase, viewerOrg } from './prototype-cases';

// 案件詳情的原型（#1353、ADR-0119）：給使用者點著確認畫面與操作，資料全是假的，不讀資料庫。
// 假資料用正式的 CaseDetailView（lib/case-detail/view）。步驟、文件項目與進度用正式的推導（deriveDetailParts），
// 下一步用正式頁同一份規則（case-detail/next-step），頁籤用 caseDetailTabs，放棄案件用 abandonPanelView，送簽用文件頁的操作判斷；這裡只排出事實。
// 確認後串接時，把 prototypeCaseDetail 換成資料庫讀到的 CaseDetailView，caseDetailBlocks 與版型不重做。

/** 原型的「今天」。固定日期，畫面每次都一樣。 */
const TODAY = '2026-12-24';
const NOW = new Date(`${TODAY}T04:00:00Z`);
const CREATED_ON = '2026-11-20';

const pageHref = (id: string) => `${CASES_PROTOTYPE_HREF}/${encodeURIComponent(id)}`;
export const DOCUMENTS_PROTOTYPE_HREF = `${DESIGN_SYSTEM_HREF}/prototypes/documents`;
const DOC_SEPARATOR = '~';
const documentHref = (documentId: string) => `${DOCUMENTS_PROTOTYPE_HREF}/${encodeURIComponent(documentId)}`;

/** 每一種案件狀態的代表：標示列的「案件狀態」切到這一筆。 */
export const STATE_SAMPLES: Record<CaseState, string> = {
  draft: 'case-23',
  signing: 'case-1',
  active: 'case-2',
  move_out: 'case-10',
  settling: 'case-12',
  closed: 'case-25',
  aborted: 'case-27',
  terminated: 'case-26',
  expired: 'case-28',
};

/** 草稿已交付契約全文的日子（審閱期從這天起算）。沒有列出的草稿還沒交付。 */
const DELIVERED_ON: Record<string, string> = { 'case-13': '2026-12-22', 'case-23': '2026-12-18' };

const ENDED_OR_ACTIVE: readonly CaseState[] = ['active', 'move_out', 'settling', 'closed', 'terminated', 'expired'];
const LONG_SUFFIX = '（含地下二層平面車位編號 137 與屋頂儲藏室，管理委員會登記的門牌另有一個）';

interface Overrides {
  /** 資料很長：地址更長、主辦更長、成員很多，並打開共有與委託仲介兩個條件，多出文件項目。 */
  long?: boolean;
  /** 欄位沒有值：主辦是空的，沒有期間與成員。 */
  empty?: boolean;
  /** 案件成員身分：別的組織的成員，只有概況。 */
  member?: boolean;
}

const sameProperty = (a: CaseListRow, b: CaseListRow) => a.property === b.property && a.id !== b.id;
/** 列表「資料很多」的 200 件（long-N）照順序對到一件假案件；其他列就是自己。 */
const baseOf = (id: string): CaseListRow | undefined => {
  const n = /^long-(\d+)$/.exec(id)?.[1];
  return n ? PROTOTYPE_CASES[(Number(n) - 1) % PROTOTYPE_CASES.length] : PROTOTYPE_CASES.find((r) => r.id === id);
};
/** 原本的主辦（名稱被狀況改長或清空時，仍用原本的主辦判斷關係）。 */
const hostOf = (row: CaseListRow) => baseOf(row.id)?.host ?? row.host;
const partiesOf = (row: CaseListRow) => row.keywords.split(' ').slice(1).filter(Boolean);
const inForce = (row: CaseListRow) => caseModel.isCaseInForce({ caseKind: row.kind, state: row.state, termEnd: row.termEnd }, NOW);

function conditionsOf(row: CaseListRow, long: boolean) {
  const sibling = (kind: CaseKind) => PROTOTYPE_CASES.some((other) => sameProperty(row, other) && other.kind === kind && other.host === hostOf(row));
  if (row.kind !== 'lease') return { businessType: null, brokered: false, coOwned: long };
  return { businessType: sibling('management') ? 'managed' : 'self_managed', brokered: long || sibling('letting_mandate'), coOwned: long } as const;
}

/** 文件的簽署標的。生效以後全部已簽完；簽署中與草稿依 SIGNED_DOCUMENTS，前面幾份已完成，其餘還在簽或還是草稿。 */
function documentsOf(row: CaseListRow, conditions: ReturnType<typeof conditionsOf>): DocumentFacts[] {
  const definition = BUSINESS_DEFINITIONS[row.kind];
  const applicable = definition.documents.filter((d) => !d.appliesWhen || d.appliesWhen(conditions));
  const counted = applicable.filter((d) => d.required && d.step !== 'ongoing').sort((a, b) => Number(a.documentType === 'contract') - Number(b.documentType === 'contract'));
  const completed = { state: 'completed', contentReady: true, deliveredOn: '2026-10-15' } as const;
  const before = row.blockedBy.length > 0 || row.step === 'create' || row.step === 'parties';
  const out: DocumentFacts[] = counted.map((d, i): DocumentFacts => {
    const done = ENDED_OR_ACTIVE.includes(row.state) || i < (SIGNED_DOCUMENTS.get(baseOf(row.id)?.id ?? row.id) ?? 0);
    if (done) return { requirementKey: d.key, completionMethod: 'online', subject: completed };
    if (row.state === 'signing') return { requirementKey: d.key, completionMethod: 'online', subject: { state: 'signing', contentReady: true, deliveredOn: '2026-12-15' } };
    if (row.state !== 'draft' || before) return { requirementKey: d.key, completionMethod: 'online', subject: null };
    const contract = d.documentType === 'contract';
    return { requirementKey: d.key, completionMethod: 'online', subject: { state: 'draft', contentReady: contract, deliveredOn: contract ? (DELIVERED_ON[baseOf(row.id)?.id ?? row.id] ?? null) : null } };
  });
  for (const d of applicable.filter((x) => x.step === 'ongoing')) {
    if (row.state === 'active') out.push({ requirementKey: d.key, completionMethod: 'auto', subject: completed });
  }
  return out;
}

function prerequisitesOf(row: CaseListRow, conditions: ReturnType<typeof conditionsOf>) {
  const facts: CaseFacts['prerequisites'][number][] = [];
  const view: CaseDetailPrerequisite[] = [];
  for (const rule of caseModel.requirementsOf(row.kind, conditions).prerequisites) {
    const linked = PROTOTYPE_CASES.find((other) => sameProperty(row, other) && other.kind === rule.caseKind && other.host === hostOf(row));
    if (!linked) {
      view.push({ own: true, caseName: caseNameOf(rule.caseKind), effective: false, stateLabel: '還沒有連結前提案件', caseId: null });
      continue;
    }
    const effective = inForce(linked);
    facts.push({ link: rule.link, effective });
    view.push({ own: true, caseName: caseNameOf(rule.caseKind), effective, stateLabel: statusPresentation('case', linked.state).label, caseId: linked.id });
  }
  return { facts, view };
}

const LONG_NAMES = ['歐陽志明', '司馬怡君', '諸葛家豪', '上官美玲', '皇甫志偉', '東方淑芬', '夏侯國華', '慕容佩珊', '尉遲雅婷', '令狐建良', '宇文凱文', '長孫婉瑜', '端木思妤', '公孫俊宏'];

interface PrototypeMember {
  /** 成員的關係：案件成員區用正式的關係名稱（CASE_MEMBER_RELATION_LABELS），屬性用席位的名稱，和正式頁相同。 */
  relation: CaseMemberRelation;
  view: CaseDetailMember;
}

function membersOf(row: CaseListRow, conditions: ReturnType<typeof conditionsOf>, { long, empty, member }: Overrides): PrototypeMember[] {
  if (empty) return [];
  const seats = BUSINESS_DEFINITIONS[row.kind].seats.filter((s) => !s.appliesWhen || s.appliesWhen(conditions));
  const names = partiesOf(row);
  const active = !(['closed', 'aborted', 'terminated', 'expired'] as CaseState[]).includes(row.state);
  const rows: { relation: CaseMemberRelation; name: string }[] = names.slice(0, seats.length).map((name, i) => ({ relation: seats[i].relation, name }));
  if (long) {
    const coLessee: CaseMemberRelation = row.kind === 'lease' || row.kind === 'sublease' ? 'co_lessee' : (seats[1] ?? seats[0]).relation;
    for (const name of LONG_NAMES) rows.push({ relation: coLessee, name: `${name}（${row.title.slice(0, 8)}的共同承租人，另有英文名 Alexander Montgomery-Fitzgerald）` });
  }
  return rows.map((m, i) => ({
    relation: m.relation,
    view: {
      id: `${row.id}-member-${i + 1}`,
      relationLabel: CASE_MEMBER_RELATION_LABELS[m.relation],
      name: m.name,
      email: member ? null : long ? `party${i + 1}.co-tenant.with-a-very-long-mailbox-name@example-property-management.com.tw` : `party${i + 1}@example.com`,
      joinedOn: CREATED_ON,
      active,
    },
  }));
}

/** 一件假案件的詳情。找不到時是 null。 */
export function prototypeCaseDetail(id: string, overrides: Overrides = {}): CaseDetailView | null {
  const base = baseOf(id);
  const found = base && (base.id === id ? base : longCases().find((r) => r.id === id));
  if (!base || !found) return null;
  const { long = false, empty = false } = overrides;
  const row: CaseListRow = {
    ...found,
    title: long ? `${found.title}${LONG_SUFFIX}` : found.title,
    host: empty ? '' : long ? (base.host === SELF_RENTAL_OWNER ? `${base.host}（另有登記的英文名 Alexander Montgomery-Fitzgerald）` : `${base.host}股份有限公司桃園中壢服務中心暨北區租賃住宅管理部`) : found.host,
    termStart: empty ? null : found.termStart,
    termEnd: empty ? null : found.termEnd,
  };
  // 別人主辦的案件，看的人是案件成員（主辦與否看原本的主辦，不看「資料很長」「欄位沒有值」改過的名稱）。
  // 看的人依案件決定：屋主自己主辦的案件由屋主本人看（#1468），其餘由業者看
  const member = overrides.member === true || base.host !== viewerOrg(viewerOfCase(base.id));
  const kind = row.kind;
  const conditions = conditionsOf(row, long);
  const prerequisites = prerequisitesOf(row, conditions);
  const definition = BUSINESS_DEFINITIONS[kind];
  const seats = definition.seats.filter((s) => !s.appliesWhen || s.appliesWhen(conditions));
  const filledSeats = row.step === 'create' ? [] : row.step === 'parties' ? seats.slice(0, 1).map((s) => s.relation) : seats.map((s) => s.relation);
  const documents = documentsOf(row, conditions);
  const facts: CaseFacts = {
    caseKind: kind,
    state: row.state,
    conditions,
    targetCount: 1,
    filledSeats,
    authorityConfirmed: row.step !== 'create',
    prerequisites: prerequisites.facts,
    documents,
  };
  const parts = deriveDetailParts({ facts, now: NOW, day: (d) => d, otherOperator: new Set() });
  const withDocument = (item: CaseDetailView['signingItems'][number]) => ({
    ...item,
    documentId: documents.find((d) => d.requirementKey === item.requirementKey)?.subject ? `${row.id}${DOC_SEPARATOR}${item.requirementKey}` : null,
  });
  const state = statusPresentation('case', row.state);
  const prototypeMembers = membersOf(row, conditions, { ...overrides, member });
  const members = prototypeMembers.map((m) => m.view);
  // 屬性的成員用正式頁同一份規則（case-detail/member-facts）：有效的成員全部列出，名稱用席位的名稱；主辦組織看不到出租人與簽章人員這兩列
  const memberFacts = memberFactsOf(kind, prototypeMembers.filter((m) => m.view.active).map((m) => ({ relation: m.relation, name: m.view.name })), !member);
  const deliveredOn = DELIVERED_ON[base.id];
  const deadline = row.state === 'draft' && deliveredOn && !empty ? draftDeadline(kind, deliveredOn, TODAY) : null;
  const deadlines: CaseDetailDeadline[] = deadline ? [{ dueLabel: deadline.dueLabel, dueDate: deadline.dueDate, dueText: deadline.dueText, basis: deadline.basis }] : [];
  const signingItems = member ? [] : parts.signingItems.map(withDocument);
  const otherItems = member ? [] : parts.otherItems.map(withDocument);

  const common = {
    id: row.id,
    title: row.title,
    kind,
    caseName: caseNameOf(kind),
    state: row.state,
    stateLabel: state.label,
    stateTone: state.tone,
    step: parts.step,
    stepNumber: parts.stepNumber,
    host: row.host,
    members,
  };
  // 屬性照正式頁：案件成員身分沒有「步驟」，主辦組織在狀態後面多一列步驟
  const baseFacts = [
    { label: '狀態', value: state.label },
    { label: '案件種類', value: caseNameOf(kind) },
    { label: '物件', value: row.title },
    { label: '主辦', value: row.host },
    ...memberFacts,
    ...(row.termStart && row.termEnd ? [{ label: '期間', value: `${row.termStart} 至 ${row.termEnd}` }] : []),
  ];
  const created = { label: '建立時間', value: CREATED_ON };
  if (member) {
    return { ...common, nextStep: memberNextStep(row.state), prerequisites: [], progress: { done: 0, total: 0 }, signingItems: [], otherItems: [], deadlines: [], facts: [...baseFacts, created], scope: 'member', memberDocuments: [], canAddCoLessee: false, canCorrectMemberEmail: false };
  }

  const blocked = parts.waiting.length > 0;
  const nextItem = signingItems.find((i) => i.status !== 'done' && i.next);
  const mainAction = mainActionOf(row.state, blocked, nextItem);
  const abandon = abandonPanelView({
    state: row.state,
    isHost: true,
    readOnly: false,
    canAbandon: true,
    abandonBlocker: row.state === 'draft' ? null : row.state === 'signing' ? 'document_in_signing' : 'wrong_state',
  });
  return {
    ...common,
    nextStep: caseDetailNextStep({ kind, state: row.state, step: parts.step, waiting: parts.waiting, items: signingItems }),
    prerequisites: prerequisites.view,
    progress: parts.progress,
    signingItems,
    otherItems,
    deadlines,
    facts: [baseFacts[0], { label: '步驟', value: `${SPINE_STEP_LABELS[parts.step]}（第 ${parts.stepNumber}／${SPINE_STEPS.length} 步）` }, ...baseFacts.slice(1), { label: '到簽約的進度', value: parts.progress.total > 0 ? `${parts.progress.done}/${parts.progress.total}` : '沒有要算的項目' }, created],
    scope: 'host',
    canAddCoLessee: false,
    canCorrectMemberEmail: false,
    ...(mainAction ? { mainAction } : {}),
    ...(abandon ? { abandon } : {}),
  };
}

/**
 * 案件列表原型的一列：狀態、步驟、到簽約的進度與被擋住的前提都取自那一件的詳情，列表與詳情是同一個來源。
 * 被擋住的前提的算法和正式頁相同：只在生效之前擋住案件（case-detail/list-detail-steps.test.ts）。
 * 案件成員身分的詳情沒有進度，列表也不寫。
 */
export function prototypeListRow(row: CaseListRow): CaseListRow {
  const view = prototypeCaseDetail(row.id);
  if (!view) return row;
  const blockedBy = view.state === 'draft' || view.state === 'signing' ? view.prerequisites.filter((p) => !p.effective).map((p) => p.caseName) : [];
  return { ...row, state: view.state, step: view.step, blockedBy, progress: view.progress };
}

/** 下一步那一項合約的送簽（#945 的挑法）：草稿、沒有被前提擋住、那一項已可送簽。 */
function mainActionOf(state: CaseState, blocked: boolean, item: CaseDetailView['signingItems'][number] | undefined): CaseMainAction | null {
  if (state !== 'draft' || blocked || !item?.documentId) return null;
  const shown = visibleDocActionKeys('draft', { canWrite: true, hasCurrentSigner: false, paper: false, sendable: item.status === 'ready' });
  const keys = shown.filter((key) => key === 'send' || key === 'copy' || key === 'void');
  return { contractId: item.documentId, documentName: item.title, keys, primary: primaryDocAction(keys) };
}

// ---- CaseDetailView 換成詳情頁版型的資料與區塊 ----

const PROTOTYPE_RESULT = '這是原型，沒有寫入資料。';
const pendingText = (label: string) => `「${label}」的內容尚未製作。`;

export function itemsSection(id: string, title: string, items: CaseDetailView['signingItems'], count?: string): DetailSection {
  return {
    id,
    title,
    count,
    block: {
      kind: 'items',
      items: items.map((item) => ({
        id: item.requirementKey,
        title: item.title,
        suffix: item.required ? undefined : '（選填）',
        note: item.next,
        meta: item.statusLabel,
        tone: item.tone,
        href: item.documentId ? documentHref(item.documentId) : undefined,
      })),
    },
  };
}

function prerequisiteItem(p: CaseDetailPrerequisite, index: number): DetailItem {
  return {
    id: `prerequisite-${index}`,
    title: p.caseName,
    suffix: p.own ? `（${p.stateLabel}）` : '（別家業者）',
    meta: p.effective ? '已生效' : '尚未生效',
    tone: p.effective ? 'done' : 'todo',
    href: p.own && p.caseId ? pageHref(p.caseId) : undefined,
  };
}

/** 期限的依據：文字與我的待辦的摘要相同（components/my-todo/DeadlineBasis）。 */
function deadlineSection(deadlines: readonly CaseDetailDeadline[]): DetailSection {
  return {
    id: 'deadlines',
    title: '期限的依據',
    block: {
      kind: 'pairs',
      groups: deadlines.map((d, i) => ({
        id: `deadline-${i}`,
        pairs: [
          ...(d.dueDate || d.dueText ? [{ label: d.dueLabel, value: [d.dueDate, d.dueText].filter(Boolean).join('，') }] : []),
          { label: '來源', value: d.basis.originLabel },
          { label: '規則', value: d.basis.label },
          { label: '起算點', value: d.basis.startPoint },
          ...(d.basis.legalBasis.length > 0 ? [{ label: '條文', value: d.basis.legalBasis }] : []),
          ...(d.basis.note ? [{ label: d.basis.origin === 'statutory' ? '說明' : '理由', value: d.basis.note }] : []),
        ],
      })),
    },
  };
}

export function abandonSection(view: NonNullable<CaseDetailView['abandon']>): DetailSection {
  const lines =
    view.mode === 'withdraw_first'
      ? [CASE_ABANDON_TEXT.signingLead]
      : view.mode === 'abandon_completed'
        ? [CASE_ABANDON_TEXT.completedLead, CASE_ABANDON_TEXT.completedOrder]
        : [view.draft ? CASE_ABANDON_TEXT.draftLead : CASE_ABANDON_TEXT.signingIdleLead];
  const action: DetailConfirm = {
    label: CASE_ABANDON_TEXT.submit,
    variant: 'danger',
    disabledReason: view.mode === 'withdraw_first' ? CASE_ABANDON_TEXT.signingOrder : undefined,
    dialog: { title: CASE_ABANDON_TEXT.confirmTitle, description: CASE_ABANDON_TEXT.confirmBody, lines: [CASE_ABANDON_TEXT.notTerminate], confirm: CASE_ABANDON_TEXT.confirmOk, cancel: CASE_ABANDON_TEXT.confirmCancel },
    result: `已確認放棄案件。${PROTOTYPE_RESULT}`,
  };
  return { id: 'abandon', title: CASE_ABANDON_TEXT.title, block: { kind: 'confirm', lines: [...lines, CASE_ABANDON_TEXT.notTerminate], action } };
}

export function membersSection(members: readonly CaseDetailMember[]): DetailSection {
  const withEmail = members.some((m) => m.email);
  return {
    id: 'members',
    title: '案件成員',
    count: String(members.filter((m) => m.active).length),
    block: {
      kind: 'table',
      columns: [{ key: 'relation', label: '關係' }, { key: 'name', label: '姓名' }, ...(withEmail ? [{ key: 'email', label: 'Email' }] : []), { key: 'joinedOn', label: '加入日期' }],
      rows: members.map((m) => ({ id: m.id, muted: !m.active, cells: { relation: m.relationLabel, name: m.name, email: m.email ?? '', joinedOn: `${m.joinedOn}${m.active ? '' : '・已結束'}` } })),
    },
  };
}

/** 概況的分區，順序照正式頁（components/case-detail/CaseDetailNext）。這次不做的區塊不放。 */
export function overviewSections(view: CaseDetailView): DetailSection[] {
  const scope = view.scope ?? 'host';
  const sections: DetailSection[] = [];
  if (view.deadlines.length > 0) sections.push(deadlineSection(view.deadlines));
  if (view.prerequisites.length > 0) sections.push({ id: 'prerequisites', title: '前提案件', block: { kind: 'items', items: view.prerequisites.map(prerequisiteItem) } });
  if (view.signingItems.length > 0) sections.push(itemsSection('signing', '到簽約的文件項目', view.signingItems, `${view.progress.done}/${view.progress.total}`));
  if (view.otherItems.length > 0) sections.push(itemsSection('other', '選填與生效後的文件項目', view.otherItems));
  if (view.signingItems.length + view.otherItems.length === 0) {
    sections.push({ id: 'documents', title: '文件項目', block: { kind: 'text', text: scope === 'member' ? '文件項目由主辦組織處理，這裡只顯示案件概況。' : '沒有要處理的文件項目。' } });
  }
  // 沒有成員時整區不顯示，和正式頁 components/case-detail/CaseMembers.tsx 相同（原型沒有加入共同承租人的入口）
  if (view.members && view.members.length > 0) sections.push(membersSection(view.members));
  if (scope === 'host' && view.abandon) sections.push(abandonSection(view.abandon));
  return sections;
}

/** 詳情頁版型要的資料。query 是網址上要保留的參數（狀況），頁籤的入口帶著它。 */
export function caseDetailBlocks(view: CaseDetailView, tab: string | undefined, query = ''): NonNullable<PrototypeTemplateProps['detail']> {
  const scope = view.scope ?? 'host';
  const plan = caseDetailTabs({ kind: view.kind, state: view.state, scope, available: [CASE_TAB.billing, CASE_TAB.handover, CASE_TAB.settlement, CASE_TAB.events] });
  const current = plan.tabs.find((t) => t.key === tab)?.key ?? plan.defaultKey;
  const tabHref = (key: CaseTabKey) => `${pageHref(view.id)}?${new URLSearchParams([...new URLSearchParams(query), [CASE_TAB_PARAM, key]]).toString()}`;
  const gotoLabel = plan.linkToTab ? plan.tabs.find((t) => t.key === plan.linkToTab)?.label : undefined;
  const main = scope === 'host' && view.mainAction?.primary === 'send' ? view.mainAction : undefined;
  return {
    status: { label: view.stateLabel, tone: view.stateTone },
    context: `${view.caseName}，主辦：${view.host}`,
    facts: view.facts,
    action: main && {
      label: DOC_ACTION_LABELS.send,
      variant: 'primary',
      dialog: { title: SEND_TEXT.title(main.documentName), description: SEND_TEXT.warning, confirm: SEND_TEXT.confirm, cancel: SEND_TEXT.cancel },
      result: `已確認送簽「${main.documentName}」。${PROTOTYPE_RESULT}`,
    },
    lead: {
      headline: view.nextStep.headline,
      owner: view.nextStep.owner,
      link: plan.linkToTab && gotoLabel ? { label: `前往「${gotoLabel}」`, href: tabHref(plan.linkToTab), tab: plan.linkToTab } : undefined,
    },
    tabs: {
      label: '案件詳情的頁籤',
      current,
      param: CASE_TAB_PARAM,
      items: plan.tabs.map((t) => (t.key === CASE_TAB.overview ? { key: t.key, label: t.label, sections: overviewSections(view) } : { key: t.key, label: t.label, pending: pendingText(t.label) })),
    },
  };
}

// ---- 原型的狀況與頁面 ----

const SITUATIONS = [
  { id: 'normal', label: '一般' },
  { id: 'empty', label: '欄位沒有值' },
  { id: 'long', label: '資料很長' },
  { id: 'member', label: '案件成員身分' },
  { id: 'forbidden', label: '沒有權限' },
  { id: 'missing', label: '找不到' },
  { id: 'loading', label: '載入中' },
  { id: 'error', label: '載入失敗' },
] as const;
type Situation = (typeof SITUATIONS)[number]['id'];
export const CASE_DETAIL_SITUATIONS: readonly Situation[] = SITUATIONS.map((s) => s.id);

const LIST = { label: NAV_LABEL.cases, href: CASES_PROTOTYPE_HREF };
const MISSING: DetailState = { kind: 'unavailable', title: '找不到案件', text: '這個案件不存在，或你不是這個案件的成員。請回到案件列表選擇案件。', back: { label: backTo(NAV_LABEL.cases), href: CASES_PROTOTYPE_HREF } };
const FORBIDDEN: DetailState = { kind: 'unavailable', title: '案件詳情', text: '目前的身分沒有查看案件的權限。請從左上角切換身分。', back: { label: backTo(NAV_LABEL.cases), href: CASES_PROTOTYPE_HREF } };

export function caseDetailPrototype(id: string, param?: string | string[], tab?: string | string[]): PrototypeTemplateProps {
  const situation: Situation = SITUATIONS.find((s) => s.id === param)?.id ?? 'normal';
  const query = situation === 'normal' ? '' : `state=${situation}`;
  const view = prototypeCaseDetail(id, { long: situation === 'long', empty: situation === 'empty', member: situation === 'member' });
  const states = statusValues('case') as CaseState[];
  const viewer = viewerOfCase(id);
  const situations = [
    // 各狀態的樣本是業者的案件；屋主只看自己這一件，不列這一組
    ...(viewer === 'owner'
      ? []
      : [
          {
            label: '切換案件狀態',
            current: view?.state ?? '',
            options: states.map((state) => ({ id: state, label: statusPresentation('case', state).label, href: pageHref(STATE_SAMPLES[state]) })),
          },
        ]),
    { label: '切換要看的狀況', current: situation, options: SITUATIONS.map((s) => ({ ...s, href: s.id === 'normal' ? pageHref(id) : `${pageHref(id)}?state=${s.id}` })) },
  ];
  const base = { mark: PROTOTYPE_MARK, shell: prototypeShell('cases', viewer), parent: { ...LIST, href: casesPrototypeHref(viewer) }, situations };
  const unavailable = (state: DetailState, title: string) => ({ ...base, title, detail: { state } });
  if (!view || situation === 'missing') return unavailable(MISSING, '找不到案件');
  if (situation === 'forbidden') return unavailable(FORBIDDEN, '案件詳情');
  if (situation === 'loading') return { ...base, title: view.title, detail: { state: { kind: 'loading' } } };
  if (situation === 'error') return { ...base, title: view.title, detail: { state: { kind: 'error', text: '案件讀取失敗。請重新載入，仍然讀不到時請聯絡管理員。', retry: { label: '重新載入', href: pageHref(id) } } } };
  return { ...base, title: view.title, detail: caseDetailBlocks(view, typeof tab === 'string' ? tab : undefined, query) };
}

/** 網址上的一段解碼一次。解不開（不是合法的百分比編碼）時是 null，當成找不到，不拋出例外。 */
function decodeSegment(segment: string): string | null {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

/**
 * 文件項目連到的合約文件頁：還沒做，寫明是暫用頁。網址是「案件代號~文件項目」。
 * segment 是網址上原樣的那一段，只在這裡解碼一次（頁面檔不解碼）。
 */
export function prototypeDocument(segment: string): PrototypeTemplateProps {
  const [caseId, requirementKey] = (decodeSegment(segment) ?? '').split(DOC_SEPARATOR);
  const view = caseId ? prototypeCaseDetail(caseId) : null;
  const item = view && [...view.signingItems, ...view.otherItems].find((i) => i.requirementKey === requirementKey);
  const back = view ? { label: view.title, href: pageHref(view.id) } : LIST;
  return {
    title: item?.title ?? '合約文件',
    mark: PROTOTYPE_MARK,
    shell: prototypeShell('cases', caseId ? viewerOfCase(caseId) : 'practice'),
    parent: back,
    pending: { title: '合約文件頁尚未製作', description: '案件詳情確認之後，才做這一頁。', back: { label: view ? '返回案件詳情' : backTo(NAV_LABEL.cases), href: back.href } },
  };
}
