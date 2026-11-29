import { NextRequest } from 'next/server';
import { withCaseMemberTx } from '@/lib/case-store';
import { jsonOk } from '@/lib/http';
import { getRepairForLessee } from '@/lib/repairs';
import { idsOf, repairNotFound, type RepairRouteCtx } from '@/lib/repairs/route-support';
import { toTenantRepairView } from '@/lib/tenant';
import { caseNotFound, inTenantContext } from '@/lib/tenant/route';

// 承租人讀單筆修繕紀錄（MIL-141）。經 withCaseMemberTx，動作 repair.read，結案後仍可讀。
// 非成員、別人的案件、不存在的案件、格式錯誤的 ID 回應逐位元相同（404 案件不存在）。案件裡沒有這筆紀錄回 404 修繕紀錄不存在。
// 回應：200 { data: TenantRepairView }。經白名單 mapper，沒有別人的 party ID 與內部備註。

export async function GET(_request: NextRequest, { params }: RepairRouteCtx) {
  const ids = await idsOf(params);
  if (!ids || ids.repairId === '') return caseNotFound();
  return inTenantContext(async (rc) => {
    const view = await withCaseMemberTx(rc, { caseId: ids.caseId, action: 'repair.read' }, (tx) => getRepairForLessee(tx, ids.repairId));
    return view ? jsonOk({ data: toTenantRepairView(view, rc.partyId) }) : repairNotFound();
  });
}
