// 詢問頁的畫面文字、下一步與請求（#763，#569 定案）。
import { DRAFT_ENTRY_AVAILABLE } from '../contract-draft-entry';
import { callApi, type ApiCallResult } from '../api-call';
import { INQUIRY_RETENTION_DAYS } from '../jobs/timers/inquiry-contact-purge';
import { shortUlid } from '../pg/ulid';
import type { StatusTone } from '../status-presentation';
import type { Inquiry, ManualStatus } from './repository';
import type { ViewingChange, ViewingMail } from './viewing';
import { viewingEditable, viewingTimeShort, type ViewingInput } from './viewing-input';

/** 聯絡資料已被刪除時，欄位顯示的文字。 */
export const PURGED_TEXT = '已刪除';

export const INQUIRY_TEXT = {
  draftButton: '用這筆詢問擬約',
  contactedButton: '標記已聯絡',
  closedButton: '標記已結束',
  contractLink: '查看合約',
  purgedNotice: `聯絡資料已刪除：未擬約的詢問，在刊登下架 ${INQUIRY_RETENTION_DAYS} 天後依個資法刪除聯絡資料，所以不能再擬約。`,
  emptyList: '還沒有人詢問。刊登發布後，前台租屋頁送出的詢問會出現在這裡。',
  emptyListAction: '前往物件',
  emptyFiltered: '沒有符合篩選條件的詢問',
  notFoundTitle: '詢問不存在',
  notFoundDescription: '這筆詢問不存在，或目前的身分不能查看。請回到詢問列表選擇詢問。',
  forbidden: '目前的身分沒有查看詢問的權限。請從左上角切換身分。',
} as const;

export const MANUAL_STATUS_MESSAGE: Record<ManualStatus, string> = {
  contacted: '已標記為已聯絡',
  closed: '已標記為已結束',
};

export const VIEWING_TEXT = {
  cardTitle: '看屋',
  time: '看屋時間',
  timeHint: '台北時間',
  place: '會合地點',
  placeHint: '例如捷運站出口或大樓門口，200 字以內，會寫在寄給承租人的信裡',
  mailNotice: (email: string | null) => `平台會寄信給承租人（${email ?? '—'}），寄出後不能收回。`,
  setButton: '記下並寄信給承租人',
  changeButton: '改期',
  submitChangeButton: '改期並寄信給承租人',
  keepButton: '不改了',
  cancelButton: '取消看屋',
  cancelTitle: '取消這次看屋？',
  cancelConsequence: '平台會寄信請承租人不必前往，寄出後不能收回。',
  cancelConfirm: '取消看屋並寄信',
  cancelKeep: '保留看屋',
  notSentTitle: '信沒有寄出',
  notSentOk: '知道了',
} as const;

const VIEWING_DONE: Record<ViewingChange, string> = {
  set: '已記下看屋時間',
  changed: '已改期',
  cancelled: '已取消看屋',
  none: '看屋時間與地點沒有變，沒有寄信',
};

/** 記下、改期或取消之後的訊息。信沒有寄出時必須說出來，並請刊登者自己通知。 */
export function viewingResultMessage(result: { change: ViewingChange; mail: ViewingMail }): { type: 'success' | 'warning' | 'info'; text: string } {
  const done = VIEWING_DONE[result.change];
  if (result.mail === 'none') return { type: 'info', text: done };
  if (result.mail === 'sent') return { type: 'success', text: `${done}，信已寄給承租人` };
  return { type: 'warning', text: `${done}，但信沒有寄給承租人。請直接聯絡承租人` };
}

/** 看屋卡片放什麼。已擬約、已結束或沒有權限時只能看。看屋時間已過時不能取消，仍能改期。 */
export function inquiryViewing(
  inquiry: Pick<Inquiry, 'status' | 'contact_purged_at' | 'viewing_at' | 'viewing_place'>,
  canManage: boolean,
  now: Date = new Date(),
): { booked: ViewingInput | null; canEdit: boolean; canCancel: boolean } {
  const booked = inquiry.viewing_at && inquiry.viewing_place ? { viewing_at: inquiry.viewing_at, viewing_place: inquiry.viewing_place } : null;
  const canEdit = canManage && viewingEditable(inquiry);
  return { booked, canEdit, canCancel: canEdit && booked !== null && new Date(booked.viewing_at) > now };
}

export function isPurged(inquiry: Pick<Inquiry, 'contact_purged_at'>): boolean {
  return inquiry.contact_purged_at !== null;
}

/** 詢問頁首的標題。聯絡資料還在時用姓名，已刪除時用編號末碼。 */
export function inquiryTitle(inquiry: Pick<Inquiry, 'id' | 'name'>): string {
  return inquiry.name ? `${inquiry.name} 的詢問` : `詢問 #${shortUlid(inquiry.id)}`;
}

export interface InquiryNextStep {
  headline: string;
  owner: string;
  detail: string | null;
  tone: StatusTone;
  /** 下一步區塊放哪些動作。 */
  actions: { draft: boolean; contacted: boolean; closed: boolean; contract: boolean };
}

const NO_ACTIONS = { draft: false, contacted: false, closed: false, contract: false } as const;
const LISTER = '刊登者';

/** 詳情頁的「下一步」。沒有管理權限時不放任何動作。 */
export function inquiryNextStep(
  inquiry: Pick<Inquiry, 'status' | 'contact_purged_at' | 'contract_id' | 'viewing_at' | 'viewing_place'>,
  canManage: boolean,
  now: Date = new Date(),
): InquiryNextStep {
  if (inquiry.status === 'drafted') {
    return {
      headline: '到合約繼續編輯並送簽',
      owner: LISTER,
      detail: null,
      tone: 'progress',
      actions: { ...NO_ACTIONS, contract: inquiry.contract_id !== null },
    };
  }
  if (inquiry.status === 'closed') {
    return { headline: '這筆詢問已結束', owner: LISTER, detail: '沒有待辦。', tone: 'neutral', actions: NO_ACTIONS };
  }
  if (isPurged(inquiry)) {
    return { headline: '聯絡資料已刪除，不能擬約', owner: LISTER, detail: null, tone: 'neutral', actions: NO_ACTIONS };
  }
  const fresh = inquiry.status === 'new';
  if (inquiry.viewing_at && new Date(inquiry.viewing_at) > now) {
    return {
      headline: `${viewingTimeShort(inquiry.viewing_at)} 看屋`,
      owner: LISTER,
      detail: `會合地點：${inquiry.viewing_place}`,
      tone: 'progress',
      actions: { draft: canManage && DRAFT_ENTRY_AVAILABLE, contacted: false, closed: canManage, contract: false },
    };
  }
  return {
    // 擬約入口隱藏時（#903），下一步不提「擬約」：沒有可按的按鈕
    headline: fresh ? '聯絡詢問的人' : DRAFT_ENTRY_AVAILABLE ? '擬約或結束這筆詢問' : '結束這筆詢問',
    owner: LISTER,
    detail: fresh && canManage ? (DRAFT_ENTRY_AVAILABLE ? '聯絡後標記已聯絡，談定了就用這筆詢問擬約。' : '聯絡後標記已聯絡。') : null,
    tone: 'progress',
    actions: { draft: canManage && DRAFT_ENTRY_AVAILABLE, contacted: canManage && fresh, closed: canManage, contract: false },
  };
}

/** 擬約的請求本文。承租人姓名、Email 與手機由伺服端依詢問帶入，這裡只送識別。 */
export function draftRequestBody(inquiry: Pick<Inquiry, 'id' | 'property_id'>): { property_id: string; case_kind: 'lease'; inquiry_id: string } {
  return { property_id: inquiry.property_id, case_kind: 'lease', inquiry_id: inquiry.id };
}

export const draftEditHref = (contractId: string) => `/contracts/${contractId}/edit`;

export const draftFromInquiryRequest = (
  inquiry: Pick<Inquiry, 'id' | 'property_id'>,
  fetcher?: typeof fetch,
): Promise<ApiCallResult<{ id: string; case_id: string; case_kind: string }>> =>
  callApi('/api/contracts', { method: 'POST', body: draftRequestBody(inquiry) }, '擬約失敗', fetcher);

export const setInquiryStatusRequest = (id: string, status: ManualStatus, fetcher?: typeof fetch): Promise<ApiCallResult<{ id: string; status: ManualStatus }>> =>
  callApi(`/api/inquiries/${id}`, { method: 'PATCH', body: { status } }, '更新詢問狀態失敗', fetcher);

type ViewingResponse = { id: string; change: ViewingChange; mail: ViewingMail };

export const setViewingRequest = (id: string, input: ViewingInput, fetcher?: typeof fetch): Promise<ApiCallResult<ViewingResponse>> =>
  callApi(`/api/inquiries/${id}/viewing`, { method: 'PUT', body: input }, '記下看屋時間失敗', fetcher);

export const cancelViewingRequest = (id: string, fetcher?: typeof fetch): Promise<ApiCallResult<ViewingResponse>> =>
  callApi(`/api/inquiries/${id}/viewing`, { method: 'DELETE' }, '取消看屋失敗', fetcher);
