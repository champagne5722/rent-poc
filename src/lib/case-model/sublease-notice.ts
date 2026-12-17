// 轉租通知的期限（條例第 29 條第 3 項，ADR-0112 決議 7）。日期一律是台北日期 YYYY-MM-DD。

import { taipeiDateOf } from '../review-period';

/** 轉租案件生效後，這個天數內必須書面通知出租人。 */
export const SUBLEASE_NOTICE_DAYS = 30;

export interface SubleaseNoticeFacts {
  /** 轉租案件生效的日期。還沒生效是 null。 */
  effectiveOn: string | null;
  notifiedOn: string | null;
  /** 包租契約書上，出租人同意以電子方式收受通知。沒有記錄是 null，當成不同意。 */
  lessorAcceptsElectronic: boolean | null;
}

export interface SubleaseNotice {
  /** pending 與 overdue 都要列入業者的待辦。 */
  state: 'pending' | 'overdue' | 'done';
  /** 期限的最後一天（含）。 */
  dueOn: string;
  channel: 'electronic' | 'paper';
}

/** 還沒生效時回 null，沒有通知的義務。 */
export function deriveSubleaseNotice(facts: SubleaseNoticeFacts, now: Date): SubleaseNotice | null {
  if (facts.effectiveOn === null) return null;
  const due = new Date(`${facts.effectiveOn}T00:00:00Z`);
  due.setUTCDate(due.getUTCDate() + SUBLEASE_NOTICE_DAYS);
  const dueOn = due.toISOString().slice(0, 10);
  const pending = taipeiDateOf(now) > dueOn ? 'overdue' : 'pending';
  return {
    state: facts.notifiedOn === null ? pending : 'done',
    dueOn,
    channel: facts.lessorAcceptsElectronic === true ? 'electronic' : 'paper',
  };
}
