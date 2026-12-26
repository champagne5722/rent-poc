import { BUSINESS_DEFINITIONS, caseModel, deriveSigningProgress, DOCUMENT_STATUS_LABELS, SPINE_STEPS, type CaseFacts, type CaseKind, type CaseLinkKind, type DocumentItem, type SpineStep } from '../case-model';
import type { EndedPrerequisites } from './next-step';
import type { CaseDetailItem } from './view';
import { documentNextStep, documentTone, type WordsContext } from './words';

// 案件詳情裡由案件模型推導的部分（#874）：步驟、前提、文件項目、狀態與原因、進度。
// 輸入是 case-model 的 CaseFacts，示範資料與之後的資料庫用同一個函式。這裡沒有 I/O，也不讀時鐘。

export const OTHER_OPERATOR = '（別家業者）';

export const caseNameOf = (kind: string) => BUSINESS_DEFINITIONS[kind as CaseKind]?.caseName ?? kind;

export interface DetailParts {
  step: SpineStep;
  /** 第幾步，共六步。 */
  stepNumber: number;
  progress: { done: number; total: number };
  signingItems: CaseDetailItem[];
  otherItems: CaseDetailItem[];
  /** 擋住這件案件的前提，每一項寫成「前提案件的名稱」，前提屬於別家業者時加註。空陣列是沒有被擋住。 */
  waiting: string[];
  /** waiting 之中已經結束的前提，與這件案件還有沒有文件在簽署中。沒有已結束的前提時是 null。 */
  ended: EndedPrerequisites | null;
}

export interface DetailInput {
  facts: CaseFacts;
  now: Date;
  /** 把日期平移到今天。 */
  day: (date: string) => string;
  /** 前提案件屬於別家業者的前提關係。 */
  otherOperator: ReadonlySet<CaseLinkKind>;
}

export function deriveDetailParts({ facts, now, day, otherOperator }: DetailInput): DetailParts {
  const items = caseModel.deriveDocumentItems(facts, now);
  const blockers = caseModel.deriveBlockers(facts);
  const waitingOn = { managed_under: '', sublet_under: '', brokered_under: '' } satisfies Record<CaseLinkKind, string>;
  for (const rule of caseModel.requirementsOf(facts.caseKind, facts.conditions).prerequisites) {
    waitingOn[rule.link] = caseNameOf(rule.caseKind) + (otherOperator.has(rule.link) ? OTHER_OPERATOR : '');
  }
  const titles = new Map(BUSINESS_DEFINITIONS[facts.caseKind as CaseKind].documents.map((d) => [d.key, d.title]));
  const endedBlockers = blockers.filter((b) => b.ended);
  const words: WordsContext = { titleOf: (key) => titles.get(key), waitingOn, endedLinks: new Set(endedBlockers.map((b) => b.link)), day };
  const toItem = (i: DocumentItem): CaseDetailItem => ({
    requirementKey: i.requirementKey,
    documentId: null,
    title: i.title,
    required: i.required,
    status: i.status,
    statusLabel: DOCUMENT_STATUS_LABELS[i.status],
    next: documentNextStep(i, words),
    tone: documentTone(i),
  });
  // 進度 n/m 只算生效前必須完成的項目（ADR-0113 決議 6），和 deriveSigningProgress 同一組
  const present = items.filter((i) => i.status !== 'not_applicable');
  const counted = (i: DocumentItem) => i.required && i.step !== 'ongoing';
  const step = caseModel.deriveSpineStep(facts);
  const nameOf = (b: (typeof blockers)[number]) => waitingOn[b.link] || caseNameOf(b.caseKind);
  return {
    step,
    stepNumber: SPINE_STEPS.indexOf(step) + 1,
    progress: deriveSigningProgress(items),
    signingItems: present.filter(counted).map(toItem),
    otherItems: present.filter((i) => !counted(i)).map(toItem),
    waiting: blockers.map(nameOf),
    ended: endedBlockers.length > 0 ? { names: endedBlockers.map(nameOf), inSigning: facts.documents.some((d) => d.subject?.state === 'signing') } : null,
  };
}
