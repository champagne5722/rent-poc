import { findCurrentLessee, listActiveLessees } from '../case-store/current-lessee';
import { renewalSourceOf } from '../case-store/renewal';
import type { OrgTx } from '../pg/with-tx';
import { lockCase } from '../sublease-consent-delivery/store';
import { isLeaseFamilyContract, type Contract, type ContractFields } from '../types';
import { getContractCaseId, listCaseContracts } from './repository';

// 草稿的乙方跟著案件現在的承租人（#1268）。更正 email 改的是案件成員，草稿存的仍是更正前的 email；
// 照原樣送簽，簽署邀請會寄到已經失效的地址。已送簽的合約不得改寫（ADR-0006），這裡只算草稿的欄位。

/**
 * 乙方在案件更正過 email 的草稿，換成更正後的 email，其餘原樣。不必換時回傳傳入的那一份，呼叫端得用 `===` 判斷有沒有換。
 * 只在記憶體換，不寫資料庫。
 * - 讀草稿（讀合約的 API、草稿續編頁、建約精靈）與預覽 PDF、送簽前檢查：帶入後給畫面看，不存檔。
 * - 存檔、記錄交付日與送簽：帶入後由呼叫端存進草稿。
 * - 例外是改派執業人員（PUT /api/contracts/[id]/practitioners）：它也重新帶入平台的欄位（refreshPracticeFields）並存檔，但不帶入更正後的 email。
 *   草稿仍存更正前的，等下一次存檔、記錄交付日或送簽才換掉。
 * 要改回更正前的 email 時，在案件的成員更正回去。
 */
export async function withCorrectedTenantEmail<C extends Contract>(tx: OrgTx, contract: C): Promise<C> {
  if (contract.status !== 'draft' || !isLeaseFamilyContract(contract)) return contract;
  const caseId = await getContractCaseId(tx, contract.id);
  if (caseId === null) return contract;
  const email = await currentTenantEmail(tx, caseId, contract.fields.tenantEmail);
  return email !== contract.fields.tenantEmail ? { ...contract, fields: { ...contract.fields, tenantEmail: email } } : contract;
}

/**
 * 乙方 Email 照更正紀錄帶入後的值。一般的草稿只看自己的案件。
 * 續約案件的草稿（#1475）另看來源案件：續約草稿建好之後，屋主在來源案件更正承租人的 Email，草稿也要換，簽署邀請才不會寄到已被更正掉的地址。
 * 規則：先照續約案件自己的更正，再照來源案件的更正，重複到兩邊都沒有更正為止（最多 4 輪，防更正紀錄互相指回去）。
 * - 同一個人在兩邊各更正成不同的 Email（來源 A 改 B、續約 A 改 C）：續約案件自己的更正優先，用 C。A 在兩邊都被更正掉，不會用到。
 * - 續約案件更正成的 Email 之後又在來源案件被更正（續約 A 改 C、來源 C 改 D）：用 D。
 * 結果一定是兩邊都沒有再更正掉的 Email。
 */
async function currentTenantEmail(tx: OrgTx, caseId: string, tenantEmail: string): Promise<string> {
  const source = await renewalSourceOf(tx, caseId);
  const cases = source ? [caseId, source.sourceCaseId] : [caseId];
  let email = tenantEmail;
  for (let round = 0; round < 4; round += 1) {
    let changed = false;
    for (const id of cases) {
      const lessee = await findCurrentLessee(tx, id, email);
      if (lessee?.corrected && lessee.email !== email) {
        email = lessee.email;
        changed = true;
      }
    }
    if (!changed) break;
  }
  return email;
}

/**
 * 複製出來的新草稿的欄位：乙方是案件現在的承租人。
 * - 來源的乙方就是現在的承租人：原樣沿用；更正過 email 時，只換成更正後的 email。
 * - 來源是前一位承租人的合約（換人之後複製更早的一份）：姓名與 email 換成現在的承租人，前一位的聯絡資料不帶，新的承租人才不會看到。
 *   姓名取自案件的合約（tenantNameOnContracts），不取帳號的顯示名稱：對方自己登入過平台時，那是 email 的前半段。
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
  const party = { tenantName: await tenantNameOnContracts(tx, caseId, lessee.partyId), tenantEmail: lessee.email };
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

/** 這位承租人在案件的合約上的姓名：取乙方對得到他的最近一份。都對不到時是空的，由送簽前的必填檢查擋下。 */
async function tenantNameOnContracts(tx: OrgTx, caseId: string, partyId: string): Promise<string> {
  for (const contract of await listCaseContracts(tx, caseId)) {
    if (!isLeaseFamilyContract(contract)) continue;
    if ((await findCurrentLessee(tx, caseId, contract.fields.tenantEmail))?.partyId === partyId) return contract.fields.tenantName;
  }
  return '';
}
