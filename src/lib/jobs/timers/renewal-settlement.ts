import { listReadyRenewals, settleRenewal } from '../../case-store/renewal-settlement';
import type { OrgTx } from '../../pg/with-tx';
import type { OrgTimer, TimerFire } from './registry';

// 新約起租日到了，結束上一件案件並轉入押金的計時器（#1557，規格 #1553）。規則都在 case-store/renewal-settlement.ts。
//
// scan：列出今天能結束的續約案件，今天早於起租日、上一件有到期未收足的租金、上一件在退租中的都不列。
// fire：同一個交易內鎖住兩件案件再判斷一次，才結案、轉押金、通知。掃描之後情況變了就什麼都不做。
//
// 冪等鍵的日期是掃描的那一天，不是起租日：掃描之後才被擋下時，當天的鍵已經用掉，隔天換一把鍵再試。
// 只做一次靠的是上一件案件的狀態與押金移轉的唯一鍵，不是這把鍵。漏跑幾天時，補跑一次就處理，結束日期仍是新約起租日。

export const RENEWAL_SETTLEMENT_TIMER = 'renewal_settlement';
export const RENEWAL_SETTLEMENT_EVENT = 'renewal_started';

export const renewalSettlementTimer: OrgTimer = {
  name: RENEWAL_SETTLEMENT_TIMER,
  scope: 'org',

  async scan(tx: OrgTx, today: string): Promise<TimerFire[]> {
    return (await listReadyRenewals(tx, today)).map((caseId) => ({ subjectId: caseId, event: RENEWAL_SETTLEMENT_EVENT, date: today }));
  },

  async fire(tx: OrgTx, fire: TimerFire): Promise<void> {
    await settleRenewal(tx, fire.subjectId, new Date());
  },
};
