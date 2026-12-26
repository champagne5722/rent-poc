import { BUSINESS_DEFINITIONS, type CaseKind, type CaseState } from '../case-model';
import { caseNameOf } from '../case-detail/derive';
import type { CopyContractConflictCode } from '../case-store/current-contract';
import { hasAnnexPages } from '../contract-annex/from-contract';
import { ANNEX_LINKS } from '../contract-annex/view';
import { contractEventEntries } from '../contract-detail';
import { documentNameOfBound } from '../contract-clauses';
import { contractEquipmentAnnex, formatEquipmentItem } from '../equipment';
import { MANDATE_SCOPE_LABELS, type MandateItem } from '../mandate-schedule';
import { shortUlid } from '../pg/ulid';
import { isCalendarDate, taipeiDateOf } from '../review-period';
import { contractDatePrintOf } from '../master-lease-annex/contract-date';
import { signingMethodOf } from '../contracts/signing-method';
import { buildSigningSteps, type SigningProgressInput } from '../signing-steps';
import { contractStatusLabel, statusPresentation } from '../status-presentation';
import type { ListingStatus } from '../listings/repository';
import type { Contract, ContractEvent, EquipmentAnnexSnapshot, LeaseTermsFields, ManagementContractFields, LettingMandateContractFields } from '../types';
import { visibleDocActionKeys } from './actions';
import { fieldNames } from './party-names';
import type { ContractSendCheck } from '../contracts/send-check';
import { draftSendPlan } from './send-plan';
import { boundTemplateOf, unreviewedNotice } from '../template-registry';
import type { ContractDocParty, ContractDocSigner, ContractDocView, SignStatus } from './view';
import { TERMINAL_CASE_STATES } from '../access/actions/rules';
import { isCopyClosed } from './permissions';

// 文件頁的推導（#914）：資料庫的合約、案件、成員、簽署任務與歷程，換成畫面要的形狀（view.ts）。
// 純函式，沒有 I/O，不讀時鐘。載入在 load.ts。
//
// 和示範資料的對映（#875 結案留言列的 11 處）。示範資料已在 #986 刪除，「示範資料」的說明只當歷史對照：
//   1 網址的 id            示範資料是案件代號；資料庫是 org.contracts.id（ULID）
//   2 文件名               合約類型加範本版本（documentNameOfBound），舊範本維持舊名
//   3 文件狀態             示範資料用文件項目的狀態；資料庫用合約狀態（草稿、待某方簽、已完成、已拒簽、已撤回）
//   4 當事人稱謂           由案件成員的關係（case_members.relation）決定，名稱取成員；還沒有成員時用合約欄位的姓名
//   5 簽署人角色           資料庫是 party_a、party_b、practitioner，畫面用這種合約的法定稱謂
//   6 簽署狀態             資料庫是 pending、signed、declined；畫面多一個「輪到誰」，由簽署順序推導
//   7 簽署日               簽署任務的 signed_at（UTC 時間），畫面寫台北日期
//   8 下一步               示範資料看文件項目；資料庫看合約狀態與簽署進度
//   9 設備提供者           設備附件的 provider（host、owner）；動產沒有顯示編碼，畫面寫動產 ID 的末 6 碼
//  10 歷程事件             資料庫是 contract_events 的 type 與 actor，畫面寫事件名稱，拒簽附原因
//  11 關聯文件             案件底下的其他簽署文件（org.documents）；刊登由詢問擬約時記下的合約編號找（org.listing_inquiries.contract_id），畫面連到前台的刊登頁；
//                         示範資料的「現況確認書」還沒有寫入入口，這裡是 null

export interface ContractDocCase {
  id: string;
  title: string;
  caseKind: CaseKind;
  state: CaseState;
}

/** 簽署模組的簽署進度，只用到這幾欄。簽署模組回傳的 `SigningProgress` 符合。 */
export interface ContractDocProgress {
  status?: SigningProgressInput['status'];
  signers: ReadonlyArray<SigningProgressInput['signers'][number] & { signedAt?: string | null; email: string }>;
}

export interface ContractDocInput {
  contract: Contract;
  caseRecord: ContractDocCase;
  /** 主辦組織的名稱。 */
  hostName: string;
  /** 還有效的案件成員。 */
  members: readonly { relation: string; displayName: string }[];
  events: readonly ContractEvent[];
  /** 簽署任務的進度。沒有送簽時是 null。 */
  progress: ContractDocProgress | null;
  /** 委託標的清單，只有委託管理合約有。 */
  mandateItems: readonly MandateItem[] | null;
  /** 這份合約是從哪一筆刊登的詢問擬出來的。沒有時是 null。 */
  listing: { id: string; status: ListingStatus } | null;
  /** 案件底下的其他簽署文件（附件二、不動產說明書）。 */
  documents: readonly { type: 'sublease_consent' | 'property_disclosure'; status: 'draft' | 'signing' | 'completed' | 'declined' | 'voided' }[];
  /** 從這份合約複製出來的新草稿（衍生關聯，只有撤回後複製才記）。 */
  derivedContracts?: readonly { id: string; status: Contract['status'] }[];
  /** 登入者能不能寫這份合約（#941）。決定操作區出現哪些操作。 */
  canWrite: boolean;
  /** 登入者能不能撤回（contract.void）。委託結束之後不能寫，但仍然能撤回（#1668）。 */
  canVoid: boolean;
  /** 登入者能不能重寄簽署通知與取得簽署連結（contract.resend 與 contract.sign_link）。決定這兩個操作與簽署人 email 是否下發。 */
  canSign: boolean;
  /** 登入者能不能補抓簽署文件（contract.refetch_files）。沒給時視為不能（#942）。 */
  canRefetch?: boolean;
  /** 已完成的合約，簽署服務商保存的檔案有缺。載入時才查，沒給時視為沒有缺（#942）。 */
  filesMissing?: boolean;
  /**
   * 送簽前檢查的結果（#1116，lib/contracts/send-check）：和送簽 API 同一份判斷，由載入函式在伺服器端算好傳入。
   * 只有能寫的草稿才算；沒給時不做送簽前判斷（沒有寫入權限的檢視不需要），不會出現送簽。
   */
  sendCheck?: Pick<ContractSendCheck, 'reasons' | 'caseId'> | null;
  /** 不能從這份合約複製新草稿的原因（#1276）。只有已撤回與已拒簽的合約才查；能複製時是 null。 */
  copyConflict?: CopyContractConflictCode | null;
}

const money = (n: number) => `NT$ ${n.toLocaleString('en-US')}`;
const range = (from: string | null | undefined, to: string | null | undefined) => (from && to ? `${from} 至 ${to}` : null);

const SIGN_STATUS_LABEL: Record<SignStatus, string> = { signed: '已簽署', current: '輪到簽署', waiting: '等待前面的人', declined: '已拒簽' };

const DOCUMENT_TITLE = { sublease_consent: '轉租同意確認書（附件二）', property_disclosure: '不動產說明書' } as const;
const DOCUMENT_STATUS_LABEL = { draft: '草稿', signing: '簽署中', completed: '已完成', declined: '已拒簽', voided: '已撤回' } as const;

/** 主辦組織在這種案件裡站的那一方。租賃案件的出租人可能是個人屋主，不一定是主辦組織。 */
const HOST_RELATION: Partial<Record<CaseKind, string>> = {
  management: 'mandatary',
  letting_mandate: 'mandatary',
  master_lease: 'lessee',
  sublease: 'lessor',
};

/**
 * 屋主在這種案件裡站的那一方（#1286）。名稱取自合約欄位：平台帶入的核對過的姓名，和契約本文、簽署人相同。
 * 不取案件成員的顯示名稱：那是帳號的名稱，預設是 Email 的前段。
 */
const OWNER_RELATION: Partial<Record<CaseKind, string>> = {
  lease: 'lessor',
  master_lease: 'lessor',
  management: 'mandator',
  letting_mandate: 'mandator',
};

function partiesOf(input: ContractDocInput): ContractDocParty[] {
  const { contract, caseRecord, members, hostName } = input;
  const seats = BUSINESS_DEFINITIONS[caseRecord.caseKind].seats.filter((s) => s.step === 'parties');
  const names = fieldNames(contract);
  return seats.map((seat, index) => {
    const relations = seat.relation === 'lessee' ? ['lessee', 'co_lessee'] : [seat.relation];
    const fromMembers = members.filter((m) => relations.includes(m.relation)).map((m) => m.displayName);
    const own = HOST_RELATION[caseRecord.caseKind] === seat.relation;
    const fromFields = names[index]?.trim() ? [names[index].trim()] : [];
    if (own) return { relation: seat.relation, title: seat.title, names: [hostName], note: null };
    if (OWNER_RELATION[caseRecord.caseKind] === seat.relation && fromFields.length > 0) return { relation: seat.relation, title: seat.title, names: fromFields, note: null };
    return { relation: seat.relation, title: seat.title, names: fromMembers.length > 0 ? fromMembers : fromFields, note: null };
  });
}

function signersOf(input: ContractDocInput): ContractDocSigner[] {
  const { contract, progress } = input;
  if (contract.status === 'draft') return [];
  // 送簽之後讀不到簽署任務（沒有回填的舊合約）時，照舊版合約詳情：不帶進度，走簽署順序表。
  const { steps } = buildSigningSteps({ status: contract.status, progress: progress && progress.signers.length > 0 ? progress : undefined, contractType: contract.contract_type });
  return steps.map((step, index) => {
    const signedAt = progress?.signers[index]?.signedAt ?? null;
    const status: SignStatus = step.state;
    return {
      order: index + 1,
      role: step.fullLabel,
      name: step.name ?? '',
      note: null,
      status,
      statusLabel: SIGN_STATUS_LABEL[status],
      signedOn: status === 'signed' && signedAt ? taipeiDateOf(new Date(signedAt)) : null,
    };
  });
}

/** 目前簽署人：簽署任務進行中的第一位待簽方，和簽署模組的 currentSignerOf 同一個判斷。 */
function currentSignerOf(input: ContractDocInput): { name: string; email: string } | null {
  const { progress } = input;
  if (!progress || (progress.status ?? 'in_progress') !== 'in_progress') return null;
  const next = progress.signers.find((s) => s.status === 'pending');
  return next ? { name: next.name, email: next.email } : null;
}

/** 已撤回或已拒簽的舊合約不能複製時，說明案件的另一份合約在哪一步（#1276）。 */
const OTHER_CONTRACT: Record<CopyContractConflictCode, string> = {
  contract_sending: '案件的另一份合約正在送簽',
  contract_in_signing: '案件的另一份合約正在簽署中',
  contract_completed: '案件的另一份合約已簽署完成',
};

function nextStepOf(input: ContractDocInput, signing: ContractDocSigner[]): ContractDocView['nextStep'] {
  const { contract, hostName } = input;
  switch (contract.status) {
    case 'draft':
      return { headline: '草稿，還沒送簽', owner: hostName, tone: 'neutral' };
    case 'completed':
      return { headline: '已完成，所有簽署人都已簽署', owner: null, tone: 'success' };
    case 'voided':
      if (input.copyConflict) return { headline: `已撤回，${OTHER_CONTRACT[input.copyConflict]}`, owner: null, tone: 'neutral' };
      // 委託已經結束，或案件已放棄、已結束：不能複製，不叫人複製（#1675）
      if (isCopyClosed(input) || TERMINAL_CASE_STATES.includes(input.caseRecord.state)) return { headline: '已撤回', owner: null, tone: 'neutral' };
      return { headline: '已撤回，要修改請複製為新草稿', owner: hostName, tone: 'warning' };
    case 'declined': {
      const declined = signing.find((s) => s.status === 'declined');
      const who = declined?.role ?? '簽署人';
      if (input.copyConflict) return { headline: `${who}已拒簽，${OTHER_CONTRACT[input.copyConflict]}`, owner: null, tone: 'neutral' };
      return { headline: `${who}已拒簽${contract.declined_reason ? `：${contract.declined_reason}` : ''}`, owner: hostName, tone: 'error' };
    }
    default: {
      const current = signing.find((s) => s.status === 'current');
      if (current) return { headline: `等${current.role}簽署`, owner: current.name || null, tone: 'progress' };
      return { headline: contractStatusLabel(contract.status, contract.contract_type), owner: hostName, tone: 'progress' };
    }
  }
}

function termsOf(input: ContractDocInput): { label: string; value: string }[] {
  const { contract } = input;
  const out: { label: string; value: string | null }[] = [];
  switch (contract.contract_type) {
    case 'lease':
    case 'master_lease':
    case 'sublease': {
      const f = contract.fields as LeaseTermsFields;
      out.push({ label: '月租金', value: f.rent == null ? null : money(f.rent) }, { label: '押金', value: f.deposit == null ? null : money(f.deposit) }, { label: '租期', value: range(f.startDate, f.endDate) });
      break;
    }
    case 'management': {
      const f = contract.fields as ManagementContractFields;
      const fee = f.feeValue == null ? null : f.feeMode === 'rent_percentage' ? `租金的 ${f.feeValue}%` : money(f.feeValue);
      out.push({ label: '管理費', value: fee }, { label: '委託期間', value: range(f.termStart, f.termEnd) });
      break;
    }
    case 'letting_mandate': {
      const f = contract.fields as LettingMandateContractFields;
      out.push({ label: '委託租金', value: f.rent == null ? null : money(f.rent) }, { label: '委託期間', value: range(f.termStart, f.termEnd) });
      break;
    }
  }
  return out.filter((x): x is { label: string; value: string } => x.value !== null);
}

/** 簽署人是不是這一方：本人，或兼任這一方的執業人員（ADR-0018 決議 9）。 */
const signsAs = (signer: ContractDocProgress['signers'][number], role: 'party_a' | 'party_b') => signer.role === role || (signer.concurrentRoles ?? []).includes(role);

/**
 * 包租契約書簽完之後的簽約日（#1315）。和契約書印的同一個規則（master-lease-annex/contract-date.ts）：
 * 線上是租賃雙方都完成電子簽署的那一天：只看出租人與包租業（兼任這一方的執業人員算這一方），其他執業人員的簽署不算；紙本與範本 v4 是立約日。
 */
function masterLeaseContractDateOf({ contract, progress }: ContractDocInput): string | null {
  if (contract.contract_type !== 'master_lease' || contract.status !== 'completed') return null;
  const fields = contract.fields;
  const print = contractDatePrintOf(fields, signingMethodOf(contract));
  if (!print) return isCalendarDate(fields.contractDate) ? fields.contractDate : null;
  if (print.kind === 'date') return print.date;
  if (print.kind === 'undecided') return null;
  // 一方有幾位簽署人（例如共有人）時，要等這一方的每一位都簽完
  const days: string[] = [];
  for (const role of ['party_a', 'party_b'] as const) {
    const signers = progress?.signers.filter((s) => signsAs(s, role)) ?? [];
    if (signers.length === 0) return null;
    for (const signer of signers) {
      if (signer.status !== 'signed' || !signer.signedAt) return null;
      days.push(taipeiDateOf(new Date(signer.signedAt)));
    }
  }
  return days.sort().at(-1) ?? null;
}

export function contractDocOf(input: ContractDocInput): ContractDocView {
  const { contract, caseRecord, hostName } = input;
  const statusLabel = contractStatusLabel(contract.status, contract.contract_type);
  const signing = signersOf(input);
  const caseName = caseNameOf(caseRecord.caseKind);
  // 目前簽署人只認簽署任務。沒有簽署任務的舊合約，簽署序列由合約狀態推出來，但沒有人能重寄或取得連結
  const currentSigner = currentSignerOf(input);
  // 送簽前判斷只給有寫入權限的草稿：簽署人姓名與缺項不給唯讀的人，送簽按鈕也只在判斷通過時出現
  const sendPlan = input.canWrite && input.sendCheck ? draftSendPlan({ contract, mandateItems: input.mandateItems, check: input.sendCheck }) : null;
  const actions = visibleDocActionKeys(contract.status, {
    canWrite: input.canWrite,
    canVoid: input.canVoid,
    canSign: input.canSign,
    hasCurrentSigner: currentSigner !== null,
    paper: contract.signing_method === 'paper',
    canRefetch: input.canRefetch,
    filesMissing: input.filesMissing,
    sendable: sendPlan !== null && sendPlan.blockers.length === 0,
    copyable: !input.copyConflict,
  });
  const annex = contractEquipmentAnnex(contract.fields as EquipmentAnnexSnapshot);
  const contractDate = masterLeaseContractDateOf(input);
  return {
    id: contract.id,
    caseId: caseRecord.id,
    caseTitle: caseRecord.title,
    caseKind: caseRecord.caseKind,
    caseName,
    documentName: documentNameOfBound(contract.contract_type, contract.fields),
    statusLabel,
    host: hostName,
    nextStep: nextStepOf(input, signing),
    parties: partiesOf(input),
    signing,
    facts: [
      { label: '狀態', value: statusLabel },
      { label: '案件種類', value: `${caseName}（${statusPresentation('case', caseRecord.state).label}）` },
      { label: '主辦', value: hostName },
      ...termsOf(input),
      ...(contractDate ? [{ label: '簽約日', value: contractDate }] : []),
    ],
    equipment:
      annex.length === 0
        ? null
        : annex.map((row) => ({
            movableId: shortUlid(row.movableId),
            kind: row.name,
            name: formatEquipmentItem(row),
            provider: row.provider,
            providerLabel: row.provider === 'owner' ? '產權擁有方' : `主辦組織：${hostName}`,
          })),
    // 所有合約類型：綁定的範本沒經法務審閱就顯示（查不到範本視為未審閱），和 PDF 同一個函式
    legalNotice: unreviewedNotice(boundTemplateOf(contract.contract_type, contract.fields)),
    attachments: hasAnnexPages(contract) ? ANNEX_LINKS.map((link) => ({ ...link })) : null,
    targets: input.mandateItems ? input.mandateItems.map((item) => ({ unit: item.propertyName, scope: item.scopes.map((s) => MANDATE_SCOPE_LABELS[s]) })) : null,
    conditionReport: null,
    listing: input.listing ? `${statusPresentation('listing', input.listing.status).label}` : null,
    listingId: input.listing?.id ?? null,
    listingPublished: input.listing?.status === 'published',
    derivedFrom: contract.derived_from ? `撤回後複製而來，前一份合約編號 ${shortUlid(contract.derived_from)}` : null,
    linkedDocuments: input.documents.map((d) => ({ title: DOCUMENT_TITLE[d.type], statusLabel: DOCUMENT_STATUS_LABEL[d.status] })),
    derivedFromId: contract.derived_from,
    derivedContracts: (input.derivedContracts ?? []).map((c) => ({ id: c.id, statusLabel: contractStatusLabel(c.status, contract.contract_type) })),
    history: contractEventEntries([...input.events], contract.contract_type).map((entry) => ({
      on: entry.time.slice(0, 10),
      time: entry.time.slice(11),
      label: entry.label,
      actor: entry.actorLabel,
      note: entry.note,
    })),
    paper: contract.signing_method === 'paper' && contract.status !== 'draft',
    actions,
    copyClosed: isCopyClosed(input),
    sendPlan,
    currentSigner: actions.includes('resend') || actions.includes('sign_link') ? currentSigner : null,
    signingRecord: contract.status === 'completed' ? { downloadable: true, label: '簽署已完成，簽署紀錄檔在合約詳情下載' } : { downloadable: false, label: '簽署完成後才有簽署紀錄檔' },
    contractDate,
  };
}
