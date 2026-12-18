import { NextRequest } from 'next/server';
import { authorize } from '@/lib/authorize';
import { getFileStore } from '@/lib/file-store';
import { jsonError, jsonOk } from '@/lib/http';
import { parseDraft } from '@/lib/mandate-requests/draft';
import { deleteTranscriptFiles } from '@/lib/mandate-requests/files';
import { LICENSE_NOT_VERIFIED_MESSAGE, PRACTICE_ORG_REQUIRED_MESSAGE } from '@/lib/mandate-requests/messages';
import { expireMandateRequests } from '@/lib/mandate-requests/repository';
import { inOrgTxAs, readJson } from '@/lib/org-route';
import { createProxyRequest, listProxyRequests } from '@/lib/proxy-requests/repository';
import { PROXY_DRAFT_REQUIRED_MESSAGE, PROXY_OWNER_NAME_REQUIRED_MESSAGE } from '@/lib/proxy-requests/texts';
import { MANDATE_REQUEST_KINDS, type MandateRequestKind } from '@/lib/types';
import { requestNow } from '@/lib/pg/request-now';

// 代辦申請的業者端入口（MIL-258，ADR-0033）。每個函式的政策（誰能呼叫、回什麼、為什麼）寫在 migration 0090_proxy_requests 的函式註解。
// 屋主端的公開入口在 /api/proxy-confirm/[code]，不需要登入。代傳謄本沿用 POST /api/mandate-requests/[id]/transcript。

/**
 * 列出自己的代辦申請，最新的 200 筆。每份只有四個階段：待屋主確認、屋主已確認且平台核對中、核對未通過、已送出。
 * 不含屋主有沒有開過連結、有沒有否認、核對未通過的原因與個案。順手清掉已失效申請的代填資料與謄本檔。
 */
export async function GET() {
  const now = await requestNow();
  let expiredKeys: string[] = [];
  const response = await inOrgTxAs(async (tx, rc) => {
    await authorize(tx, 'proxy_request.read', { type: 'org' });
    if (!rc.hasPracticeEntity) return jsonError(403, PRACTICE_ORG_REQUIRED_MESSAGE);
    expiredKeys = await expireMandateRequests(tx, now);
    return jsonOk({ data: await listProxyRequests(tx, now) });
  });
  await deleteTranscriptFiles(getFileStore('general'), expiredKeys);
  return response;
}

/**
 * 業者建立代辦申請。body：{ kind: 'management' | 'master_lease', owner_name: 屋主姓名（必填）, draft: 代填的物件資料（必填）}。
 * 屋主姓名之外不收屋主的 email 與電話。代填資料必須有地址與建號，只做格式驗證，不查建號有沒有被別人登錄。
 * 只有對應業別已驗證的業者能建立。連結 7 天後失效。
 * 201 回代辦申請加 link_path（/proxy-confirm/<碼>）。碼只在這次回應出現，之後沒有地方能取回。
 * 業者再用 POST /api/mandate-requests/[id]/transcript 代傳謄本，屋主才打得開確認頁（沒有謄本的連結視為無效）。
 * 這個 route 不寄任何 email，也不建立任何屋主的組織、使用者或 party。
 */
export async function POST(request: NextRequest) {
  const body = (await readJson(request)) as Record<string, unknown> | undefined;
  if (!body || typeof body !== 'object' || Array.isArray(body)) return jsonError(400, '請求本文必須是 JSON 物件');
  const kind = body.kind;
  if (typeof kind !== 'string' || !(MANDATE_REQUEST_KINDS as readonly string[]).includes(kind)) {
    return jsonError(400, '申請的種類必須是 management（委託管理申請）、master_lease（住宅包租申請）或 letting_mandate（委託租賃申請）', { extra: { field: 'kind' } });
  }
  const ownerName = typeof body.owner_name === 'string' ? body.owner_name.trim() : '';
  if (ownerName === '') return jsonError(400, PROXY_OWNER_NAME_REQUIRED_MESSAGE, { extra: { field: 'owner_name' } });
  if (ownerName.length > 100) return jsonError(400, '屋主姓名不得超過 100 字', { extra: { field: 'owner_name' } });
  const draft = parseDraft(body.draft);
  if (!draft.ok) return jsonError(400, draft.error, { extra: { field: 'draft' } });
  if (draft.draft === null) return jsonError(400, PROXY_DRAFT_REQUIRED_MESSAGE, { extra: { field: 'draft' } });

  const now = await requestNow();
  let expiredKeys: string[] = [];
  const response = await inOrgTxAs(async (tx, rc) => {
    await authorize(tx, 'proxy_request.create', { type: 'org' });
    if (!rc.hasPracticeEntity) return jsonError(403, PRACTICE_ORG_REQUIRED_MESSAGE);
    const created = await createProxyRequest(tx, { kind: kind as MandateRequestKind, draft: draft.draft!, ownerName, now });
    if (!created) return jsonError(403, LICENSE_NOT_VERIFIED_MESSAGE, 'license_not_verified');
    expiredKeys = await expireMandateRequests(tx, now);
    return jsonOk({ data: created }, { status: 201 });
  });
  await deleteTranscriptFiles(getFileStore('general'), expiredKeys);
  return response;
}
