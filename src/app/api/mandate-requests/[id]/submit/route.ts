import { NextRequest } from 'next/server';
import { authorize } from '@/lib/authorize';
import { currentNotice, latestConsent, NOTICE_CATALOG } from '@/lib/consent';
import { getFileStore } from '@/lib/file-store';
import { jsonError, jsonOk } from '@/lib/http';
import { deleteTranscriptFiles } from '@/lib/mandate-requests/files';
import {
  NOT_OWNER_ORG_MESSAGE,
  NO_UNITS_MESSAGE,
  PRINCIPAL_NOTICE_REQUIRED_MESSAGE,
  PROPERTY_NOT_ESTABLISHED_MESSAGE,
  REQUEST_EXPIRED_MESSAGE,
  REQUEST_NOT_FOUND_MESSAGE,
  REQUEST_NOT_PENDING_OWNER_MESSAGE,
  UNITS_UNAVAILABLE_MESSAGE,
  UNIT_NOT_FOUND_MESSAGE,
} from '@/lib/mandate-requests/messages';
import { getOwnerRequest, submitMandateRequest } from '@/lib/mandate-requests/owner-repository';
import { inOrgTxAs, readJson } from '@/lib/org-route';
import { isUlid } from '@/lib/pg/ulid';

type Ctx = { params: Promise<{ id: string }> };

const PRINCIPAL_NOTICE = 'request_principal_sharing' as const;

const MAX_UNITS = 100;

/**
 * 屋主送出申請。body：{ unit_ids: string[] }，租賃單位的 ID（物件列表的 rental_unit_id），一次申請能含多個，最多 100 個。
 * 租賃單位必須是屋主組織自己登錄、沒封存的。業者代填的資料先用 confirm-draft 確認，確認後登錄的租賃單位也要列在 unit_ids。
 * 200 回 OwnerMandateRequest，狀態是 pending_practice。同交易對業者組織寫一則站內通知，只寫申請種類與租賃單位數量。
 * 錯誤：404 申請不是這個組織的（含不存在），或有租賃單位不是這個組織的（code unit_not_found）。
 * 400 沒選租賃單位。409 申請已失效（expired）、已送出或已結束（not_pending）、
 * 租賃單位已有進行中的申請、有效的委託或有效的包租（units_unavailable，訊息固定，不提是哪一家業者）。
 * 409 沒有同意目前版本的「申請送出者資料告知」（principal_notice_required，MIL-212）：先 POST /api/mandate-requests/[id]/principal-notice。
 * 409 物件尚未成立（property_not_established，MIL-224）：選的租賃單位是自己的，但物件還沒成立，或自己的所有權節點不是已核對。
 * 還沒交謄本、核對中、核對沒通過、被個案擋住、節點已失效都是這一個回應，整份不送出，不通知業者。
 * 判定在資料庫函式（registry.submit_mandate_request 與 registry.submittable_unit_ids），這裡只翻譯結果。
 */
export async function POST(request: NextRequest, { params }: Ctx) {
  const { id } = await params;
  if (!isUlid(id)) return jsonError(404, REQUEST_NOT_FOUND_MESSAGE);
  const body = (await readJson(request)) as Record<string, unknown> | undefined;
  const raw = body?.unit_ids;
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_UNITS) return jsonError(400, NO_UNITS_MESSAGE, { extra: { field: 'unit_ids' } });
  if (!raw.every((u) => typeof u === 'string' && isUlid(u))) return jsonError(404, UNIT_NOT_FOUND_MESSAGE, 'unit_not_found');

  const now = new Date();
  let releasedKey: string | null = null;
  const response = await inOrgTxAs(async (tx, rc) => {
    await authorize(tx, 'request.submit', { type: 'org' });
    if (rc.orgKind !== 'owner') return jsonError(403, NOT_OWNER_ORG_MESSAGE);
    // 屋主必須已同意目前版本的「申請送出者資料告知」（MIL-212）：業者接受後會看到送出者的姓名與 email。
    // 同意紀錄是針對這份申請記的（relatedTo）。沒同意時什麼都不寫，申請維持待屋主送出
    const notice = currentNotice(NOTICE_CATALOG, PRINCIPAL_NOTICE);
    const consent = await latestConsent(tx, { notice: PRINCIPAL_NOTICE, subject: { partyId: rc.partyId }, relatedTo: { type: 'mandate_request', id } });
    const agreed = consent?.decision === 'agree' && consent.isCurrentVersion;
    // 申請不存在或不是這個組織的：照原本的回應（404），不因為沒同意告知而不同
    if (!agreed && (await getOwnerRequest(tx, id, now))) {
      return jsonError(409, PRINCIPAL_NOTICE_REQUIRED_MESSAGE, 'principal_notice_required');
    }
    const result = await submitMandateRequest(tx, id, raw as string[], now, agreed ? notice.version : null);
    switch (result.outcome) {
      case 'submitted': {
        releasedKey = result.releasedObjectKey;
        return jsonOk({ data: await getOwnerRequest(tx, id, now) });
      }
      case 'not_found':
        return jsonError(404, REQUEST_NOT_FOUND_MESSAGE);
      case 'expired':
        return jsonError(409, REQUEST_EXPIRED_MESSAGE, 'expired');
      case 'not_pending':
        return jsonError(409, REQUEST_NOT_PENDING_OWNER_MESSAGE, 'not_pending');
      case 'no_units':
        return jsonError(400, NO_UNITS_MESSAGE, { extra: { field: 'unit_ids' } });
      case 'unit_not_found':
        return jsonError(404, UNIT_NOT_FOUND_MESSAGE, 'unit_not_found');
      case 'property_not_established':
        return jsonError(409, PROPERTY_NOT_ESTABLISHED_MESSAGE, 'property_not_established');
      case 'units_occupied':
        return jsonError(409, UNITS_UNAVAILABLE_MESSAGE, 'units_unavailable');
    }
  });
  if (releasedKey) await deleteTranscriptFiles(getFileStore('general'), [releasedKey]);
  return response;
}
