import { actForCurrentHandler } from '../../case-store/acting-handler';
import { expireMandateCase } from '../../case-store/mandate-expiry';
import { decideMandateExpiry } from '../../registry-rules';
import type { ManagementCaseState } from '../../cases';
import type { OrgTx } from '../../pg/with-tx';
import type { OrgTimer, TimerFire } from './registry';

// 委託到期的計時器，委託管理與委託租賃共用（MIL-212 資料段二，ADR-0016 決議 18，MIL-100 計時器表第 1 條）。
// 委託租賃到期自動轉換的定案（#1039，法律題）：法律沒有明文規定委託租賃期滿的效果。民法的委任（第 528 條起）沒有
// 類似租賃第 451 條的默示更新，不動產經紀業管理條例第 21 條第 1 項規定簽訂委託契約書後才得刊登廣告。
// 所以委託期間過後由這個計時器轉已到期，刊登在同一個交易下架（ADR-0106 決議 9），不等業者操作。續委託由雙方另簽新案件。
// 組織層級：scan-timers 逐組織開組織交易，所以 scan 與 fire 只看得到該組織的委託管理與委託租賃案件。
//
// scan：列出該組織 active 而且有期限的委託管理與委託租賃案件，交給純函式 `decideMandateExpiry`（C 線，registry-rules/timers.ts）決定哪些到期。
//   期限的最後一天含，隔天起屆滿。冪等鍵 = 案件、事件、期滿日的隔天，補跑多日是同一把鍵。
// fire：呼叫案件模組的到期入口 `expireMandateCase`。案件轉 `expired`，同一個交易關閉受託人在連結案件的成員有效期，並通知屋主。
//   這裡不做外部呼叫。

export const MANDATE_EXPIRY_TIMER = 'mandate_expiry';

export const mandateExpiryTimer: OrgTimer = {
  name: MANDATE_EXPIRY_TIMER,
  scope: 'org',

  async scan(tx: OrgTx, today: string): Promise<TimerFire[]> {
    const { rows } = await tx.query<{ id: string; state: ManagementCaseState; valid_until: string | null }>(
      `SELECT id, state, to_char(term_end, 'YYYY-MM-DD') AS valid_until
         FROM org.cases
        WHERE case_kind IN ('management', 'letting_mandate') AND state = 'active' AND term_end IS NOT NULL
          AND org_id = current_setting('app.org_id', true)
        ORDER BY id`,
    );
    const fires: TimerFire[] = [];
    for (const row of rows) {
      const decision = decideMandateExpiry({ caseId: row.id, state: row.state, validUntil: row.valid_until }, today);
      if (decision) fires.push({ subjectId: decision.subjectId, event: decision.event, date: decision.date });
    }
    return fires;
  },

  async fire(tx: OrgTx, fire: TimerFire): Promise<void> {
    await actForCurrentHandler(tx, { kind: 'case', id: fire.subjectId });
    // now 是處理當下的時間：案件模組的純函式用它對照期限，不用掃描時的日期
    await expireMandateCase(tx, fire.subjectId, { now: new Date() });
  },
};
