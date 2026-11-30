import type { NextRequest } from 'next/server';
import { getFileStore } from '@/lib/file-store';
import { jsonError, jsonOk } from '@/lib/http';
import { confirmProxyRequest } from '@/lib/proxy-requests/confirm';
import { isWellFormedProxyCode } from '@/lib/proxy-requests/code';
import { invalidLink, parseConfirmBody, PUBLIC_HEADERS } from '@/lib/proxy-requests/route-support';
import { PROXY_DRAFT_INVALID_MESSAGE } from '@/lib/proxy-requests/texts';

type Ctx = { params: Promise<{ code: string }> };

// 屋主確認（MIL-258）。本文 { noticeVersion, statementVersion }：屋主讀過的告知版本與確認文字的版本。
// 不需要登入，不發 cookie，不建立 session。順序固定：
// 1. 碼格式錯誤回 404（與無效連結相同）。
// 2. 請求本文不正確回 400，版本過期回 409。這兩個錯誤與碼是否有效無關。
// 3. 在一個交易內建代辦帳號、綁定申請、登錄物件、記錄告知。無效的碼回 404。任何一步失敗整個交易還原。
// 4. 交易提交之後才轉謄本。
// 成功回 200 { data: { outcome: 'confirmed' } }，與一般登錄的回應一樣不透露物件是否已在平台、有沒有別人登錄同一個建號、
// 謄本有沒有轉成。同一個碼確認成功後再送，回同一個 404（已用過）。
// 業者代填的資料不合格回 422 與固定訊息，交易已還原，連結仍然有效。
export async function POST(request: NextRequest, { params }: Ctx) {
  const { code } = await params;
  if (!isWellFormedProxyCode(code)) return invalidLink();
  const body = await parseConfirmBody(request);
  if (!body.ok) return body.response;

  const result = await confirmProxyRequest(
    code,
    { noticeVersion: body.noticeVersion, statementVersion: body.statementVersion, userAgent: request.headers.get('user-agent') },
    { store: getFileStore('general'), now: new Date() },
  );
  switch (result.status) {
    case 'invalid':
      return invalidLink();
    case 'draft_invalid':
      return jsonError(422, PROXY_DRAFT_INVALID_MESSAGE, { headers: PUBLIC_HEADERS });
    case 'confirmed':
      return jsonOk({ data: { outcome: 'confirmed' } }, { headers: PUBLIC_HEADERS });
  }
}
