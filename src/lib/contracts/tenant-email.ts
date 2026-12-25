import { findCurrentLessee, listActiveLessees } from '../case-store/current-lessee';
import { followCorrections, loadCorrections } from '../case-store/corrections';
import { renewalSourceOf } from '../case-store/renewal';
import { normalizePartyEmail } from '../case-store/repository';
import type { OrgTx } from '../pg/with-tx';
import { lockCase } from '../sublease-consent-delivery/store';
import { isLeaseFamilyContract, type Contract, type ContractFields, type SubleaseContractFields } from '../types';
import { getContractCaseId, listCaseContracts } from './repository';

// 草稿的乙方跟著案件現在的承租人（#1268）。更正 email 改的是案件成員，草稿存的仍是更正前的 email；
// 照原樣送簽，簽署邀請會寄到已經失效的地址。已送簽的合約不得改寫（ADR-0006），這裡只算草稿的欄位。
// 續約案件的草稿（#1475）另看來源案件的更正：兩件案件的更正紀錄合在一條時間線上，最後一次更正為準（見 currentTenantEmail）。

/**
 * 乙方在案件更正過 email 的草稿，換成更正後的 email，其餘原樣。不必換時回傳傳入的那一份，呼叫端得用 `===` 判斷有沒有換。
 * 只在記憶體換，不寫資料庫。
 * - 讀草稿（讀合約的 API、草稿續編頁、建約精靈）與預覽 PDF、送簽前檢查：帶入後給畫面看，不存檔。
 * - 存檔、記錄交付日與送簽：帶入後由呼叫端存進草稿。
 * - 例外是改派執業人員（PUT /api/contracts/[id]/practitioners）：它也重新帶入平台的欄位（refreshPracticeFields）並存檔，但不帶入更正後的 email。
 *   草稿仍存更正前的，等下一次存檔、記錄交付日或送簽才換掉。
 * 要改回更正前的 email 時，在案件的成員更正回去。
 * Email 空白的草稿記著原本的 Email（`partyBEmail`，#1337），更正時一起換成更正後的，聯絡資料保留。
 * 更正 Email 不算換人（#1277 驗收條件）：住宅租賃契約（`partyB`，#1337）與轉租契約書 v5 起（`terms.partyB`，#1317）的承租人聯絡資料（地址、電話、個人或公司）保留，不清掉。
 * 真的換成另一位承租人的路徑才清：草稿存檔時 Email 換成另一個（住宅租賃用 settleLesseeContact，轉租 v5 起用 settleSublesseeContact，規則相同）
 * 與複製給不同的承租人（fieldsForCopy）。
 */
export async function withCorrectedTenantEmail<C extends Contract>(tx: OrgTx, contract: C): Promise<C> {
  if (contract.status !== 'draft' || !isLeaseFamilyContract(contract)) return contract;
  const caseId = await getContractCaseId(tx, contract.id);
  if (caseId === null) return contract;
  const email = await currentTenantEmail(tx, caseId, contract.fields.tenantEmail);
  // Email 空白的期間，草稿記著原本的 Email（partyBEmail，#1337）：案件更正時記錄跟著更正，之後填更正後的 Email 才算同一位
  const remembered = (contract.fields as { partyBEmail?: string }).partyBEmail;
  const rememberedNow = remembered === undefined ? undefined : await currentTenantEmail(tx, caseId, remembered);
  if (email === contract.fields.tenantEmail && rememberedNow === remembered) return contract;
  return { ...contract, fields: { ...contract.fields, tenantEmail: email, ...(rememberedNow === undefined ? {} : { partyBEmail: rememberedNow }) } };
}

/**
 * 乙方 Email 照更正紀錄帶入後的值。
 * - 一般的草稿只看自己的案件（findCurrentLessee，#1268）。
 * - 續約案件的草稿（#1475）把續約案件與來源案件的更正紀錄合在一條時間線上，照時間順序走一遍（corrections.ts 的 followCorrections），
 *   最後一次更正為準：來源案件在續約草稿建好之後更正（A 改 B），用 B；續約案件之後又更正回來（B 改回 A），用 A。
 *   和「續約的承租人是不是同一人」（renewal.ts 的 renewalLesseeCheck）共用同一份紀錄與走法。
 *   結果不會是被更正掉、之後兩邊都沒有再更正回來的 Email。
 */
async function currentTenantEmail(tx: OrgTx, caseId: string, tenantEmail: string): Promise<string> {
  const source = await renewalSourceOf(tx, caseId);
  if (!source) {
    const lessee = await findCurrentLessee(tx, caseId, tenantEmail);
    return lessee?.corrected ? lessee.email : tenantEmail;
  }
  const email = normalizePartyEmail(tenantEmail ?? '');
  if (email === null) return tenantEmail;
  const party = (await tx.query<{ id: string }>('SELECT id FROM control.parties WHERE email = $1', [email])).rows[0]?.id;
  if (!party) return tenantEmail;
  const current = followCorrections(party, await loadCorrections(tx, [caseId, source.sourceCaseId], 'lessee'));
  if (current === party) return tenantEmail;
  return (await tx.query<{ email: string }>('SELECT email FROM control.parties WHERE id = $1', [current])).rows[0]?.email ?? tenantEmail;
}

/**
 * 複製出來的新草稿的欄位：乙方是案件現在的承租人。
 * - 來源的乙方就是現在的承租人：原樣沿用；更正過 email 時，換成更正後的 email，承租人的聯絡資料保留（更正不算換人，#1337，同 withCorrectedTenantEmail）。
 * - 來源是前一位承租人的合約（換人之後複製更早的一份）：姓名與 email 換成現在的承租人，前一位的聯絡資料不帶，新的承租人才不會看到。
 *   姓名取自案件的合約（tenantNameOnContracts），不取帳號的顯示名稱：對方自己登入過平台時，那是 email 的前半段。
 * - 案件現在沒有承租人，或不是租賃類的合約：原樣沿用。
 */
export async function fieldsForCopy(tx: OrgTx, caseId: string | null, source: Contract): Promise<ContractFields> {
  // 承租人 Email 空白期間記下的原本 Email（partyBEmail，#1337）是草稿存檔的暫存記錄，複製出來的新草稿不帶
  if (caseId === null || !isLeaseFamilyContract(source)) return withoutPartyBEmail(source.fields);
  const sourceFields = withoutPartyBEmail(source.fields);
  // 和更正 email 依序進行，才不會帶到更正前的 email。上鎖順序是合約、案件，在寫任何東西之前
  await lockCase(tx, caseId);
  const same = await findCurrentLessee(tx, caseId, sourceFields.tenantEmail);
  if (same) {
    return same.corrected ? { ...sourceFields, tenantEmail: same.email } : sourceFields;
  }
  const lessee = (await listActiveLessees(tx, caseId)).at(-1);
  if (!lessee) return sourceFields;
  const party = { tenantName: await tenantNameOnContracts(tx, caseId, lessee.partyId), tenantEmail: lessee.email };
  switch (source.contract_type) {
    case 'lease':
      return { ...sourceFields, ...party, partyB: undefined };
    case 'sublease':
      return { ...sourceFields, ...party, terms: { ...(sourceFields as SubleaseContractFields).terms, partyB: undefined } };
    // 包租合約的乙方是業者自己，聯絡資料是公司的，照樣沿用
    case 'master_lease':
      return { ...sourceFields, ...party };
  }
}

function withoutPartyBEmail<F extends ContractFields>(fields: F): F {
  if (!('partyBEmail' in fields)) return fields;
  const { partyBEmail: _remembered, ...rest } = fields as F & { partyBEmail?: string }; // eslint-disable-line @typescript-eslint/no-unused-vars
  return rest as F;
}

/** 這位承租人在案件的合約上的姓名：取乙方對得到他的最近一份。都對不到時是空的，由送簽前的必填檢查擋下。 */
async function tenantNameOnContracts(tx: OrgTx, caseId: string, partyId: string): Promise<string> {
  for (const contract of await listCaseContracts(tx, caseId)) {
    if (!isLeaseFamilyContract(contract)) continue;
    if ((await findCurrentLessee(tx, caseId, contract.fields.tenantEmail))?.partyId === partyId) return contract.fields.tenantName;
  }
  return '';
}
