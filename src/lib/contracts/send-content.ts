import type { MandateItem } from '../mandate-schedule';
import { getMandateItems } from '../mandate-schedule/repository';
import type { OrgTx } from '../pg/with-tx';
import { getAssignments, type PractitionerAssignment } from '../practitioner-assignment/repository';
import { SigningRefusal } from '../signing-module/subscriber';
import type { Contract } from '../types';
import { withPayeeAccount } from './payee-account';
import { getContract, getContractCaseId } from './repository';

// 送簽時印進 PDF 的內容（#1589）。產生 PDF 用的內容，和簽署任務成立時的內容必須相同：簽下的內容就是系統留存的契約。
// 送簽在建立任務之前與寫回結果之前各比對一次（簽署模組的 verifyInTx）。
//
// 比對的是全部印進契約的資料，不是修改時間：合約欄位、完整的收款帳號、簽名框、簽署方式、交付日、委託標的清單與簽章的執業人員。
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

export interface PrintedContent {
  /** 放回完整收款帳號的合約。 */
  contract: Contract;
  caseId: string | null;
  mandateItems?: readonly MandateItem[];
  assignments: readonly PractitionerAssignment[];
}

/** 內容的比對值。欄位由資料庫的 jsonb 讀出，鍵的順序固定。 */
export function contentKey({ contract, caseId, mandateItems, assignments }: PrintedContent): string {
  return JSON.stringify([
    contract.contract_type,
    contract.property_id,
    contract.derived_from,
    caseId,
    contract.signing_method,
    contract.review_delivered_on,
    contract.fields,
    contract.signature_fields,
    mandateItems ?? [],
    // 重新指派同一個人不算改動，所以不比指派的時間
    assignments.map((a) => [a.slot, a.entityId, a.practitionerId, a.partySignerId]),
  ]);
}

/**
 * 鎖住合約，讀現在的內容和 `printed` 比對。不同時丟 ContractContentChanged，呼叫端的交易回滾。
 * 鎖在交易結束才放開，所以比對之後、提交之前沒有人能改合約、委託標的清單與收款帳號。
 * 合約已經離開草稿時不比對，由簽署訂閱者與簽署任務的唯一鍵擋下並說明原因。
 */
export async function assertContentUnchanged(tx: OrgTx, contractId: string, printed: string): Promise<void> {
  const locked = await getContract(tx, contractId, 'update');
  if (!locked) throw new ContractContentChanged();
  if (locked.status !== 'draft') return;
  const current = contentKey({
    contract: await withPayeeAccount(tx, locked),
    caseId: await getContractCaseId(tx, contractId),
    mandateItems: locked.contract_type === 'management' ? await getMandateItems(tx, contractId) : undefined,
    assignments: await getAssignments(tx, contractId),
  });
  if (current !== printed) throw new ContractContentChanged();
}
