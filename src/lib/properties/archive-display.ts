// 物件封存的畫面文字與請求（MIL-233）。資產詳情（#1123）使用。
// 已成立的物件（階段是 property 或 ownership_changed）不能刪除，只能封存。
// 呼叫 DELETE /api/properties/[id]，伺服端對已成立的物件一律封存，不會永久刪除資料。
// 登錄申請不走這裡，申請的動作是「收回」（registration-display.ts）。

export const ARCHIVE_CONFIRM = {
  title: '確定封存此物件？',
  description: '封存後，物件唯讀，不再列在資產列表。已建立的案件與合約不會取消。',
  ok: '封存',
  cancel: '取消',
} as const;

export const ARCHIVE_BUTTON_TEXT = '封存';
export const PROPERTY_ARCHIVED_MESSAGE = '物件已封存';
/** 物件上有案件交給別的組織接手，從簽署到結算都算有人占用。不說是哪一件案件與進度（#1594）。 */
export const PROPERTY_ARCHIVED_OCCUPIED_MESSAGE = '物件已封存。這個單位有人占用';
export const ARCHIVE_FAILED_MESSAGE = '封存失敗，請再試一次';


export type ArchiveOutcome = { kind: 'archived'; occupied?: true } | { kind: 'failed'; message: string };

/** 送出封存請求。網路錯誤與伺服端錯誤都回 failed，由呼叫端顯示訊息。 */
export async function requestArchive(id: string, fetcher: typeof fetch = fetch): Promise<ArchiveOutcome> {
  try {
    const res = await fetcher(`/api/properties/${encodeURIComponent(id)}`, { method: 'DELETE' });
    const json: { error?: string; data?: { occupied?: boolean } } = await res.json().catch(() => ({}));
    if (!res.ok) return { kind: 'failed', message: json.error ?? ARCHIVE_FAILED_MESSAGE };
    return json.data?.occupied ? { kind: 'archived', occupied: true } : { kind: 'archived' };
  } catch {
    return { kind: 'failed', message: ARCHIVE_FAILED_MESSAGE };
  }
}
