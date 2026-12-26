import { SIGNING_METHOD_TEXT } from '@/lib/labels/paper-signing-labels';
import { isConsentFailureCode, type ConsentFailureCode } from '@/lib/labels/sublease-consent-send-labels';

// 文件頁的撤回與複製為新草稿的請求（#943）。打既有的 POST /api/contracts/[id]/void 與 /copy；
// 權限、狀態與原因的檢查都在 API，這裡只送出並把結果換成給使用者看的一句話。

export type VoidResult = { ok: true; message: string } | { ok: false; message: string };
export type CopyResult = { ok: true; message: string; newId: string } | { ok: false; message: string };

export const NETWORK_FAILED = '網路連線失敗，請檢查連線後再試';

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

export type SendResult = { ok: true; message: string; /** 契約書已送出，附件二沒有送出的原因（#1672）。 */ consentFailure?: ConsentFailureCode } | { ok: false; message: string };

/**
 * 送簽（#945、#951）。打既有的 POST /api/contracts/[id]/send，body 明寫簽署方式：線上或紙本（草稿續編頁選的，#951）。
 * 檢查全在 API：欄位、審閱期、出租權源、執業人員指派等。被擋下時把 API 的原因交給畫面；
 * 送簽前檢查不通過時 API 回 reasons，逐條列出，使用者才知道要補什麼。
 */
export async function sendContract(id: string, method: 'online' | 'paper', fetcher: typeof fetch = fetch): Promise<SendResult> {
  try {
    const response = await fetcher(`/api/contracts/${encodeURIComponent(id)}/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ method }),
    });
    const body = (await response.json().catch(() => ({}))) as { error?: string; reasons?: { message?: string }[]; data?: { consent_failure_code?: string } };
    if (!response.ok) {
      const reasons = (body.reasons ?? []).map((r) => r.message).filter((m): m is string => Boolean(m));
      if (reasons.length > 0) return { ok: false, message: `${body.error ?? '送簽前檢查未通過'}：${reasons.join('；')}` };
      return { ok: false, message: body.error ?? '送簽失敗，請再試一次' };
    }
    const failure = body.data?.consent_failure_code;
    return { ok: true, message: method === 'paper' ? SIGNING_METHOD_TEXT.paperSent : '已送簽，合約進入簽署流程，內容不能再修改', ...(isConsentFailureCode(failure) ? { consentFailure: failure } : {}) };
  } catch {
    return { ok: false, message: NETWORK_FAILED };
  }
}

export type RefetchResult = { ok: true; message: string } | { ok: false; message: string };

const FILE_LABEL = { signed_pdf: '已簽 PDF', audit_trail: '簽署紀錄檔' } as const;

interface RefetchBody {
  error?: string;
  data?: { results?: { kind: keyof typeof FILE_LABEL; ok: boolean; error?: string }[] };
}

/** 補抓簽署服務商保存的文件（#942）。打既有的 POST /api/contracts/[id]/files；全成功回 200，有失敗回 207。 */
export async function refetchFiles(id: string, fetcher: typeof fetch = fetch): Promise<RefetchResult> {
  try {
    const response = await fetcher(`/api/contracts/${encodeURIComponent(id)}/files`, { method: 'POST' });
    const body = (await response.json().catch(() => ({}))) as RefetchBody;
    if (!response.ok) return { ok: false, message: body.error ?? '補抓失敗，請再試一次' };
    const failed = (body.data?.results ?? []).filter((r) => !r.ok);
    if (failed.length > 0) {
      const list = failed.map((r) => `${FILE_LABEL[r.kind] ?? r.kind}${r.error ? `（${r.error}）` : ''}`).join('、');
      return { ok: false, message: `還有文件沒取回：${list}。稍後再試一次` };
    }
    return { ok: true, message: '已重新取得簽署服務商保存的文件，可以下載了' };
  } catch {
    return { ok: false, message: NETWORK_FAILED };
  }
}

export type PreviewResult = { ok: true; blob: Blob } | { ok: false; message: string };

/** 預覽合約 PDF（#1118）。先取檔案：失敗時回畫面提示，不讓瀏覽器開到伺服器的錯誤 JSON。 */
export async function fetchPreviewPdf(id: string, fetcher: typeof fetch = fetch): Promise<PreviewResult> {
  try {
    const response = await fetcher(`/api/contracts/${encodeURIComponent(id)}/pdf`);
    if (!response.ok) return { ok: false, message: '預覽 PDF 暫時產不出來，請稍後再試一次' };
    return { ok: true, blob: await response.blob() };
  } catch {
    return { ok: false, message: NETWORK_FAILED };
  }
}

export type DownloadResult = { ok: true } | { ok: false; message: string };

const DOWNLOAD_PATH = { signed_pdf: 'signed-pdf', audit_trail: 'audit-trail' } as const;
const DEFAULT_NAME = { signed_pdf: 'signed.pdf', audit_trail: 'audit-trail.pdf' } as const;

/** 瀏覽器端存檔：用暫時的連結觸發下載。 */
export function saveBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function fileNameOf(disposition: string | null, fallback: string): string {
  const match = disposition?.match(/filename="?([^";]+)"?/);
  return match ? match[1] : fallback;
}

/**
 * 下載已簽 PDF 或 簽署紀錄檔（#942）。先用 fetch 取檔案：成功才存檔；
 * 被擋下（模擬簽署與紙本簽署沒有 簽署紀錄檔 的 409、簽署服務商失敗的 502）時回 API 的說明，頁面顯示在按鈕旁，
 * 不讓瀏覽器直接開到錯誤的 JSON。
 */
export async function downloadSignedFile(
  id: string,
  kind: keyof typeof DOWNLOAD_PATH,
  fetcher: typeof fetch = fetch,
  save: (blob: Blob, fileName: string) => void = saveBlob,
): Promise<DownloadResult> {
  try {
    const response = await fetcher(`/api/contracts/${encodeURIComponent(id)}/${DOWNLOAD_PATH[kind]}`);
    if (!response.ok) {
      const body = (await response.json().catch(() => ({}))) as { error?: string };
      return { ok: false, message: body.error ?? '下載失敗，請再試一次' };
    }
    save(await response.blob(), fileNameOf(response.headers.get('Content-Disposition'), DEFAULT_NAME[kind]));
    return { ok: true };
  } catch {
    return { ok: false, message: NETWORK_FAILED };
  }
}
