import { sentBeforeReassignment } from './lease-party-contact/practitioner-contact';
import { applyManagementNoticeInput, type ManagementNoticeInput } from './management-notice-fields';
import { withoutUnrecordedMandatorTicks } from './mandator-notice-choice';
import { MANAGEMENT_FEE_MODES, type ManagementContractFields, type ManagementFeeMode } from './types';

// 委託管理合約草稿的存檔（MIL-212 資料段一）：請求的欄位併進草稿的規則。純函式，沒有 I/O。
//
// 其他合約類型的草稿存檔是「請求的欄位直接蓋在草稿上」。委託管理合約不行：
// - 委託人（甲方）由申請帶入，業者不能改成別人，所以 `mandatorName` 與 `mandatorEmail` 一律丟掉。
// - 委託人的戶籍地址、通訊地址與聯絡電話（`mandatorContact`）只由委託人自己填（MIL-212 資料段二，`PUT /api/cases/[id]/mandator-contact`），
//   業者存檔時帶了也丟掉。業者讀得到，要印進契約。
// - 電子通知同意的委託人部分只由委託人本人選（#1321），業者帶了也丟掉，見 `keepMandatorNoticeChoice`。
// - 受託人（乙方）的姓名與 email 由指派的當事人簽署人帶入（PUT /api/contracts/[id]/practitioners），這裡不收，否則送簽前檢查會因為與簽署人不符而擋下。
// - 範本綁定（templateId、templateVersion）與分流條件由建立時決定，不接受改動。
// - 平台帶入的鍵（受託人的公司名稱、統一編號、登記證字號，管理人員的姓名與證書字號，每個單位的建號、權利範圍與核對結果）與審閱時間，
//   只由伺服器端寫入。`applyManagementNoticeInput` 只收白名單內的鍵，其餘丟掉。
// - 請求帶的管理人員證書字號和存著的不同時，請求是改派之前的舊內容：通訊地址與電話是前一位的，也丟掉（#1665）。
// - 每個單位的標示只收清單裡有的單位（鍵是清單的 propertyId）。清單外的鍵丟掉。

const FREE_STRING_KEYS = ['termStart', 'termEnd'] as const;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * 把請求的欄位併進委託管理合約草稿，回傳新物件。
 * @param unitIds 委託標的清單的 propertyId。標示欄的鍵不在其中的，丟掉。
 */
export function mergeManagementDraft(base: ManagementContractFields, input: Record<string, unknown>, unitIds: readonly string[]): ManagementContractFields {
  let next: ManagementContractFields = { ...base };
  for (const key of FREE_STRING_KEYS) {
    const value = input[key];
    if (typeof value === 'string') next[key] = value;
  }
  if ('feeMode' in input) {
    const mode = input.feeMode;
    next.feeMode = (MANAGEMENT_FEE_MODES as readonly unknown[]).includes(mode) ? (mode as ManagementFeeMode) : null;
  }
  if ('feeValue' in input) next.feeValue = typeof input.feeValue === 'number' && Number.isFinite(input.feeValue) ? input.feeValue : null;
  if (Array.isArray(input.clauses)) next.clauses = input.clauses as ManagementContractFields['clauses'];

  const allowed = new Set(unitIds);
  const units = isRecord(input.units) ? Object.fromEntries(Object.entries(input.units).filter(([id, mark]) => allowed.has(id) && isRecord(mark))) : undefined;
  const notice: ManagementNoticeInput = {
    ...(isRecord(input.mandatary) ? { mandatary: input.mandatary } : {}),
    ...(isRecord(input.manager) && !sentBeforeReassignment(base.manager, input.manager) ? { manager: input.manager } : {}),
    ...(units ? { units: units as ManagementNoticeInput['units'] } : {}),
    ...(isRecord(input.managementTerms) ? { managementTerms: input.managementTerms as ManagementNoticeInput['managementTerms'] } : {}),
    ...(isRecord(input.statusAnnex) ? { statusAnnex: input.statusAnnex as unknown as ManagementNoticeInput['statusAnnex'] } : {}),
    ...(typeof input.extra === 'string' ? { extra: input.extra } : {}),
  };
  next = applyManagementNoticeInput(next, notice);
  return keepMandatorNoticeChoice(base, next);
}

/**
 * 電子通知的同意，委託人的部分只由委託人本人選（#1321，PUT /api/cases/[id]/mandator-contact）。
 * 業者存檔帶了也丟掉，草稿上委託人本人選的原樣保留；舊草稿裡業者代勾的（沒有選擇紀錄）拿掉。資料庫另有觸發器擋（migration 0462）。
 */
function keepMandatorNoticeChoice(base: ManagementContractFields, next: ManagementContractFields): ManagementContractFields {
  const kept = withoutUnrecordedMandatorTicks(base).managementTerms?.electronicNotice?.mandator;
  const notice = next.managementTerms?.electronicNotice;
  if (!notice && kept === undefined) return next;
  const { mandator: _dropped, ...rest } = notice ?? {};
  void _dropped;
  return { ...next, managementTerms: { ...next.managementTerms, electronicNotice: kept === undefined ? rest : { ...rest, mandator: kept } } };
}
