import { NextRequest } from 'next/server';
import { authorize } from '@/lib/authorize';
import { getContract } from '@/lib/contracts';
import { conditionAnnexVariantOf, masterLeaseConditionAnnexFor } from '@/lib/contracts/condition-annex';
import { contractIdOf, contractNotFound, type ContractRouteCtx } from '@/lib/contracts/route';
import { jsonError, jsonOk } from '@/lib/http';
import { readInOrgTx } from '@/lib/org-route';

// 轉租合約的附件一從包租合約帶入（#1318）：轉租案件連到的包租案件，它目前那份包租合約已填的附件一。唯讀，不寫入。
// 屋況的事實照帶；誰修繕、誰維修是各自契約的約定，不帶；填表日期留空；第 12 項照轉租合約自己的設備清單（subleaseConditionAnnexOf）。
// 畫面確認後用 PUT /api/contracts/[id] 存 fields.conditionAnnex。
// 轉租範本 v4 起才有；其他合約回 404 no_condition_annex；包租合約沒有附件一時回 200 { data: { annex: null, masterContractId: null } }。
//
// 回應：200 { data: { annex, masterContractId } }。

export async function GET(_request: NextRequest, { params }: ContractRouteCtx) {
  const id = await contractIdOf(params);
  if (!id) return contractNotFound();
  const read = await readInOrgTx(async (tx) => {
    await authorize(tx, 'contract.read', { type: 'contract', id });
    const contract = await getContract(tx, id);
    if (!contract) return null;
    if (conditionAnnexVariantOf(contract) !== 'sublease') return { kind: 'none' as const };
    return { kind: 'ok' as const, found: await masterLeaseConditionAnnexFor(tx, contract) };
  });
  if (!read.ok) return read.response;
  if (!read.value) return contractNotFound();
  if (read.value.kind === 'none') return jsonError(404, '這份合約不是附上附件一的轉租合約', 'no_condition_annex');
  return jsonOk({ data: { annex: read.value.found?.annex ?? null, masterContractId: read.value.found?.masterContractId ?? null } });
}
