import { NextRequest } from 'next/server';
import { authorize } from '@/lib/authorize';
import { notifyMandatorToFillContact } from '@/lib/case-store';
import { getContract } from '@/lib/contracts';
import { getContractCaseId } from '@/lib/contracts/repository';
import { contractIdOf, contractNotFound, type ContractRouteCtx } from '@/lib/contracts/route';
import { jsonOk } from '@/lib/http';
import { inOrgTx } from '@/lib/org-route';

// 業者再請委託人處理（#1321）：委託管理合約草稿還在等委託人填聯絡資料或選電子通知時，通知屋主一次。
// 動作與擬約送簽相同（contract.draft_send），只有主辦組織的人員能按；委託人、別的組織與不存在的合約都是 404。
// 寫入由資料庫函式 registry.notify_mandator_fill_contact 做（migration 0462）：屋主還有沒讀的通知時不重複寫，
// 委託人都處理完了、合約不是草稿回 not_needed，代辦帳號回 proxy_owner。回應只有結果代碼，不含屋主的任何資料。
export async function POST(_request: NextRequest, { params }: ContractRouteCtx) {
  const id = await contractIdOf(params);
  if (!id) return contractNotFound();
  return inOrgTx(async (tx) => {
    await authorize(tx, 'contract.draft_send', { type: 'contract', id });
    const contract = await getContract(tx, id);
    const caseId = contract?.contract_type === 'management' ? await getContractCaseId(tx, id) : null;
    if (!caseId) return contractNotFound();
    const outcome = await notifyMandatorToFillContact(tx, caseId);
    if (outcome === 'not_found') return contractNotFound();
    return jsonOk({ data: { outcome } });
  });
}
