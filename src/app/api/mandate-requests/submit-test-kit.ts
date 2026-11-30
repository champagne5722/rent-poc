import { currentNoticeVersion } from '@/lib/consent';
import { NextRequest } from 'next/server';
import { POST as postNotice } from './[id]/principal-notice/route';
import { POST as postSubmitRoute } from './[id]/submit/route';

// 測試用：屋主送出申請之前必須先同意「申請送出者資料告知」（MIL-212）。這個包裝先同意，再呼叫送出的 route。
// 同意的 route 對不存在或不是自己組織的申請回 404，不寫任何紀錄，之後送出的 route 仍然照原本的回應處理。
export async function postSubmit(request: NextRequest, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  await postNotice(new NextRequest('http://localhost/api/mandate-requests/x/principal-notice', { method: 'POST', body: JSON.stringify({ decision: 'agree', version: currentNoticeVersion('request_principal_sharing') }) }), ctx);
  return postSubmitRoute(request, ctx);
}
