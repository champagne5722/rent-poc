import { isEntrustmentCaseKind } from '../cases/case-kind';
import type { BusinessType, StatutoryCaseKind } from '../cases';
import { getContract } from '../contracts';
import { contractTypeForCaseKind, withParty, type PartyIdentity } from '../contract-types';
import { signerOf } from '../contract-types/signatory';
import { PRACTITIONER_TITLE, signerRoleTitle, type ContractType } from '../labels';
import type { OrgTx } from '../pg/with-tx';
import type { PracticeRegistryResolution } from '../practice-registry';
import { getAssignments } from '../practitioner-assignment/repository';
import { evaluateSend } from '../practitioner-assignment/service';
import type { PrintedPractitioner } from '../practitioner-assignment/seats';
import type { SendBlockReason, SendNotice } from '../send-preconditions';
import { hasProxyOwnerEmail, PROXY_OWNER_ONLINE_SIGN_CODE, PROXY_OWNER_ONLINE_SIGN_MESSAGE } from '../send-preconditions/proxy-owner';
import type { ContractSendRecord } from '../signature-records/types';
import {
  buildSignerSequence,
  routeSignatures,
  seatSignerIndexes,
  type PlannedSeat,
  type RoutingFacts,
  type SeatAssignee,
  type SignaturePlan,
} from '../signature-routing';
import type { Signer } from '../signing-module/provider';
import type { Contract, ContractFields, SignatureField } from '../types';
import { blank } from '../contract-clauses';
import { certificateSignatureFields, MAX_SIGNATURE_SEATS, type CertificatePdfSeat } from './pdf';
import type { InspectionCertificate } from './types';
import { DOCUMENT_MEMBER_NAME_SQL } from '../case-store/party-name-sql';

// 點交證明送簽前的準備（MIL-138 段二決定 4、5）。
//
// 分兩步，讓交易內只做資料庫讀寫（ADR-0012 決議 10）：
// 1. `loadCertificateSendFacts(tx, ...)` 在交易內讀案件、目前合約、承租人與合約上的指派。
// 2. `evaluateCertificateSend(...)` 在交易外跑送簽前檢查：登錄資料可能是外部查詢，不佔著連線。
//
// 簽署序列由規則表產生（簽章規則表版本 3）。專任管理人員的資格檢查沿用 checkSendPreconditions，
// 經 evaluateSend 一次列出全部原因。缺少可簽章的專任管理人員時不得送簽。

const SEAT_SEPARATOR = '#';

export interface CertificateCaseFacts {
  caseKind: StatutoryCaseKind;
  businessType: BusinessType | null;
  title: string | null;
  state: string;
}

export interface Lessee {
  /** 成員列的編號。 */
  memberId: string;
  partyId: string;
  relation: 'lessee' | 'co_lessee';
  /** 印在證明上的姓名：有已經完成的合約用合約上的，沒有的用主辦組織填的，都沒有是空字串（org.case_member_document_name）。 */
  name: string;
  email: string;
}

/** 出租方在送簽時指派的專任管理人員。席位由規則表決定，所以不收 slot。 */
export interface CertificatePractitionerInput {
  entityId: string;
  practitionerId: string;
  /** 執業主體是甲方或乙方（轉租與包租案件）時必填：該方的當事人簽署人。 */
  partySignerId: string | null;
}

export interface CertificateSendFacts {
  certificate: InspectionCertificate;
  kase: CertificateCaseFacts;
  contract: Contract;
  /** 案件目前有效的承租人與共同承租人，承租人在前。 */
  lessees: Lessee[];
  routing: RoutingFacts;
  /** 合約上已指派的專任管理人員。送簽時沒有指定人選就用它當預設（不是代管租賃案件才有）。 */
  contractDefault: CertificatePractitionerInput | null;
}

export type LoadFactsResult =
  | { ok: true; facts: CertificateSendFacts }
  | { ok: false; reason: 'not_found' | 'wrong_state' | 'not_applicable' | 'no_contract' | 'no_lessee' };

interface CaseRow {
  case_kind: StatutoryCaseKind;
  business_type: BusinessType | null;
  title: string | null;
  state: string;
  current_contract_id: string | null;
}

/** 案件事實轉成簽章分流的輸入。委託管理案件沒有點交證明，回 null。 */
export function routingFactsForCase(kase: Pick<CertificateCaseFacts, 'caseKind' | 'businessType'>): RoutingFacts | null {
  if (isEntrustmentCaseKind(kase.caseKind)) return null;
  if (kase.caseKind === 'lease') {
    if (kase.businessType !== 'self_managed' && kase.businessType !== 'managed') return null;
    return { documentType: 'handover_certificate', caseKind: 'lease', businessType: kase.businessType };
  }
  return { documentType: 'handover_certificate', caseKind: kase.caseKind };
}

export async function loadCaseFacts(tx: OrgTx, caseId: string): Promise<(CertificateCaseFacts & { currentContractId: string | null }) | null> {
  const { rows } = await tx.query<CaseRow>(
    `SELECT case_kind, business_type, title, state, org.case_contract_id(org_id, id) AS current_contract_id FROM org.cases
      WHERE id = $1 AND org_id = current_setting('app.org_id', true)`,
    [caseId],
  );
  const r = rows[0];
  if (!r) return null;
  return { caseKind: r.case_kind, businessType: r.business_type, title: r.title, state: r.state, currentContractId: r.current_contract_id };
}

/**
 * 案件目前有效的承租人與共同承租人。承租人在前，共同承租人依加入順序。
 * 姓名是印在證明上的那一個（簽的人都看得到），不是案件頁顯示的：主辦組織另外替承租人填的姓名不印，有完成的合約就用合約上的。
 */
export async function loadLessees(tx: OrgTx, caseId: string): Promise<Lessee[]> {
  const { rows } = await tx.query<{ id: string; party_id: string; relation: 'lessee' | 'co_lessee'; display_name: string; email: string }>(
    `SELECT m.id, m.party_id, m.relation, ${DOCUMENT_MEMBER_NAME_SQL('m.id')} AS display_name, p.email
       FROM org.case_members m JOIN control.parties p ON p.id = m.party_id
      WHERE m.case_id = $1 AND m.org_id = current_setting('app.org_id', true)
        AND m.relation IN ('lessee', 'co_lessee') AND m.valid_period @> now()
      ORDER BY (m.relation = 'lessee') DESC, m.id`,
    [caseId],
  );
  const seen = new Set<string>();
  const lessees: Lessee[] = [];
  for (const r of rows) {
    if (seen.has(r.party_id)) continue;
    seen.add(r.party_id);
    lessees.push({ memberId: r.id, partyId: r.party_id, relation: r.relation, name: r.display_name, email: r.email });
  }
  return lessees;
}

/** 合約的專任管理人員指派，依席位的 rule_id 結尾判斷：`.practitioner`，不含居間的經紀人席位。 */
async function contractPractitionerDefault(tx: OrgTx, contractId: string): Promise<CertificatePractitionerInput | null> {
  const assignments = await getAssignments(tx, contractId);
  const found = assignments.find((a) => a.slot.endsWith('.practitioner'));
  return found ? { entityId: found.entityId, practitionerId: found.practitionerId, partySignerId: found.partySignerId } : null;
}

export async function loadCertificateSendFacts(tx: OrgTx, certificate: InspectionCertificate): Promise<LoadFactsResult> {
  const kase = await loadCaseFacts(tx, certificate.caseId);
  if (!kase) return { ok: false, reason: 'not_found' };
  const routing = routingFactsForCase(kase);
  if (!routing) return { ok: false, reason: 'not_applicable' };
  if (!kase.currentContractId) return { ok: false, reason: 'no_contract' };
  const contract = await getContract(tx, kase.currentContractId);
  // 合約類型必須與案件種類對得上，對不上時不猜
  if (!contract || contract.contract_type !== contractTypeForCaseKind(kase.caseKind)) return { ok: false, reason: 'no_contract' };
  const lessees = await loadLessees(tx, certificate.caseId);
  if (lessees.length === 0) return { ok: false, reason: 'no_lessee' };
  return {
    ok: true,
    facts: {
      certificate,
      kase,
      contract,
      lessees,
      routing,
      contractDefault: await contractPractitionerDefault(tx, contract.id),
    },
  };
}

export type CertificateSendEvaluation =
  | {
      ok: true;
      plan: SignaturePlan;
      signers: Signer[];
      seats: CertificatePdfSeat[];
      signatureFields: SignatureField[];
      /** 簽章紀錄的送簽資料，signerIndex 已換成最後簽署序列的位置（承租人展開之後）。 */
      records: ContractSendRecord[];
      notices: SendNotice[];
      printed: Record<string, PrintedPractitioner>;
      /** 頁首的當事人列，例如「出租人：林屋主」。 */
      partyLines: string[];
    }
  | { ok: false; reasons: CertificateBlockReason[] };

/**
 * 送簽前檢查的原因。除了 checkSendPreconditions 的原因，另有承租人人數超過一頁簽署欄放得下的上限，與承租人或共同承租人沒有姓名。
 * `action`：這個原因在哪裡處理。畫面把它顯示成連結，使用者不必自己找。
 */
export type CertificateBlockReason = Omit<SendBlockReason, 'code'> & {
  code: SendBlockReason['code'] | 'too_many_lessees' | 'lessee_name_missing';
  action?: { label: string; href: string };
};

const blockReason = (code: CertificateBlockReason['code'], message: string, seatRuleId?: string): CertificateBlockReason => ({
  code,
  message,
  ...(seatRuleId ? { seatRuleId } : {}),
});

/** 案件詳情的「案件成員」區：缺姓名時補填的地方。錨點在 src/components/case-detail/CaseMembers.tsx。 */
export const caseMembersHref = (caseId: string): string => `/cases/${encodeURIComponent(caseId)}#case-members`;
export const FILL_MEMBER_NAME_LABEL = '到案件成員填寫姓名';

/**
 * 送簽當下要和讀取時一致的資料（#1783）：簽署人是誰、姓名與 Email，以及取當事人的那一份合約。
 * 讀完之後有人改了姓名、更正了 Email 或加了共同承租人，這個值就不同，送簽不成立。
 */
export function certificateSendKey(facts: Pick<CertificateSendFacts, 'contract' | 'lessees'>): string {
  const { contract, lessees } = facts;
  return JSON.stringify([
    contract.id,
    contract.status,
    (['party_a', 'party_b'] as const).map((role) => signerOf(contract, role)),
    lessees.map((l) => [l.memberId, l.partyId, l.relation, l.name, l.email]),
  ]);
}

/** 規則表的席位裡，執業主體是甲方或乙方的當事人角色。轉租是甲方，包租是乙方，租賃代管沒有。 */
function entityPartyRoleOf(plan: SignaturePlan): 'party_a' | 'party_b' | null {
  const seat = plan.seats.find((s) => s.practitioner);
  const source = seat?.practitioner?.entitySource;
  return source === 'party_a' || source === 'party_b' ? source : null;
}

/** 乙方那一席是不是取自案件的承租人（姓名與 Email）。乙方是執業主體（包租案件的包租業）時不是，取自合約。共同承租人的席位一律取自成員。 */
const primarySeatFromMember = (plan: SignaturePlan): boolean => entityPartyRoleOf(plan) !== 'party_b';

function practitionerSeatOf(plan: SignaturePlan): PlannedSeat | undefined {
  return plan.seats.find((s) => s.practitioner);
}

interface SeatContext {
  /** 評估與取當事人用的合約欄位。乙方不是執業主體時，乙方換成案件目前有效的承租人。 */
  fields: ContractFields;
  partyOf: (role: 'party_a' | 'party_b') => PartyIdentity;
  /** 稱謂用的合約類型，由案件種類決定。 */
  titleType: ContractType;
  partyBSeat: PlannedSeat;
  /** 後幾位承租人的席位，緊接在乙方席位之後。 */
  extra: Array<{ slot: string; lessee: Lessee }>;
}

function seatContext(facts: CertificateSendFacts, plan: SignaturePlan): SeatContext {
  const { contract, kase, lessees } = facts;
  const [primary, ...coLessees] = lessees;
  // 乙方不是執業主體時，乙方是案件目前有效的承租人（點交由他們確認，也由他們簽署）。
  // 乙方是執業主體（包租案件的包租業）時，乙方取自合約：合約送簽前已比對過當事人簽署人與合約欄位一致
  const fields = primarySeatFromMember(plan) ? withParty(contract, 'party_b', { name: primary.name, email: primary.email }) : contract.fields;
  const partyBSeat = plan.seats.find((s) => s.role === 'party_b')!;
  return {
    fields,
    // 簽署的人：執業主體那一方是當事人簽署人，不是公司（#1287）
    partyOf: (role) => signerOf({ contract_type: contract.contract_type, fields }, role),
    titleType: contractTypeForCaseKind(kase.caseKind),
    partyBSeat,
    extra: coLessees.map((lessee, i) => ({ slot: `${partyBSeat.ruleId}${SEAT_SEPARATOR}${i + 2}`, lessee })),
  };
}

function partyLinesOf(seats: readonly CertificatePdfSeat[], titleType: ContractType): string[] {
  return (['party_a', 'party_b'] as const).map((role) => {
    const names = seats.filter((s) => s.role === role).map((s) => blank(s.name));
    return `${signerRoleTitle(role, titleType)}：${names.join('、')}`;
  });
}

/**
 * 草稿預覽用：不做資格檢查，專任管理人員的姓名與執業主體留底線。簽署欄與送簽時的排版相同。
 * 規則表沒有序列（自管案件、委託管理案件）時回 null。
 */
export function previewCertificatePdfInput(facts: CertificateSendFacts): { seats: CertificatePdfSeat[]; partyLines: string[] } | null {
  const route = routeSignatures(facts.routing);
  if (route.kind !== 'sequence' || facts.lessees.length === 0) return null;
  const { plan } = route;
  if (plan.seats.length + facts.lessees.length - 1 > MAX_SIGNATURE_SEATS) return null;
  const { partyOf, titleType, extra } = seatContext(facts, plan);
  const seats = seatsForPdf(plan, titleType, partyOf, {}, extra);
  return { seats, partyLines: partyLinesOf(seats, titleType) };
}

/**
 * 跑送簽前檢查，通過時組出簽署序列、PDF 的簽署欄與簽章紀錄的送簽資料。
 * 沒有指定專任管理人員時用合約上的指派。兩者都沒有時，原因清單列出「尚未指派」。
 */
export async function evaluateCertificateSend(
  facts: CertificateSendFacts,
  input: CertificatePractitionerInput | null,
  resolution: PracticeRegistryResolution,
  at: string,
): Promise<CertificateSendEvaluation> {
  const route = routeSignatures(facts.routing);
  if (route.kind === 'rejected') return { ok: false, reasons: [blockReason('no_rule', route.reason)] };
  if (route.kind === 'not_required') return { ok: false, reasons: [blockReason('not_required', '這個組合不送簽，由雙方確認')] };
  const { plan } = route;

  const lessees = facts.lessees;
  const coLessees = lessees.slice(1);
  // 一頁簽署欄放得下的席位數：出租人、專任管理人員與全部承租人
  if (plan.seats.length + coLessees.length > MAX_SIGNATURE_SEATS) {
    return { ok: false, reasons: [blockReason('too_many_lessees', `承租人最多 ${MAX_SIGNATURE_SEATS - plan.seats.length + 1} 位，目前有 ${lessees.length} 位`)] };
  }

  // 簽署人的姓名會印在證明上、交給簽署服務，簽的人都看得到。來源是完成的合約，沒有的用主辦組織填的（migration 0611）。
  // 上線前就有的共同承租人可能還沒填：不送出姓名空白的簽署人，並指到案件成員補填的地方。
  // 只看真的用成員姓名簽的席位：包租案件的承租人是業者，那一席取自契約與登錄資料，不看成員的姓名
  if ((primarySeatFromMember(plan) ? lessees : coLessees).some((l) => l.name.trim() === '')) {
    return {
      ok: false,
      reasons: [
        {
          ...blockReason('lessee_name_missing', '有承租人或共同承租人還沒有填姓名。姓名會印在點交證明上，請先在案件成員填寫'),
          action: { label: FILL_MEMBER_NAME_LABEL, href: caseMembersHref(facts.certificate.caseId) },
        },
      ],
    };
  }

  const { contract } = facts;
  const { fields, partyOf, titleType, partyBSeat, extra } = seatContext(facts, plan);

  const slot = practitionerSeatOf(plan)!.ruleId;
  const chosen = input ?? facts.contractDefault;
  const assignments = chosen ? [{ slot, entityId: chosen.entityId, practitionerId: chosen.practitionerId, partySignerId: chosen.partySignerId }] : [];

  const evaluation = await evaluateSend(
    { routing: facts.routing, contractType: contract.contract_type, fields, assignments, at },
    resolution,
  );
  // 代辦帳號（MIL-258 資料段二）：簽署人的 email 是保留網域時，線上簽署送不出去。出口是業者記錄點交證明在系統外完成（MIL-254）。
  // 與其他原因一起列出，所以放在 evaluation 的結果之前判斷
  const proxyReasons = hasProxyOwnerEmail([partyOf('party_a').email, partyOf('party_b').email, ...lessees.map((l) => l.email)])
    ? [blockReason(PROXY_OWNER_ONLINE_SIGN_CODE, PROXY_OWNER_ONLINE_SIGN_MESSAGE)]
    : [];
  if (!evaluation.ok) return { ok: false, reasons: [...evaluation.reasons, ...proxyReasons] };
  if (proxyReasons.length > 0) return { ok: false, reasons: proxyReasons };

  const seats = seatsForPdf(plan, titleType, partyOf, evaluation.printed, extra);

  // 簽名框的頁碼要等 PDF 排完才知道（簽署欄一律是最後一頁）。這裡先放在第 0 頁，送簽前用 signersOnPage 換成真正的頁碼
  const signatureFields = certificateSignatureFields(seats, 0);

  const assignees: Record<string, SeatAssignee> = {};
  for (const seat of plan.seats) {
    const person = seat.role === 'practitioner' ? evaluation.assignees[seat.ruleId] : partyOf(seat.role);
    if (!person) continue;
    const identity = evaluation.identities[seat.ruleId];
    assignees[seat.ruleId] = { name: person.name, email: person.email, ...(identity ? { identity } : {}) };
  }
  const planSlots = new Set(plan.seats.map((s) => s.ruleId));
  const built = buildSignerSequence(plan, assignees, signatureFields.filter((f) => f.slot !== undefined && planSlots.has(f.slot)));
  if (!built.ok) {
    return { ok: false, reasons: built.missing.map((ruleId) => blockReason('practitioner_not_assigned', `尚未指派${PRACTITIONER_TITLE}`, ruleId)) };
  }

  // 後幾位承租人緊接在乙方（承租人）的簽署人之後。乙方被執業人員吸收時，緊接在合併後的簽署人之後
  const partyBIndex = seatSignerIndexes(plan, evaluation.merges)[partyBSeat.ruleId];
  const signers: Signer[] = [...built.signers];
  const verify = partyBSeat.verifyMethods;
  signers.splice(
    partyBIndex + 1,
    0,
    ...extra.map(
      ({ slot, lessee }): Signer => ({
        role: 'party_b',
        name: lessee.name,
        email: lessee.email,
        ...(verify ? { verifyMethods: [...verify] } : {}),
        signatureFields: signatureFields.filter((f) => f.slot === slot),
      }),
    ),
  );

  const records = evaluation.records.map((r) => ({
    ...r,
    signerIndex: r.signerIndex > partyBIndex ? r.signerIndex + extra.length : r.signerIndex,
  }));

  const partyLines = partyLinesOf(seats, titleType);

  return { ok: true, plan, signers, seats, signatureFields, records, notices: evaluation.notices, printed: evaluation.printed, partyLines };
}

/**
 * 簽署欄的席位，依簽署順序。當事人印稱謂、姓名與 Email。專任管理人員印姓名、法定稱謂與執業主體，不印證號。
 * 承租人的後幾位（extra）緊接在乙方之後。
 */
function seatsForPdf(
  plan: SignaturePlan,
  titleType: ContractType,
  partyOf: (role: 'party_a' | 'party_b') => PartyIdentity,
  printed: Record<string, PrintedPractitioner>,
  extra: Array<{ slot: string; lessee: Lessee }>,
): CertificatePdfSeat[] {
  const seats: CertificatePdfSeat[] = [];
  for (const seat of plan.seats) {
    if (seat.role === 'practitioner') {
      const p = printed[seat.ruleId];
      const title = p?.title ? `（${p.title}）` : '';
      seats.push({ slot: seat.ruleId, role: 'practitioner', lines: [`${PRACTITIONER_TITLE}：${blank(p?.name)}${title}`, `執業主體：${blank(p?.entityName)}`] });
      continue;
    }
    const person = partyOf(seat.role);
    const title = signerRoleTitle(seat.role, titleType);
    seats.push({ slot: seat.ruleId, role: seat.role, name: person.name, lines: [`${title}：${blank(person.name)}`, `Email：${blank(person.email)}`] });
    if (seat.role === 'party_b') {
      for (const e of extra) {
        seats.push({ slot: e.slot, role: 'party_b', name: e.lessee.name, lines: [`${title}：${blank(e.lessee.name)}`, `Email：${blank(e.lessee.email)}`] });
      }
    }
  }
  return seats;
}

/** PDF 排完之後，把簽署人身上的簽名框換到真正的簽署欄頁碼（最後一頁）。 */
export function signersOnPage(signers: readonly Signer[], signaturePage: number): Signer[] {
  return signers.map((s) => ({ ...s, signatureFields: s.signatureFields.map((f) => ({ ...f, page: signaturePage })) }));
}
