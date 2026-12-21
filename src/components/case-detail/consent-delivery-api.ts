// 轉租同意確認書交付的請求（#1051）。打 #1053 的 POST /api/cases/[id]/sublease-consent-delivery（重寄）與 .../link（取得連結）。
// 權限、案件狀態與 24 小時 3 次的限制都在 API；這裡只送出，並把結果換成給使用者看的一句話。
// 收件人由 recipient_party_id 指定，值取自交付狀態；寄到哪個 Email 由伺服器決定，不送 Email。

const NETWORK_FAILED = '網路連線失敗，請檢查連線後再試';
const RESEND_DONE = '已排入重寄，寄出後這裡會顯示結果。';

/**
 * unknown 是 false：後端明確拒絕（4xx），沒有取得連結，message 是後端的原因（沒有時是空字串，由畫面補固定句子）。
 * unknown 是 true：結果不明（網路中斷、逾時、5xx、201 缺欄位）。後端可能已提交，這位先前的連結可能已失效，但新連結沒有送到。
 */
export type IssueLinkResult = { ok: true; data: { linkPath: string; expiresAt: string } } | { ok: false; unknown: boolean; message: string };
export type ResendResult = { ok: true; message: string } | { ok: false; message: string };

const base = (caseId: string) => `/api/cases/${encodeURIComponent(caseId)}/sublease-consent-delivery`;
const body = (partyId: string | null) => JSON.stringify({ recipient_party_id: partyId });

/** 取得一位收件人的新連結。新連結只在這次回應出現；這位收件人先前的連結立刻失效。 */
export async function issueConsentLink(caseId: string, partyId: string | null, fetcher: typeof fetch = fetch): Promise<IssueLinkResult> {
  try {
    const response = await fetcher(`${base(caseId)}/link`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body(partyId), cache: 'no-store' });
    if (response.status >= 400 && response.status < 500) {
      const payload = (await response.json().catch(() => ({}))) as { error?: unknown };
      return { ok: false, unknown: false, message: typeof payload.error === 'string' ? payload.error : '' };
    }
    const payload = (await response.json().catch(() => ({}))) as { data?: { link_path?: unknown; link_expires_at?: unknown } };
    const { link_path: linkPath, link_expires_at: expiresAt } = payload.data ?? {};
    if (!response.ok || typeof linkPath !== 'string' || typeof expiresAt !== 'string') return { ok: false, unknown: true, message: '' };
    return { ok: true, data: { linkPath, expiresAt } };
  } catch {
    return { ok: false, unknown: true, message: '' };
  }
}

/** 對一位收件人重寄交付信。 */
export async function resendConsentDelivery(caseId: string, partyId: string | null, fetcher: typeof fetch = fetch): Promise<ResendResult> {
  try {
    const response = await fetcher(base(caseId), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body(partyId) });
    const payload = (await response.json().catch(() => ({}))) as { error?: string };
    if (!response.ok) return { ok: false, message: payload.error ?? '重寄失敗，請再試一次' };
    return { ok: true, message: RESEND_DONE };
  } catch {
    return { ok: false, message: NETWORK_FAILED };
  }
}
