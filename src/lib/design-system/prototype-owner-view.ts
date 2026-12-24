import type { DetailConfirm, DetailItem, DetailSection } from '@/components/reui/templates/DashboardDetailTemplate';
import type { PrototypeTemplateProps, Situations } from '@/components/reui/templates/PrototypeTemplate';
import { abandonPanelView } from '@/lib/case-abandon-view';
import { caseNameOf, deriveDetailParts } from '@/lib/case-detail/derive';
import { memberFactsOf } from '@/lib/case-detail/member-facts';
import { caseDetailNextStep } from '@/lib/case-detail/next-step';
import type { CaseDetailMember, CaseDetailView } from '@/lib/case-detail/view';
import { BUSINESS_DEFINITIONS, SPINE_STEP_LABELS, SPINE_STEPS, type CaseFacts, type CaseState, type DocumentFacts } from '@/lib/case-model';
import { CASE_MEMBER_RELATION_LABELS } from '@/lib/labels/case-labels';
import type { CaseMemberRelation } from '@/lib/cases';
import { adminMenuFor } from '@/lib/nav';
import { DESIGN_SYSTEM_HREF } from '@/lib/nav/design-system';
import { NAV_LABEL } from '@/lib/nav/labels';
import { statusPresentation } from '@/lib/status-presentation';
import { abandonSection, itemsSection, membersSection } from './prototype-case-detail';
import { CASES_PROTOTYPE_HREF, PROTOTYPE_MARK, prototypeShell } from './prototype-cases';

// 屋主看包租案件的原型（#1379）：業者主辦的案件，契約送簽之前與之後，屋主打開這件案件會看到什麼。
// 同一件案件擺兩種做法比：做法一送簽之前只看步驟與輪到自己的事；做法二從一開始就和業者看到同樣的進度與文件狀態。
// 假資料，不讀資料庫。步驟、文件項目與進度用正式的推導（deriveDetailParts），下一步與放棄案件用正式頁同一份規則；版面沿用案件詳情的版型。
// 這裡只排出事實與「誰看得到什麼」，沒有新的欄位、狀態或名稱：文件項目的名稱與狀態取自案件模型，屋主輪到的事由「簽署中」的項目推出。

export const OWNER_VIEW_HREF = `${DESIGN_SYSTEM_HREF}/prototypes/case-owner-view`;

export const OWNER_VIEW_VIEWERS = ['host', 'owner'] as const;
export const OWNER_VIEW_WAYS = ['1', '2'] as const;
export const OWNER_VIEW_PHASES = ['before', 'after'] as const;
export const OWNER_VIEW_SITUATIONS = ['normal', 'no-todo', 'long', 'loading', 'error'] as const;

export interface OwnerViewParams {
  who: (typeof OWNER_VIEW_VIEWERS)[number];
  way: (typeof OWNER_VIEW_WAYS)[number];
  phase: (typeof OWNER_VIEW_PHASES)[number];
  state: (typeof OWNER_VIEW_SITUATIONS)[number];
}

const pick = <T extends string>(allowed: readonly T[], value: unknown): T | undefined => {
  const one = Array.isArray(value) ? value[0] : value;
  return allowed.find((a) => a === one);
};

/** 網址參數轉成一種組合。不認得的值用預設；業者沒有「做法」與「狀況」，固定是做法一與一般。 */
export function ownerViewParams(raw: Partial<Record<keyof OwnerViewParams, unknown>>): OwnerViewParams {
  const who = pick(OWNER_VIEW_VIEWERS, raw.who) ?? 'host';
  const phase = pick(OWNER_VIEW_PHASES, raw.phase) ?? 'before';
  if (who === 'host') return { who, way: '1', phase, state: 'normal' };
  return { who, way: pick(OWNER_VIEW_WAYS, raw.way) ?? '1', phase, state: pick(OWNER_VIEW_SITUATIONS, raw.state) ?? 'normal' };
}

/** 一種組合的網址。業者沒有做法與狀況，不寫；一般狀況不寫 state。 */
export function ownerViewHref(p: OwnerViewParams): string {
  const query = new URLSearchParams({ who: p.who });
  if (p.who === 'owner') query.set('way', p.way);
  query.set('phase', p.phase);
  if (p.who === 'owner' && p.state !== 'normal') query.set('state', p.state);
  return `${OWNER_VIEW_HREF}?${query.toString()}`;
}

// ---- 示範資料 ----

const TODAY_NOW = new Date('2026-12-24T04:00:00Z');
const CREATED_ON = '2026-11-20';
const HOST = '安心租賃管理';
const LESSOR = '陳美玲';
const TITLE = '民生東路二段 88 號 3 樓之 2';
const LONG_SUFFIX = '（含地下二層平面車位編號 137 與屋頂儲藏室，管理委員會登記的門牌另有一個）';
const KIND = 'master_lease' as const;
const DEFINITION = BUSINESS_DEFINITIONS[KIND];
const KEYS = { coOwner: 'master_lease.co_owner_consent', contract: 'master_lease.contract', sublease: 'master_lease.sublease_consent' } as const;

type Phase = OwnerViewParams['phase'];
const STATE_OF: Record<Phase, CaseState> = { before: 'draft', after: 'signing' };

/**
 * 共有人同意書在簽，契約與轉租同意確認書還沒準備好（之前）；共有人同意書簽完，契約與確認書一起在簽（之後）。
 * 包租契約書和附件二（轉租同意確認書）同一個動作送出，確認書送不出去時兩份都不送（ADR-0112 決議 5，lib/contracts/send-check.ts、
 * lib/case-documents/sublease-consent.ts 的 subleaseConsentSendBlock），所以送簽之後兩份同時是簽署中。
 */
function documentsOf(phase: Phase): DocumentFacts[] {
  const subject = (state: 'signing' | 'completed') => ({ state, contentReady: true, deliveredOn: '2026-12-15' }) as const;
  return phase === 'before'
    ? [{ requirementKey: KEYS.coOwner, completionMethod: 'online', subject: subject('signing') }]
    : [
        { requirementKey: KEYS.coOwner, completionMethod: 'online', subject: subject('completed') },
        { requirementKey: KEYS.contract, completionMethod: 'online', subject: subject('signing') },
        { requirementKey: KEYS.sublease, completionMethod: 'online', subject: subject('signing') },
      ];
}

const LONG_NAMES = { lessor: '歐陽志明（與其他共有人另有登記的英文名 Alexander Montgomery-Fitzgerald）', lessee: `${HOST}股份有限公司桃園中壢服務中心暨北區租賃住宅管理部`, practitioner: '司馬怡君（租賃住宅管理人員，另有英文名 Penelope Wellington-Smythe）' };

function membersOf(phase: Phase, viewer: OwnerViewParams['who'], long: boolean): { relation: CaseMemberRelation; view: CaseDetailMember }[] {
  const names = long ? LONG_NAMES : { lessor: LESSOR, lessee: HOST, practitioner: '林志豪' };
  const relations: CaseMemberRelation[] = phase === 'before' ? ['lessor', 'lessee'] : ['lessor', 'lessee', 'practitioner'];
  return relations.map((relation, i) => ({
    relation,
    view: {
      id: `owner-view-member-${i + 1}`,
      relationLabel: CASE_MEMBER_RELATION_LABELS[relation],
      name: names[relation as keyof typeof names],
      // 別的組織的成員讀不到其他成員的 Email（#966）
      email: viewer === 'host' ? (long ? `party${i + 1}.with-a-very-long-mailbox-name@example-property-management.com.tw` : `party${i + 1}@example.com`) : null,
      joinedOn: CREATED_ON,
      active: true,
    },
  }));
}

// ---- 誰看得到什麼 ----

/** 屋主看到的做法：做法一送簽之前只有步驟，送簽之後和業者相同；做法二一開始就和業者相同。業者永遠看得到。 */
export function showsProgress(p: OwnerViewParams): boolean {
  return p.who === 'host' || p.way === '2' || p.phase === 'after';
}

// ---- 屋主輪到的事 ----

interface OwnerTodo {
  /** 事項的說明，寫在文件項目名稱下一行。 */
  note: string;
  /** 按鈕的字。 */
  action: string;
}

/** 屋主輪到的事，由「簽署中」的文件項目推出：共有人同意書要填共有人的聯絡資料與表達自己的同意，契約要簽署。 */
const OWNER_TODOS: Record<string, readonly OwnerTodo[]> = {
  [KEYS.coOwner]: [
    { note: '填寫共有人的聯絡資料', action: '填寫聯絡資料' },
    { note: '確認你對出租共有物的同意', action: '同意' },
  ],
  // 送簽之後兩件同時輪到屋主：按鈕名稱必須分得出是哪一件，讀螢幕的人只聽按鈕名稱也知道要簽哪一份（PR 1430 的 CI 兩顆都叫「簽署」）
  [KEYS.contract]: [{ note: '簽署合約', action: '簽署合約' }],
  // 轉租同意確認書只有出租人簽（定義的 signers）
  [KEYS.sublease]: [{ note: '簽署同意轉租確認書', action: '簽署確認書' }],
};
/** 屋主看到的文件項目說明：不是輪到屋主的項目，只說由主辦組織處理，不寫業者的動作提示（準備這份文件、可以送簽、先填寫交付日等）。 */
export const OWNER_WAITING_NOTE = '由主辦組織準備中';
const ownerNoteOf = (item: CaseDetailView['signingItems'][number]): string | null => (item.status === 'done' ? null : item.status === 'signing' ? item.next : OWNER_WAITING_NOTE);
const PROTOTYPE_RESULT = '這是原型，沒有寫入資料。';

function todoItems(items: CaseDetailView['signingItems']): DetailItem[] {
  return items
    .filter((item) => item.status === 'signing')
    .flatMap((item) =>
      (OWNER_TODOS[item.requirementKey] ?? []).map((todo, i): DetailItem => {
        const action: DetailConfirm = {
          label: todo.action,
          variant: 'primary',
          dialog: { title: todo.note, description: `${todo.note}。原型只示範這一步，不會存檔。`, confirm: '確認', cancel: '取消' },
          result: `已確認「${todo.note}」。${PROTOTYPE_RESULT}`,
        };
        return { id: `todo-${item.requirementKey}-${i}`, title: item.title, note: todo.note, meta: '輪到你', tone: 'current', action };
      }),
    );
}

// ---- 一種組合的頁面 ----

function viewOf(p: OwnerViewParams) {
  const long = p.state === 'long';
  const host = p.who === 'host';
  const state = STATE_OF[p.phase];
  const conditions = { businessType: null, brokered: false, coOwned: true } as const;
  const members = membersOf(p.phase, p.who, long);
  const facts: CaseFacts = {
    caseKind: KIND,
    state,
    conditions,
    targetCount: 1,
    filledSeats: members.map((m) => m.relation),
    authorityConfirmed: true,
    prerequisites: [],
    documents: documentsOf(p.phase),
  };
  const parts = deriveDetailParts({ facts, now: TODAY_NOW, day: (d) => d, otherOperator: new Set() });
  return { long, host, state, members, parts };
}

function sectionsOf(p: OwnerViewParams, v: ReturnType<typeof viewOf>, todos: readonly DetailItem[]): DetailSection[] {
  const sections: DetailSection[] = [];
  if (!v.host) {
    sections.push({ id: 'todo', title: '輪到你的事', block: todos.length > 0 ? { kind: 'items', items: todos } : { kind: 'text', text: '目前沒有輪到你處理的事。' } });
  }
  if (showsProgress(p)) {
    const items = v.host ? v.parts.signingItems : v.parts.signingItems.map((item) => ({ ...item, next: ownerNoteOf(item) }));
    sections.push(itemsSection('signing', '到簽約的文件項目', items, `${v.parts.progress.done}/${v.parts.progress.total}`));
  } else {
    sections.push({ id: 'documents', title: '文件項目', block: { kind: 'text', text: '其餘文件由主辦組織準備中。' } });
  }
  sections.push(membersSection(v.members.map((m) => m.view)));
  if (v.host) {
    const abandon = abandonPanelView({ state: v.state, isHost: true, readOnly: false, canAbandon: true, abandonBlocker: v.state === 'draft' ? null : 'document_in_signing' });
    if (abandon) sections.push(abandonSection(abandon));
  }
  return sections;
}

const VIEWER_LABELS = { host: '業者（主辦）', owner: '屋主（案件成員）' } as const;
const WAY_LABELS = { '1': '做法一：只看步驟與輪到自己的事', '2': '做法二：和業者相同的進度與文件狀態' } as const;
const PHASE_LABELS = { before: '送簽之前', after: '送簽之後' } as const;
const SITUATION_LABELS = { normal: '一般', 'no-todo': '沒有輪到自己的事', long: '資料很長', loading: '載入中', error: '載入失敗' } as const;

function situationsOf(p: OwnerViewParams): Situations[] {
  const href = (change: Partial<OwnerViewParams>) => ownerViewHref(ownerViewParams({ ...p, ...change }));
  const group = <T extends string>(label: string, current: T, labels: Record<T, string>, change: (id: T) => Partial<OwnerViewParams>): Situations => ({
    label,
    current,
    showLabel: true,
    options: (Object.keys(labels) as T[]).map((id) => ({ id, label: labels[id], href: href(change(id)) })),
  });
  return [
    group('誰在看', p.who, VIEWER_LABELS, (who) => ({ who })),
    ...(p.who === 'owner' ? [group('屋主看到的做法', p.way, WAY_LABELS, (way) => ({ way }))] : []),
    group('案件走到哪', p.phase, PHASE_LABELS, (phase) => ({ phase })),
    ...(p.who === 'owner' ? [group('狀況', p.state, SITUATION_LABELS, (state) => ({ state }))] : []),
  ];
}

/**
 * 原型外框（側欄上方的組織、選單、左下角的帳號）跟著「誰在看」換：業者是業者的人與組織；屋主是出租人自己，
 * 個人屋主的組織用稱呼命名（示範種子的做法），選單用屋主身分的選單。側欄選到的「案件」連回原型自己。
 */
function shellOf(p: OwnerViewParams, lessorName: string) {
  const shell = prototypeShell();
  if (p.who === 'host') return shell;
  const groups = adminMenuFor('owner').groups.map((group) => ({ ...group, items: group.items.map((item) => (item.key === shell.selected ? { ...item, href: CASES_PROTOTYPE_HREF } : item)) }));
  return { ...shell, org: lessorName, menu: { ...adminMenuFor('owner'), groups }, user: { name: lessorName, org: lessorName } };
}

export const OWNER_VIEW_MARK = { title: PROTOTYPE_MARK.title, note: '下面的切換是原型用的，正式頁沒有。內容都是假的，操作不會存檔。' };

/** 屋主看包租案件的原型。每一種組合是一個網址（ownerViewHref）。 */
export function ownerViewPrototype(p: OwnerViewParams): PrototypeTemplateProps {
  const v = viewOf(p);
  const title = v.long ? `${TITLE}${LONG_SUFFIX}` : TITLE;
  const hostName = v.long ? LONG_NAMES.lessee : HOST;
  const base = { mark: OWNER_VIEW_MARK, shell: shellOf(p, v.long ? LONG_NAMES.lessor : LESSOR), parent: { label: NAV_LABEL.cases, href: CASES_PROTOTYPE_HREF }, situations: situationsOf(p), title };
  if (p.state === 'loading') return { ...base, detail: { state: { kind: 'loading' } } };
  if (p.state === 'error') {
    const retry = { label: '重新載入', href: ownerViewHref({ ...p, state: 'normal' }) };
    return { ...base, detail: { state: { kind: 'error', text: '案件讀取失敗。請重新載入，仍然讀不到時請聯絡管理員。', retry } } };
  }

  const status = statusPresentation('case', v.state);
  const todos = p.who === 'owner' && p.state !== 'no-todo' ? todoItems(v.parts.signingItems) : [];
  const memberFacts = memberFactsOf(KIND, v.members.map((m) => ({ relation: m.relation, name: m.view.name })), v.host);
  const stepFact = { label: '步驟', value: `${SPINE_STEP_LABELS[v.parts.step]}（第 ${v.parts.stepNumber}／${SPINE_STEPS.length} 步）` };
  const detailFacts = [
    { label: '狀態', value: status.label },
    stepFact,
    { label: '案件種類', value: caseNameOf(KIND) },
    { label: '物件', value: title },
    { label: '主辦', value: hostName },
    ...memberFacts,
    { label: '期間', value: '2027-01-15 至 2030-01-14' },
    ...(showsProgress(p) ? [{ label: '到簽約的進度', value: `${v.parts.progress.done}/${v.parts.progress.total}` }] : []),
    { label: '建立時間', value: CREATED_ON },
  ];
  const nextStep = caseDetailNextStep({ kind: KIND, state: v.state, step: v.parts.step, waiting: v.parts.waiting, items: v.parts.signingItems });
  const headline = v.host ? nextStep.headline : todos.length > 0 ? `輪到你：${todos[0].note}` : '目前沒有輪到你的事';
  return {
    ...base,
    detail: {
      status,
      context: `${DEFINITION.caseName}，主辦：${hostName}`,
      facts: detailFacts,
      lead: { headline },
      tabs: { label: '案件詳情的頁籤', current: 'overview', items: [{ key: 'overview', label: '概況', sections: sectionsOf(p, v, todos) }] },
    },
  };
}
