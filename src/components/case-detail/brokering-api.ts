// 經紀業者指派經紀人與上傳不動產說明書的請求（#1048）。打既有的 PUT .../broker 與 POST .../disclosure；
// 權限（mandate.broker_lease）、檔案內容與狀態檢查都在 API，這裡先擋掉明顯不合格的檔，並把結果換成給使用者看的一句話。

export interface BrokeringResult {
  ok: boolean;
  message: string;
}

/** 不動產說明書的大小上限，和 API 同一個數字。 */
export const DISCLOSURE_MAX_BYTES = 10 * 1024 * 1024;

const NETWORK_FAILED = '網路連線失敗，請檢查連線後再試';

const path = (caseId: string, leaseCaseId: string, tail: string) => `/api/cases/${encodeURIComponent(caseId)}/brokering/${encodeURIComponent(leaseCaseId)}/${tail}`;

async function errorOf(response: Response, fallback: string): Promise<string> {
  const body = (await response.json().catch(() => ({}))) as { error?: string };
  return body.error ?? fallback;
}

export async function assignBroker(caseId: string, leaseCaseId: string, employmentId: string, fetcher: typeof fetch = fetch): Promise<BrokeringResult> {
  try {
    const response = await fetcher(path(caseId, leaseCaseId, 'broker'), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ employment_id: employmentId }),
    });
    if (!response.ok) return { ok: false, message: await errorOf(response, '指派失敗，請再試一次') };
    return { ok: true, message: '已指派經紀人' };
  } catch {
    return { ok: false, message: NETWORK_FAILED };
  }
}

/** 檔案不合格的原因；合格回 null。 */
export function disclosureFileProblem(file: File | null): string | null {
  if (!file || file.size === 0) return '請選要上傳的不動產說明書';
  // 部分系統選 PDF 時瀏覽器給空的檔案類型：改看副檔名，內容由 API 檢查
  const isPdf = file.type === 'application/pdf' || (file.type === '' && file.name.toLowerCase().endsWith('.pdf'));
  if (!isPdf) return '不動產說明書只收 PDF';
  if (file.size > DISCLOSURE_MAX_BYTES) return '不動產說明書不得超過 10 MB';
  return null;
}

export async function uploadDisclosure(caseId: string, leaseCaseId: string, file: File | null, fetcher: typeof fetch = fetch): Promise<BrokeringResult> {
  const problem = disclosureFileProblem(file);
  if (problem || !file) return { ok: false, message: problem ?? '請選要上傳的不動產說明書' };
  const form = new FormData();
  form.append('file', file);
  try {
    const response = await fetcher(path(caseId, leaseCaseId, 'disclosure'), { method: 'POST', body: form });
    if (!response.ok) return { ok: false, message: await errorOf(response, '上傳失敗，請再試一次') };
    return { ok: true, message: '不動產說明書已上傳' };
  } catch {
    return { ok: false, message: NETWORK_FAILED };
  }
}
