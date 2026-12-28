import type { CaseState } from '../case-model';
import type { OrgTx } from '../pg/with-tx';
import { noticeHoldOf, type NoticeHold } from '../termination-notices/advance';
import { effectiveNoticeOf } from '../termination-notices/read';
import type { CaseDetailTerminationNotice, CaseDetailView } from './view';

// 案件詳情的終止通知（#1603，規格 #1585）。只有主辦組織的案件讀這一段。

export async function readCaseTerminationNotice(tx: OrgTx, caseId: string): Promise<CaseDetailTerminationNotice | null> {
  const n = await effectiveNoticeOf(tx, caseId);
  return n && { id: n.id, givenBy: n.givenBy, basis: n.basis, cause: n.cause, servedOn: n.servedOn, terminationDate: n.terminationDate, hold: await noticeHoldOf(tx, caseId) };
}

const HOLD_TEXT: Readonly<Record<NoticeHold, string>> = {
  renewal_in_progress: '請先處理進行中的續約：放棄那份續約，還在簽署中時先撤回送簽。處理完案件就進退租中',
  before_term_start: '終止日早於起租日，這份租約不會起租',
  not_moved_in: '還沒完成入住點交，入住點交後案件就進退租中',
};

/** 生效中而且有終止通知時的「下一步」。沒有要改寫時回 null。 */
export function terminationNextStep(state: CaseState, notice: CaseDetailTerminationNotice | null): CaseDetailView['nextStep'] | null {
  if (state !== 'active' || !notice) return null;
  const what = notice.hold ? HOLD_TEXT[notice.hold] : '案件即將進退租中';
  return { headline: `終止通知已送達，契約在 ${notice.terminationDate} 終止。${what}`, owner: null, tone: 'warning' };
}
