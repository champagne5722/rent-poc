import { actForCurrentHandler } from '../../case-store/acting-handler';
import { reconcileCaseHandlers } from '../../case-store/handler-reconcile';
import { advanceCaseAfterMoveOutInspection } from '../../inspection-records/case-advance';
import type { OrgTx } from '../../pg/with-tx';
import type { OrgTimer, TimerFire } from './registry';

// 每日對帳：案件的經手方和今天的委託是否一致（#1594，ADR-0123）。委託到期當下的換手在 mandate_expiry，這裡處理其他三種：
//   1. 漏掉的換手：委託已結束，底下還有案件由業者經手。
//   2. 空檔之後的換回：同一家業者的新委託，起日到了。
//   3. 卡在退租中的案件：承租人在業者經手期間確認了退租點交，點交證明還沒簽。交給屋主之後照自管，不需要點交證明，直接進入結算。
//      點交證明正在簽的等它走完（推進由簽署完成的訂閱者處理）。
// 名稱排在 mandate_expiry 之後，同一天先到期、再對帳。冪等鍵 = 業者組織、事件、當天。

export const MANDATE_HANDOVER_TIMER = 'mandate_handover';

export const mandateHandoverTimer: OrgTimer = {
  name: MANDATE_HANDOVER_TIMER,
  scope: 'org',

  async scan(tx: OrgTx, today: string): Promise<TimerFire[]> {
    const { rows } = await tx.query<{ org_id: string }>(
      `SELECT DISTINCT org_id FROM org.cases
        WHERE org_id = current_setting('app.org_id', true) AND case_kind = 'lease' AND business_type = 'managed' AND state NOT IN ('closed', 'aborted')`,
    );
    return rows.map((row) => ({ subjectId: row.org_id, event: 'handlers_reconciled', date: today }));
  },

  async fire(tx: OrgTx): Promise<void> {
    // now 是處理當下的時間：資料庫的函式用它對照委託期間，不用掃描時的日期
    await reconcileCaseHandlers(tx, new Date());
    for (const caseId of await stuckInMoveOut(tx)) {
      await actForCurrentHandler(tx, { kind: 'case', id: caseId });
      await advanceCaseAfterMoveOutInspection(tx, { caseId, actorPartyId: null });
    }
  },
};

/** 由屋主經手、還在退租中，退租點交已經全部確認，而且沒有點交證明在簽署中的案件。 */
async function stuckInMoveOut(tx: OrgTx): Promise<string[]> {
  const { rows } = await tx.query<{ id: string }>(
    `SELECT k.id FROM org.cases k
       JOIN org.inspection_records r ON r.org_id = k.org_id AND r.case_id = k.id AND r.kind = 'move_out' AND r.state = 'confirmed'
      WHERE k.org_id = current_setting('app.org_id', true) AND k.handled_as = 'self_managed' AND k.state = 'move_out'
        AND NOT EXISTS (SELECT 1 FROM org.inspection_certificates c WHERE c.org_id = k.org_id AND c.case_id = k.id AND c.kind = 'move_out' AND c.state = 'signing')
      ORDER BY k.id`,
  );
  return rows.map((row) => row.id);
}
