import type { Contract } from '@/lib/types';
import { getPracticeRegistry } from '@/lib/practice-registry';
import type { LeasingAuthoritySendFactsInput } from '@/lib/leasing-authority/preconditions';
import type { MandateItem } from '@/lib/mandate-schedule';
import type { SubleaseMasterLeaseFacts } from '@/lib/master-lease-validity/rules';
import type { CoOwnerConsentFactsInput } from '@/lib/ownership/consent-threshold';
import type { ContractRoutingLoad } from '@/lib/signature-routing/repository';
import type { MergedSeats } from '@/lib/signature-routing';
import { statusAnnexSendReasons } from '@/lib/status-annex/server';
import type { BrokerChoice } from './broker-choice';
import type { PractitionerAssignmentInput, PrintedPractitioner } from './seats';
import { proxyOwnerSendReasons, reviewPeriodSendReasons, type SendBlockReason, type SendNotice } from '@/lib/send-preconditions';
import { evaluateSend, loadPrintedPractitioners, loadSeatOptions, type SeatOptions } from './service';

// 建約精靈的指派資料（MIL-69、MIL-200）：指派選項、目前的指派、簽署欄要印的人與送簽前檢查。
// GET /api/contracts/[id]/practitioners 與精靈頁的 server component 共用這一份，回應形狀一致。
// 登錄查詢在交易外（ADR-0012 決議 10），呼叫端先在交易內讀好合約、分流條件與指派再傳進來。

/** 同一人兼任而合併的席位（送簽前評估的 merges），附兼任者的姓名給畫面提示。 */
export type MergedSeatNotice = MergedSeats & { name: string };

export interface PractitionerPayload {
  options: SeatOptions;
  /** 居間選項的狀態，由伺服端依自家組織的經紀業別算出（MIL-200）。 */
  brokerChoice: BrokerChoice;
  assignments: PractitionerAssignmentInput[];
  printed: Record<string, PrintedPractitioner>;
  evaluation: { ok: boolean; reasons: SendBlockReason[]; notices: SendNotice[]; merges: MergedSeatNotice[] };
}

export interface PractitionerPayloadInput {
  contract: Contract;
  /** 已驗證通過的分流條件事實。 */
  routing: ContractRoutingLoad;
  assignments: PractitionerAssignmentInput[];
  leasingAuthority: LeasingAuthoritySendFactsInput | undefined;
  /** 共有人的同意門檻事實（MIL-226）。與 leasingAuthority 一起由伺服器端載入，送簽預覽與送簽用同一組。 */
  coOwnerConsent?: CoOwnerConsentFactsInput;
  /** 轉租合約對包租案件的事實（MIL-211 資料段二甲）。與送簽用同一組事實，原因一致。只有轉租合約帶。 */
  masterLease?: SubleaseMasterLeaseFacts;
  /** 委託管理合約的委託標的清單（MIL-212）。算現況確認附件頁的頁碼要用。其他合約類型不帶。 */
  mandateItems?: readonly MandateItem[];
  brokerChoice: BrokerChoice;
}

export async function buildPractitionerPayload({ contract, routing, assignments, leasingAuthority, coOwnerConsent, masterLease, brokerChoice, mandateItems }: PractitionerPayloadInput): Promise<PractitionerPayload> {
  if (!routing.ok) throw new Error('分流條件無效時沒有指派資料');
  const resolution = getPracticeRegistry();
  const at = new Date().toISOString();
  const [options, printed, evaluation, annexReasons] = await Promise.all([
    loadSeatOptions(routing.facts, resolution, at),
    loadPrintedPractitioners(routing.facts, assignments, resolution),
    evaluateSend({ routing: routing.facts, contractType: contract.contract_type, fields: contract.fields, assignments, at, leasingAuthority, coOwnerConsent, masterLease }, resolution),
    // 現況確認附件頁缺少執業人員的簽署區域（MIL-71）。確認頁併入原因清單，與送簽時的檢查一致
    statusAnnexSendReasons(contract, mandateItems),
  ]);
  // 審閱期閘門（MIL-242）。確認頁併入原因清單，與送簽時的檢查一致
  const reviewReasons = reviewPeriodSendReasons(contract, new Date(at));
  // 代辦帳號（MIL-258 資料段二）：簽署人的 email 是保留網域時，線上簽署送不出去。精靈列出原因，改用紙本簽署
  const proxyReasons = proxyOwnerSendReasons(contract);
  return {
    options,
    brokerChoice,
    assignments,
    printed,
    evaluation: {
      ok: evaluation.ok && annexReasons.length === 0 && reviewReasons.length === 0 && proxyReasons.length === 0,
      reasons: [...evaluation.reasons, ...annexReasons, ...reviewReasons, ...proxyReasons],
      notices: evaluation.notices,
      // 同一人兼任而合併的席位，附上姓名給畫面提示（MIL-76）
      merges: evaluation.merges.map((m) => ({ ...m, name: printed[m.practitionerRuleId]?.name ?? '' })),
    },
  };
}
