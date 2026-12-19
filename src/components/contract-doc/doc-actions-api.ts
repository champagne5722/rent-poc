// 文件頁的撤回與複製為新草稿的請求（#943）。打既有的 POST /api/contracts/[id]/void 與 /copy；
// 權限、狀態與原因的檢查都在 API，這裡只送出並把結果換成給使用者看的一句話。

export type VoidResult = { ok: true; message: string } | { ok: false; message: string };
export type CopyResult = { ok: true; message: string; newId: string } | { ok: false; message: string };

const NETWORK_FAILED = '網路連線失敗，請檢查連線後再試';

export async function voidContract(id: string, reason: string, fetcher: typeof fetch = fetch): Promise<VoidResult> {
  try {
    const response = await fetcher(`/api/contracts/${encodeURIComponent(id)}/void`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: reason.trim() }),
    });
    const body = (await response.json().catch(() => ({}))) as { error?: string };
    if (!response.ok) return { ok: false, message: body.error ?? '撤回失敗，請再試一次' };
    return { ok: true, message: '合約已撤回。要修改內容，請複製為新草稿' };
  } catch {
    return { ok: false, message: NETWORK_FAILED };
  }
}

export async function copyContract(id: string, fetcher: typeof fetch = fetch): Promise<CopyResult> {
  try {
    const response = await fetcher(`/api/contracts/${encodeURIComponent(id)}/copy`, { method: 'POST' });
    const body = (await response.json().catch(() => ({}))) as { error?: string; data?: { id?: string } };
    if (!response.ok || !body.data?.id) return { ok: false, message: body.error ?? '複製失敗，請再試一次' };
    return { ok: true, message: '已複製為新草稿', newId: body.data.id };
  } catch {
    return { ok: false, message: NETWORK_FAILED };
  }
}
