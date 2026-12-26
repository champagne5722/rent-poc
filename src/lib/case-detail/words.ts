import type { CaseLinkKind, DocumentItem } from '../case-model';
import { prerequisiteText } from '../labels/prerequisite-labels';

// 案件詳情的文件項目寫法（#874）。狀態與原因由 case-model 的 deriveDocumentItems 算出，
// 這裡只把它們寫成「下一步」一句話，不重新判斷任何規則。純函式，沒有 I/O。

export interface WordsContext {
  /** 文件項目的名稱；找不到時回 undefined。 */
  titleOf: (requirementKey: string) => string | undefined;
  /** 每一種前提關係對應的前提案件名稱。前提屬於別家業者時名稱已加註。 */
  waitingOn: Record<CaseLinkKind, string>;
  /** 已經結束的前提關係。沒給時視為沒有。 */
  endedLinks?: ReadonlySet<CaseLinkKind>;
  /** 把示範資料的日期平移到今天。 */
  day: (date: string) => string;
}

/** 清單圖示的狀態：done 已完成、todo 還沒輪到、error 被拒簽或作廢要重做、current 現在可以處理。 */
export type DocumentTone = 'done' | 'todo' | 'error' | 'current';

export function documentTone(item: DocumentItem): DocumentTone {
  if (item.status === 'done') return 'done';
  if (item.status === 'blocked') return 'todo';
  if (item.reason?.type === 'redo') return 'error';
  return 'current';
}

/** 這一項的下一步。已完成與不適用沒有下一步。 */
export function documentNextStep(item: DocumentItem, ctx: WordsContext): string | null {
  const { reason } = item;
  switch (item.status) {
    case 'done':
    case 'not_applicable':
      return null;
    case 'blocked':
      switch (reason?.type) {
        case 'prerequisite':
          return prerequisiteText(
            reason.links.map((link) => ctx.waitingOn[link]),
            reason.links.filter((link) => ctx.endedLinks?.has(link)).map((link) => ctx.waitingOn[link]),
          );
        case 'document':
          return `等「${ctx.titleOf(reason.requirementKey) ?? '前一份文件'}」完成`;
        case 'parties_not_confirmed':
          return '先確認當事人';
        case 'case_not_active':
          return '案件生效後才能做';
        default:
          return '等前一步完成';
      }
    case 'todo':
      switch (reason?.type) {
        case 'not_delivered':
          return '先填寫契約的交付日';
        case 'redo':
          return reason.outcome === 'declined' ? '上一份被拒簽，重新準備後再送簽' : '上一份已作廢，重新準備後再送簽';
        default:
          return '準備這份文件';
      }
    case 'in_review':
      return reason?.type === 'signable_on' ? `${ctx.day(reason.date)} 起可簽署` : '審閱期中';
    case 'ready':
      return '可以送簽';
    case 'signing':
      return '等簽署完成';
  }
}
