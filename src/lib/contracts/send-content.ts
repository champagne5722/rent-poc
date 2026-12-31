import { sendContractConflict, type SendContractConflict } from '../case-store/current-contract';
import { getCase } from '../case-store/repository';
import type { MandateItem } from '../mandate-schedule';
import { getMandateItems } from '../mandate-schedule/repository';
import type { OrgTx } from '../pg/with-tx';
import { getAssignments, type PractitionerAssignment } from '../practitioner-assignment/repository';
import { SigningRefusal } from '../signing-module/subscriber';
import { lockCase } from '../case-store/case-lock';
import type { Contract } from '../types';
import { withPayeeAccount } from './payee-account';
import { getContract, getContractCaseId, lockCaseDrafts } from './repository';
import { LESSOR_LEFT_CODE, LESSOR_LEFT_MESSAGE, practiceSignerLeft, selfManagedLessorLeft } from './signer-membership';

// 送簽時印進 PDF 的內容（#1589）。產生 PDF 用的內容，和簽署任務成立時的內容必須相同：簽下的內容就是系統留存的契約。
// 送簽在建立任務之前與寫回結果之前各比對一次（簽署模組的 verifyInTx），同時確認案件沒有被放棄（#1664）。
//
// 比對的是可以改草稿的人改得到、會印進契約的資料，不是修改時間：合約欄位、完整的收款帳號、簽名框、簽署方式、交付日、委託標的清單與簽章的席位。
// 執業人員的姓名與執業主體的名稱印的時候來自登錄，不在這裡比：比的是席位指派給誰。
// 位置格局示意圖只比對編號（在合約欄位裡）：圖建立後不得改寫（migration 0520）。
// 內容含個資與完整帳號，只留在記憶體，不寫 log、outbox 與稽核。

export const CONTENT_CHANGED_MESSAGE = '契約內容剛被改過，這次沒有送出。請確認內容後重新送簽';
export const CONTENT_CHANGED_CODE = 'content_changed';

/** 產生 PDF 之後內容有改動。這次送簽不成立。 */
export class ContractContentChanged extends SigningRefusal {
  readonly code = CONTENT_CHANGED_CODE;
  constructor() {
    super(409, CONTENT_CHANGED_MESSAGE);
  }
}

export const CASE_ABANDONED_MESSAGE = '案件剛被放棄，合約沒有送出';
export const CASE_ABANDONED_CODE = 'case_abandoned';

/** 送簽的途中案件被放棄（#1664）。這次送簽不成立。附件二的說明在 case-documents/sublease-consent.ts，代碼相同。 */
export class SendingCaseAbandoned extends SigningRefusal {
  readonly code = CASE_ABANDONED_CODE;
  constructor() {
    super(409, CASE_ABANDONED_MESSAGE);
  }
}

/** 送簽的途中案件改用另一份合約（#1276）。這次送簽不成立，說明和送簽前檢查相同。 */
export class SendingContractConflict extends SigningRefusal {
  readonly code: SendContractConflict['code'];
  readonly contractId: string | null;
  constructor({ code, message, contractId }: SendContractConflict) {
    super(409, message);
    this.code = code;
    this.contractId = contractId;
  }
}

/** 送簽的途中，列為簽署人的組織成員離開組織（#1783）。這次送簽不成立。自營租賃的說明和送簽前檢查相同。 */
export class SendingSignerLeft extends SigningRefusal {
  constructor(
    readonly code: typeof LESSOR_LEFT_CODE | 'party_signer_mismatch',
    message: string,
  ) {
    super(409, message);
  }
}

/**
 * 讀合約現在會印出的內容，組成比對值。只有這裡組：產生 PDF 之前與送簽時比對的一定是同一組資料。
 * 呼叫端必須在同一個交易先鎖住合約，讀的途中才不會有人改。欄位由資料庫的 jsonb 讀出，鍵的順序固定。
 */
export async function readContentKey(tx: OrgTx, locked: Contract): Promise<string> {
  const contract = await withPayeeAccount(tx, locked);
  const caseId = await getContractCaseId(tx, contract.id);
  const mandateItems: readonly MandateItem[] = contract.contract_type === 'management' ? await getMandateItems(tx, contract.id) : [];
  const assignments: readonly PractitionerAssignment[] = await getAssignments(tx, contract.id);
  return JSON.stringify([
    contract.contract_type,
    contract.property_id,
    contract.derived_from,
    caseId,
    contract.signing_method,
    contract.review_delivered_on,
    contract.fields,
    contract.signature_fields,
    mandateItems,
    // 重新指派同一個人不算改動，所以不比指派的時間
    assignments.map((a) => [a.slot, a.entityId, a.practitionerId, a.partySignerId]),
  ]);
}

/**
 * 鎖住合約，草稿的內容和 `printed` 不同時丟 ContractContentChanged，呼叫端的交易回滾。
 * 鎖在交易結束才放開，所以比對之後、提交之前沒有人能改合約、委託標的清單、收款帳號與席位。
 * 合約已經離開草稿時不比對，回 'not_draft'：送簽時由簽署訂閱者與簽署任務的唯一鍵擋下並說明原因。
 */
export async function compareDraftContent(tx: OrgTx, contractId: string, printed: string): Promise<'unchanged' | 'not_draft'> {
  await lockCaseDrafts(tx, contractId);
  const locked = await getContract(tx, contractId, 'update');
  if (!locked) throw new ContractContentChanged();
  if (locked.status !== 'draft') return 'not_draft';
  if ((await readContentKey(tx, locked)) !== printed) throw new ContractContentChanged();
  return 'unchanged';
}

/**
 * 簽署模組的 verifyInTx：草稿的內容和 `printed` 相同、案件沒有被放棄（#1664）、仍是案件目前的那一份（#1276），
 * 列為簽署人的組織成員還在組織（#1783，誰算見 signer-membership.ts）。
 * 不成立時丟 ContractContentChanged、SendingCaseAbandoned、SendingContractConflict 或 SendingSignerLeft。
 * 合約的線上與紙本送簽、撤回後複製再送都經過這裡。簽署人的成員資格不鎖：移除成員不等案件，寫回結果之前會再問一次，
 * 那時才查到的，簽署模組會撤回服務商剛建立的任務。已經送出的任務不經過這裡（重寄、取得簽署連結）。
 * 鎖的順序是合約、案件（compareDraftContent、lockCase）。鎖在交易結束才放開，所以檢查之後、提交之前沒有人能放棄案件或複製出另一份；
 * 提交之後由資料庫擋下放棄（migration 0527）。
 * 只在這兩個交易用。準備附件二的交易會寫文件，那裡只用 compareDraftContent，不鎖案件。
 */
export async function verifyDraftForSigning(tx: OrgTx, contractId: string, printed: string): Promise<void> {
  // 已離開草稿：由簽署訂閱者與簽署任務的唯一鍵擋下並說明原因
  if ((await compareDraftContent(tx, contractId, printed)) === 'not_draft') return;
  const caseId = await getContractCaseId(tx, contractId);
  if (caseId === null) return;
  await lockCase(tx, caseId);
  if ((await getCase(tx, caseId))?.state === 'aborted') throw new SendingCaseAbandoned();
  const conflict = await sendContractConflict(tx, caseId, contractId);
  if (conflict) throw new SendingContractConflict(conflict);
  if (await selfManagedLessorLeft(tx, caseId)) throw new SendingSignerLeft(LESSOR_LEFT_CODE, LESSOR_LEFT_MESSAGE);
  const contract = await getContract(tx, contractId);
  const signerLeft = contract && (await practiceSignerLeft(tx, contract));
  if (signerLeft) throw new SendingSignerLeft('party_signer_mismatch', `${signerLeft}的當事人簽署人剛離開組織，這次沒有送出。請在草稿重新指派簽署人`);
}
