import { NextRequest } from 'next/server';
import { authorize } from '@/lib/authorize';
import { attachContract } from '@/lib/case-store';
import { copyContractAsDraft, getContract, getContractCaseId } from '@/lib/contracts';
import { contractIdOf, contractNotFound, type ContractRouteCtx } from '@/lib/contracts/route';
import { jsonError, jsonOk } from '@/lib/http';
import { taipeiToday } from '@/lib/jobs/dates';
import { loadMasterLeaseSendFacts } from '@/lib/master-lease-validity/facts';
import { masterLeaseProblem } from '@/lib/master-lease-validity/rules';
import { copyMandateItems } from '@/lib/mandate-schedule/repository';
import { inOrgTxAs } from '@/lib/org-route';
import { copyAssignments } from '@/lib/practitioner-assignment/repository';

// 複製為新草稿：撤回／拒簽後重走流程的入口。
// 新約記「建立」、來源記「被複製為新草稿」，兩筆歷程、新約與稽核事件同交易寫入。
// 轉租合約（MIL-211 資料段二甲）：新草稿與送簽用同一組包租檢查。包租案件已經無效（不是 active、合約沒簽完、租期屆滿）
// 或轉租租期超出包租租期時，不能複製出新草稿，回 409 與原因碼。包租到期是「不能再建立新合約」的一半，另一半在建立案件時。
export async function POST(_request: NextRequest, { params }: ContractRouteCtx) {
  const id = await contractIdOf(params);
  if (!id) return contractNotFound();
  return inOrgTxAs(async (tx, rc) => {
    await authorize(tx, 'contract.copy', { type: 'contract', id });
    const source = await getContract(tx, id);
    if (source?.contract_type === 'sublease') {
      const facts = await loadMasterLeaseSendFacts(tx, source);
      // 沒有案件的舊轉租合約沒有事實，不檢查（舊建約路徑已關閉，MIL-211 資料段二乙、MIL-235）
      const problem = facts ? masterLeaseProblem(facts.master, facts.sublease, taipeiToday(new Date())) : null;
      if (problem) return jsonError(409, problem.message, problem.code);
    }
    const newId = await copyContractAsDraft(tx, id);
    // 沿用執業人員的指派。改派一律是撤回後衍生新草稿（ADR-0018 決議 11），新草稿仍要重新通過送簽前檢查
    if (newId) await copyAssignments(tx, id, newId);
    // 新草稿留在同一案件，案件的目前合約改指向它（P0-09 AC7、ADR-0016 決議 12）
    if (newId) {
      const caseId = await getContractCaseId(tx, id);
      if (caseId) {
        const derivedFrom = (await getContract(tx, newId))?.derived_from ?? null;
        await attachContract(tx, caseId, newId, { actor: { partyId: rc.partyId }, derivedFrom });
      }
    }
    // 委託標的清單（委託管理合約）也沿用。租賃合約沒有清單，複製是空操作
    if (newId) await copyMandateItems(tx, id, newId);
    return newId ? jsonOk({ data: { id: newId } }, { status: 201 }) : contractNotFound();
  });
}
