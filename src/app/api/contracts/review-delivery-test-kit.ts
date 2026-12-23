import { NextRequest } from 'next/server';
import { DELIVERED_LONG_AGO } from '@/lib/contracts/review-delivery-test-kit';
import { POST } from './[id]/review-delivery/route';

// route 測試用：替草稿記錄交付契約全文的日期（MIL-242），走真正的 POST /api/contracts/[id]/review-delivery。
// 租賃、轉租、委託管理的線上送簽要有交付日並滿三個曆日，送簽的測試要先呼叫它。
// 草稿的內容改動後交付日會被資料庫的觸發器清空，所以要在最後一次改動之後、送簽之前呼叫。
// 這個檔只給測試用，不在正式程式碼裡引用。

export { DELIVERED_LONG_AGO };

export async function deliverDraft(contractId: string, deliveredOn: string = DELIVERED_LONG_AGO): Promise<void> {
  const res = await POST(
    new NextRequest('http://localhost/api/contracts/x/review-delivery', { method: 'POST', body: JSON.stringify({ delivered_on: deliveredOn }) }),
    { params: Promise.resolve({ id: contractId }) },
  );
  if (res.status !== 200) throw new Error(`記錄交付日失敗：${res.status} ${await res.text()}`);
}
