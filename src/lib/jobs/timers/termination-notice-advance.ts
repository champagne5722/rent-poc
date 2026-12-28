import { actForCurrentHandler } from '../../case-store/acting-handler';
import type { OrgTx } from '../../pg/with-tx';
import { advanceAfterTerminationNotice, noticeHoldOf } from '../../termination-notices/advance';
import type { OrgTimer, TimerFire } from './registry';

// 終止通知已送達、現在能進退租中的案件（#1603）。
// 登記、入住點交確認與放棄續約當下就會推進。只有續約案件的起租日到了沒有人做任何動作，由這個計時器補上；其他時點漏掉時也由它補。
// fire 重新判斷一次條件，掃描之後情況變了就什麼都不做。
// 冪等鍵的日期是掃描的那一天：那次被擋住時，之後的排程還會再試。已經進退租中的案件掃不到，所以不會重複推進。

export const TERMINATION_NOTICE_ADVANCE_TIMER = 'termination_notice_advance';

export const terminationNoticeAdvanceTimer: OrgTimer = {
  name: TERMINATION_NOTICE_ADVANCE_TIMER,
  scope: 'org',

  async scan(tx: OrgTx, today: string): Promise<TimerFire[]> {
    const { rows } = await tx.query<{ id: string }>(
      `SELECT k.id FROM org.cases k
        WHERE k.org_id = current_setting('app.org_id', true) AND k.state = 'active'
          AND EXISTS (SELECT 1 FROM org.termination_notices n WHERE n.org_id = k.org_id AND n.case_id = k.id)
        ORDER BY k.id`,
    );
    const fires: TimerFire[] = [];
    for (const { id } of rows) {
      if ((await noticeHoldOf(tx, id, today)) === null) fires.push({ subjectId: id, event: 'move_out_due', date: today });
    }
    return fires;
  },

  async fire(tx: OrgTx, fire: TimerFire): Promise<void> {
    await actForCurrentHandler(tx, { kind: 'case', id: fire.subjectId });
    await advanceAfterTerminationNotice(tx, { caseId: fire.subjectId, actorPartyId: null, today: fire.date });
  },
};
