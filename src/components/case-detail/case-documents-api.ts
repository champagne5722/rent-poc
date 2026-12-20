import { fileNameOf, NETWORK_FAILED, saveBlob, type DownloadResult } from '@/components/contract-doc/doc-actions-api';

// 案件的附件二與不動產說明書：單獨送簽與下載已簽檔的請求（#1047）。
// 打既有的 POST /api/cases/[id]/documents/{sublease-consent,property-disclosure}/send 與 GET .../[documentId]/file；
// 權限、狀態與內容的檢查都在 API，這裡送出並把結果換成給使用者看的一句話。外部服務（簽署服務商）失敗時 API 回原因，照樣交給畫面，示範站與正式站同一套。

export type CaseDocumentKind = 'sublease_consent' | 'property_disclosure';
export type SendCaseDocumentResult = { ok: true; message: string } | { ok: false; message: string };

const SEND_PATH: Record<CaseDocumentKind, string> = { sublease_consent: 'sublease-consent/send', property_disclosure: 'property-disclosure/send' };
const SENT_TEXT: Record<CaseDocumentKind, string> = { sublease_consent: '附件二已送簽', property_disclosure: '不動產說明書已送簽' };

export async function sendCaseDocument(caseId: string, kind: CaseDocumentKind, fetcher: typeof fetch = fetch): Promise<SendCaseDocumentResult> {
  try {
    const response = await fetcher(`/api/cases/${encodeURIComponent(caseId)}/documents/${SEND_PATH[kind]}`, { method: 'POST' });
    if (!response.ok) {
      const body = (await response.json().catch(() => ({}))) as { error?: string };
      return { ok: false, message: body.error ?? '送簽失敗，請再試一次' };
    }
    return { ok: true, message: SENT_TEXT[kind] };
  } catch {
    return { ok: false, message: NETWORK_FAILED };
  }
}

/** 下載已簽的附件二或不動產說明書：先取檔案，成功才存檔；被擋下時回 API 的說明，不讓瀏覽器開到錯誤的 JSON。 */
export async function downloadCaseDocument(
  caseId: string,
  documentId: string,
  fetcher: typeof fetch = fetch,
  save: (blob: Blob, fileName: string) => void = saveBlob,
): Promise<DownloadResult> {
  try {
    const response = await fetcher(`/api/cases/${encodeURIComponent(caseId)}/documents/${encodeURIComponent(documentId)}/file`);
    if (!response.ok) {
      const body = (await response.json().catch(() => ({}))) as { error?: string };
      return { ok: false, message: body.error ?? '下載失敗，請再試一次' };
    }
    save(await response.blob(), fileNameOf(response.headers.get('Content-Disposition'), 'signed.pdf'));
    return { ok: true };
  } catch {
    return { ok: false, message: NETWORK_FAILED };
  }
}

/** 撤回簽署中的附件二或不動產說明書（#1084）。打既有的 POST /api/cases/[id]/documents/[documentId]/void；狀態、權限與簽署服務商的失敗都由 API 回原因。 */
export async function voidCaseDocument(caseId: string, documentId: string, fetcher: typeof fetch = fetch): Promise<SendCaseDocumentResult> {
  try {
    const response = await fetcher(`/api/cases/${encodeURIComponent(caseId)}/documents/${encodeURIComponent(documentId)}/void`, { method: 'POST' });
    if (!response.ok) {
      const body = (await response.json().catch(() => ({}))) as { error?: string };
      return { ok: false, message: body.error ?? '撤回失敗，請再試一次' };
    }
    return { ok: true, message: '已撤回送簽' };
  } catch {
    return { ok: false, message: NETWORK_FAILED };
  }
}
