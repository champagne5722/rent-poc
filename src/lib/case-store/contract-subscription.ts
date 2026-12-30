import { getContractCaseId } from '../contracts';
import type { CaseInput } from '../cases';
import { markRequestContractSent } from '../mandate-requests/link-repository';
import { dbNow } from '../pg/clock';
import type { OrgTx } from '../pg/with-tx';
import type { ProgressOutcome } from '../signing-module/progress';
import { isLeaseFamilyContract, type Contract } from '../types';
import { settlePaperConsent } from '../case-documents/paper';
import { isCalendarDate } from '../review-period';
import { justActivated, onCaseActivated } from './activation';
import { lockCase } from './case-lock';
import { settleContractLessee } from './commands';
import { carryRenewalCoLessees } from './renewal';
import { dispatch } from './dispatch';
import { lockSourceBeforeActivation } from './renewal-settlement';
import { deliverMissingConsents } from '../sublease-consent-delivery/deliver';
import { getCaseSourceRequestId, setMandateTerm, updateLeaseTerms } from './repository';

// 案件對合約的訂閱（ADR-0016 決議 11，MIL-115）：送簽、全員完成、拒簽、撤回。
// 由 contract-signing.ts 的合約訂閱者在自己的方法內呼叫，用簽署模組給的 tx，與合約轉移、簽署進度同一個交易。
//
// 規則：
// - 不開交易，不呼叫外部 API。
// - 案件拒絕某個事件時，合約的轉移照常提交，案件寫 input_rejected 事件（dispatch 負責）。法律事實優先。
// - state_version 衝突時丟 CaseVersionConflict，整個交易回滾，由 webhook 的 inbox 重試。
// - 合約沒有案件（遷移前、執業主體組織的合約）時什麼都不做。

/** 合約送簽成功：案件 draft → signing，同步租期，承租人依乙方 email 找或建 party 並加為 lessee，換人時關閉前一位。呼叫端必須先鎖住這份合約，上鎖順序才是合約、案件。 */
export async function onContractSentForCase(tx: OrgTx, contract: Contract, at?: Date): Promise<void> {
  // 沒指定時間時由資料庫在寫入當下取，不用應用伺服器的時鐘（#856）
  const now = at ?? (await dbNow(tx));
  const caseId = await getContractCaseId(tx, contract.id);
  if (caseId === null) return;
  // 寫案件之前先鎖（#1268）。合約已由呼叫端鎖住，這裡依序是目前的合約、案件。
  // 先寫案件再鎖的話，同一件案件的兩份合約同時送簽會互等：一邊握有案件等合約，另一邊握有合約等案件
  await lockCase(tx, caseId);

  // 期間取自哪兩個欄位，和暫時佔用（migration 0522 的 registry.hold_case_term）相同，改一邊必須改另一邊（#1639）。只改一邊時 overlapping-send-suite.ts 的測試會失敗。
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
  // 委託管理案件與包租案件共用：只看案件有沒有來源申請。時間用呼叫端傳入的 now（網站是處理當下的時間，資料庫只收它前後 5 分鐘內的時間，只有種子的身分例外）。
  // 結果不是 marked 不是錯誤：重複送出是 already_marked，案件不在送簽中是 case_not_sent，申請已失效是 not_accepted
  const requestId = await getCaseSourceRequestId(tx, caseId);
  if (requestId !== null) await markRequestContractSent(tx, requestId, caseId, now);
  // 租賃、包租、轉租合約的兩方、租金與租期欄位相同（MIL-199），案件的處理也相同。委託管理合約沒有這些欄位
  if (!isLeaseFamilyContract(contract)) return;

  // 換了承租人時，前一位在同一個交易失去成員資格（#1268）
  await settleContractLessee(tx, caseId, contract, { now });
  // 續約（#1475）：來源案件的共同承租人在送簽時才帶入續約案件，和承租人本人同一個時點
  await carryRenewalCoLessees(tx, caseId, now);
  // 轉租：簽訂契約書時就要把附件二交給承租人（條例第 29 條第 2 項，#1053）。承租人加入之後才知道交給誰。交付失敗不讓送簽回滾
  await deliverMissingConsents(tx, caseId, 'contract_sent', now);
}

/** 格式不符不擋送簽：必填檢核在送簽前已經做過。 */
const validDate = (value: unknown): string | null => (isCalendarDate(value) ? value : null);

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

/**
 * 合約轉移已套用後，把簽署結果交給案件。`at` 是簽署事件時間。
 * `processedAt` 是處理當下的時間，申請的完成與轉租通知用它（資料庫只收它前後 5 分鐘內的值，事件重送時事件時間可能更早）。
 * 只有種子與測試傳它，讓整串事件都落在同一個過去的時間。
 * `at` 沒傳時是簽署事件的事件時間，由呼叫端（簽署模組）給；直接呼叫沒傳時由資料庫取。`processedAt` 沒傳時由資料庫取。
 */
export async function onContractOutcomeForCase(
  tx: OrgTx,
  contractId: string,
  outcome: ProgressOutcome,
  at?: Date,
  processedAt?: Date,
): Promise<void> {
  const input = caseInputForOutcome(contractId, outcome);
  if (input === null) return;
  const caseId = await getContractCaseId(tx, contractId);
  if (caseId === null) return;
  const eventAt = at ?? (await dbNow(tx));
  const processed = processedAt ?? (await dbNow(tx));
  // 續約案件簽完時可能當下就要結束上一件案件（#1557）：先鎖上一件與它的押金台帳，再動續約案件與稽核鏈
  if (outcome.type === 'completed') await lockSourceBeforeActivation(tx, caseId);
  // 事件時間（eventAt）重送時可能很早，案件這一列的更新時間是處理當下（processed）
  const result = await dispatch(tx, caseId, input, { now: eventAt, recordedAt: processed });
  // 紙本的包租契約書：附件二和它印在一起、簽在一起，結果相同
  const consent = await settlePaperConsent(tx, caseId, outcome, eventAt, processed);
  // 必要的文件全部完成，案件才生效。合約簽完但附件二或說明書還沒完成時，案件留在簽署中
  if (justActivated(result) || (consent !== null && justActivated(consent))) await onCaseActivated(tx, caseId, processed);
}
