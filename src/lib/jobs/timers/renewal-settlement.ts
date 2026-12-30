import { listStartedRenewals, needsOwnerCheck, noticeRenewalHold, settleRenewal } from '../../case-store/renewal-settlement';
import type { OrgTx } from '../../pg/with-tx';
import type { OrgTimer, TimerFire } from './registry';

// 新約起租日到了，結束上一件案件並轉入押金的計時器（#1557，規格 #1553）。規則都在 case-store/renewal-settlement.ts。
//
// scan：列出起租日已到、兩件都在生效中的續約案件。能結束的列一個項目；條件不確定的列「請屋主核對」的項目。
// fire：同一個交易內鎖住兩件案件再判斷一次，才結案、轉押金、通知。掃描之後情況變了就照新的情況。
//
// 結束的冪等鍵日期是掃描的那一天，不是起租日：掃描之後才被擋下時，當天的鍵已經用掉，隔天換一把鍵再試。
// 只做一次靠的是上一件案件的狀態與押金移轉的唯一鍵，不是這把鍵。漏跑幾天時，補跑一次就處理，結束日期仍是新約起租日。
// 請屋主核對的冪等鍵含原因，日期固定：同一件案件的同一個原因只通知一次，不會每天通知。

export const RENEWAL_SETTLEMENT_TIMER = 'renewal_settlement';
export const RENEWAL_SETTLEMENT_EVENT = 'renewal_started';
const HOLD_EVENT_PREFIX = 'renewal_hold_';
/** 冪等鍵必須有日期。這個項目一輩子只做一次，所以用固定的一天。 */
const ONCE = '2000-01-01';

export const renewalSettlementTimer: OrgTimer = {
  name: RENEWAL_SETTLEMENT_TIMER,
  scope: 'org',

  async scan(tx: OrgTx, today: string): Promise<TimerFire[]> {
    return (await listStartedRenewals(tx, today)).flatMap(({ caseId, hold }) => {
      if (hold === null) return [{ subjectId: caseId, event: RENEWAL_SETTLEMENT_EVENT, date: today }];
      return needsOwnerCheck(hold) ? [{ subjectId: caseId, event: `${HOLD_EVENT_PREFIX}${hold}`, date: ONCE }] : [];
    });
  },

  async fire(tx: OrgTx, fire: TimerFire): Promise<void> {
    const result = await settleRenewal(tx, fire.subjectId, new Date());
    if (!result.settled && fire.event === `${HOLD_EVENT_PREFIX}${result.hold}`) await noticeRenewalHold(tx, fire.subjectId, result.hold);
  },
};
