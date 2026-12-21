// 從物件建立案件的入口（MIL-209、MIL-205，ADR-0029 決議 1、ADR-0030）。純函式，沒有 I/O，client 與 server 都能引用。
// 三處入口（物件詳情、租賃單位列、物件列表的每一列）與建約精靈共用這裡的網址、文字與錯誤去向。

import { NAV_LABEL, backTo } from '@/lib/nav/labels';
import { isPropertyCaseKind, PROPERTY_CASE_KINDS } from './cases';
import { PROPERTY_NOT_VERIFIED_CODE } from './ownership/gate';
import { isUlid } from './pg/ulid';
import { statusPresentation } from './status-presentation';
import type { PropertyCaseKind } from './types';

/** 來源申請不能用來擬約，與屋主還沒同意資料告知。兩個都是 409，訊息照伺服端的固定文字。 */
const SOURCE_REQUEST_INVALID_CODE = 'source_request_invalid';
const REQUEST_PRINCIPAL_UNAVAILABLE_CODE = 'request_principal_unavailable';

/** 建約精靈的入口路徑。參數是 `property`、`kind`，包租案件另有 `request`。 */
export const NEW_CASE_PATH = '/contracts/new';
/** 入口參數不合法、物件看不到時的去向。 */
export const PROPERTY_LIST_HREF = '/properties';
/** 執業主體頁。業別與專任管理人員都在這裡處理。 */
const PRACTICE_PAGE_HREF = '/practice';

/**
 * 精靈的入口參數。`property` 是租賃單位的物件 ID，`kind` 是案件種類。
 * `request` 是來源申請的 ID（MIL-210 畫面段）：業者因為住宅包租申請持有的物件，建包租案件時必須帶，
 * 精靈送出時放進 `request_id`。只有包租案件讀它，其他種類忽略。
 */
export interface NewCaseParams {
  propertyId: string;
  kind: PropertyCaseKind;
  requestId?: string;
}

/**
 * 新版建立案件的案件種類（#948）：租賃、包租、轉租從資產建立；委託管理與委託租賃從已接受的申請建立，不綁單一物件。
 * 五種案件共用同一個對話框與同一個送出函式（lib/case-create/submit.ts）。
 */
export type NewCaseKind = PropertyCaseKind | 'management' | 'letting_mandate';

const NEW_CASE_KINDS: readonly NewCaseKind[] = ['lease', 'management', 'letting_mandate', 'master_lease', 'sublease'];

export const isNewCaseKind = (value: unknown): value is NewCaseKind => typeof value === 'string' && (NEW_CASE_KINDS as readonly string[]).includes(value);

/** 需要來源申請的案件種類。 */
export const isRequestSourcedKind = (kind: NewCaseKind): kind is 'master_lease' | 'management' | 'letting_mandate' => kind === 'master_lease' || kind === 'management' || kind === 'letting_mandate';

/**
 * 申請詳情與資產頁用的建立入口（#948）：開到這件資產的案件分頁，並打開建立對話框（對話框選好案件種類與來源申請）。
 * 取代舊的建約精靈網址 `/contracts/new`（那個網址只留下來轉址，見 `NEW_CASE_PATH`）。
 */
export function newCaseDialogHref(propertyId: string, kind: NewCaseKind, requestId?: string): string {
  const query = new URLSearchParams({ tab: 'cases', create: kind });
  if (isRequestSourcedKind(kind) && requestId) query.set('request', requestId);
  return `${PROPERTY_LIST_HREF}/${encodeURIComponent(propertyId)}?${query.toString()}`;
}

/** 組出精靈的入口網址。包租案件有來源申請時，帶 `request`（MIL-210 畫面段）。 */
export function newCaseHref(propertyId: string, kind: PropertyCaseKind, requestId?: string): string {
  const query = new URLSearchParams({ property: propertyId, kind });
  if (kind === 'master_lease' && requestId) query.set('request', requestId);
  return `${NEW_CASE_PATH}?${query.toString()}`;
}

/**
 * 精靈送出時 `POST /api/contracts` 的 body。只送物件、案件種類與「是否有經紀業者居間」。
 * 業務類型與包租業者旗標由案件種類決定，送了伺服端也忽略。
 * 包租案件有來源申請時，多一個 `request_id`（MIL-210 畫面段）。沒有它，伺服端一律回 409 source_request_invalid。
 */
export function newCaseBody(input: { propertyId?: string; kind: NewCaseKind; requestId?: string; rentalUnitId?: string }): Record<string, unknown> {
  // 委託管理與委託租賃不綁單一物件：委託人、受託人與標的由申請帶入，呼叫端只送申請（#948）
  if (input.kind === 'management') return { case_kind: 'management', ...(input.requestId ? { request_id: input.requestId } : {}) };
  if (input.kind === 'letting_mandate') {
    return { case_kind: 'letting_mandate', ...(input.requestId ? { request_id: input.requestId } : {}), ...(input.rentalUnitId ? { rental_unit_id: input.rentalUnitId } : {}) };
  }
  return {
    property_id: input.propertyId,
    case_kind: input.kind,
    ...(input.kind === 'master_lease' && input.requestId ? { request_id: input.requestId } : {}),
  };
}

type RawParam = string | string[] | undefined;

const firstOf = (value: RawParam): string | undefined => (Array.isArray(value) ? value[0] : value);

/**
 * 解析精靈的入口參數。沒帶、格式錯誤、案件種類不認得都回 null，呼叫端導到物件列表。
 * 委託管理案件不綁單一物件，不走這個入口（它的案件種類不在 `PROPERTY_CASE_KINDS`），業者從已接受的申請建立。
 * 物件看不看得到由伺服端判斷，這裡只檢查格式。
 */
export function parseNewCaseParams(raw: { property?: RawParam; kind?: RawParam; request?: RawParam }): NewCaseParams | null {
  const propertyId = firstOf(raw.property);
  const kind = firstOf(raw.kind);
  if (!isUlid(propertyId) || !isPropertyCaseKind(kind)) return null;
  // request 只給包租案件。格式錯誤當作沒帶：伺服端回 409 source_request_invalid，畫面顯示伺服端的訊息
  const requestId = firstOf(raw.request);
  if (kind === 'master_lease' && isUlid(requestId)) return { propertyId, kind, requestId };
  return { propertyId, kind };
}

/** 入口按鈕的文字，案件種類的名稱取自狀態呈現表。例：「建立租賃案件」。 */
export function createCaseLabel(kind: PropertyCaseKind): string {
  return `建立${statusPresentation('caseKind', kind).label}`;
}

/** 入口依固定順序列出能建的案件種類。順序與 `GET /api/properties/[id]` 相同。 */
export function orderedCaseKinds(kinds: readonly PropertyCaseKind[]): PropertyCaseKind[] {
  return PROPERTY_CASE_KINDS.filter((kind) => kinds.includes(kind));
}

export interface CreationBlockedNext {
  href: string;
  label: string;
}

/**
 * 伺服端建立案件回 409 時的下一步。畫面顯示伺服端的原因文字，並用這裡的連結告訴使用者去哪裡處理。
 * 畫面不顯示錯誤碼本身。沒有碼、不認得的碼，都回到這個物件的詳情，詳情的「下一步」寫出現況。
 * 來源申請的兩個碼（MIL-210 畫面段）：申請不能用來擬約，或屋主還沒同意資料告知。有申請 ID 時，下一步是回到申請。
 */
export function creationBlockedNext(code: string | undefined, propertyId: string, requestId?: string): CreationBlockedNext {
  if (requestId && (code === SOURCE_REQUEST_INVALID_CODE || code === REQUEST_PRINCIPAL_UNAVAILABLE_CODE)) {
    return { href: `/requests/${requestId}`, label: '回到申請' };
  }
  switch (code) {
    case PROPERTY_NOT_VERIFIED_CODE:
      return { href: `${PROPERTY_LIST_HREF}/${propertyId}`, label: '查看物件的核對狀態' };
    case 'practice_entity_not_verified':
      return { href: PRACTICE_PAGE_HREF, label: '前往執業主體頁' };
    case 'no_signable_broker':
    case 'no_signable_manager':
      return { href: PRACTICE_PAGE_HREF, label: '前往執業人員頁' };
    case 'no_valid_mandate':
      // 代管租賃必須連到生效中的委託管理案件，那件案件從已接受的委託管理申請建立
      return { href: '/requests', label: '前往申請' };
    case 'no_valid_master_lease':
      return { href: `${PROPERTY_LIST_HREF}/${propertyId}?tab=cases`, label: '查看這件資產的案件' };
    case 'host_org_not_allowed':
      return { href: PROPERTY_LIST_HREF, label: backTo(NAV_LABEL.properties) };
    default:
      return { href: `${PROPERTY_LIST_HREF}/${propertyId}`, label: '查看物件' };
  }
}
