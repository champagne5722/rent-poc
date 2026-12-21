import { findCurrentLessee, listActiveLessees } from '../case-store/current-lessee';
import type { OrgTx } from '../pg/with-tx';
import { lockCase } from '../sublease-consent-delivery/store';
import { isLeaseFamilyContract, type Contract, type ContractFields } from '../types';

// 草稿的乙方跟著案件現在的承租人（#1268）。更正 email 改的是案件成員，草稿存的仍是更正前的 email；
// 照原樣送簽，簽署邀請會寄到已經失效的地址。已送簽的合約不得改寫（ADR-0006），這裡只算草稿的欄位。

/**
 * 乙方在案件更正過 email 時，換成更正後的 email，其餘原樣。
 * 和平台帶入的欄位（refreshPracticeFields）同一個時機：存檔、記錄交付日、預覽 PDF、送簽前檢查與送簽。
 * 要改回更正前的 email 時，在案件的成員更正回去。
 */
export async function withCorrectedTenantEmail(tx: OrgTx, caseId: string | null, contract: Contract): Promise<ContractFields> {
  if (caseId === null || contract.status !== 'draft' || !isLeaseFamilyContract(contract)) return contract.fields;
  const lessee = await findCurrentLessee(tx, caseId, contract.fields.tenantEmail);
  return lessee?.corrected ? { ...contract.fields, tenantEmail: lessee.email } : contract.fields;
}

/**
 * 複製出來的新草稿的欄位：乙方是案件現在的承租人。
 * - 來源的乙方就是現在的承租人：原樣沿用；更正過 email 時，只換成更正後的 email。
 * - 來源是前一位承租人的合約（換人之後複製更早的一份）：姓名與 email 換成現在的承租人，前一位的聯絡資料不帶，新的承租人才不會看到。
 * - 案件現在沒有承租人，或不是租賃類的合約：原樣沿用。
 */
export async function fieldsForCopy(tx: OrgTx, caseId: string | null, source: Contract): Promise<ContractFields> {
  if (caseId === null || !isLeaseFamilyContract(source)) return source.fields;
  // 和更正 email 依序進行，才不會帶到更正前的 email。上鎖順序是合約、案件，在寫任何東西之前
  await lockCase(tx, caseId);
  const same = await findCurrentLessee(tx, caseId, source.fields.tenantEmail);
  if (same) return same.corrected ? { ...source.fields, tenantEmail: same.email } : source.fields;
  const lessee = (await listActiveLessees(tx, caseId)).at(-1);
  if (!lessee) return source.fields;
  const party = { tenantName: lessee.name, tenantEmail: lessee.email };
  switch (source.contract_type) {
    case 'lease':
      return { ...source.fields, ...party, partyB: undefined };
    case 'sublease':
      return { ...source.fields, ...party, terms: { ...source.fields.terms, partyB: undefined } };
    // 包租合約的乙方是業者自己，聯絡資料是公司的，照樣沿用
    case 'master_lease':
      return { ...source.fields, ...party };
  }
}
