import { missingFieldsForSendOf } from '../contract-types';
import type { MandateItem } from '../mandate-schedule';
import { reviewPeriodSendReasons } from '../send-preconditions';
import { evaluateRouting } from '../signature-routing';
import type { Contract } from '../types';
import type { PdfPageMap } from '../pdf-layout';
import { annexKindOfBlocker, blockerAnchor, REVIEW_ANCHOR, SIGNATURE_ANCHOR } from '../contract-draft/spec';
import { fieldNames } from './party-names';
import { signatureBoxBlockers } from './signature-blockers';

// 草稿的送簽前判斷（#945）：還差哪些項目，與送簽確認視窗要列的簽署順序。
// 純函式，沒有 I/O。必填欄位與審閱期用送簽 API 同一組檢查函式（missingFieldsForSendOf、reviewPeriodSendReasons），
// 所以畫面上說「可以送簽」的草稿不會在這兩項被 API 擋下。
// 其餘由 API 在送出時檢查的項目（出租權源、執業人員指派與資格、仲介成交的不動產說明書、期間重疊）要讀更多資料，這裡不判斷；
// 被擋下時確認視窗顯示 API 回的原因，視窗保持開啟。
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
  /** 每個缺項的「繼續編輯」連結（#949），和 blockers 一一對應：有對應欄位時帶 `#錨點`，包租附件的缺項連到附件頁，沒有去處是 null。 */
  links?: (string | null)[];
  /** 送簽後的簽署順序。規則表算不出來時是空陣列（原因列在 blockers）。 */
  signers: DraftSendSigner[];
  /** 草稿設定的簽署方式（#951）。送簽按鈕與確認視窗用它；沒設定是線上。 */
  method?: 'online' | 'paper';
}

export interface DraftSendPlanInput {
  contract: Contract;
  /** 委託管理合約的標的清單；其他合約是 null。 */
  mandateItems: readonly MandateItem[] | null;
  /** 現在，審閱期的判定用。呼叫端傳入。 */
  now: Date;
  /** PDF 的頁面地圖。有帶時多檢查現況確認附件頁的簽名框（#951）。算頁碼要產出 PDF，所以由伺服器端的載入函式只在必附附件的草稿算一次再傳入；沒帶時只有送簽 API 在送出時檢查，被擋下時確認視窗顯示原因。 */
  pages?: Pick<PdfPageMap, 'statusAnnexPage'> | null;
}

/** 缺的欄位。欄位的形狀壞了（不是這份合約類型的欄位）時算沒填完，不讓整頁壞掉。 */
function missingFields(contract: Contract, mandateItems: readonly MandateItem[] | null): string[] {
  try {
    return missingFieldsForSendOf(contract, mandateItems ? { mandateItems: [...mandateItems] } : undefined);
  } catch {
    return ['合約欄位'];
  }
}

function signersOf(contract: Contract): { signers: DraftSendSigner[]; reason: string | null } {
  let names: [string, string];
  try {
    names = fieldNames(contract);
  } catch {
    names = ['', ''];
  }
  const routing = evaluateRouting(contract.fields.routing, contract.contract_type);
  if (!routing.ok) return { signers: [], reason: routing.reason };
  const nameOf = (role: string): string | null => {
    const raw = role === 'party_a' ? names[0] : role === 'party_b' ? names[1] : '';
    return raw?.trim() ? raw.trim() : null;
  };
  return { signers: routing.seats.map((seat, index) => ({ order: index + 1, role: seat.fullLabel, name: nameOf(seat.role) })), reason: null };
}

/** 不是草稿回 null：送簽之後的合約不再有送簽前判斷。 */
export function draftSendPlan({ contract, mandateItems, now, pages }: DraftSendPlanInput): DraftSendPlan | null {
  if (contract.status !== 'draft') return null;
  const missing = missingFields(contract, mandateItems);
  const { signers, reason } = signersOf(contract);
  const boxes = signatureBoxBlockers(contract, pages);
  const method = contract.signing_method === 'paper' ? 'paper' : 'online';
  // 紙本不受審閱期的閘門管（MIL-242，contract-signing 的 beforeSend 對紙本放行），和送簽 API 一致
  const review = method === 'paper' ? [] : reviewPeriodSendReasons(contract, now).map((r) => r.message);
  const base = `/contracts/${encodeURIComponent(contract.id)}`;
  const fieldLink = (text: string): string => {
    const annex = contract.contract_type === 'master_lease' ? annexKindOfBlocker(text) : null;
    if (annex) return `${base}/attachments/${annex}`;
    // 欄位形狀壞掉時（不是這份合約類型的欄位）算不出錨點，連到續編頁頂端
    let anchor: string | null = null;
    try {
      anchor = blockerAnchor(contract, mandateItems, text);
    } catch {
      anchor = null;
    }
    return `${base}/edit${anchor ? `#${anchor}` : ''}`;
  };
  const missingTexts = missing.map((label) => `${label}還沒填`);
  return {
    blockers: [...missingTexts, ...(reason ? [reason] : []), ...boxes, ...review],
    links: [...missing.map(fieldLink), ...(reason ? [null] : []), ...boxes.map(() => `${base}/edit#${SIGNATURE_ANCHOR}`), ...review.map(() => `${base}/edit#${REVIEW_ANCHOR}`)],
    signers,
    method,
  };
}
