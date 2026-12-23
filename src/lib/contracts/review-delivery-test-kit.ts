import { withTx } from '../pg/database';
import { activeRouteDb, TEST_PARTY_ID } from '../pg/route-test-kit';
import { setSeedClock } from '../pg/seed-clock';
import { getContract, setReviewDelivery } from './repository';

// 測試用：替草稿記錄交付契約全文的日期（MIL-242），給不經 route、直接用 createContract 建合約的整合測試。
// 租賃、轉租、委託管理的線上送簽要有交付日並滿三個曆日，送簽的測試要先呼叫它。
// 草稿的契約內容（fields）改動後交付日會被資料庫的觸發器清空，所以要在最後一次改動之後、送簽之前呼叫。
// 這個檔只給測試用，不在正式程式碼裡引用。
//
// 交付日不得早於契約內容最後改動日（#1312）。測試用真實的資料庫時間改內容，內容改動日就是今天，
// 要記一個「很久以前」的交付日，得先讓內容改動發生在那天或更早。做法和種子一樣：換成種子的身分（demo_seeder），
// 把資料庫的時鐘撥到那一天，再改一次內容（加一個欄位再拿掉，內容和原來相同）。資料庫的規則沒有任何放寬，也沒有新增測試專用的路徑。

/** 很久以前的交付日，審閱期早就滿了。 */
export const DELIVERED_LONG_AGO = '2026-01-01';

/**
 * 以測試的請求者（route-test-kit 的 TEST_PARTY_ID）記錄交付日。填寫的人由資料庫取自 app.party_id，所以需要一位真實的 party。
 * `setupRouteDb` 建好的資料庫都有這位 party。
 */
export async function deliverContractAs(orgId: string, contractId: string, deliveredOn: string = DELIVERED_LONG_AGO): Promise<void> {
  await settleContentChangeBy(orgId, contractId, deliveredOn);
  const ok = await withTx({ kind: 'org', orgId, partyId: TEST_PARTY_ID }, (tx) => setReviewDelivery(tx, contractId, deliveredOn));
  if (!ok) throw new Error(`記錄交付日失敗：合約 ${contractId} 不是草稿或不存在`);
}

/**
 * 讓契約內容的最後改動發生在 on（台北日期）當天。只在目前的內容改動日晚於 on 時才做。
 * 內容改動會清空交付日，所以要在記錄交付日之前呼叫。
 */
export async function settleContentChangeBy(orgId: string, contractId: string, on: string): Promise<void> {
  const org = { kind: 'org' as const, orgId, partyId: TEST_PARTY_ID };
  const changedOn = await withTx(org, async (tx) => (await getContract(tx, contractId))?.content_changed_on ?? null);
  if (!changedOn || changedOn <= on) return;
  await activeRouteDb().asSeed(() =>
    withTx(org, async (tx) => {
      await setSeedClock(tx, new Date(`${on}T12:00:00+08:00`));
      await tx.query(`UPDATE org.contracts SET fields = fields || '{"_backdate":true}'::jsonb WHERE id = $1 AND status = 'draft'`, [contractId]);
      await tx.query(`UPDATE org.contracts SET fields = fields - '_backdate' WHERE id = $1 AND status = 'draft'`, [contractId]);
    }),
  );
}
