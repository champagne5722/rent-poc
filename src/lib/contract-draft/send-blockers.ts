import { blockerLinkOf, blockerOwnerOf } from '../contract-doc/send-plan';
import { signatureBoxBlockers } from '../contract-doc/signature-blockers';
import { missingFieldsForSendOf } from '../contract-types';
import { CONTRACT_DATE_REQUIRED_MESSAGE, requiresContractDate } from '../master-lease-annex/contract-date';
import type { SendCheckReason } from '../contracts/send-check';
import { SIGNING_METHOD_TEXT } from '../labels/paper-signing-labels';
import type { MandateItem } from '../mandate-schedule';
import { MANDATOR_PENDING_LABELS, mandatorPendingMessage } from '../management-notice-fields';
import type { PdfPageMap } from '../pdf-layout';
import { reviewPeriodSendReasons } from '../send-preconditions';
import { reviewMissingItem } from './review-field';
import type { Contract } from '../types';
import { REVIEW_ANCHOR, SIGNATURE_ANCHOR, type TenantLock } from './spec';
import { tenantEmailUnsaved } from './values';

// 草稿續編頁的「送簽前還差」（#1167）。清單由兩份來源合併：
// 1. 送簽前檢查（lib/contracts/send-check，GET /api/contracts/[id]/send-check）：和送簽 API 同一份判斷，含出租權源、執業人員、不動產說明書、期間重疊。
// 2. 畫面即時算的缺項（欄位、簽名框、審閱期）：用送簽 API 的同一組檢查函式，讓使用者邊填邊看到變化；檢查要存檔後才重新讀。
// 原因相同時以送簽前檢查為準，不重複列。檢查是改選簽署方式之前的結果時，不屬於目前選擇的項目不列（#1137）。畫面只有在送簽前檢查「已是最新、可以送簽」而且沒有任何缺項時才說可以送簽。
// 純函式，沒有 I/O。

export interface DraftBlockerItem {
  /** 比對用：欄位缺項以欄位名稱，簽名框、附件頁簽名框、審閱期各算一類，其餘以代碼加說明。 */
  key: string;
  code: string;
  text: string;
  /** 同頁的連結只有錨點（#...），其他頁是完整路徑；沒有去處是 null。 */
  href: string | null;
  linkLabel: string | null;
  /** 沒有去處時，要找誰處理。 */
  owner: string | null;
}

export interface DraftBlockerList {
  items: DraftBlockerItem[];
  /** 要標在欄位旁的錨點（欄位缺項與審閱期）。 */
  anchors: Set<string>;
}

const REVIEW_CODES: readonly string[] = ['review_not_delivered', 'review_period_open'];

/**
 * 只屬於一種簽署方式的原因碼。剛改選、檢查還沒更新時（檢查用的方式和目前的選擇不同），用它去掉不屬於目前選擇的項目；
 * 方式相同時不過濾，照檢查說的列。檢查本身不看這兩份清單，所以 send-blockers.method-codes.test.ts 用實際的檢查對照，兩邊不一致測試會失敗。
 */
export const ONLINE_ONLY_CODES: readonly string[] = [
  'signature_field_missing',
  'status_annex_signature_missing',
  // 存著的簽名框落在不存在的頁上、或簽署人不是這份合約的席位（#1521）
  'signature_field_off_page',
  'signature_field_unknown_seat',
  // 簽署頁上沒有這個席位的簽名框（#1492）
  'signature_page_field_missing',
  'proxy_owner_online_sign_unavailable',
  ...REVIEW_CODES,
];
export const PAPER_ONLY_CODES: readonly string[] = ['paper_not_supported', 'paper_no_counterparty'];

function appliesToMethod(code: string, method: 'online' | 'paper' | null): boolean {
  if (code === 'signing_method_required') return method === null;
  if (ONLINE_ONLY_CODES.includes(code)) return method === 'online';
  if (PAPER_ONLY_CODES.includes(code)) return method === 'paper';
  return true;
}

/** 簽名框與審閱期：兩份來源的說明文字寫法不同，所以檢查只要列了這一類，畫面算的同類項目就整類不列（每個席位各一項，不互相吞掉）。 */
function categoryOf(reason: SendCheckReason): string | null {
  if (reason.code === 'signature_field_missing') return 'signature';
  if (reason.code === 'status_annex_signature_missing') return 'annex-signature';
  if (REVIEW_CODES.includes(reason.code)) return 'review';
  return null;
}

/** 兩份來源的同一件事要得到同一個 key。簽名框的說明文字兩邊寫法不同，所以以類別比對。 */
function keyOf(reason: SendCheckReason): string {
  if ((reason.code === 'fields_missing' || reason.code === 'mandator_contact_required') && reason.field) return `field:${reason.field}`;
  if (reason.code === 'signature_field_missing') return `signature:${reason.message}`;
  if (reason.code === 'status_annex_signature_missing') return `annex-signature:${reason.message}`;
  if (REVIEW_CODES.includes(reason.code)) return `review`;
  return `${reason.code}:${reason.message}`;
}

/**
 * 承租人 Email 格式不對時，存檔會把這一欄存成空白（draftPayload）。畫面即時算的缺項也當它是空白，
 * 這段期間不會出現「可以送簽」，包括送簽前檢查結果還沒更新的空檔（#1281）。
 */
function withHeldEmailBlank(contract: Contract): Contract {
  if (contract.contract_type !== 'lease' && contract.contract_type !== 'sublease') return contract;
  const fields = contract.fields as unknown as Record<string, unknown>;
  return tenantEmailUnsaved(fields) ? ({ ...contract, fields: { ...fields, tenantEmail: '' } } as unknown as Contract) : contract;
}

export interface LocalDraftInput {
  /** 畫面目前的合約（欄位、簽名框、審閱交付日、簽署方式都是畫面上的值）。 */
  contract: Contract;
  mandateItems: readonly MandateItem[] | null;
  /** null 是還沒選（#1137）：第一項列「選簽署方式」，不列只屬於線上的簽名框與審閱期。 */
  method: 'online' | 'paper' | null;
  pages: Pick<PdfPageMap, 'statusAnnexPage'> | null | undefined;
  now: Date;
}

/** 畫面即時算的缺項，換成送簽前檢查的原因形狀。用送簽 API 的同一組檢查函式，不另寫條件。 */
export function localDraftReasons({ contract, mandateItems, method, pages, now }: LocalDraftInput): SendCheckReason[] {
  let labels: string[] = [];
  try {
    labels = missingFieldsForSendOf(withHeldEmailBlank(contract), mandateItems ? { mandateItems: [...mandateItems] } : undefined);
  } catch {
    labels = [];
  }
  const reasons: SendCheckReason[] = method === null ? [{ code: 'signing_method_required', message: SIGNING_METHOD_TEXT.required }] : [];
  // 委託人本人才能處理的缺項（聯絡資料、電子通知的同意）用送簽前檢查的同一個原因碼與說明（#1321）
  const mandator = (field: string) => contract.contract_type === 'management' && MANDATOR_PENDING_LABELS.includes(field);
  for (const field of labels) {
    reasons.push(mandator(field) ? { code: 'mandator_contact_required', message: mandatorPendingMessage(field), field } : { code: 'fields_missing', message: `${field}還沒填`, field });
  }
  for (const message of signatureBoxBlockers(contract, pages)) reasons.push({ code: message.endsWith('還沒有簽名框') ? 'signature_field_missing' : 'status_annex_signature_missing', message });
  // 只有線上受審閱期的閘門管；包租不套審閱期（#1164、#910）
  const item = reviewMissingItem(contract, method, now);
  if (item) reasons.push({ code: reviewPeriodSendReasons(contract, now)[0]?.code ?? 'review_not_delivered', message: item.text } as SendCheckReason);
  return reasons;
}

export interface MergeInput {
  contract: Contract;
  mandateItems: readonly MandateItem[] | null;
  caseId: string | null;
  /** 送簽前檢查的原因。檢查失敗或還沒有結果是 null。 */
  check: { reasons: readonly SendCheckReason[]; method?: 'online' | 'paper' | null } | null;
  local: readonly SendCheckReason[];
  /** 說明書狀態讓承租人留在唯讀區時，缺項連到唯讀列。 */
  tenantLock?: TenantLock | null;
}

/**
 * 只屬於紙本的欄位缺項（#1315）：包租契約書範本 v5 起，立約日只有紙本要填，原因碼兩種方式都是 fields_missing，
 * 只看原因碼過濾不掉。用送簽 API 的同一組檢查函式，分別用紙本與線上算一次，只出現在紙本的就是。
 */
function paperOnlyFieldsOf(contract: Contract, mandateItems: readonly MandateItem[] | null): Set<string> {
  const attachments = mandateItems ? { mandateItems: [...mandateItems] } : {};
  try {
    const online = new Set(missingFieldsForSendOf(contract, { ...attachments, signingMethod: 'online' }));
    return new Set(missingFieldsForSendOf(contract, { ...attachments, signingMethod: 'paper' }).filter((f) => !online.has(f)));
  } catch {
    return new Set();
  }
}

/** 立約日是不是只有紙本要填：包租契約書範本 v5 起是（#1315）。 */
function contractDatePaperOnly(contract: Contract): boolean {
  return contract.contract_type === 'master_lease' && requiresContractDate(contract.fields, 'paper') && !requiresContractDate(contract.fields, 'online');
}

/** 這一項原因只屬於紙本，而目前不是紙本：剛改選、檢查還沒更新時不列。 */
function paperOnlyReason(reason: SendCheckReason, paperOnlyFields: Set<string>, contract: Contract): boolean {
  if (reason.code === 'fields_missing' && reason.field !== undefined) return paperOnlyFields.has(reason.field);
  // 附件二要填立約日卻沒填（case-documents/sublease-consent.ts）
  return reason.code === 'consent_not_sendable' && reason.message === CONTRACT_DATE_REQUIRED_MESSAGE && contractDatePaperOnly(contract);
}

export function mergeDraftBlockers({ contract, mandateItems, caseId, check, local, tenantLock }: MergeInput): DraftBlockerList {
  const method = contract.signing_method ?? null;
  // 檢查用的方式和目前的選擇相同：檢查已經照這個方式判斷過，原樣列。不同（剛改選、檢查還沒更新）或不知道用哪種：去掉不屬於目前選擇的項目
  const stale = check !== null && check.method !== method;
  const paperOnlyFields = stale && method !== 'paper' ? paperOnlyFieldsOf(contract, mandateItems) : new Set<string>();
  const reasons: SendCheckReason[] = (check?.reasons ?? []).filter((r) => !stale || (appliesToMethod(r.code, method) && !paperOnlyReason(r, paperOnlyFields, contract)));
  const seen = new Set(reasons.map(keyOf));
  const checkedCategories = new Set(reasons.map(categoryOf).filter((c): c is string => c !== null));
  for (const r of local) {
    const category = categoryOf(r);
    if (category && checkedCategories.has(category)) continue;
    const key = keyOf(r);
    if (seen.has(key)) continue;
    seen.add(key);
    reasons.push(r);
  }
  const base = `/contracts/${encodeURIComponent(contract.id)}/edit`;
  const anchors = new Set<string>();
  const items = reasons.map((reason): DraftBlockerItem => {
    const link = blockerLinkOf(contract, mandateItems, caseId, reason, { tenantLock });
    // 這一頁就是續編頁：連到續編頁的連結只留錨點；沒有錨點的（頁頂）等於沒有位置可去
    const same = link?.href === base ? '' : link?.href.startsWith(`${base}#`) ? link.href.slice(base.length) : null;
    const href = same === null ? (link?.href ?? null) : same || null;
    // 欄位旁的標記只給「還沒填」的欄位；期間重疊只連到起日，不標成沒填。委託人自己填的欄位沒有連結，但唯讀列要照舊標記
    if (reason.code === 'fields_missing' && href?.startsWith('#') && href !== `#${SIGNATURE_ANCHOR}`) anchors.add(href.slice(1));
    if (reason.code === 'mandator_contact_required') {
      const as = blockerLinkOf(contract, mandateItems, caseId, { ...reason, code: 'fields_missing' }, { tenantLock });
      if (as?.href.startsWith(`${base}#`)) anchors.add(as.href.slice(base.length + 1));
    }
    if (REVIEW_CODES.includes(reason.code)) anchors.add(REVIEW_ANCHOR);
    return { key: keyOf(reason), code: reason.code, text: reason.message, href, linkLabel: href ? (link?.label ?? null) : null, owner: href ? null : blockerOwnerOf(reason) };
  });
  return { items, anchors };
}

/**
 * 要標在欄位旁的錨點（#1281）。送簽前檢查是最新的，照合併後的清單標；不是最新的（剛改過、還在存、檢查更新中），
 * 只採畫面即時算的缺項：檢查結果還停在使用者改之前，會把已經填對的欄位標成錯。清單本身照舊以檢查為準。
 */
export function draftFieldAnchors({ fresh, ...input }: MergeInput & { fresh: boolean }): Set<string> {
  return mergeDraftBlockers(fresh ? input : { ...input, check: null }).anchors;
}

/**
 * 畫面能不能說「可以送簽」。
 * - sendable：送簽前檢查是最新的、回可以送簽，而且畫面沒有任何缺項。
 * - blocked：有缺項。
 * - pending：有還沒存的變更或檢查更新中，結果還不確定。
 * - unknown：檢查沒有結果（失敗）。畫面不說可以送簽；送簽 API 在送出時照常檢查。
 */
export function draftSendState({ items, check, fresh }: { items: readonly DraftBlockerItem[]; check: { sendable: boolean; reasons: readonly SendCheckReason[] } | null; fresh: boolean }): 'sendable' | 'blocked' | 'pending' | 'unknown' {
  if (items.length > 0 || (check && (!check.sendable || check.reasons.length > 0))) return 'blocked';
  if (!check) return 'unknown';
  return fresh ? 'sendable' : 'pending';
}

/**
 * 送簽前檢查是不是最新的（#1167、#1282）：檢查已跟上最後一次存檔、沒有簽署方式在存、欄位與簽名框都存好，
 * 而且執業人員的指派沒有「儲存中、失敗、沒選完、重讀失敗」。任一項不成立，畫面不得說可以送簽。
 */
export function checkIsFresh(input: { checkedVersion: number; checkVersion: number; methodBusy: boolean; save: { kind: string }; assign: { kind: string } }): boolean {
  const saved = input.save.kind !== 'dirty' && input.save.kind !== 'saving' && input.save.kind !== 'error';
  const assigned = input.assign.kind === 'idle' || input.assign.kind === 'saved';
  return input.checkedVersion === input.checkVersion && !input.methodBusy && assigned && saved;
}
