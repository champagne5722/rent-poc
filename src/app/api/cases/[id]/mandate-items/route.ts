import { NextRequest } from 'next/server';
import { authorize } from '@/lib/authorize';
import { getCase } from '@/lib/case-store';
import { caseIdOf, caseNotFound, type CaseRouteCtx } from '@/lib/case-store/route';
import { jsonOk } from '@/lib/http';
import { getMandateItems } from '@/lib/mandate-schedule/repository';
import { inOrgTxAs } from '@/lib/org-route';

// 委託管理案件的委託標的清單（MIL-212 資料段一，票面第 18 條）。主辦組織的成員與案件的委託人（mandator）都讀得到。
// 清單是案件目前合約的清單。委託人是別的組織的成員，用案件走授權（case.read_summary），不用合約 ID：合約的授權事實只認自己組織的合約。
//
// 資料庫的讀取政策 `mandator_read`（0106）決定委託人讀得到哪些列：只有「自己是 mandator 的案件」的合約的清單。
// 所以委託人讀不到業者其他案件的清單，也讀不到其他委託人的案件。不是成員、別的組織的案件、不存在的案件，回應逐位元相同。
// 回應只有清單的列（租賃單位、名稱與地址的快照、委託範圍），沒有業者的內部備註、報酬帳號與其他案件。
export async function GET(_request: NextRequest, { params }: CaseRouteCtx) {
  const id = await caseIdOf(params);
  if (!id) return caseNotFound();
  return inOrgTxAs(async (tx) => {
    await authorize(tx, 'case.read_summary', { type: 'case', id });
    const record = await getCase(tx, id);
    if (!record || record.kind !== 'management' || !record.currentContractId) return caseNotFound();
    return jsonOk({ data: { items: await getMandateItems(tx, record.currentContractId, { asMember: true }) } });
  });
}
