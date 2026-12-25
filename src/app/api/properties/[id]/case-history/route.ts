import { NextRequest } from 'next/server';
import { authorize } from '@/lib/authorize';
import { listUnitCaseHistory } from '@/lib/case-history';
import { jsonOk } from '@/lib/http';
import { inOrgTxAs } from '@/lib/org-route';
import { isUlid } from '@/lib/pg/ulid';
import { getProperty } from '@/lib/properties';
import { propertyNotFound } from '@/lib/properties/not-found';

type Ctx = { params: Promise<{ id: string }> };

// 不動產的履歷（#1038，ADR-0094「結束：把結果寫回資產」）。案件結束時資料庫寫入，這裡只讀。
// 權限是 property.read：物件所在組織的全部角色。誰的案件看得到多少，由 registry.rental_unit_history_for 判定：
// 自己登錄這個租賃單位的組織（屋主）看全部；別的組織的案件沒有案件編號（own 是 false），其中轉租案件的原因文字（endReasonText）是 null（#1470）。
// 業者因為申請而看得到這個物件時，只看自己主辦的案件，看不出別家業者有沒有（#1576，ADR-0106 決議 3）。
// 回應：200 { data: CaseHistoryEntry[] }，新的在前。每筆有業務（caseKind）、期間（periodStart、periodEnd）、結束日（endedOn）、
//   結束原因（endReason：expiry、early_termination、renewal、owner_release、handover、unspecified）與原因文字（endReasonText）。
// 物件不存在、別的組織的、格式錯誤，回應與 GET /api/properties/[id] 的不存在相同。
export async function GET(_request: NextRequest, { params }: Ctx) {
  const { id } = await params;
  if (!isUlid(id)) return propertyNotFound();
  return inOrgTxAs(async (tx) => {
    await authorize(tx, 'property.read', { type: 'property', id });
    const property = await getProperty(tx, id);
    if (!property || !property.rental_unit_id) return propertyNotFound();
    return jsonOk({ data: await listUnitCaseHistory(tx, property.rental_unit_id) });
  });
}
