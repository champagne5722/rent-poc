// 建約 wizard 的步驟定義與檢核邏輯（規格 §7）。
// 全部是純函式，UI 只負責蒐集輸入與畫畫面；擋下一步、擋送簽與續作步驟推導都集中在這裡。

import {
  DEFAULT_CONTRACT_TYPE,
  TENANT_FIRST_NOTICE,
  contractTypeDefinition,
  mergeEditableFields,
  partyFieldLabels,
  upgradeDraftFields,
  type ContractAttachments,
  type EditableFieldValues,
} from './contract-types';
import type { MandateItem } from './mandate-schedule';
import type { PdfPageMap } from './pdf-layout';
import { statusAnnexSignatureMissingMessage } from './status-annex';
import { buildSigningSteps } from './signing-steps';
import { entityPartyRoles, partyRoleOfEntitySource, type PractitionerAssignmentInput } from './practitioner-assignment/seats';
import {
  countFieldsBySeat,
  evaluateRouting,
  hasPractitionerSeat,
  reconcileSignatureFields,
  seatViewsMissingStatusAnnex,
  type MergedSeats,
  type SeatView,
} from './signature-routing';
import type {
  Contract,
  ContractFields,
  ManagementContractFields,
  ContractPartyRole,
  ContractRoutingConditions,
  SignatureField,
} from './types';
import { signerRoleTitle, type ContractType } from './labels';
import { mandatorContactRequiredNotice, mandatorEmailOf } from './labels/management-wizard-labels';
import { splitSendMissing } from './management-send-missing';

export const WIZARD_STEPS = [
  { key: 'property', title: '物件與範本' },
  { key: 'fields', title: '填寫欄位' },
  { key: 'signature', title: '預覽與簽署區' },
  { key: 'confirm', title: '確認送簽' },
] as const;

/** 委託管理的精靈 5 步（#261）：欄位依卡片拆成「雙方與期間」「委託內容」兩步。租賃類不用這組。 */
export const MANAGEMENT_WIZARD_STEPS = [
  { key: 'property', title: '範本' },
  { key: 'parties', title: '雙方與期間' },
  { key: 'content', title: '委託內容' },
  { key: 'signature', title: '預覽與簽署區' },
  { key: 'confirm', title: '確認送簽' },
] as const;

export type WizardStepKey = (typeof WIZARD_STEPS)[number]['key'] | (typeof MANAGEMENT_WIZARD_STEPS)[number]['key'];
export type WizardStepDef = { readonly key: WizardStepKey; readonly title: string };

export const STEP_PROPERTY = 0;
export const STEP_FIELDS = 1;
export const STEP_SIGNATURE = 2;
export const STEP_CONFIRM = 3;

export const MGMT_STEP_PROPERTY = 0;
export const MGMT_STEP_PARTIES = 1;
export const MGMT_STEP_CONTENT = 2;
export const MGMT_STEP_SIGNATURE = 3;
export const MGMT_STEP_CONFIRM = 4;

/** 委託管理與委託租賃：欄位分成「雙方與期間」「委託內容」兩步。 */
const isEntrustment = (contractType?: ContractType): boolean => contractType === 'management' || contractType === 'letting_mandate';

/** 這個合約類型的步驟。沒有帶視為租賃類。 */
export function wizardStepsFor(contractType?: ContractType): readonly WizardStepDef[] {
  return isEntrustment(contractType) ? MANAGEMENT_WIZARD_STEPS : WIZARD_STEPS;
}

/** 這一步是填欄位的步驟：租賃類的「填寫欄位」，委託管理的「雙方與期間」與「委託內容」。 */
export function isFieldsStepKey(key: WizardStepKey): boolean {
  return key === 'fields' || key === 'parties' || key === 'content';
}

export function wizardStepKey(contractType: ContractType | undefined, index: number): WizardStepKey {
  return wizardStepsFor(contractType)[index].key;
}

// 平台提供的範本與選用條款庫定義在 src/lib/clause-library.ts（ADR-0005）。
// 單範本時第①步的範本區顯示為說明不做選擇，選用條款則在該步逐約勾選。

// 租賃合約專用的欄位表單轉換、升版重建與乙方先簽說明，定義在 contract-types/lease.ts（MIL-73）。
// 這裡原樣匯出，原本從這個模組引用的程式與測試不必改。
export { TENANT_FIRST_NOTICE, mergeEditableFields, upgradeDraftFields, type EditableFieldValues };

/** wizard 檢核看得到的狀態；欄位日期一律是 YYYY-MM-DD 字串。 */
export interface WizardState {
  /** 合約類型，欄位檢核與稱謂依它查類型定義。沒有帶（既有呼叫與測試）視為租賃合約。 */
  contractType?: ContractType;
  fields: ContractFields;
  signatureFields: SignatureField[];
  /** 執業人員的指派（MIL-69）。沒有帶（舊用法）時不檢查指派。 */
  assignments?: readonly PractitionerAssignmentInput[];
  /** 委託標的清單（MIL-74）。委託管理合約的清單存在子表，沒有載入（undefined）時不檢查。 */
  mandateItems?: readonly MandateItem[];
  /**
   * PDF 的頁面地圖，由簽署區編輯器讀預覽 PDF 後回報（MIL-71）。有附件頁時，第③步檢查規則列要求的席位在附件頁有簽名框。
   * 沒有帶（還沒開過編輯器）時 wizard 不判斷，由伺服器的送簽前檢查擋下。
   */
  pages?: PdfPageMap;
  /** 簽署方式（#785）。紙本不需要簽名框：印出的 PDF 有「立契約書人」簽署欄，伺服器的送簽也不檢查。沒有帶視為線上。 */
  signingMethod?: 'online' | 'paper';
}

function attachmentsOf(state: WizardState): ContractAttachments {
  return state.mandateItems ? { mandateItems: state.mandateItems } : {};
}

/**
 * 第②步的必填欄位檢核，回傳缺漏欄位的標籤。依合約類型檢核，必填集合由類型定義決定。
 * @param contractType 沒有帶視為租賃合約。
 */
export function missingFieldLabels(
  fields: ContractFields,
  contractType: ContractType = DEFAULT_CONTRACT_TYPE,
  attachments?: ContractAttachments,
): string[] {
  return contractTypeDefinition(contractType).missingFields(fields, attachments);
}

export type SignatureCheck = Record<ContractPartyRole, number> & { ok: boolean };

/** 兩方簽署序列的簽署區檢核：甲乙雙方各至少一框（規格 §7 五點基線第 3 點）。 */
export function checkSignatureFields(signatureFields: SignatureField[]): SignatureCheck {
  const partyA = signatureFields.filter((f) => f.signer === 'party_a').length;
  const partyB = signatureFields.filter((f) => f.signer === 'party_b').length;
  return { party_a: partyA, party_b: partyB, ok: partyA > 0 && partyB > 0 };
}

/** 兩方簽署序列（沒有執業人員席位）沿用原本的畫面文字，自管租賃合約的畫面不變。 */
export function isPartiesOnly(seats: readonly SeatView[]): boolean {
  return !hasPractitionerSeat(seats);
}

/** 分流條件的擋下理由：規則表沒有定義的組合、形狀不對的值。通過回 null。 */
export function routingBlockReason(fields: ContractFields, contractType: ContractType = DEFAULT_CONTRACT_TYPE): string | null {
  const evaluation = evaluateRouting(fields.routing, contractType);
  return evaluation.ok ? null : evaluation.reason;
}

/** 依簽署序列檢核簽署區：每個簽署席位至少一個簽署區域（ADR-0021 決議 5）。 */
function signatureBlockReason(
  fields: ContractFields,
  signatureFields: SignatureField[],
  contractType: ContractType,
  pages?: PdfPageMap,
): string | null {
  const evaluation = evaluateRouting(fields.routing, contractType);
  if (!evaluation.ok) return evaluation.reason;
  const counts = countFieldsBySeat(signatureFields, evaluation.seats);
  const missing = counts.filter((c) => c.count === 0);
  if (missing.length === 0) {
    // 每個席位都有框之後，再看規則列要求在現況確認附件頁簽章的席位（MIL-71）
    const annexMissing = pages ? seatViewsMissingStatusAnnex(evaluation.seats, signatureFields, pages.statusAnnexPage) : [];
    return annexMissing.length > 0 ? statusAnnexSignatureMissingMessage(annexMissing.map((s) => s.areaLabel).join('、')) : null;
  }
  if (isPartiesOnly(evaluation.seats)) {
    const count = (role: ContractPartyRole) => counts.find((c) => c.seat.role === role)?.count ?? 0;
    const partyA = signerRoleTitle('party_a', contractType);
    const partyB = signerRoleTitle('party_b', contractType);
    return `請為${partyA}與${partyB}各設定至少一個簽名框（目前${partyA} ${count('party_a')} 個、${partyB} ${count('party_b')} 個）`;
  }
  return `請為下列簽署席位各設定至少一個簽名框：${missing.map((c) => c.seat.areaLabel).join('、')}`;
}

/** 執業主體是甲方或乙方的角色中，還沒有選定當事人簽署人的。 */
function unassignedPartySigners(
  fields: ContractFields,
  assignments: readonly PractitionerAssignmentInput[],
  contractType: ContractType,
): ContractPartyRole[] {
  const evaluation = evaluateRouting(fields.routing, contractType);
  if (!evaluation.ok) return [];
  return entityPartyRoles(evaluation.plan).filter((role) => {
    const seat = evaluation.plan.seats.find(
      (s) => s.practitioner && partyRoleOfEntitySource(s.practitioner.entitySource) === role,
    );
    const assignment = assignments.find((a) => a.slot === seat?.ruleId);
    return !assignment?.partySignerId;
  });
}

/** 委託管理精靈把欄位檢查切成兩段（#261）：parties 是雙方、期間與通知，content 是其餘。租賃類用 all。 */
type FieldsScope = 'all' | 'parties' | 'content';

/**
 * 某一步要檢查的缺漏標籤。委託管理的每個檢查項自己標明所屬的步驟（`missingFieldsByStep`），不靠比對顯示文字。
 * 沒有提供步驟標記的合約類型只有 `all`。
 */
function missingLabelsOfScope(fields: ContractFields, contractType: ContractType, attachments: ContractAttachments | undefined, scope: FieldsScope): string[] {
  const definition = contractTypeDefinition(contractType);
  if (scope === 'all' || !definition.missingFieldsByStep) return missingFieldLabels(fields, contractType, attachments);
  return definition
    .missingFieldsByStep(fields, attachments)
    .filter((item) => item.step === scope)
    .map((item) => item.label);
}

/**
 * 第②步的擋下理由。執業主體是甲方或乙方時，那一方的姓名與 email 由當事人簽署人帶入，
 * 所以還沒選簽署人時，不把那一方的欄位列為缺漏，改提示先選簽署人。
 */
function fieldsBlockReason(
  contractType: ContractType,
  fields: ContractFields,
  assignments?: readonly PractitionerAssignmentInput[],
  attachments?: ContractAttachments,
  scope: FieldsScope = 'all',
): string | null {
  const unassigned = assignments && scope !== 'content' ? unassignedPartySigners(fields, assignments, contractType) : [];
  // 執業主體是甲方或乙方時，那一方的姓名與 email 由伺服端依所選的當事人簽署人補進欄位（MIL-200：email 不經過瀏覽器），
  // 所以這些欄位不在瀏覽器檢查缺漏。缺少簽署人由上面的 unassigned 說明，姓名與 email 是否相符由伺服端的送簽前檢查判定
  const evaluation = evaluateRouting(fields.routing, contractType);
  const serverFilled = evaluation.ok ? entityPartyRoles(evaluation.plan) : [];
  const skipped = new Set([...unassigned, ...serverFilled].flatMap((role) => partyFieldLabels(contractType, role)));
  const missing = missingLabelsOfScope(fields, contractType, attachments, scope).filter((label) => !skipped.has(label));
  if (missing.length) return `請先完成欄位：${missing.join('、')}`;
  if (unassigned.length) return `請先指派${signerRoleTitle(unassigned[0], contractType)}的當事人簽署人`;
  return null;
}

/** 把欄位的值清空（字串成空字串、數字成 null），保留分流條件與巢狀資料，用來找出某一步所有的必填欄位。 */
function blankFields(fields: ContractFields): ContractFields {
  const blank: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fields as unknown as Record<string, unknown>)) {
    blank[key] = typeof value === 'string' ? '' : typeof value === 'number' ? null : value;
  }
  return blank as unknown as ContractFields;
}

/** 欄位步驟的一條檢核：一個必填欄位，或一個要先做的指派。 */
export interface FieldsStepItem {
  label: string;
  ok: boolean;
}

/**
 * 欄位步驟的逐項檢核（#803 「送簽前要完成」清單）：這一步每個必填欄位一項，填了就過。
 * 必填的集合用「清空後的欄位」跑同一份缺漏檢查取得，所以和「下一步」的擋下規則一致，不另列一份清單。
 * 只在填了值之後才會出現的缺漏（例如迄日早於起日）接在後面。不是欄位步驟時回傳 null。
 */
export function fieldsStepItems(stepIndex: number, state: WizardState): FieldsStepItem[] | null {
  const contractType = typeOfState(state);
  const key = wizardStepKey(contractType, stepIndex);
  if (!isFieldsStepKey(key)) return null;
  const scope: FieldsScope = key === 'parties' || key === 'content' ? key : 'all';
  const attachments = attachmentsOf(state);
  const unassigned = state.assignments && scope !== 'content' ? unassignedPartySigners(state.fields, state.assignments, contractType) : [];
  const evaluation = evaluateRouting(state.fields.routing, contractType);
  const serverFilled = evaluation.ok ? entityPartyRoles(evaluation.plan) : [];
  const skipped = new Set([...unassigned, ...serverFilled].flatMap((role) => partyFieldLabels(contractType, role)));
  const required = missingLabelsOfScope(blankFields(state.fields), contractType, attachments, scope).filter((label) => !skipped.has(label));
  const missing = new Set(missingLabelsOfScope(state.fields, contractType, attachments, scope).filter((label) => !skipped.has(label)));
  const items: FieldsStepItem[] = required.map((label) => ({ label, ok: !missing.has(label) }));
  for (const label of missing) if (!required.includes(label)) items.push({ label, ok: false });
  for (const role of unassigned) items.push({ label: `指派${signerRoleTitle(role, contractType)}的當事人簽署人`, ok: false });
  return items;
}

/**
 * 第④步送簽前的欄位缺漏（委託管理合約）。用送簽 route 同一份必填檢核（`missingFieldsForSend`），確認頁一次看到全部缺漏，不必等伺服器回 400。
 * 其他合約類型的欄位名稱與送簽 route 不同（例如「月租金」與「租金」），沿用 wizard 的檢核。
 * 委託管理合約的委託人資料（戶籍地址、通訊地址、聯絡電話）只由委託人填，分成另一句，提示請委託人到平台填寫。
 * 執業主體是甲方或乙方時，那一方的姓名與 email 由伺服端補進欄位，這裡不列為缺漏。
 */
function sendFieldReasons(contractType: ContractType, fields: ContractFields, attachments?: ContractAttachments): string[] {
  const evaluation = evaluateRouting(fields.routing, contractType);
  const serverFilled = evaluation.ok ? entityPartyRoles(evaluation.plan) : [];
  const skipped = new Set(serverFilled.flatMap((role) => partyFieldLabels(contractType, role)));
  const missing = contractTypeDefinition(contractType)
    .missingFieldsForSend(fields, attachments)
    .filter((label) => !skipped.has(label));
  const { practice, mandator } = splitSendMissing(missing);
  return [
    ...(practice.length ? [`請先完成欄位：${practice.join('、')}`] : []),
    ...(mandator.length ? [`${mandatorContactRequiredNotice(mandatorEmailOf(fields))}：${mandator.join('、')}`] : []),
  ];
}

function typeOfState(state: WizardState): ContractType {
  return state.contractType ?? DEFAULT_CONTRACT_TYPE;
}

/** 按「下一步」時的擋下理由；通過回 null。第①步的物件在建立草稿時已綁定，只檢查分流條件。 */
export function nextStepBlockReason(stepIndex: number, state: WizardState): string | null {
  const contractType = typeOfState(state);
  const key = wizardStepKey(contractType, stepIndex);
  if (key === 'property') return routingBlockReason(state.fields, contractType);
  if (isFieldsStepKey(key)) {
    const scope: FieldsScope = key === 'parties' || key === 'content' ? key : 'all';
    return fieldsBlockReason(contractType, state.fields, state.assignments, attachmentsOf(state), scope);
  }
  if (key === 'signature') return state.signingMethod === 'paper' ? null : signatureBlockReason(state.fields, state.signatureFields, contractType, state.pages);
  return null;
}

/**
 * 指派不完整的原因：每個執業人員席位要有指派，執業主體是甲方或乙方時還要有當事人簽署人。
 * 資格（可簽章、專任、證書種類）由伺服器的送簽前檢查判定，不在 wizard 重算。
 */
function assignmentReasons(
  fields: ContractFields,
  assignments: readonly PractitionerAssignmentInput[],
  contractType: ContractType,
): string[] {
  const evaluation = evaluateRouting(fields.routing, contractType);
  if (!evaluation.ok) return [];
  const reasons: string[] = [];
  for (const seat of evaluation.plan.seats) {
    if (!seat.practitioner) continue;
    const assignment = assignments.find((a) => a.slot === seat.ruleId);
    const label = evaluation.seats.find((v) => v.ruleId === seat.ruleId)!.label;
    // 草稿中只選了執業主體、還沒選執業人員時，practitionerId 是空字串
    if (!assignment || !assignment.practitionerId) {
      reasons.push(`尚未指派${label}`);
      continue;
    }
    const partyRole = partyRoleOfEntitySource(seat.practitioner.entitySource);
    if (partyRole && !assignment.partySignerId) reasons.push(`尚未指派${signerRoleTitle(partyRole, contractType)}的當事人簽署人`);
  }
  return reasons;
}

/**
 * 第④步送簽前的全部擋下原因，一次列完：欄位缺漏、分流條件、缺少的簽署區域、尚未指派的執業人員。
 * 規則要求執業人員但尚未指派時擋下送簽。
 */
export function sendBlockReasons(state: WizardState): string[] {
  const reasons: string[] = [];
  const contractType = typeOfState(state);
  if (isEntrustment(contractType) || contractType === 'master_lease') {
    // 委託類的必填有二十多項，包租契約書另有立約日與附件（#855），確認頁用送簽的必填檢核一次列完（MIL-212 畫面段甲）
    reasons.push(...sendFieldReasons(contractType, state.fields, attachmentsOf(state)));
  } else {
    const fieldsReason = fieldsBlockReason(contractType, state.fields, undefined, attachmentsOf(state));
    if (fieldsReason) reasons.push(fieldsReason);
  }

  const evaluation = evaluateRouting(state.fields.routing, contractType);
  if (!evaluation.ok) {
    reasons.push(evaluation.reason);
    return reasons;
  }
  const signatureReason = state.signingMethod === 'paper' ? null : signatureBlockReason(state.fields, state.signatureFields, contractType, state.pages);
  if (signatureReason) reasons.push(signatureReason);
  reasons.push(...assignmentReasons(state.fields, state.assignments ?? [], contractType));
  return reasons;
}

/** 第④步送簽前的最終檢核：第一條擋下原因，欄位缺漏優先回報。 */
export function sendBlockReason(state: WizardState): string | null {
  return sendBlockReasons(state)[0] ?? null;
}

/**
 * 中斷後續作要落在哪一步：分流條件有問題回第①步，再補未完成的欄位與簽署區，都齊全就直接到確認頁。
 * 分流條件正常時第①步只是物件與範本說明，續作不會停在那裡。
 */
export function resumeStepIndex(contract: Contract, attachments?: ContractAttachments): number {
  if (isEntrustment(contract.contract_type)) return resumeManagementStepIndex(contract, attachments);
  if (routingBlockReason(contract.fields, contract.contract_type)) return STEP_PROPERTY;
  if (missingFieldLabels(contract.fields, contract.contract_type, attachments).length) return STEP_FIELDS;
  if (signatureBlockReason(contract.fields, contract.signature_fields, contract.contract_type)) return STEP_SIGNATURE;
  return STEP_CONFIRM;
}

const hasText = (value: unknown): boolean => typeof value === 'string' && value.trim() !== '';

/**
 * 委託管理草稿裡，使用者能填的欄位有沒有任何一個有值。平台帶入的欄位（受託人公司名稱、統編、登記證字號、
 * 管理人員姓名與證書字號、建號與權利範圍）與申請帶入的當事人，建立草稿時就有值，不算使用者填的。
 */
function managementUserFilled(fields: ContractFields): boolean {
  const f = fields as Partial<ManagementContractFields>;
  if (hasText(f.termStart) || hasText(f.termEnd) || f.feeMode != null || f.feeValue != null || hasText(f.extra)) return true;
  if (Object.values(f.managementTerms ?? {}).some((v) => (Array.isArray(v) ? v.length > 0 : v !== undefined && v !== null && v !== '' && v !== false))) return true;
  const mandatary = f.mandatary;
  if (hasText(mandatary?.representative) || hasText(mandatary?.phone) || hasText(mandatary?.registeredAddress)) return true;
  if (hasText(f.manager?.phone) || hasText(f.manager?.mailingAddress)) return true;
  const unitFilled = Object.values(f.units ?? {}).some(
    (u) => u.hasEncumbrance != null || hasText(u.encumbranceKinds) || u.hasSeizure != null || u.range !== undefined || hasText(u.rangeNote),
  );
  if (unitFilled) return true;
  return (f.statusAnnex?.rows ?? []).some((row) => row.status !== null || hasText(row.note));
}

/** 使用者還沒填任何欄位的委託管理草稿：新草稿，從第 1 步開始。 */
function isFreshManagementDraft(fields: ContractFields): boolean {
  return !managementUserFilled(fields);
}

/**
 * 委託管理草稿的續作步驟（#261）。草稿存的是欄位，不是步驟，所以舊草稿（4 步時存的）也由欄位推導：
 * 新草稿落在第 1 步，其餘落在第一個沒完成的步驟（雙方與期間、委託內容、預覽與簽署區），欄位已填完就不退回前面。
 */
function resumeManagementStepIndex(contract: Contract, attachments?: ContractAttachments): number {
  if (routingBlockReason(contract.fields, contract.contract_type)) return MGMT_STEP_PROPERTY;
  if (isFreshManagementDraft(contract.fields)) return MGMT_STEP_PROPERTY;
  if (missingLabelsOfScope(contract.fields, contract.contract_type, attachments, 'parties').length) return MGMT_STEP_PARTIES;
  if (missingLabelsOfScope(contract.fields, contract.contract_type, attachments, 'content').length) return MGMT_STEP_CONTENT;
  if (signatureBlockReason(contract.fields, contract.signature_fields, contract.contract_type)) return MGMT_STEP_SIGNATURE;
  return MGMT_STEP_CONFIRM;
}

// 確認頁的簽署序列。草稿由規則表算出，兼任合併的席位併成一位簽署人。
// 分流條件無效時沒有序列，退回兩方（乙方先簽），確認頁到不了這裡，只是不讓說明空白。
function confirmSequence(
  fields: ContractFields,
  contractType: ContractType,
  merges: ReadonlyArray<Pick<MergedSeats, 'practitionerRuleId' | 'partyRuleId'>>,
) {
  const evaluation = evaluateRouting(fields.routing, contractType);
  return buildSigningSteps({
    status: 'draft',
    seats: evaluation.ok ? evaluation.seats : null,
    merges: evaluation.ok ? merges : [],
    contractType,
  }).steps;
}

function isPartiesOnlySequence(steps: readonly { role: string }[]): boolean {
  return steps.length === 2 && steps.every((step) => step.role !== 'practitioner');
}

/**
 * 確認頁的簽署順序說明，由簽署序列產生（MIL-72）。
 * 只有甲乙雙方時說誰先簽；有執業人員時依序列出簽署人，兼任的簽署人只列一次（MIL-76）。
 * 自管租賃合約的序列是承租人、出租人，產生的文字與 `TENANT_FIRST_NOTICE` 相同。
 */
export function signingSequenceNotice(
  fields: ContractFields,
  contractType: ContractType = DEFAULT_CONTRACT_TYPE,
  /** 同一人兼任而合併的席位。合併後列出實際的簽署人（MIL-76）。 */
  merges: ReadonlyArray<Pick<MergedSeats, 'practitionerRuleId' | 'partyRuleId'>> = [],
): string {
  const steps = confirmSequence(fields, contractType, merges);
  if (isPartiesOnlySequence(steps)) {
    const [first, second] = steps;
    return `送簽後由${first.fullLabel}先簽，完成後才輪到${second.fullLabel}簽署，雙方都簽完合約才成立。`;
  }
  const order = steps.map((step) => step.fullLabel).join('、');
  const onlyOnce = merges.length > 0 ? '兼任者只簽一次，' : '';
  return `送簽後依序簽署：${order}。每位簽完才輪到下一位，${onlyOnce}全部簽完合約才成立。`;
}

/** 確認頁簽署順序說明的標題：兩方是「承租人先簽」這類句子（稱謂依合約類型），其餘是「依序簽署」。 */
export function signingSequenceTitle(
  fields: ContractFields,
  contractType: ContractType = DEFAULT_CONTRACT_TYPE,
  merges: ReadonlyArray<Pick<MergedSeats, 'practitionerRuleId' | 'partyRuleId'>> = [],
): string {
  const steps = confirmSequence(fields, contractType, merges);
  return isPartiesOnlySequence(steps) ? `${steps[0].label}先簽` : '依序簽署';
}

export interface RoutingChange {
  fields: ContractFields;
  signatureFields: SignatureField[];
  /** 因簽署序列沒有該角色而移除的簽署區域數。 */
  removed: number;
}

/**
 * 第①步改分流條件：寫入 `fields.routing`，並依新的簽署序列整理簽署區域。
 * 規則未定義的組合沒有序列，只寫入條件、不動簽署區域，由擋下一步的檢核要求使用者改條件。
 */
export function applyRoutingChange(
  fields: ContractFields,
  signatureFields: SignatureField[],
  routing: ContractRoutingConditions,
  contractType: ContractType = DEFAULT_CONTRACT_TYPE,
): RoutingChange {
  const next = { ...fields, routing };
  const evaluation = evaluateRouting(routing, contractType);
  if (!evaluation.ok) return { fields: next, signatureFields, removed: 0 };
  const reconciled = reconcileSignatureFields(signatureFields, evaluation.seats);
  return { fields: next, signatureFields: reconciled.fields, removed: reconciled.removed };
}

/** 分流條件改變後，指派只留簽署序列還有的執業人員席位。分流條件無效時全部移除。 */
export function pruneAssignments(
  routing: ContractRoutingConditions | undefined,
  assignments: readonly PractitionerAssignmentInput[],
  contractType: ContractType = DEFAULT_CONTRACT_TYPE,
): PractitionerAssignmentInput[] {
  const evaluation = evaluateRouting(routing, contractType);
  if (!evaluation.ok) return [];
  const slots = new Set(evaluation.plan.seats.filter((s) => s.practitioner).map((s) => s.ruleId));
  return assignments.filter((a) => slots.has(a.slot));
}

/** 選定當事人簽署人後，把姓名與 email 帶入那一方的合約欄位（欄位名稱依合約類型）。回傳新物件。 */
export function applyPartySigner(
  fields: ContractFields,
  role: ContractPartyRole,
  signer: { name: string; email: string },
  contractType: ContractType = DEFAULT_CONTRACT_TYPE,
): ContractFields {
  return contractTypeDefinition(contractType).withParty(fields, role, signer);
}

export type WizardStepStatus = 'wait' | 'process' | 'finish' | 'error';

/** Steps 各步的狀態：目前步驟 process、未走到 wait、走過但檢核未過標 error。 */
export function stepStatuses(current: number, state: WizardState): WizardStepStatus[] {
  return wizardStepsFor(state.contractType).map((_, index) => {
    if (index > current) return 'wait';
    if (index === current) return 'process';
    return nextStepBlockReason(index, state) ? 'error' : 'finish';
  });
}
