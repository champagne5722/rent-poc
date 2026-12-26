import { NextRequest } from 'next/server';
import { authorize } from '@/lib/authorize';
import { attachContract, getCase } from '@/lib/case-store';
import { lockCase } from '@/lib/case-store/case-lock';
import { copyContractConflict, isCopySource } from '@/lib/case-store/current-contract';
import { copyContractAsDraft, getContract, getContractCaseId } from '@/lib/contracts';
import { contractIdOf, contractNotFound, type ContractRouteCtx } from '@/lib/contracts/route';
import { jsonError, jsonOk } from '@/lib/http';
import { taipeiToday } from '@/lib/jobs/dates';
import { loadMasterLeaseSendFacts } from '@/lib/master-lease-validity/facts';
import { masterLeaseProblem } from '@/lib/master-lease-validity/rules';
import { copyMandateItems } from '@/lib/mandate-schedule/repository';
import { inOrgTxAs } from '@/lib/org-route';

// 複製為新草稿：撤回／拒簽後重走流程的入口。
// 新約記「建立」、來源記「被複製為新草稿」，兩筆歷程、新約與稽核事件同交易寫入。
// 轉租合約（MIL-211 資料段二甲）：新草稿與送簽用同一組包租檢查。包租案件已經無效（不是 active、合約沒簽完、租期屆滿）
// 或轉租租期超出包租租期時，不能複製出新草稿，回 409 與原因碼。包租到期是「不能再建立新合約」的一半，另一半在建立案件時。
export async function POST(_request: NextRequest, { params }: ContractRouteCtx) {
  const id = await contractIdOf(params);
  if (!id) return contractNotFound();
  return inOrgTxAs(async (tx, rc) => {
    await authorize(tx, 'contract.copy', { type: 'contract', id });
    const source = await getContract(tx, id, 'share');
    // 只有已撤回與已拒簽的合約能複製（ADR-0006：修約走撤回、複製、重新送簽；合約離開草稿後不得改寫，data-model 2.2）。
    // 動作 contract.copy 的存取規則不看合約狀態，所以檢查在這裡，而且在寫入任何東西之前，409 時沒有任何寫入（#943）
    if (source && !isCopySource(source.status)) {
      return jsonError(409, '僅已撤回或已拒簽的合約可複製為新草稿', 'contract_not_copyable');
    }
    const caseId = source ? await getContractCaseId(tx, id) : null;
    // 新草稿會變成案件目前的那一份。同一件案件有合約正在送簽、簽署中或已簽完時不能換掉它，否則那一份簽完後案件不會前進（#1276）。
    // 先鎖住案件再判斷，和送簽的兩個交易依序進行（send-content.ts 的 verifyDraftForSigning）
    if (caseId) {
      await lockCase(tx, caseId);
      // 等鎖的期間案件被放棄：回應和一開始就沒有權限相同
      if ((await getCase(tx, caseId))?.state === 'aborted') return contractNotFound();
      const conflict = await copyContractConflict(tx, caseId);
      if (conflict) return jsonError(409, conflict.message, conflict.code);
    }
    if (source?.contract_type === 'sublease') {
      const facts = await loadMasterLeaseSendFacts(tx, source);
      // 沒有案件的舊轉租合約沒有事實，不檢查（舊建約路徑已關閉，MIL-211 資料段二乙、MIL-235）
      const problem = facts ? masterLeaseProblem(facts.master, facts.sublease, taipeiToday(new Date())) : null;
      if (problem) return jsonError(409, problem.message, problem.code);
    }
    const newId = await copyContractAsDraft(tx, id);
    // 新草稿留在同一案件，所以沿用案件上執業人員的指派。改派一律是撤回後衍生新草稿（ADR-0018 決議 11），新草稿仍要重新通過送簽前檢查。
    // 案件的合約項目改指向它（P0-09 AC7）。案件狀態不由這裡指定：由必要項目的狀態照 data-model 4.1 推導（ADR-0016 決議 11 的 current_contract_id 已不是依據）
    if (newId && caseId) {
      const derivedFrom = (await getContract(tx, newId))?.derived_from ?? null;
      await attachContract(tx, caseId, newId, { actor: { partyId: rc.partyId }, derivedFrom });
    }
    // 委託標的清單（委託管理合約）也沿用。租賃合約沒有清單，複製是空操作
    if (newId) await copyMandateItems(tx, id, newId);
    return newId ? jsonOk({ data: { id: newId } }, { status: 201 }) : contractNotFound();
  });
}
