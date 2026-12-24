// 委託人資料 API 的呼叫（MIL-212 畫面段乙）。畫面只透過這裡呼叫 /api/cases/[id]/mandator-contact。
// 每個函式回 { ok: true, data } 或 { ok: false, status, code, message }，不丟例外。網路失敗時 status 是 0。
// 戶籍地址與電話只放在 PUT 的本文。不寫進網址、不寫進 console。

import { mandatorContactSaveErrorText } from '@/lib/labels/mandator-contact-labels';
import type { MandatorContact, MandatorContactView } from '@/lib/mandator-contact-rules';
import { MANDATOR_NOTICE_TEXT_VERSION } from '@/lib/mandator-notice-choice';

export type ApiResult<T> = { ok: true; data: T } | { ok: false; status: number; code: string | null; message: string };

const url = (caseId: string) => `/api/cases/${caseId}/mandator-contact`;

async function call(target: string, init?: RequestInit): Promise<ApiResult<MandatorContactView>> {
  let res: Response;
  try {
    res = await fetch(target, init);
  } catch {
    return { ok: false, status: 0, code: null, message: mandatorContactSaveErrorText(0, null) };
  }
  let json: { data?: MandatorContactView; error?: string; code?: string } = {};
  try {
    json = await res.json();
  } catch {
    // 回應沒有 JSON 本文，用狀態碼判斷
  }
  if (!res.ok || !json.data) {
    const code = json.code ?? null;
    return { ok: false, status: res.status, code, message: mandatorContactSaveErrorText(res.status, code, json.error) };
  }
  return { ok: true, data: json.data };
}

/** 讀自己填的三個欄位。404 代表呼叫者不是委託人（或案件不存在），畫面不顯示這張卡。 */
export const getMandatorContact = (caseId: string) => call(url(caseId));

/** 存三個欄位；這份合約要委託人選電子通知時，選擇一起存（#1321），附委託人看到的說明文字版本。 */
export const putMandatorContact = (caseId: string, contact: MandatorContact, notice?: { email: boolean; platform: boolean }) =>
  call(url(caseId), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      registeredAddress: contact.registeredAddress,
      mailingAddress: contact.mailingAddress,
      phone: contact.phone,
      ...(notice ? { electronicNotice: { email: notice.email, platform: notice.platform, textVersion: MANDATOR_NOTICE_TEXT_VERSION } } : {}),
    }),
  });
