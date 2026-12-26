// 謄本上傳與個資告知同意的畫面邏輯（#1538）。舊的物件頁區塊（OwnershipPanel）與屋主連結頁的官方版畫面共用這一份：
// 欄位檢查、送件本文、API 呼叫與結果判讀。沒有畫面元件，提示訊息與焦點由各自的畫面處理。
// 檔案類型、大小與欄位長度的上限取自 forms.ts，不在這裡另寫一份。

import { hasNoticeVersion, isNoticeStale } from '@/lib/labels/consent-notice-labels';
import type { PropertyOwnership } from '@/lib/types';
import {
  CLAIMED_OWNER_MAX,
  TRANSCRIPT_ACCEPT,
  TRANSCRIPT_MAX_BYTES,
  TRANSCRIPT_MAX_MB,
  TRUST_FIELD_LABELS,
  TRUST_FIELD_MAX,
  TRUST_FIELDS,
  type TrustField,
} from './forms';
import { AWAITING_REVIEW_MESSAGE } from './messages';

/** 表單欄位名稱（畫面的 name 屬性）。信託四項用 trust 開頭。 */
export type TrustFormName = 'trustRegisteredOwner' | 'trustRelatedParties' | 'trustRegistrationStatus' | 'trustLeaseClause';
export type TranscriptFieldName = 'file' | 'claimedOwner' | 'acquiredAt' | TrustFormName;

export const TRUST_FORM_NAMES: Record<TrustField, TrustFormName> = {
  registeredOwner: 'trustRegisteredOwner',
  relatedParties: 'trustRelatedParties',
  registrationStatus: 'trustRegistrationStatus',
  leaseClause: 'trustLeaseClause',
};

const TRUST_BODY_KEYS: Record<TrustField, string> = {
  registeredOwner: 'trust_registered_owner',
  relatedParties: 'trust_related_parties',
  registrationStatus: 'trust_registration_status',
  leaseClause: 'trust_lease_clause',
};

const fileExtension = (name: string): string => {
  const dot = name.lastIndexOf('.');
  return dot < 0 ? '' : name.slice(dot).toLowerCase();
};

/** 檔案欄位的檢查：必填、副檔名、大小。伺服器端另依檔案內容判斷類型。合格回 null。 */
export function transcriptFileError(file: { name: string; size: number } | null | undefined): string | null {
  if (!file) return '請選擇謄本檔案';
  if (!TRANSCRIPT_ACCEPT.split(',').includes(fileExtension(file.name))) return '謄本必須是 PDF、PNG 或 JPG。請換一個檔案';
  if (file.size > TRANSCRIPT_MAX_BYTES) return `檔案不得超過 ${TRANSCRIPT_MAX_MB} MB。請換一個較小的檔案`;
  return null;
}

export function claimedOwnerError(value: string): string | null {
  if (value.trim() === '') return '請填你主張的所有權人';
  if (value.length > CLAIMED_OWNER_MAX) return `所有權人不得超過 ${CLAIMED_OWNER_MAX} 字`;
  return null;
}

/** today 與 value 都是 YYYY-MM-DD。日期不得晚於今天。 */
export function acquiredAtError(value: string, today: string): string | null {
  if (value.trim() === '') return '請填謄本的取得時間';
  if (value > today) return '謄本的取得時間不得晚於現在';
  return null;
}

export function trustFieldError(field: TrustField, value: string): string | null {
  const label = TRUST_FIELD_LABELS[field];
  if (value.trim() === '') return `請填${label}`;
  if (value.length > TRUST_FIELD_MAX) return `${label}不得超過 ${TRUST_FIELD_MAX} 字`;
  return null;
}

export interface TranscriptInput {
  file: File;
  claimedOwner: string;
  /** YYYY-MM-DD */
  acquiredAt: string;
  hasTrust: boolean;
  trust: Partial<Record<TrustField, string>>;
}

/** POST /api/properties/[id]/ownership 的 multipart 本文。 */
export function buildTranscriptBody(input: TranscriptInput): FormData {
  const body = new FormData();
  body.set('file', input.file);
  body.set('claimed_owner', input.claimedOwner);
  body.set('acquired_at', input.acquiredAt);
  body.set('has_trust', input.hasTrust ? 'true' : 'false');
  if (input.hasTrust) for (const field of TRUST_FIELDS) body.set(TRUST_BODY_KEYS[field], input.trust[field] ?? '');
  return body;
}

interface ApiBody {
  data?: { message?: string } & Partial<PropertyOwnership>;
  error?: string;
  code?: string;
  field?: string;
  missing?: TrustField[];
}

export type TranscriptOutcome =
  | { kind: 'ok'; message: string }
  | { kind: 'field_errors'; errors: Partial<Record<TranscriptFieldName, string>> }
  /** 狀態已經變了（例如別的視窗已送出）：訊息要顯示，畫面要重讀。 */
  | { kind: 'changed'; message: string }
  | { kind: 'failed'; message: string };

export function interpretTranscriptResponse(status: number, json: unknown): TranscriptOutcome {
  const body = (json ?? {}) as ApiBody;
  if (status >= 200 && status < 300) return { kind: 'ok', message: body.data?.message ?? AWAITING_REVIEW_MESSAGE };
  if (body.code === 'trust_incomplete' && body.missing) {
    return { kind: 'field_errors', errors: Object.fromEntries(body.missing.map((f) => [TRUST_FORM_NAMES[f], `請填${TRUST_FIELD_LABELS[f]}`])) };
  }
  if (body.field === 'claimedOwner' || body.field === 'acquiredAt' || body.field === 'file') {
    return { kind: 'field_errors', errors: { [body.field]: body.error ?? '欄位有誤，請修正後再送出' } };
  }
  if (status === 409 || body.code === 'consent_required') return { kind: 'changed', message: `${body.error ?? '目前不能送出謄本'}。畫面已更新為最新狀態。` };
  return { kind: 'failed', message: `${body.error ?? '送出失敗'}。請檢查欄位後再送出一次。` };
}

export async function postTranscript(propertyId: string, body: FormData): Promise<TranscriptOutcome> {
  try {
    const res = await fetch(`/api/properties/${encodeURIComponent(propertyId)}/ownership`, { method: 'POST', body });
    const json: unknown = await res.json().catch(() => ({}));
    return interpretTranscriptResponse(res.status, json);
  } catch {
    return { kind: 'failed', message: '網路發生問題。請檢查連線後再送出一次。' };
  }
}

export type ConsentOutcome =
  | { kind: 'ok'; ownership: PropertyOwnership }
  /** 告知版本過期（MIL-262）：重讀狀態、清掉先前的答案。 */
  | { kind: 'stale' }
  | { kind: 'failed'; message: string };

export function interpretConsentResponse(status: number, json: unknown): ConsentOutcome {
  const body = (json ?? {}) as { data?: PropertyOwnership; error?: string };
  if (isNoticeStale(status, json)) return { kind: 'stale' };
  if (status < 200 || status >= 300 || !body.data) return { kind: 'failed', message: `${body.error ?? '記錄失敗'}。請稍後再按一次。` };
  return { kind: 'ok', ownership: body.data };
}

export const CONSENT_NETWORK_TEXT = '網路發生問題。請檢查連線後再按一次。';

/** 告知沒有版本時不送（回 null）。 */
export async function postConsent(propertyId: string, decision: 'agree' | 'object', version: unknown): Promise<ConsentOutcome | null> {
  if (!hasNoticeVersion(version)) return null;
  try {
    const res = await fetch(`/api/properties/${encodeURIComponent(propertyId)}/ownership/consent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision, version }),
    });
    const json: unknown = await res.json().catch(() => ({}));
    return interpretConsentResponse(res.status, json);
  } catch {
    return { kind: 'failed', message: CONSENT_NETWORK_TEXT };
  }
}

/** 物件的出租權源文件狀態的請求。回應不是 2xx 或內容讀不出來回 null；斷線時丟出例外，由呼叫端決定怎麼顯示。 */
async function requestOwnership(propertyId: string): Promise<PropertyOwnership | null> {
  const res = await fetch(`/api/properties/${encodeURIComponent(propertyId)}/ownership`);
  if (!res.ok) return null;
  const json = (await res.json().catch(() => ({}))) as { data?: PropertyOwnership };
  return json.data ?? null;
}

/** 物件的出租權源文件狀態。讀不到（含斷線）回 null。 */
export async function fetchOwnership(propertyId: string): Promise<PropertyOwnership | null> {
  try {
    return await requestOwnership(propertyId);
  } catch {
    return null;
  }
}

export type SendConsentOutcome =
  | { kind: 'ok'; ownership: PropertyOwnership }
  /** 告知版本過期：ownership 是重讀到的新狀態（讀不到是 null）；error 有值表示重讀時斷線。 */
  | { kind: 'stale'; ownership: PropertyOwnership | null; error: string | null }
  | { kind: 'failed'; message: string };

/** 送出同意或不同意。版本過期時接著重讀物件的狀態；重讀斷線時和舊的物件頁區塊一樣，回斷線的固定文字。沒有告知版本回 null。 */
export async function sendConsent(propertyId: string, decision: 'agree' | 'object', version: unknown): Promise<SendConsentOutcome | null> {
  const outcome = await postConsent(propertyId, decision, version);
  if (!outcome || outcome.kind !== 'stale') return outcome;
  try {
    return { kind: 'stale', ownership: await requestOwnership(propertyId), error: null };
  } catch (error) {
    console.error('讀取出租權源文件失敗', error);
    return { kind: 'stale', ownership: null, error: CONSENT_NETWORK_TEXT };
  }
}
