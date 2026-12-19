import { detailActions } from '../contract-detail';
import type { ContractStatus } from '../types';

// 文件頁操作區的狀態與權限對照（#941）。純函式，沒有 I/O。
// 規則：每種合約狀態只出現那個狀態能做的操作；沒有寫入權限的人（viewer、案件成員）只看得到讀取操作。
// 合約離開草稿後不得改寫、退回草稿或刪除（data-model 2.2、ADR-0006、ADR-0111 決議 3），所以沒有「編輯」「刪除」以外的改寫入口，
// 修約走撤回、複製為新草稿、重新送簽。
// 狀態對照沿用舊版的 detailActions（繼續編輯、撤回、已簽 PDF、Audit Trail File、複製），這裡補上預覽 PDF、重寄簽署通知與取得簽署連結。

export type DocActionKey = 'edit' | 'void' | 'resend' | 'sign_link' | 'signed_pdf' | 'audit_trail' | 'copy' | 'preview_pdf';

export const DOC_ACTION_LABELS: Record<DocActionKey, string> = {
  edit: '繼續編輯',
  void: '撤回',
  resend: '重寄簽署通知',
  sign_link: '取得簽署連結',
  signed_pdf: '下載已簽 PDF',
  audit_trail: '下載 Audit Trail File',
  copy: '複製為新草稿',
  preview_pdf: '預覽 PDF',
};

/**
 * 寫入操作：需要主辦組織的 admin、staff 或動作表允許的案件成員（contract.draft_send、void、copy、resend、sign_link）。
 * 取得簽署連結能代簽，視同寫入。
 */
export const WRITE_ACTION_KEYS: readonly DocActionKey[] = ['edit', 'void', 'resend', 'sign_link', 'copy'];

/**
 * 文件頁目前接得上的操作（沒有列在這裡的，狀態對照有定義，但畫面還不顯示，避免出現按了會失敗的按鈕）。
 * 預覽與下載是連到既有 API 的連結。
 * 繼續編輯由 #949（新版草稿續編）接上：舊的建約頁已不再有路由（#955），在那之前不顯示。
 * 撤回與複製為新草稿已由 #943 接上。重寄與簽署連結由 #944 接上，按鈕在 SignActions 元件（有確認視窗與回饋，不是連結；簽署人資料在 currentSigner）。
 */
export const WIRED_ACTION_KEYS: readonly DocActionKey[] = ['void', 'copy', 'resend', 'sign_link', 'signed_pdf', 'audit_trail', 'preview_pdf'];

export interface DocActionContext {
  /** 登入者能不能寫這份合約（身分與關係通過，不看案件狀態）。 */
  canWrite: boolean;
  /** 登入者能不能重寄與取得簽署連結。沒給時看 canWrite。 */
  canSign?: boolean;
  /** 簽署模式是 mock（示範模式）。只影響 Audit Trail File；重寄與簽署連結不看它（#944：示範站與正式站同一套畫面）。 */
  mock: boolean;
  /** 簽署進度有目前簽署人。重寄與簽署連結都要靠簽署任務。 */
  hasCurrentSigner: boolean;
  /** 簽署任務走紙本。紙本沒有線上簽署連結。 */
  paper: boolean;
}

/** 依合約狀態與登入者的權限，列出文件頁能出現的操作。順序即畫面順序，預覽 PDF 排最後。 */
export function docActionKeys(status: ContractStatus, ctx: DocActionContext): DocActionKey[] {
  const keys: DocActionKey[] = detailActions(status, { mock: ctx.mock }).map((a) => a.key);
  const signing = status === 'awaiting_tenant' || status === 'awaiting_practitioner' || status === 'awaiting_landlord';
  if (signing && ctx.hasCurrentSigner && !ctx.paper) keys.push('resend', 'sign_link');
  keys.push('preview_pdf');
  const canSign = ctx.canSign ?? ctx.canWrite;
  return keys.filter((key) => (key === 'resend' || key === 'sign_link' ? canSign : ctx.canWrite || !WRITE_ACTION_KEYS.includes(key)));
}

/** 畫面要顯示的操作：狀態與權限對照，再去掉還沒接上的。 */
export function visibleDocActionKeys(status: ContractStatus, ctx: DocActionContext): DocActionKey[] {
  return docActionKeys(status, ctx).filter((key) => WIRED_ACTION_KEYS.includes(key));
}
