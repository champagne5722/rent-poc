// 合約送簽前的準備（MIL-69）：讀分流事實與指派，跑送簽前檢查，通過後組出簽署人與簽章紀錄的送簽資料（MIL-70）。
// route handler 與整合測試都走這裡，檢查的邏輯在 send-preconditions 與 service.ts。
//
// 分成兩步，讓交易內只做資料庫讀寫（ADR-0012 決議 10）：
// 1. `loadSendInputs(tx, contractId)` 在交易內讀分流事實與指派。
// 2. `prepareContractSend(...)` 在交易外跑檢查。登錄（practiceRegistry）之後可能是外部查詢，不佔著連線。
// 簽章紀錄（MIL-70）由合約訂閱者的 `onSent` 在送簽交易內寫入，資料走 `signing.send` 的 `context`。

import { getContract } from '../contracts';
import type { LeasingAuthoritySendFactsInput } from '../leasing-authority/preconditions';
import { loadMasterLeaseSendFacts } from '../master-lease-validity/facts';
import type { SubleaseMasterLeaseFacts } from '../master-lease-validity/rules';
import { loadCoOwnerConsentFacts } from '../ownership/consent-facts';
import type { CoOwnerConsentFactsInput } from '../ownership/consent-threshold';
import { loadLeasingAuthorityFacts } from '../ownership/send-facts';
import type { PdfPageMap } from '../pdf-layout';
import type { PracticeRegistryResolution } from '../practice-registry';
import type { OrgTx } from '../pg/with-tx';
import { checkStatusAnnexSignatureFields, proxyOwnerSendReasons, reviewPeriodSendReasons, type SendBlockReason, type SendNotice } from '../send-preconditions';
import { templateReviewBlock } from '../template-review';
import { loadContractRoutingFacts, type ContractRoutingLoad } from '../signature-routing/repository';
import { routeSignatures, type SignaturePlan } from '../signature-routing';
import { missingSignatureFields, prepareContractSigners } from '../signing';
import type { Signer } from '../signing-module/provider';
import type { Contract } from '../types';
import type { ContractSendContext } from '../signature-records/types';
import { getAssignments, type PractitionerAssignment } from './repository';
import type { PrintedPractitioner } from './seats';
import { evaluateSend } from './service';

export type PreparedContractSend =
  | {
      ok: true;
      signers: Signer[];
      /** 命中的簽署序列。附件頁的簽名框由平台依它補上（annex-signature-fields.ts）。 */
      plan: SignaturePlan;
      /** 草稿 PDF 與送簽 PDF 的簽署欄資料。 */
      printed: Record<string, PrintedPractitioner>;
      /** 換證窗口內的提醒。仍得送簽，畫面顯示期限。 */
      notices: SendNotice[];
      /**
       * 簽章紀錄的送簽資料。呼叫 `signing.send` 時放進第四個參數的 `context`，合約訂閱者在送簽交易內寫入（MIL-70）。
       * 沒有執業人員席位時不帶。
       */
      sendContext?: ContractSendContext;
    }
  | { ok: false; status: 400; error: string; reasons: SendBlockReason[] };

/** 送簽前檢查要讀的資料，在同一個交易內取得。 */
export interface SendInputs {
  routing: ContractRoutingLoad;
  assignments: PractitionerAssignment[];
  /**
   * 這個組織對合約的物件有沒有已驗證的所有權節點（MIL-205，ADR-0028 決議 5）。
   * 由 `loadSendInputs` 從伺服器端的合約與物件載入。合約類型不綁物件時是 undefined，不檢查。
   */
  leasingAuthority?: LeasingAuthoritySendFactsInput;
  /**
   * 共有人的同意門檻（MIL-226）。由 `loadSendInputs` 從伺服器端的合約與物件載入。
   * 轉租、委託管理與沒有物件的合約是 undefined，不檢查。
   */
  coOwnerConsent?: CoOwnerConsentFactsInput;
  /**
   * 轉租合約對包租案件的事實（MIL-211 資料段二甲）。由 `loadSendInputs` 依轉租案件連到的包租案件載入。
   * 不是轉租合約，與沒有案件的舊轉租合約是 undefined，不檢查。
   */
  masterLease?: SubleaseMasterLeaseFacts;
}

export async function loadSendInputs(tx: OrgTx, contractId: string): Promise<SendInputs> {
  const contract = await getContract(tx, contractId);
  return {
    routing: await loadContractRoutingFacts(tx, contractId),
    assignments: await getAssignments(tx, contractId),
    leasingAuthority: contract ? await loadLeasingAuthorityFacts(tx, contract) : undefined,
    coOwnerConsent: contract ? await loadCoOwnerConsentFacts(tx, contract) : undefined,
    masterLease: contract ? await loadMasterLeaseSendFacts(tx, contract) : undefined,
  };
}

export interface PrepareContractSendOptions {
  /**
   * PDF 的頁面地圖（statusAnnexPageMap 算出）。有帶時檢查規則列要求的現況確認附件頁簽署區域（MIL-71），
   * 缺少時原因併入原因清單。沒有帶時不檢查這一項：只有呼叫端知道附件頁在哪一頁，送簽 route 一律要帶。
   */
  pages?: PdfPageMap;
  /**
   * 簽署方式（MIL-249）。沒帶是線上。紙本送出（`paper`）不套用審閱期的閘門：紙本已經簽了，平台擋不住，
   * 簽署日與可簽日的比對在上傳掃描檔時，只警示（消費者保護法第 11 條之 1，MIL-207）。其他送簽前檢查紙本與線上完全相同。
   */
  method?: 'online' | 'paper';
}

/**
 * @param at 判定時點，ISO 8601。送簽當下由呼叫端傳入，不在這裡讀系統時間。
 */
export async function prepareContractSend(
  contract: Contract,
  inputs: SendInputs,
  resolution: PracticeRegistryResolution,
  at: string,
  options: PrepareContractSendOptions = {},
): Promise<PreparedContractSend> {
  const { routing, assignments } = inputs;
  if (!routing.ok) return { ok: false, status: 400, error: routing.reason, reasons: [] };

  const evaluation = await evaluateSend(
    { routing: routing.facts, contractType: contract.contract_type, fields: contract.fields, assignments, at, leasingAuthority: inputs.leasingAuthority, coOwnerConsent: inputs.coOwnerConsent, masterLease: inputs.masterLease },
    resolution,
  );
  // 未審閱範本的閘門（P0-10 AC5）：正式金鑰下擋下，與送簽前檢查的原因一起列出
  const templateBlock = templateReviewBlock(contract.contract_type, contract.fields, process.env);
  // 現況確認附件頁的簽署區域（MIL-71）：規則列要求的席位在附件頁沒有簽名框時擋下。
  // 紙本不擋（#785）：簽名框只給線上簽署用，紙本在印出的附件頁上簽
  const annexReasons = options.pages && options.method !== 'paper'
    ? checkStatusAnnexSignatureFields(routing.facts, contract.signature_fields, options.pages)
    : [];
  // 審閱期閘門（MIL-242）：沒有交付日或還沒滿三個曆日時擋下，與其他原因一起列出。判定時點用 at。紙本不擋（MIL-249）
  const reviewReasons = options.method === 'paper' ? [] : reviewPeriodSendReasons(contract, new Date(at));
  // 代辦帳號（MIL-258 資料段二）：簽署人的 email 是保留網域時，線上簽署送不出去。紙本不擋
  const proxyReasons = options.method === 'paper' ? [] : proxyOwnerSendReasons(contract);
  // 每個席位至少一個簽署區域（ADR-0021 決議 5）：和其他原因一起列出全部缺的席位（#1116）。紙本不擋
  const route = options.method === 'paper' ? null : routeSignatures(routing.facts);
  const fieldReasons: SendBlockReason[] = route?.kind === 'sequence' ? missingSignatureFields(contract, route.plan).map((m) => ({ code: 'signature_field_missing', ...m })) : [];
  if (!evaluation.ok || templateBlock || fieldReasons.length > 0 || annexReasons.length > 0 || reviewReasons.length > 0 || proxyReasons.length > 0) {
    const reasons: SendBlockReason[] = [
      ...(evaluation.ok ? [] : evaluation.reasons),
      ...(templateBlock ? [templateBlock] : []),
      ...fieldReasons,
      ...annexReasons,
      ...reviewReasons,
      ...proxyReasons,
    ];
    return { ok: false, status: 400, error: `無法送簽：${reasons.map((r) => r.message).join('。')}`, reasons };
  }

  const prepared = prepareContractSigners(contract, routing.facts, evaluation.assignees, evaluation.identities, options.method);
  if (!prepared.ok) return { ok: false, status: prepared.status, error: prepared.error, reasons: [] };

  return {
    ok: true,
    signers: prepared.signers,
    plan: prepared.plan,
    printed: evaluation.printed,
    notices: evaluation.notices,
    ...(evaluation.records.length > 0 ? { sendContext: { kind: 'contract_send' as const, records: evaluation.records } } : {}),
  };
}
