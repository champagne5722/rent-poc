import { leaseTermBounds } from '../case-ledger/terminate';
import { getCase } from '../case-store';
import { lockCase } from '../case-store/case-lock';
import { renewalInProgressOf } from '../case-store/renewal';
import { startMoveOut, type SubleaseNoticeReminder } from '../inspection-records/move-out';
import { hasMovedIn } from '../inspection-records/occupancy';
import { dbToday } from '../inspection-records/repository';
import type { OrgTx } from '../pg/with-tx';
import { effectiveNoticeOf } from './read';

// 終止通知送達之後，案件什麼時候進退租中（#1603，規格 #1585）。
//   已經入住：馬上進退租中。
//   還沒入住：維持生效中，照常起租與入住點交，點交後才進。沒有入住點交紀錄的不猜（hasMovedIn）。
//   有草稿或簽署中的續約：先不進，那份續約放棄之後才進。
//   終止日早於起租日：不進，怎麼結束由 #1554 做。
// 四個時點呼叫同一個函式：登記與更正當下、入住點交確認完成、放棄續約、每天的計時器（續約案件的起租日到了，沒有別的動作會觸發）。
// 進退租中只有一個入口（startMoveOut），它自己再查一次同樣的條件：人按的「發起退租」也過不了這裡擋下的情況。
// 例外只有人能做的兩件事，自動推進不做：終止日已過時不再要求入住點交；沒有入住點交紀錄時由經手方聲明承租人已經入住。

/** 案件還留在生效中的原因。 */
export type NoticeHold = 'before_term_start' | 'not_moved_in' | 'renewal_in_progress';

export type NoticeAdvance =
  | { advanced: true; subleaseNotice: SubleaseNoticeReminder | null }
  /** 沒有有效的通知，或案件不在生效中。 */
  | { advanced: false; hold: null }
  | { advanced: false; hold: NoticeHold };

/**
 * 有有效的終止通知時，案件為什麼還留在生效中。能進退租中、沒有通知或不在生效中時是 null。
 * 租期起日和發起退租用同一個來源（leaseTermBounds）：舊案件沒有租期時用應收期別補。
 * today 是台灣日期，預設是資料庫的今天；排程傳它自己的日期。
 */
export async function noticeHoldOf(tx: OrgTx, caseId: string, today?: string): Promise<NoticeHold | null> {
  const kase = await getCase(tx, caseId);
  if (kase?.state !== 'active') return null;
  const notice = await effectiveNoticeOf(tx, caseId);
  if (!notice) return null;
  if (await renewalInProgressOf(tx, caseId)) return 'renewal_in_progress';
  const { termStart } = await leaseTermBounds(tx, caseId);
  if (termStart !== null && notice.terminationDate < termStart) return 'before_term_start';
  return (await hasMovedIn(tx, caseId, termStart, today ?? (await dbToday(tx)))) ? null : 'not_moved_in';
}

export async function advanceAfterTerminationNotice(tx: OrgTx, input: { caseId: string; actorPartyId: string | null; now?: Date; today?: string }): Promise<NoticeAdvance> {
  // 先鎖住案件：和建立續約、發起退租依序進行，下面的判斷才不會過期
  await lockCase(tx, input.caseId);
  if ((await getCase(tx, input.caseId))?.state !== 'active' || !(await effectiveNoticeOf(tx, input.caseId))) return { advanced: false, hold: null };
  const hold = await noticeHoldOf(tx, input.caseId, input.today);
  if (hold) return { advanced: false, hold };
  const started = await startMoveOut(tx, { caseId: input.caseId, actorPartyId: input.actorPartyId, now: input.now, today: input.today });
  // 條件都檢查過，不會被拒絕。拒絕代表程式有誤：丟錯讓整個交易回滾
  if (!started.ok) throw new Error(`案件 ${input.caseId} 有終止通知而且已經入住，卻不能進退租中：${started.reason}`);
  return { advanced: true, subleaseNotice: 'subleaseNotice' in started ? started.subleaseNotice : null };
}
