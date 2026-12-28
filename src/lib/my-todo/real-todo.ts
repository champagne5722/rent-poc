import { BUSINESS_DEFINITIONS, type CaseKind } from '../case-model';
import { reviewGateApplies, reviewSignableOn } from '../review-period';
import { getRule, type RuleKey } from './deadline-rules';
import { SUBLEASE_OWNER_NOTICE_ANCHOR } from '../sublease-owner-notice/anchor';
import type { SubleaseNoticeTodoReason } from '../sublease-owner-notice/todo';
import type { MyTodoBasis, MyTodoFact, MyTodoRow } from './row';
import { remainingDays, sortMyTodo, type MyTodoInput } from './sort';

// 資料庫的事實換成「我的待辦」的列（#910）。純函式，不連資料庫：事實由 load.ts 讀出。
// 分組與排序由 sortMyTodo 決定；這裡只決定每一列寫什麼。
// 目前接上的待辦：案件草稿、轉租通知出租人（#1086）、起租前解除的通知沒有到承租人（#1561）、申請、新的詢問。其他送簽後、進行中與已結案的待辦（逾期的租金、修繕、到期提醒、簽署輪到誰）
// 要等示範資料第二批寫進資料庫，之後在這裡加事實的種類。

/** 這個案件種類的對方當事人是哪個席位。 */
export const COUNTERPARTY_RELATION: Record<CaseKind, 'lessee' | 'lessor' | 'mandator'> = {
  lease: 'lessee',
  sublease: 'lessee',
  master_lease: 'lessor',
  management: 'mandator',
  letting_mandate: 'mandator',
};

export type RealTodoFact =
  | {
      type: 'case_draft';
      id: string;
      caseKind: CaseKind;
      hostOrgName: string;
      /** 物件的名稱與地址（案件建立時的快照）。 */
      place: string;
      /** 對方當事人的姓名，還沒有時是 null。 */
      counterparty: string | null;
      createdOn: string;
      termStart: string | null;
      termEnd: string | null;
      /** 契約全文的交付日。還沒記錄是 null。 */
      deliveredOn: string | null;
    }
  /** 轉租簽完後通知出租人（屋主）還沒完成（#1086）。期限是簽完日加 30 日。failureReason 是固定句子，不含收件人與錯誤原文。 */
  | {
      type: 'sublease_notice';
      id: string;
      reason: SubleaseNoticeTodoReason;
      place: string;
      completedOn: string;
      dueOn: string;
      failureReason: string | null;
    }
  /** 起租前解除的通知沒有到這幾位承租人（#1561）。reasonText 是固定句子。expiresOn 是等同意的最後一天，已完成是 null。 */
  | { type: 'cancellation_notice'; id: string; event: 'proposed' | 'agreed'; place: string; expiresOn: string | null; people: { name: string; reasonText: string }[] }
  | { type: 'request_inbox'; id: string; kindLabel: string; place: string; submittedOn: string }
  | { type: 'request_pending'; id: string; kindLabel: string; practiceName: string; place: string; submittedOn: string }
  | { type: 'request_waiting_owner'; id: string; kindLabel: string; ownerName: string; createdOn: string }
  | { type: 'request_owner_confirm'; id: string; kindLabel: string; practiceName: string; createdOn: string }
  | { type: 'inquiry'; id: string; listingTitle: string; name: string | null; message: string | null; receivedOn: string };

/** 沒有對應期限規則的待辦（收件、準備文件）用這一條；畫面不顯示它的名稱。 */
const GENERIC_RULE: RuleKey = 'signing-pending';

const contractNameOf = (kind: CaseKind) => BUSINESS_DEFINITIONS[kind].documents.find((d) => d.documentType === 'contract')!.title;

function seatTitle(kind: CaseKind): string {
  const relation = COUNTERPARTY_RELATION[kind];
  return BUSINESS_DEFINITIONS[kind].seats.find((s) => s.relation === relation)!.title;
}

/** 可簽日是「最早可以簽的日子」，不是截止日，所以不寫剩幾天到期。 */
function signableText(signableOn: string, today: string): string {
  if (signableOn <= today) return '已可簽';
  const days = Math.round((Date.parse(signableOn) - Date.parse(today)) / 86_400_000);
  return `${days} 天後可簽`;
}

export function basisOf(key: RuleKey): MyTodoBasis {
  const rule = getRule(key);
  return {
    label: rule.label,
    origin: rule.origin,
    originLabel: rule.originLabel,
    legalBasis: rule.origin === 'statutory' ? rule.legalBasis : [],
    startPoint: rule.startPoint,
    note: (rule.origin === 'org-default' ? rule.rationale : rule.note) ?? null,
  };
}

/** 案件草稿已交付契約全文時的期限：可簽日、文字與依據。我的待辦與案件詳情共用（#900）。 */
export interface DraftDeadline {
  dueLabel: '可簽日';
  dueDate: string;
  dueText: string;
  basis: MyTodoBasis;
  /** 排序用：可簽日還沒到才有，已可簽不當期限。 */
  dueForSort: string | null;
}

/**
 * 審閱期的閘門只管租賃、轉租、委託管理與委託租賃；包租能記錄交付日，但不擋送簽（review-period.ts），沒有期限。
 * 交付日之後滿三日才能線上送簽（民法第 120 條第 2 項，審閱期）。可簽日已到時不當期限，只寫「已可簽」。
 */
export function draftDeadline(caseKind: CaseKind, deliveredOn: string | null, today: string): DraftDeadline | null {
  if (!deliveredOn || !reviewGateApplies(caseKind)) return null;
  const signableOn = reviewSignableOn(deliveredOn);
  return {
    dueLabel: '可簽日',
    dueDate: signableOn,
    dueText: signableText(signableOn, today),
    basis: basisOf('review-period'),
    dueForSort: signableOn > today ? signableOn : null,
  };
}

type Described = Omit<MyTodoRow, 'id' | 'group' | 'caseId' | 'kind'> & { ruleKey: RuleKey; dueForSort: string | null; waiting: boolean; kind: MyTodoRow['kind']; caseId: string | null };

const plain = { dueLabel: '期限' as const, dueDate: null, dueText: null, basis: null, ruleKey: GENERIC_RULE, dueForSort: null };

function describe(fact: RealTodoFact, today: string): Described {
  switch (fact.type) {
    case 'case_draft': {
      const facts: MyTodoFact[] = [{ label: '主辦', value: fact.hostOrgName }];
      if (fact.counterparty) facts.push({ label: seatTitle(fact.caseKind), value: fact.counterparty });
      if (fact.termStart && fact.termEnd) facts.push({ label: '期間', value: `${fact.termStart} 至 ${fact.termEnd}` });
      if (fact.deliveredOn) facts.push({ label: '契約交付日', value: fact.deliveredOn });
      facts.push({ label: '建立日期', value: fact.createdOn });
      const base = { kind: 'case' as const, caseId: fact.id, subject: BUSINESS_DEFINITIONS[fact.caseKind].caseName, place: fact.place, facts, waitingFor: null, waiting: false };
      const contract = contractNameOf(fact.caseKind);
      if (!fact.deliveredOn) return { ...base, ...plain, action: `準備${contract}` };
      const deadline = draftDeadline(fact.caseKind, fact.deliveredOn, today);
      if (!deadline) return { ...base, ...plain, action: `送簽${contract}` };
      return {
        ...base,
        action: `送簽${contract}`,
        ruleKey: 'review-period',
        dueForSort: deadline.dueForSort,
        dueLabel: deadline.dueLabel,
        dueDate: deadline.dueDate,
        dueText: deadline.dueText,
        basis: deadline.basis,
      };
    }
    case 'sublease_notice': {
      const days = remainingDays(today, fact.dueOn);
      const facts: MyTodoFact[] = [
        { label: '轉租合約簽完日', value: fact.completedOn },
        { label: '通知期限', value: fact.dueOn },
      ];
      if (fact.reason === 'delivery_failed' && fact.failureReason) facts.push({ label: '寄送失敗原因', value: fact.failureReason });
      return {
        kind: 'case',
        caseId: fact.id,
        caseAnchor: SUBLEASE_OWNER_NOTICE_ANCHOR,
        action: fact.reason === 'delivery_failed' ? '重寄或改以書面通知出租人' : fact.reason === 'overdue' ? '通知出租人（已過期限）' : '通知出租人',
        subject: '轉租案件',
        place: fact.place,
        waitingFor: null,
        waiting: false,
        facts,
        ruleKey: 'sublease-notify-lessor',
        dueForSort: fact.dueOn,
        dueLabel: '期限',
        dueDate: fact.dueOn,
        dueText: days < 0 ? `已逾期 ${-days} 天` : days === 0 ? '今天到期' : `剩 ${days} 天`,
        basis: basisOf('sublease-notify-lessor'),
      };
    }
    case 'cancellation_notice':
      return {
        ...plain,
        kind: 'case',
        caseId: fact.id,
        action: fact.event === 'proposed' ? '自行告訴承租人已送出起租前解除' : '把解除的簽名文件印出來交給承租人',
        subject: BUSINESS_DEFINITIONS.lease.caseName,
        place: fact.place,
        waitingFor: null,
        waiting: false,
        facts: [
          { label: '沒有收到通知的承租人', value: fact.people.map((p) => `${p.name}（${p.reasonText}）`).join('、') },
          ...(fact.expiresOn ? [{ label: '等同意的最後一天', value: fact.expiresOn }] : []),
        ],
      };
    case 'request_inbox':
      return {
        ...plain,
        kind: 'request',
        caseId: null,
        action: '決定是否接受申請',
        subject: fact.kindLabel,
        place: fact.place,
        waitingFor: null,
        waiting: false,
        facts: [{ label: '送出日期', value: fact.submittedOn }],
      };
    case 'request_pending':
      return {
        ...plain,
        kind: 'request',
        caseId: null,
        action: '等待受理申請',
        subject: fact.kindLabel,
        place: fact.place,
        waitingFor: fact.practiceName,
        waiting: true,
        facts: [
          { label: '受理的組織', value: fact.practiceName },
          { label: '送出日期', value: fact.submittedOn },
        ],
      };
    case 'request_waiting_owner':
      return {
        ...plain,
        kind: 'request',
        caseId: null,
        action: '確認代辦申請',
        subject: fact.kindLabel,
        place: '物件尚未登錄',
        waitingFor: fact.ownerName,
        waiting: true,
        facts: [
          { label: '代辦的屋主', value: fact.ownerName },
          { label: '送出日期', value: fact.createdOn },
        ],
      };
    case 'request_owner_confirm':
      return {
        ...plain,
        kind: 'request',
        caseId: null,
        action: '確認代辦申請',
        subject: fact.kindLabel,
        place: '物件尚未登錄',
        waitingFor: null,
        waiting: false,
        facts: [
          { label: '送出的組織', value: fact.practiceName },
          { label: '送出日期', value: fact.createdOn },
        ],
      };
    case 'inquiry':
      return {
        ...plain,
        kind: 'inquiry',
        caseId: null,
        action: '回覆詢問',
        subject: '詢問',
        place: fact.listingTitle,
        waitingFor: null,
        waiting: false,
        facts: [
          ...(fact.name ? [{ label: '詢問人', value: fact.name }] : []),
          ...(fact.message ? [{ label: '內容', value: fact.message }] : []),
          { label: '收到日期', value: fact.receivedOn },
        ],
      };
  }
}

/** 一個登入者在 today（台北日期）看到的列，順序就是畫面的順序。 */
export function buildRealTodoRows(facts: readonly RealTodoFact[], today: string): MyTodoRow[] {
  const inputs: MyTodoInput[] = [];
  const described = new Map<string, Described>();
  facts.forEach((fact, index) => {
    const id = `${fact.type}-${fact.id}-${index}`;
    const d = describe(fact, today);
    inputs.push({ id, ruleKey: d.ruleKey, dueDate: d.dueForSort, waitingOnOthers: d.waiting });
    described.set(id, d);
  });
  return sortMyTodo(inputs, { today }).flatMap((g) =>
    g.items.map((item) => {
      const { ruleKey: _ruleKey, dueForSort: _dueForSort, waiting: _waiting, ...row } = described.get(item.id)!;
      void _ruleKey;
      void _dueForSort;
      void _waiting;
      return { ...row, id: item.id, group: g.group };
    }),
  );
}
