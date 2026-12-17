import { NextRequest } from 'next/server';
import { authorizeIgnoringState } from '@/lib/authorize';
import { getContract, getContractCaseId } from '@/lib/contracts';
import { contractIdOf, contractNotFound, type ContractRouteCtx } from '@/lib/contracts/route';
import { contractTypeDefinition } from '@/lib/contract-types';
import { jsonError, jsonOk } from '@/lib/http';
import { annexMovables } from '@/lib/movables';
import { readInOrgTx } from '@/lib/org-route';
import { rentalUnitOf } from '@/lib/ownership/send-facts';

// 草稿的設備附件能挑的動產（#516、#517）：主辦組織自己的，代管的租賃案件再加屋主放在同一個租賃單位的。
// 要有擬約的權限。屋主的動產讀不到時只回主辦組織自己的，不說原因。
export async function GET(_request: NextRequest, { params }: ContractRouteCtx) {
  const id = await contractIdOf(params);
  if (!id) return contractNotFound();
  const read = await readInOrgTx(async (tx) => {
    await authorizeIgnoringState(tx, 'contract.draft_send', { type: 'contract', id });
    const contract = await getContract(tx, id);
    if (!contract) return null;
    const rentalUnitId = contractTypeDefinition(contract.contract_type).requiresProperty && contract.property_id ? await rentalUnitOf(tx, contract.property_id) : null;
    if (!rentalUnitId) return { rentalUnitId: null, movables: [] };
    return { rentalUnitId, movables: await annexMovables(tx, { rentalUnitId, contractType: contract.contract_type, caseId: await getContractCaseId(tx, id) }) };
  });
  if (!read.ok) return read.response;
  if (!read.value) return contractNotFound();
  if (!read.value.rentalUnitId) return jsonError(409, '這份合約沒有設備附件');
  return jsonOk({ data: { rental_unit_id: read.value.rentalUnitId, movables: read.value.movables } });
}
