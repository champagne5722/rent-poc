import { MAX_SUBLET_FLOOR, MAX_SUBLET_LABEL, MAX_SUBLET_NAME } from '@/lib/properties/sublet';
import type { PropertyType } from '@/lib/types';

// 從資產詳情新增分租單位的請求（#1123 第 4 項，舊畫面的 SubletModal 在 #903 移除）。純函式加一個 fetch，前端可直接匯入。
// 房號只存標籤，單位後綴由平台發號（ADR-0025 決議 13）。

export const SUBLET_FAILED_MESSAGE = '新增分租單位失敗，請再試一次';

export interface SubletFormValues {
  label: string;
  floor: string;
  name: string;
  type: PropertyType;
}

export type SubletOutcome = { kind: 'created'; suffix: string } | { kind: 'needs_confirmation'; occupied?: true } | { kind: 'failed'; message: string };

/** 送出前的欄位檢查，上限與伺服端的 parseSubletInput 相同。沒問題回 null。 */
export function subletFormIssue(values: SubletFormValues): string | null {
  const label = values.label.trim();
  if (!label) return '請輸入房號';
  if (label.length > MAX_SUBLET_LABEL) return `房號不得超過 ${MAX_SUBLET_LABEL} 個字`;
  if (values.floor.trim().length > MAX_SUBLET_FLOOR) return `樓層不得超過 ${MAX_SUBLET_FLOOR} 個字`;
  if (values.name.trim().length > MAX_SUBLET_NAME) return `物件名稱不得超過 ${MAX_SUBLET_NAME} 個字`;
  return null;
}

/** 送出請求。整戶仍在租期內時第一次回 needs_confirmation，使用者確認後帶 confirmed: true 再送一次（P0-06 AC4）。`occupied`：交出去的案件占用，畫面只說有人占用（#1594）。 */
export async function submitSubletUnit(propertyId: string, values: SubletFormValues, confirmed: boolean, fetcher: typeof fetch = fetch): Promise<SubletOutcome> {
  const floor = values.floor.trim();
  const name = values.name.trim();
  try {
    const res = await fetcher(`/api/properties/${encodeURIComponent(propertyId)}/sublet-units`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ label: values.label.trim(), ...(floor ? { floor } : {}), ...(name ? { name } : {}), type: values.type, confirmed }),
    });
    const json: { error?: string; code?: string; data?: { suffix?: string } } = await res.json().catch(() => ({}));
    if (res.status === 409 && json.code === 'whole_unit_active_lease') return { kind: 'needs_confirmation' };
    if (res.status === 409 && json.code === 'whole_unit_occupied') return { kind: 'needs_confirmation', occupied: true };
    if (!res.ok) return { kind: 'failed', message: json.error ?? SUBLET_FAILED_MESSAGE };
    return { kind: 'created', suffix: json.data?.suffix ?? '' };
  } catch {
    return { kind: 'failed', message: SUBLET_FAILED_MESSAGE };
  }
}
