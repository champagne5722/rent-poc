import { contractTypeDefinition, listSummaryOf } from './contract-types';
import { signerOf } from './contract-types/signatory';
import { practitionerTitle, signerRoleTitle, type ContractType } from './labels';
import { shortUlid } from './pg/ulid';
import {
  buildSignerSequence,
  fieldsOfSeat,
  routeSignatures,
  type PlannedSeat,
  type RoutingFacts,
  type SeatAssignee,
  type SeatIdentity,
  type SignaturePlan,
} from './signature-routing';
import type { Signer } from './signing-module/provider';
import type { Contract } from './types';

// 當前簽署人由簽署進度推導（ADR-0010），這裡只組送簽的輸入。
// 簽署序列由簽章分流規則表產生（ADR-0018 決議 3）。陣列順序就是簽署順序。

export type ContractSignersResult = { ok: true; signers: Signer[]; plan: SignaturePlan } | { ok: false; status: 400; error: string };

const refuse = (error: string): ContractSignersResult => ({ ok: false, status: 400, error });

/**
 * 由分流事實與合約欄位組出送簽的簽署人。
 * 當事人的姓名與 email 取自合約欄位。執業人員的姓名與 email 由呼叫端傳入（取自登錄，MIL-69），
 * 沒有傳入的執業人員席位會在這裡擋下。資格檢查在送簽前檢查（send-preconditions），這裡不重複。
 *
 * 同一人兼任時合併成一位簽署人（ADR-0018 決議 9）。合併靠 `identities` 判定，沒有傳的席位不合併。
 *
 * @param practitioners 以席位的 rule_id 為鍵。
 * @param identities 席位簽署人的身分，以席位的 rule_id 為鍵。取自送簽前評估（evaluateSend）。
 * @param method 簽署方式。紙本（#785）印出的 PDF 本來就有「立契約書人」簽署欄，簽名框只給線上簽署用，所以紙本不要求每個席位都有簽名框。
 */
export function prepareContractSigners(
  contract: Contract,
  facts: RoutingFacts,
  practitioners: Readonly<Record<string, SeatAssignee>> = {},
  identities: Readonly<Record<string, SeatIdentity | undefined>> = {},
  method: 'online' | 'paper' = 'online',
): ContractSignersResult {
  const route = routeSignatures(facts);
  if (route.kind === 'rejected') return refuse(route.reason);
  if (route.kind === 'not_required') return refuse('這個組合不送簽，由雙方確認');

  const assignees: Record<string, SeatAssignee> = { ...practitioners };
  for (const seat of route.plan.seats) {
    if (seat.role === 'party_a' || seat.role === 'party_b') assignees[seat.ruleId] = signerOf(contract, seat.role);
    const identity = identities[seat.ruleId];
    if (identity && assignees[seat.ruleId]) assignees[seat.ruleId] = { ...assignees[seat.ruleId], identity };
  }

  const built = buildSignerSequence(route.plan, assignees, contract.signature_fields);
  if (!built.ok) {
    const roles = route.plan.seats.filter((s) => built.missing.includes(s.ruleId)).map((s) => signerRoleTitle(s.role, contract.contract_type));
    return refuse(`請先指派${[...new Set(roles)].join('、')}`);
  }

  // 每個席位都要有簽署區域。紙本不檢查（見 method）。送簽前檢查已列出全部缺的席位（prepareContractSend），這裡用同一個函式擋第一個
  if (method === 'paper') return { ok: true, signers: built.signers, plan: route.plan };
  const [missing] = missingSignatureFields(contract, route.plan);
  if (missing) return refuse(missing.message);
  return { ok: true, signers: built.signers, plan: route.plan };
}

/**
 * 線上送簽時沒有簽署區域的席位，依簽署順序列出（ADR-0021 決議 5）。合併後一位簽署人對應多個席位，所以逐席位檢查，不逐簽署人。
 * 送簽前檢查（prepareContractSend）列出全部，prepareContractSigners 擋第一個，兩處用同一個函式。
 */
export function missingSignatureFields(contract: Pick<Contract, 'contract_type' | 'signature_fields'>, plan: SignaturePlan): { seatRuleId: string; message: string }[] {
  return plan.seats
    .filter((seat) => fieldsOfSeat(plan, seat.ruleId, contract.signature_fields).length === 0)
    .map((seat) => ({ seatRuleId: seat.ruleId, message: `請至少為${seatLabel(plan.seats, seat, contract.contract_type)}設定一個簽署區域` }));
}

/**
 * 有簽名框、但簽署頁上一個都沒有的席位，依簽署順序列出（#1492）。放好框之後本文變長或變短，框的頁碼仍有效，卻已經不在簽署頁。
 * 完全沒有框的席位由 missingSignatureFields 列，這裡不重複。簽署頁以外多放的框不影響。
 * @param signaturePage 簽署頁，從 0 起。
 */
export function seatsOffSignaturePage(contract: Pick<Contract, 'contract_type' | 'signature_fields'>, plan: SignaturePlan, signaturePage: number): { seatRuleId: string; message: string }[] {
  return plan.seats
    .filter((seat) => {
      const fields = fieldsOfSeat(plan, seat.ruleId, contract.signature_fields);
      return fields.length > 0 && !fields.some((f) => f.page === signaturePage);
    })
    .map((seat) => ({ seatRuleId: seat.ruleId, message: `${seatLabel(plan.seats, seat, contract.contract_type)}在簽署頁（第 ${signaturePage + 1} 頁）沒有簽名框，請在簽署頁放一個` }));
}

/** 席位的稱謂。有兩位執業人員時（居間加包租）加上法定稱謂，才分得出是哪一席。 */
function seatLabel(seats: readonly PlannedSeat[], seat: PlannedSeat, contractType: ContractType): string {
  const label = signerRoleTitle(seat.role, contractType);
  const kind = seat.practitioner?.certificateKinds[0];
  if (!kind || seats.filter((s) => s.role === seat.role).length < 2) return label;
  return `${label}（${practitionerTitle(kind)}）`;
}

export function contractDocumentFileName(contract: Contract): string {
  return `${contractTypeDefinition(contract.contract_type).documentName}-${listSummaryOf(contract).propertyName || shortUlid(contract.id)}`;
}
