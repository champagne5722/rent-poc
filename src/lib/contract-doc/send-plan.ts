import type { MandateItem } from '../mandate-schedule';
import type { ContractSendCheck, SendCheckReason } from '../contracts/send-check';
import { evaluateRouting } from '../signature-routing';
import type { Contract } from '../types';
import { annexKindOfBlocker, blockerAnchor, PRACTITIONER_ANCHOR, REVIEW_ANCHOR, SIGNATURE_ANCHOR, type DraftSpecOptions } from '../contract-draft/spec';
import { fieldNames } from './party-names';

// 草稿的送簽前判斷（#945、#1116）：還差哪些項目，與送簽確認視窗要列的簽署順序。純函式，沒有 I/O。
// 還差的項目就是送簽前檢查（lib/contracts/send-check）列出的原因，和送簽 API 是同一份判斷：
// 畫面說「可以送簽」的草稿不會被送簽 API 擋下，被擋下的原因也都已經列在這裡（含出租權源、執業人員、不動產說明書、期間重疊）。
// 這裡只把原因換成給使用者看的一條一條，並決定每一條連到哪裡（有對應位置的才連）。
// 簽署順序依規則表（evaluateRouting）；執業人員的姓名由送簽時的指派決定，草稿階段不寫姓名。

export interface DraftSendSigner {
  order: number;
  /** 法定稱謂，例如承租人、出租人。 */
  role: string;
  /** 當事人的姓名；還沒有、或由送簽時指派的人（執業人員）是 null。 */
  name: string | null;
}

export interface DraftSendPlan {
  /** 送簽前還差的項目，一項一條，寫給使用者看。空陣列是可以送簽。 */
  blockers: string[];
  /** 每個缺項的連結（#949、#1116），和 blockers 一一對應：欄位、簽署區域與審閱期連到草稿續編頁的錨點，包租附件的缺項連到附件頁，出租權源連到物件頁，不動產說明書與附件二連到案件頁，要改送或先撤回的另一份合約連到那一份；沒有去處是 null。 */
  links?: (string | null)[];
  /** 每個連結的文字，和 links 一一對應（例如「繼續編輯」「查看物件」）。沒有連結是 null。 */
  linkLabels?: (string | null)[];
  /** 沒有連結的缺項寫明要找誰處理（#1167），和 blockers 一一對應。有連結、或說明已寫明找誰時是 null。 */
  owners?: (string | null)[];
  /** 送簽後的簽署順序。規則表算不出來時是空陣列（原因列在 blockers）。 */
  signers: DraftSendSigner[];
  /** 草稿選的簽署方式（#951）。送簽按鈕與確認視窗用它；null 是還沒選，這時缺項有「選簽署方式」，不會有送簽按鈕（#1137）。 */
  method: 'online' | 'paper' | null;
}

export interface DraftSendPlanInput {
  contract: Contract;
  /** 委託管理合約的標的清單；其他合約是 null。欄位缺漏的錨點要用。 */
  mandateItems: readonly MandateItem[] | null;
  /** 送簽前檢查的結果（lib/contracts/send-check，#1116），由伺服器端的載入函式算好傳入。 */
  check: Pick<ContractSendCheck, 'reasons' | 'caseId'>;
}

/** 連結的文字。 */
export const BLOCKER_LINK_LABELS = { edit: '繼續編輯', property: '查看物件', case: '前往案件', contract: '前往那一份合約' } as const;

/** 出租權源與物件核對的原因：補件在物件頁。 */
const PROPERTY_CODES: readonly string[] = [
  'no_primary_authority',
  'primary_authority_pending',
  'primary_authority_failed',
  'primary_authority_lapsed',
  'missing_documents',
  'upstream_not_verified',
  'lessor_not_verified_practice_entity',
  'property_not_verified',
];

/** 沒有去處的原因碼，要找誰處理。null 是說明已寫明（委託人自己填）。沒列在這裡的原因碼（含之後新增的，例如 #1120 的電子通知同意）用 DEFAULT_OWNER。 */
const PRACTITIONER_OWNER = '執業人員或所屬組織的管理者';
const DEFAULT_OWNER = '平台營運人員';
const OWNERS: Record<string, string | null> = {
  mandator_contact_required: null,
  credential_not_signable: PRACTITIONER_OWNER,
  certificate_missing: PRACTITIONER_OWNER,
  certificate_kind_not_allowed: PRACTITIONER_OWNER,
  not_full_time: PRACTITIONER_OWNER,
  employment_entity_mismatch: PRACTITIONER_OWNER,
  email_not_from_account: PRACTITIONER_OWNER,
  duplicate_email: PRACTITIONER_OWNER,
  co_owner_consent_below_threshold: '屋主與共有人',
  co_owner_consent_signer_not_on_roster: '屋主與共有人',
  // 屋主的契約姓名（#1286）：訊息已依情況寫明誰能處理（屋主送件、平台營運人員、業者分開建立案件）
  owner_name_missing: null,
  owner_name_masked: null,
  owner_name_mismatch: null,
  // 案件沒有目前的合約（#1276）：說明已寫明要從哪裡複製新草稿
  not_current_contract: null,
};

/** 缺指派或指派對不上的原因：業者在草稿的執業人員簽章區重選就能補（#1282）。證書、任職等資格問題不在這裡。 */
const ASSIGNMENT_CODES: readonly string[] = ['practitioner_not_assigned', 'entity_not_selected', 'practitioner_not_found', 'party_signer_not_assigned', 'party_signer_mismatch'];

export type BlockerLink = { href: string; label: string } | null;

/** 沒有連結時要找誰處理。有連結的項目不呼叫它。 */
export function blockerOwnerOf(reason: Pick<SendCheckReason, 'code'>): string | null {
  return Object.hasOwn(OWNERS, reason.code) ? OWNERS[reason.code] : DEFAULT_OWNER;
}

/** 一項原因連到哪裡。草稿續編頁與文件頁、案件詳情共用。 */
export function blockerLinkOf(contract: Contract, mandateItems: readonly MandateItem[] | null, caseId: string | null, reason: SendCheckReason, options: DraftSpecOptions = {}): BlockerLink {
  return linkOf(contract, mandateItems, caseId, reason, options);
}

function linkOf(contract: Contract, mandateItems: readonly MandateItem[] | null, caseId: string | null, reason: SendCheckReason, options: DraftSpecOptions): BlockerLink {
  const base = `/contracts/${encodeURIComponent(contract.id)}`;
  const edit = (anchor: string | null): BlockerLink => ({ href: `${base}/edit${anchor ? `#${anchor}` : ''}`, label: BLOCKER_LINK_LABELS.edit });
  // 欄位形狀壞掉時（不是這份合約類型的欄位）算不出錨點，連到續編頁頂端
  const anchorOf = (label: string): string | null => {
    try {
      return blockerAnchor(contract, mandateItems, label, options);
    } catch {
      return null;
    }
  };
  switch (reason.code) {
    case 'fields_missing': {
      const label = reason.field ?? '';
      const annex = contract.contract_type === 'master_lease' ? annexKindOfBlocker(label) : null;
      if (annex) return { href: `${base}/attachments/${annex}`, label: BLOCKER_LINK_LABELS.edit };
      return edit(anchorOf(label));
    }
    // 簽署方式的選擇在續編頁的簽署區
    case 'signing_method_required':
    case 'signature_field_missing':
    case 'status_annex_signature_missing':
    case 'signature_field_off_page':
    case 'signature_field_unknown_seat':
    case 'signature_page_field_missing':
      return edit(SIGNATURE_ANCHOR);
    case 'review_not_delivered':
    case 'review_period_open':
      return edit(REVIEW_ANCHOR);
    case 'term_overlap':
      return edit(anchorOf(contract.contract_type === 'management' || contract.contract_type === 'letting_mandate' ? '委託期間起日' : '租期起日'));
    // 代辦帳號不能線上簽署：在續編頁的簽署區改成紙本
    case 'proxy_owner_online_sign_unavailable':
      return edit(SIGNATURE_ANCHOR);
    // 同一件案件的另一份合約（#1276）：要改送的、先撤回的，或已簽完的那一份
    case 'not_current_contract':
    case 'other_contract_open':
      return reason.contractId ? { href: `/contracts/${encodeURIComponent(reason.contractId)}`, label: BLOCKER_LINK_LABELS.contract } : null;
    // 出租人離開組織（#1783）：要重建時，放棄案件在案件頁
    case 'lessor_left':
    case 'disclosure_required':
    case 'consent_not_sendable':
      return caseId ? { href: `/cases/${encodeURIComponent(caseId)}`, label: BLOCKER_LINK_LABELS.case } : null;
    default:
      if (ASSIGNMENT_CODES.includes(reason.code)) return edit(PRACTITIONER_ANCHOR);
      if (PROPERTY_CODES.includes(reason.code) && contract.property_id) return { href: `/properties/${encodeURIComponent(contract.property_id)}`, label: BLOCKER_LINK_LABELS.property };
      // 委託人的聯絡資料由委託人自己填、執業人員的資格（證書、任職）、共有人同意、包租效期、範本審閱等，畫面上沒有業者能補的位置
      return null;
  }
}

/** 簽署順序。規則表算不出來時是空陣列（原因由送簽前檢查列出）。 */
function signersOf(contract: Contract): DraftSendSigner[] {
  let names: [string, string];
  try {
    names = fieldNames(contract);
  } catch {
    names = ['', ''];
  }
  const routing = evaluateRouting(contract.fields.routing, contract.contract_type);
  if (!routing.ok) return [];
  const nameOf = (role: string): string | null => {
    const raw = role === 'party_a' ? names[0] : role === 'party_b' ? names[1] : '';
    return raw?.trim() ? raw.trim() : null;
  };
  return routing.seats.map((seat, index) => ({ order: index + 1, role: seat.fullLabel, name: nameOf(seat.role) }));
}

/** 不是草稿回 null：送簽之後的合約不再有送簽前判斷。 */
export function draftSendPlan({ contract, mandateItems, check }: DraftSendPlanInput): DraftSendPlan | null {
  if (contract.status !== 'draft') return null;
  const signers = signersOf(contract);
  const links = check.reasons.map((reason) => linkOf(contract, mandateItems, check.caseId, reason, {}));
  return {
    blockers: check.reasons.map((r) => r.message),
    links: links.map((l) => l?.href ?? null),
    linkLabels: links.map((l) => l?.label ?? null),
    owners: check.reasons.map((r, i) => (links[i] ? null : blockerOwnerOf(r))),
    signers,
    method: contract.signing_method ?? null,
  };
}
