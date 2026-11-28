import { authorize } from '@/lib/authorize';
import { jsonError, jsonOk } from '@/lib/http';
import { NOT_OWNER_ORG_MESSAGE } from '@/lib/mandate-requests/messages';
import { listUnitOptions } from '@/lib/mandate-requests/owner-repository';
import { inOrgTxAs } from '@/lib/org-route';

/**
 * 屋主送出申請時的租賃單位選單（MIL-224）。只有屋主組織讀得到，取代連結頁打 GET /api/properties 的做法。
 * 200 回 { data: OwnerUnitOptions }：
 * - groups：呼叫者組織自己、沒封存的租賃單位，依物件分組（與 GET /api/properties?group=object 同形狀）。
 * - states：租賃單位 ID 對狀態。只有 submittable 能選，也只有它們送得出去。
 *   in_review 是平台核對中（被個案擋住與一般核對中是同一個值），not_passed 是核對沒通過，no_transcript 是還沒交謄本。
 *   所有權已變更（節點已失效）的租賃單位不列出。
 * 判定與送出共用同一個資料庫函式（registry.submittable_unit_ids），選單與送出不會分岔。只回自己組織的資料。
 */
export async function GET() {
  return inOrgTxAs(async (tx, rc) => {
    await authorize(tx, 'request.submit', { type: 'org' });
    if (rc.orgKind !== 'owner') return jsonError(403, NOT_OWNER_ORG_MESSAGE);
    await authorize(tx, 'property.read', { type: 'org' });
    return jsonOk({ data: await listUnitOptions(tx) });
  });
}
