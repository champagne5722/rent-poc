import { withTx } from '../pg/database';
import { TEST_PARTY_ID } from '../pg/route-test-kit';
import { setReviewDelivery } from './repository';

// 測試用：替草稿記錄交付契約全文的日期（MIL-242），給不經 route、直接用 createContract 建合約的整合測試。
// 租賃、轉租、委託管理的線上送簽要有交付日並滿三個曆日，送簽的測試要先呼叫它。
// 草稿的契約內容（fields）改動後交付日會被資料庫的觸發器清空，所以要在最後一次改動之後、送簽之前呼叫。
// 這個檔只給測試用，不在正式程式碼裡引用。

/** 很久以前的交付日，審閱期早就滿了。 */
export const DELIVERED_LONG_AGO = '2026-01-01';

/**
 * 以測試的請求者（route-test-kit 的 TEST_PARTY_ID）記錄交付日。填寫的人由資料庫取自 app.party_id，所以需要一位真實的 party。
 * `setupRouteDb` 建好的資料庫都有這位 party。
 */
export async function deliverContractAs(orgId: string, contractId: string, deliveredOn: string = DELIVERED_LONG_AGO): Promise<void> {
  const ok = await withTx({ kind: 'org', orgId, partyId: TEST_PARTY_ID }, (tx) => setReviewDelivery(tx, contractId, deliveredOn));
  if (!ok) throw new Error(`記錄交付日失敗：合約 ${contractId} 不是草稿或不存在`);
}
