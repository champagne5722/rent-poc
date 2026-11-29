// 記錄交付日 API 的呼叫（MIL-242 畫面段）。畫面只透過這裡呼叫 POST /api/contracts/[id]/review-delivery。
// 回 { ok: true, data } 或 { ok: false, status, code, message }，不丟例外。網路失敗時 status 是 0。
// 請求本文只有 delivered_on。填寫的時間由伺服端寫，畫面不傳。

import { reviewDeliveryErrorText } from '@/lib/labels/review-period-labels';

export interface ReviewDeliveryRecorded {
  review_delivered_on: string;
  review_delivered_at: string | null;
  review_signable_on: string;
}

export type ReviewDeliveryResult =
  | { ok: true; data: ReviewDeliveryRecorded }
  | { ok: false; status: number; code: string | null; message: string };

/** 記錄（或重新記錄）交付日。deliveredOn 是 YYYY-MM-DD 的台北日期。 */
export async function recordReviewDelivery(contractId: string, deliveredOn: string): Promise<ReviewDeliveryResult> {
  let res: Response;
  try {
    res = await fetch(`/api/contracts/${contractId}/review-delivery`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ delivered_on: deliveredOn }),
    });
  } catch {
    return { ok: false, status: 0, code: null, message: reviewDeliveryErrorText(0, null) };
  }
  let json: { data?: ReviewDeliveryRecorded; code?: string } = {};
  try {
    json = await res.json();
  } catch {
    // 回應沒有 JSON 本文，用狀態碼判斷
  }
  if (!res.ok || !json.data) {
    const code = json.code ?? null;
    return { ok: false, status: res.status, code, message: reviewDeliveryErrorText(res.status, code) };
  }
  return { ok: true, data: json.data };
}

/** 讀合約目前的交付日。存檔後用來確認伺服端有沒有清空。讀不到回 null。 */
export async function readReviewDelivery(contractId: string): Promise<{ deliveredOn: string | null; deliveredAt: string | null } | null> {
  try {
    const res = await fetch(`/api/contracts/${contractId}`);
    if (!res.ok) return null;
    const { data } = (await res.json()) as { data?: { review_delivered_on?: string | null; review_delivered_at?: string | null } };
    if (!data) return null;
    return { deliveredOn: data.review_delivered_on ?? null, deliveredAt: data.review_delivered_at ?? null };
  } catch {
    return null;
  }
}
