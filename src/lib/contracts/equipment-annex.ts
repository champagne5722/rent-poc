import { contractEquipmentAnnex, parseEquipmentAnnex } from '../equipment';
import { annexMovables } from '../movables';
import { rentalUnitOf } from '../ownership/send-facts';
import type { OrgTx } from '../pg/with-tx';
import type { Contract, EquipmentAnnexRow, EquipmentAnnexSnapshot } from '../types';
import { getContractCaseId } from './repository';

// 草稿存檔時的設備附件（#516、#517）。使用者能改的只有數量、修繕責任與備註。
// 動產編號、提供者與項目由伺服端決定：草稿原本就有的列，或這個租賃單位現在能挑的動產。別的編號一律擋下。

export type AnnexInputResult = { ok: true; rows: EquipmentAnnexRow[] } | { ok: false; error: string; code: 'annex_invalid' | 'annex_unknown_movable' };

export async function resolveAnnexInput(tx: OrgTx, contract: Pick<Contract, 'id' | 'contract_type' | 'property_id' | 'fields'>, input: unknown): Promise<AnnexInputResult> {
  const rows = parseEquipmentAnnex(input);
  if (!rows) return { ok: false, error: '設備附件的格式有誤：每一列必須是一件動產，而且不重複', code: 'annex_invalid' };
  const known = new Map(contractEquipmentAnnex(contract.fields as EquipmentAnnexSnapshot).map((r) => [r.movableId, { provider: r.provider, name: r.name }]));
  if (rows.some((r) => !known.has(r.movableId))) {
    const rentalUnitId = contract.property_id ? await rentalUnitOf(tx, contract.property_id) : null;
    const candidates = rentalUnitId
      ? await annexMovables(tx, { rentalUnitId, contractType: contract.contract_type, caseId: await getContractCaseId(tx, contract.id) })
      : [];
    for (const c of candidates) if (!known.has(c.movableId)) known.set(c.movableId, { provider: c.provider, name: c.kindName });
  }
  const resolved: EquipmentAnnexRow[] = [];
  for (const row of rows) {
    const source = known.get(row.movableId);
    if (!source || source.provider !== row.provider) {
      return { ok: false, error: '設備附件只能列這個租賃單位裡使用中的動產', code: 'annex_unknown_movable' };
    }
    resolved.push({ ...row, name: source.name });
  }
  return { ok: true, rows: resolved };
}
