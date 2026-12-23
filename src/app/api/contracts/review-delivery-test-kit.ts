import { NextRequest } from 'next/server';
import { DELIVERED_LONG_AGO, settleContentChangeBy } from '@/lib/contracts/review-delivery-test-kit';
import { actingOrgId } from '@/lib/pg/route-test-kit';
import { POST } from './[id]/review-delivery/route';

// route 測試用：替草稿記錄交付契約全文的日期（MIL-242），走真正的 POST /api/contracts/[id]/review-delivery。
// 租賃、轉租、委託管理的線上送簽要有交付日並滿三個曆日，送簽的測試要先呼叫它。
// 草稿的內容改動後交付日會被資料庫的觸發器清空，所以要在最後一次改動之後、送簽之前呼叫。
// 交付日早於內容最後改動日時，先用 settleContentChangeBy 讓改動發生在那一天（#1312）。
// 這個檔只給測試用，不在正式程式碼裡引用。

export { DELIVERED_LONG_AGO };

export async function deliverDraft(contractId: string, deliveredOn: string = DELIVERED_LONG_AGO): Promise<void> {
  // 交付日不得早於內容最後改動日（#1312）：測試的內容改動發生在今天，要記較早的日期，先讓改動發生在那天（做法見 lib 的同名檔）
  const orgId = actingOrgId();
  if (orgId) await settleContentChangeBy(orgId, contractId, deliveredOn);
  const res = await POST(
    new NextRequest('http://localhost/api/contracts/x/review-delivery', { method: 'POST', body: JSON.stringify({ delivered_on: deliveredOn }) }),
    { params: Promise.resolve({ id: contractId }) },
  );
  if (res.status !== 200) throw new Error(`記錄交付日失敗：${res.status} ${await res.text()}`);
}
