import type { ReactNode } from 'react';
import type { DashboardDetailTemplateProps, DetailConfirm, DetailItem, DetailSection } from '@/components/reui/templates/DashboardDetailTemplate';
import { CASE_TAB, type CaseTabKey } from '@/lib/case-detail-tabs';
import { DOC_ACTION_LABELS } from '@/lib/contract-doc/actions';
import { CASE_ABANDON_TEXT } from '@/lib/labels/case-abandon-labels';
import { SEND_TEXT } from '@/lib/labels/contract-send-labels';
import { CASE_TAB_PARAM, caseDetailTabs } from './tabs';
import type { CaseDetailDeadline, CaseDetailItem, CaseDetailMember, CaseDetailMemberDocument, CaseDetailPrerequisite, CaseDetailView } from './view';

// 案件詳情的畫面資料（#1353、#1394）：CaseDetailView 換成詳情頁版型 DashboardDetailTemplate 的頁首、下一步、屬性、頁籤與分區。
// 展示站的原型（lib/design-system/prototype-case-detail.ts）與正式頁（components/case-detail/CaseDetailNext.tsx）用同一份，
// 所以同一份資料在兩邊的頁首、主要動作、下一步與屬性的文字相同。兩邊只差連結（原型連到展示站的頁，正式頁連到真實的頁）
// 與動作：原型的動作只開確認對話框、不寫入資料；正式頁傳 live，頁首、文件項目列與概況最後一段換成真實的動作元件。
// 「下一步」不寫現在輪到誰（ADR-0119 決議 8），所以不傳負責人。

const PROTOTYPE_RESULT = '這是原型，沒有寫入資料。';
const pendingText = (label: string) => `「${label}」的內容尚未製作。`;

/** 載入中、載入失敗、找不到、沒有權限的標題與說明。原型與正式頁相同。 */
export const CASE_DETAIL_TEXT = {
  title: '案件詳情',
  missingTitle: '找不到案件',
  missing: '這個案件不存在，或你不是這個案件的成員。請回到案件列表選擇案件。',
  forbidden: '目前的身分沒有查看案件的權限。請從左上角切換身分。',
  error: '案件讀取失敗。請重新載入，仍然讀不到時請聯絡管理員。',
} as const;

/** 頁籤列的名稱，給報讀器辨識。 */
export const CASE_TABS_LABEL = '案件內容';

/** 連結：案件詳情、文件項目連到的文件頁、這一頁的某個頁籤。 */
export interface CaseDetailLinks {
  caseHref: (caseId: string) => string;
  documentHref: (documentId: string) => string;
  tabHref: (key: CaseTabKey) => string;
}

/** 正式頁的真實動作與頁籤內容。沒有傳時是原型：動作只開確認對話框，其他頁籤寫尚未製作。 */
export interface CaseDetailLive {
  /** 頁首右端的主要動作，至多一個。 */
  mainAction?: ReactNode;
  /** 文件項目列底下的動作（例如重送附件二、撤回）。 */
  itemExtra?: (item: CaseDetailItem) => ReactNode;
  /** 概況分區之後的區塊（共有人同意、通知出租人、案件成員、終止委託、放棄案件等）。有這一項時不畫原型的案件成員與放棄案件分區。 */
  overviewExtra?: ReactNode;
  /** 其他頁籤的內容；沒有內容的頁籤不顯示。 */
  panes?: Partial<Record<Exclude<CaseTabKey, 'overview'>, ReactNode>>;
}

export function itemsSection(id: string, title: string, items: readonly CaseDetailItem[], count: string | undefined, documentHref: (documentId: string) => string, extra?: (item: CaseDetailItem) => ReactNode): DetailSection {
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
        extra: extra?.(item) ?? undefined,
      })),
    },
  };
}

function prerequisiteItem(p: CaseDetailPrerequisite, index: number, caseHref: (caseId: string) => string): DetailItem {
  return {
    id: `prerequisite-${index}`,
    title: p.caseName,
    suffix: p.own ? `（${p.stateLabel}）` : '（別家業者）',
    meta: p.effective ? '已生效' : p.own && p.ended ? '已結束' : '尚未生效',
    tone: p.effective ? 'done' : 'todo',
    href: p.own && p.caseId ? caseHref(p.caseId) : undefined,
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

/** 案件成員的合約文件（#952）：一列一份非草稿的合約，連到文件頁。 */
function memberDocumentsSection(items: readonly CaseDetailMemberDocument[], documentHref: (documentId: string) => string): DetailSection {
  return {
    id: 'member-documents',
    title: '合約文件',
    block: { kind: 'items', items: items.map((d) => ({ id: d.contractId, title: d.title, meta: d.statusLabel, tone: 'current', href: documentHref(d.contractId) })) },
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

/** 概況的分區，順序照正式頁。live 有概況最後一段時，案件成員與放棄案件由真實的元件畫。 */
export function overviewSections(view: CaseDetailView, links: Pick<CaseDetailLinks, 'caseHref' | 'documentHref'>, live?: CaseDetailLive): DetailSection[] {
  const scope = view.scope ?? 'host';
  const sections: DetailSection[] = [];
  // 文件項目列上的操作只給主辦組織（#1047）
  const extra = scope === 'host' ? live?.itemExtra : undefined;
  if (view.deadlines.length > 0) sections.push(deadlineSection(view.deadlines));
  if (view.prerequisites.length > 0) sections.push({ id: 'prerequisites', title: '前提案件', block: { kind: 'items', items: view.prerequisites.map((p, i) => prerequisiteItem(p, i, links.caseHref)) } });
  if (view.signingItems.length > 0) sections.push(itemsSection('signing', '到簽約的文件項目', view.signingItems, `${view.progress.done}/${view.progress.total}`, links.documentHref, extra));
  if (view.otherItems.length > 0) sections.push(itemsSection('other', '選填與生效後的文件項目', view.otherItems, undefined, links.documentHref, extra));
  const memberDocuments = view.memberDocuments ?? [];
  if (memberDocuments.length > 0) sections.push(memberDocumentsSection(memberDocuments, links.documentHref));
  if (view.signingItems.length + view.otherItems.length === 0 && memberDocuments.length === 0) {
    sections.push({ id: 'documents', title: '文件項目', block: { kind: 'text', text: scope === 'member' ? '文件項目由主辦組織處理，這裡只顯示案件概況。' : '沒有要處理的文件項目。' } });
  }
  if (live?.overviewExtra !== undefined) return sections;
  // 沒有成員時整區不顯示，和正式頁 components/case-detail/CaseMembers.tsx 相同（原型沒有加入共同承租人的入口）
  if (view.members && view.members.length > 0) sections.push(membersSection(view.members));
  if (scope === 'host' && view.abandon) sections.push(abandonSection(view.abandon));
  return sections;
}

/** 原型的主要動作：送簽要再次確認，確認後只顯示結果。 */
function prototypeAction(view: CaseDetailView): DetailConfirm | undefined {
  const main = (view.scope ?? 'host') === 'host' && view.mainAction?.primary === 'send' ? view.mainAction : undefined;
  return (
    main && {
      label: DOC_ACTION_LABELS.send,
      variant: 'primary',
      dialog: { title: SEND_TEXT.title(main.documentName), description: SEND_TEXT.warning, confirm: SEND_TEXT.confirm, cancel: SEND_TEXT.cancel },
      result: `已確認送簽「${main.documentName}」。${PROTOTYPE_RESULT}`,
    }
  );
}

export type CaseDetailBlocks = Pick<DashboardDetailTemplateProps, 'status' | 'context' | 'facts' | 'action' | 'actionNode' | 'lead' | 'tabs'>;

/**
 * 詳情頁版型要的資料。tab 是網址上指定的頁籤；不認得時開預設頁籤。
 * 原型（沒有 live）的頁籤一律全部有入口，其他頁籤寫尚未製作；正式頁只顯示 live.panes 有內容的頁籤。
 */
export function caseDetailBlocks(view: CaseDetailView, tab: string | undefined, links: CaseDetailLinks, live?: CaseDetailLive): CaseDetailBlocks {
  const scope = view.scope ?? 'host';
  const available: CaseTabKey[] = live
    ? (Object.keys(live.panes ?? {}) as Exclude<CaseTabKey, 'overview'>[]).filter((key) => live.panes?.[key] != null)
    : [CASE_TAB.billing, CASE_TAB.handover, CASE_TAB.settlement, CASE_TAB.events];
  const plan = caseDetailTabs({ kind: view.kind, state: view.state, scope, available });
  const current = plan.tabs.find((t) => t.key === tab)?.key ?? plan.defaultKey;
  const gotoLabel = plan.linkToTab ? plan.tabs.find((t) => t.key === plan.linkToTab)?.label : undefined;
  const overview = { sections: overviewSections(view, links, live), after: live?.overviewExtra };
  return {
    status: { label: view.stateLabel, tone: view.stateTone },
    context: `${view.caseName}，主辦：${view.host}`,
    facts: view.facts,
    ...(live ? { actionNode: scope === 'host' ? live.mainAction : undefined } : { action: prototypeAction(view) }),
    lead: {
      headline: view.nextStep.headline,
      link: plan.linkToTab && gotoLabel ? { label: `前往「${gotoLabel}」`, href: links.tabHref(plan.linkToTab), tab: plan.linkToTab } : undefined,
    },
    tabs: {
      label: CASE_TABS_LABEL,
      current,
      param: CASE_TAB_PARAM,
      items: plan.tabs.map((t) =>
        t.key === CASE_TAB.overview ? { key: t.key, label: t.label, ...overview } : live ? { key: t.key, label: t.label, content: live.panes?.[t.key] } : { key: t.key, label: t.label, pending: pendingText(t.label) },
      ),
    },
  };
}
