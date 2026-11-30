import type { NextRequest } from 'next/server';
import { getFileStore } from '@/lib/file-store';
import { jsonError, jsonOk } from '@/lib/http';
import { confirmProxyRequest } from '@/lib/proxy-requests/confirm';
import { isWellFormedProxyCode } from '@/lib/proxy-requests/code';
import { invalidLink, parseConfirmBody, PUBLIC_HEADERS } from '@/lib/proxy-requests/route-support';
import { PROXY_CONTACT_REQUIRED_MESSAGE, PROXY_DRAFT_INVALID_MESSAGE, PROXY_STORE_UNAVAILABLE_MESSAGE } from '@/lib/proxy-requests/texts';

type Ctx = { params: Promise<{ code: string }> };

// 屋主確認（MIL-258）。本文 { noticeVersion, statementVersion, transcriptNoticeVersion, principalNoticeVersion, mandatorContact }：
// 屋主讀過的代辦告知版本、確認文字版本，與確認頁另外顯示的兩份既有告知的版本（整數）。四個都必須是現行版本。
// mandatorContact 是屋主自己填的戶籍地址、通訊地址與聯絡電話（MIL-265）。委託管理申請必填，沒帶回 400（連結仍然有效），有帶但不合格也回 400。
// 其他種類的申請不蒐集，帶了也丟掉。確認時一併寫入申請。
// 不需要登入，不發 cookie，不建立 session。順序固定：
// 1. 請求本文不正確回 400，版本過期回 409（code：notice_stale、statement_stale、transcript_notice_stale、principal_notice_stale）。
//    這兩個錯誤與碼無關，連碼的格式也不看。
// 2. 碼格式錯誤回 404（與無效連結相同）。格式錯誤的碼與查無此碼，不論本文對不對，回應都逐位元相同（MIL-263 段一）。
// 3. 開交易之前先把代傳的謄本讀進記憶體。讀不到回 503 與固定訊息，什麼都不建立，連結仍然有效，屋主能再按一次。
// 4. 在一個交易內建代辦帳號、綁定申請、登錄物件、記錄告知。無效的碼回 404。任何一步失敗整個交易還原。
// 5. 交易提交之後才轉謄本。轉不成時記在申請上，業者讀到核對未通過，公開的回應仍然回 confirmed。
// 成功回 200 { data: { outcome: 'confirmed' } }，與一般登錄的回應一樣不透露物件是否已在平台、有沒有別人登錄同一個建號、
// 謄本有沒有轉成。同一個碼確認成功後再送，回同一個 404（已用過）。
// 業者代填的資料不合格回 422 與固定訊息，交易已還原，連結仍然有效。
export async function POST(request: NextRequest, { params }: Ctx) {
  const { code } = await params;
  const body = await parseConfirmBody(request);
  if (!body.ok) return body.response;
  if (!isWellFormedProxyCode(code)) return invalidLink();

  const result = await confirmProxyRequest(
    code,
    {
      noticeVersion: body.noticeVersion,
      statementVersion: body.statementVersion,
      transcriptNoticeVersion: body.transcriptNoticeVersion,
      principalNoticeVersion: body.principalNoticeVersion,
      mandatorContact: body.mandatorContact,
      userAgent: request.headers.get('user-agent'),
    },
    { store: getFileStore('general'), now: new Date() },
  );
  switch (result.status) {
    case 'invalid':
      return invalidLink();
    case 'draft_invalid':
      return jsonError(422, PROXY_DRAFT_INVALID_MESSAGE, { headers: PUBLIC_HEADERS });
    case 'contact_required':
      return jsonError(400, PROXY_CONTACT_REQUIRED_MESSAGE, { headers: PUBLIC_HEADERS });
    case 'store_unavailable':
      return jsonError(503, PROXY_STORE_UNAVAILABLE_MESSAGE, { headers: PUBLIC_HEADERS });
    case 'confirmed':
      return jsonOk({ data: { outcome: 'confirmed' } }, { headers: PUBLIC_HEADERS });
  }
}
