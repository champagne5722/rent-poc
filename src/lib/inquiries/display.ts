// 詢問頁的畫面文字、下一步與請求（#763，#569 定案）。
import { callApi, type ApiCallResult } from '../api-call';
import { INQUIRY_RETENTION_DAYS } from '../jobs/timers/inquiry-contact-purge';
import { shortUlid } from '../pg/ulid';
import type { StatusTone } from '../status-presentation';
import type { Inquiry, ManualStatus } from './repository';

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
  forbidden: '目前的身分沒有查看詢問的權限。請從右上角切換身分。',
} as const;

export const MANUAL_STATUS_MESSAGE: Record<ManualStatus, string> = {
  contacted: '已標記為已聯絡',
  closed: '已標記為已結束',
};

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
export function inquiryNextStep(inquiry: Pick<Inquiry, 'status' | 'contact_purged_at' | 'contract_id'>, canManage: boolean): InquiryNextStep {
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
  return {
    headline: fresh ? '聯絡詢問的人' : '擬約或結束這筆詢問',
    owner: LISTER,
    detail: fresh && canManage ? '聯絡後標記已聯絡，談定了就用這筆詢問擬約。' : null,
    tone: 'progress',
    actions: { draft: canManage, contacted: canManage && fresh, closed: canManage, contract: false },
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
