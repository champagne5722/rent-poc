import { getContractCaseId } from '../contracts';
import type { CaseInput } from '../cases';
import { markRequestContractSent } from '../mandate-requests/link-repository';
import type { OrgTx } from '../pg/with-tx';
import type { ProgressOutcome } from '../signing-module/progress';
import { isLeaseFamilyContract, type Contract } from '../types';
import { settlePaperConsent } from '../case-documents/paper';
import { justActivated, onCaseActivated } from './activation';
import { addCaseMember } from './commands';
import { dispatch } from './dispatch';
import { findOrCreateParty, getCaseSourceRequestId, normalizePartyEmail, setMandateTerm, updateLeaseTerms } from './repository';

// 案件對合約的訂閱（ADR-0016 決議 11，MIL-115）：送簽、全員完成、拒簽、撤回。
// 由 contract-signing.ts 的合約訂閱者在自己的方法內呼叫，用簽署模組給的 tx，與合約轉移、簽署進度同一個交易。
//
// 規則：
// - 不開交易，不呼叫外部 API。
// - 案件拒絕某個事件時，合約的轉移照常提交，案件寫 input_rejected 事件（dispatch 負責）。法律事實優先。
// - state_version 衝突時丟 CaseVersionConflict，整個交易回滾，由 webhook 的 inbox 重試。
// - 合約沒有案件（遷移前、執業主體組織的合約）時什麼都不做。

/** 合約送簽成功：案件 draft → signing，同步租期，承租人依乙方 email 找或建 party 並加為 lessee。 */
export async function onContractSentForCase(tx: OrgTx, contract: Contract, now: Date = new Date()): Promise<void> {
  const caseId = await getContractCaseId(tx, contract.id);
  if (caseId === null) return;

  // 期間必須在轉移之前寫（MIL-245）：案件離開草稿之後委託期間凍結，期間不得重疊也在轉移時檢查（0311）
  if (isLeaseFamilyContract(contract)) {
    const { fields } = contract;
    await updateLeaseTerms(
      tx,
      caseId,
      {
        termStart: validDate(fields.startDate),
        termEnd: validDate(fields.endDate),
        monthlyRent: Number.isInteger(fields.rent) && (fields.rent as number) >= 0 ? (fields.rent as number) : null,
      },
      now,
    );
  } else {
    await setMandateTerm(tx, caseId, { termStart: validDate(contract.fields.termStart), termEnd: validDate(contract.fields.termEnd) }, now);
  }

  await dispatch(tx, caseId, { type: 'contract_sent', contractId: contract.id }, { now });
  // 案件來自申請時，標記申請的合約已送出（MIL-239、MIL-212）：接受後 30 天沒送約會失效的規則不再適用。
  // 委託管理案件與包租案件共用：只看案件有沒有來源申請。時間用處理當下的時間（資料庫只收它前後 5 分鐘內的時間）。
  // 結果不是 marked 不是錯誤：重複送出是 already_marked，案件不在送簽中是 case_not_sent，申請已失效是 not_accepted
  const requestId = await getCaseSourceRequestId(tx, caseId);
  if (requestId !== null) await markRequestContractSent(tx, requestId, caseId, new Date());
  // 租賃、包租、轉租合約的兩方、租金與租期欄位相同（MIL-199），案件的處理也相同。委託管理合約沒有這些欄位
  if (!isLeaseFamilyContract(contract)) return;

  const { fields } = contract;
  // 乙方 email 格式不符時不建 party，也不擋送簽：合約已經送出，簽署以服務商寄的連結為準
  if (normalizePartyEmail(fields.tenantEmail) === null) return;
  const partyId = await findOrCreateParty(tx, fields.tenantEmail, fields.tenantName);
  await addCaseMember(tx, caseId, { partyId, relation: 'lessee' }, { now });
}

/** `YYYY-MM-DD` 而且是真實存在的日期時原樣回傳，否則回 null。格式不符不擋送簽：必填檢核在送簽前已經做過。 */
function validDate(value: unknown): string | null {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value ? value : null;
}

/** 簽署模組回報的結果 → 案件輸入。某位簽署人簽完（還有下一位）不影響案件，回 null。 */
export function caseInputForOutcome(contractId: string, outcome: ProgressOutcome): CaseInput | null {
  switch (outcome.type) {
    case 'completed':
      return { type: 'contract_completed', contractId };
    case 'declined':
      return { type: 'contract_declined', contractId, reason: outcome.reason ?? null };
    case 'voided':
      return { type: 'contract_voided', contractId };
    case 'signer_signed':
      return null;
  }
}

/** 合約轉移已套用後，把簽署結果交給案件。`at` 是簽署事件時間。 */
export async function onContractOutcomeForCase(
  tx: OrgTx,
  contractId: string,
  outcome: ProgressOutcome,
  at: Date = new Date(),
): Promise<void> {
  const input = caseInputForOutcome(contractId, outcome);
  if (input === null) return;
  const caseId = await getContractCaseId(tx, contractId);
  if (caseId === null) return;
  // 紙本的包租契約書：附件二和它印在一起、簽在一起，結果相同
  await settlePaperConsent(tx, caseId, outcome, at);
  const result = await dispatch(tx, caseId, input, { now: at });
  // 必要的文件全部完成，案件才生效。合約簽完但附件二或說明書還沒完成時，案件留在簽署中
  if (justActivated(result)) await onCaseActivated(tx, caseId);
}
