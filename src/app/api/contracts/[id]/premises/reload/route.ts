import { NextRequest } from 'next/server';
import { authorizeIgnoringState } from '@/lib/authorize';
import { getContract, saveDraft } from '@/lib/contracts';
import { contractIdOf, contractNotFound, type ContractRouteCtx } from '@/lib/contracts/route';
import { jsonError, jsonOk } from '@/lib/http';
import { inOrgTxAs } from '@/lib/org-route';
import { carriesPremises, settlePremisesKey, withPremisesMark } from '@/lib/premises-mark/contract-draft';
import type { PremisesMark } from '@/lib/premises-mark';
import { getProperty } from '@/lib/properties';
import type { ContractFields } from '@/lib/types';

// 重新帶入登記標示（#1481，規格 #1478 第 6、8 點，ADR-0120 決議 6）。
// 用物件當時的登記標示整份取代草稿的 `premises`；物件還沒有登記標示時，草稿沒有這個鍵。帶入的規則在 withPremisesMark，和建立草稿共用。
// 這次改版前建立、沒有 `premises` 鍵的草稿也能執行。其他欄位不動。
// 授權和編輯草稿（PUT /api/contracts/[id]）相同：contract.draft_send。別的組織的、不存在的、格式錯誤的 ID 回 contractNotFound()。
// 拒絕（409，契約不變）：
// - premises_reload_not_draft：契約已送簽、已生效、已撤回或已拒簽。
// - premises_reload_unsupported：這份契約不帶登記標示（帶的是住宅租賃契約，以及包租契約書 v6、轉租契約書 v5 起，#1317）。
// - premises_source_unavailable：呼叫者讀不到物件的登記標示，例如業者因為申請而持有、申請已經失效。
// 回應：200 { data: { id, premises: PremisesMark | null } }。

const refuse = (message: string, code: string) => jsonError(409, message, code);

export async function POST(_request: NextRequest, { params }: ContractRouteCtx) {
  const id = await contractIdOf(params);
  if (!id) return contractNotFound();
  return inOrgTxAs(async (tx) => {
    await authorizeIgnoringState(tx, 'contract.draft_send', { type: 'contract', id });
    // 鎖住這一列再讀：狀態檢查和寫入之間，送簽不能插進來
    const contract = await getContract(tx, id, 'update');
    if (!contract) return contractNotFound();
    if (contract.status !== 'draft') return refuse('僅草稿可重新帶入登記標示；已送簽的合約請先撤回', 'premises_reload_not_draft');
    if (!carriesPremises(contract.contract_type, contract.fields) || !contract.property_id) return refuse('這種合約不帶入登記標示', 'premises_reload_unsupported');
    const property = await getProperty(tx, contract.property_id);
    const loaded = property ? await withPremisesMark(tx, contract.contract_type, property.rental_unit_id, contract.fields) : null;
    if (!loaded) return refuse('讀不到物件的登記標示，不能重新帶入', 'premises_source_unavailable');
    // 空物件與沒有這個鍵視為同一件事：草稿原本存的是空物件、物件也沒有登記標示時內容沒變，審閱期的交付日不被清空（#1337）
    const fields = settlePremisesKey(loaded, contract.fields);
    if (!(await saveDraft(tx, id, { fields: fields as ContractFields, signature_fields: contract.signature_fields }))) return contractNotFound();
    const premises = (loaded as { premises?: PremisesMark }).premises ?? null;
    return jsonOk({ data: { id, premises } });
  });
}
