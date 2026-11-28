import type { StatusTone } from '@/lib/status-presentation';
import type { RegistrationStep } from '@/lib/types';

// 登錄申請畫面用的文字與純函式（MIL-221，ADR-0031）。client 與 server 都能匯入，沒有 I/O。
// 階段與子狀態的判定在 stage.ts，這裡只把判定結果翻成畫面文字。
// 規則：每一段說明只描述這一份申請自己，不出現「已有人登錄」「重複」這類字。
// 被個案擋住（held）的申請與一般的平台核對中，子狀態相同，所以文字也相同。

/** 物件頁的兩個分頁。 */
export const PROPERTIES_TABS = ['properties', 'registrations'] as const;
export type PropertiesTab = (typeof PROPERTIES_TABS)[number];

/** 讀網址的 `tab` 參數。不認得的值回「物件」分頁。 */
export function parsePropertiesTab(value: string | string[] | undefined): PropertiesTab {
  return value === 'registrations' ? 'registrations' : 'properties';
}

/** 登錄申請的詳情頁網址。 */
export const registrationHref = (id: string): string => `/registrations/${id}`;
/** 物件的詳情頁網址。 */
export const propertyHref = (id: string): string => `/properties/${id}`;
/** 物件頁的「登錄申請」分頁。 */
export const REGISTRATIONS_TAB_HREF = '/properties?tab=registrations';

/** 登錄申請詳情最上方的說明。 */
export const REGISTRATION_NOTICE = {
  title: '這是一份登錄申請',
  description: '平台核對文件通過後，才會成為物件。',
} as const;

/** 在新增分租單位、設備、照片與建立案件的位置，用這一段說明代替入口。 */
export const REGISTRATION_LOCKED_NOTE = {
  title: '物件成立後才能使用',
  description: '新增分租單位、設備、照片與建立案件，都必須等物件成立後才能使用。',
} as const;

/** 登錄表單送出成功。申請不是物件，所以不寫「已建立物件」。 */
export const REGISTRATION_SUBMITTED_MESSAGE = '已送出登錄申請';
/** 修改申請內容成功。 */
export const REGISTRATION_UPDATED_MESSAGE = '登錄申請已更新';
/** 補建號或修正建號成功。申請階段改建號不用審核，直接儲存。 */
export const REGISTRATION_KEY_SAVED_MESSAGE = '已儲存建號';
/** 收回成功。 */
export const REGISTRATION_WITHDRAWN_MESSAGE = '已收回登錄申請';
/** 自己的組織已登錄過同一個建號，沒有建新的，帶使用者到既有的那一筆。 */
export const REGISTRATION_EXISTING_MESSAGE = '你已登錄過這個建號，已帶你到既有的那一筆';

export type RegisterOutcome =
  /** 送出了新的登錄申請：導到那一份申請的詳情頁。 */
  | { kind: 'submitted'; message: string; href: string }
  /** 自己的組織已登錄過同一個建號：沒有建新的，導到自己既有的那一筆。物件頁會依階段導向對的詳情頁。 */
  | { kind: 'existing'; message: string; href: string };

/**
 * POST /api/properties（登錄物件）成功後，畫面要做的事。
 * 登錄是送出申請，不是建立物件：訊息寫「已送出登錄申請」，導到申請詳情頁。
 * 回應不看別的組織有沒有同一個建號，所以訊息與導向也不看（ADR-0028 決議 2）。
 * 回應沒有 id 時回 null，由呼叫端留在原頁。
 */
export function registerOutcome(data: { id?: string; existing?: boolean } | undefined): RegisterOutcome | null {
  if (!data?.id) return null;
  if (data.existing) return { kind: 'existing', message: REGISTRATION_EXISTING_MESSAGE, href: propertyHref(data.id) };
  return { kind: 'submitted', message: REGISTRATION_SUBMITTED_MESSAGE, href: registrationHref(data.id) };
}

/** 收回前的確認文字。 */
export const WITHDRAW_CONFIRM = {
  title: '確定收回這份登錄申請？',
  description: '收回後，申請與已上傳的謄本都會刪除，不能復原。',
  ok: '收回申請',
  cancel: '取消',
} as const;

const WITHDRAW_NOT_FOUND_MESSAGE = '找不到這份登錄申請，可能已經收回';
const WITHDRAW_FAILED_MESSAGE = '收回失敗，請稍後再試一次';

export type WithdrawOutcome =
  | { kind: 'withdrawn' }
  /** 伺服端的固定訊息（established、in_use），原文顯示。 */
  | { kind: 'refused'; code: string; message: string }
  | { kind: 'failed'; message: string };

/**
 * 收回登錄申請：POST /api/registrations/[id]/withdraw，並把回應翻成畫面要的結果。
 * 409 的訊息是伺服端的固定文字，只描述這一份申請，原文顯示。404 對所有原因都是同一個回應，這裡也只有一則文字。
 * fetchFn 可注入，測試用。
 */
export async function requestWithdraw(id: string, fetchFn: typeof fetch = fetch): Promise<WithdrawOutcome> {
  let res: Response;
  try {
    res = await fetchFn(`/api/registrations/${encodeURIComponent(id)}/withdraw`, { method: 'POST' });
  } catch {
    return { kind: 'failed', message: '網路發生問題。請檢查連線後再試一次' };
  }
  const json = (await res.json().catch(() => ({}))) as { error?: string; code?: string };
  if (res.ok) return { kind: 'withdrawn' };
  if (res.status === 409 && json.error) return { kind: 'refused', code: json.code ?? 'refused', message: json.error };
  if (res.status === 404) return { kind: 'failed', message: WITHDRAW_NOT_FOUND_MESSAGE };
  return { kind: 'failed', message: json.error ?? WITHDRAW_FAILED_MESSAGE };
}

export interface RegistrationNextStep {
  /** 下一步要做的事，一句話。 */
  headline: string;
  /** 負責人。 */
  owner: string;
  detail: string | null;
  tone: StatusTone;
}

const OWNER_ORG = '你的組織';

export interface RegistrationNextStepInput {
  step: RegistrationStep;
  /** 申請有沒有建號。 */
  hasKey: boolean;
}

/**
 * 登錄申請詳情「下一步」區塊的內容：補建號、上傳謄本、等平台核對、依固定的原因修正後重送。
 * 文案不暗示平台核對具法律效力（ADR-0007、ADR-0026 決議 7）。
 */
export function registrationNextStep(input: RegistrationNextStepInput): RegistrationNextStep {
  if (!input.hasKey) {
    return { headline: '補上建號，平台才能核對文件', owner: OWNER_ORG, detail: '補上建號後，才能上傳謄本。', tone: 'warning' };
  }
  switch (input.step) {
    case 'awaiting_transcript':
      return { headline: '上傳謄本，請平台核對文件', owner: OWNER_ORG, detail: '平台核對通過後，登錄申請才會成為物件。', tone: 'warning' };
    case 'under_review':
      return {
        headline: '等平台核對文件',
        owner: '平台營運者',
        detail: '核對完成後，會用站內通知告訴你結果。',
        tone: 'progress',
      };
    case 'failed':
      return {
        headline: '依訊息修正，重新送出謄本',
        owner: OWNER_ORG,
        detail: '不符的項目列在下方的謄本區塊。修正後重新送出，平台會再核對一次。',
        tone: 'error',
      };
  }
}

/** 申請列表「下一步」欄的短文字。 */
export function registrationStepSummary(input: RegistrationNextStepInput): string {
  if (!input.hasKey) return '補上建號';
  switch (input.step) {
    case 'awaiting_transcript':
      return '上傳謄本';
    case 'under_review':
      return '等平台核對';
    case 'failed':
      return '修正後重新送出謄本';
  }
}

/** 物件頁「登錄申請」分頁的標籤，帶筆數。 */
export function registrationsTabLabel(count: number): string {
  return `登錄申請 ${count}`;
}

/** 兩個分頁的空狀態說明。每一段只描述自己的申請與物件。 */
export const PROPERTIES_EMPTY_TEXT = '尚無物件。登錄申請通過平台核對後，才會成為物件，就能建立案件。';
export const REGISTRATIONS_EMPTY_TEXT = '沒有登錄申請。登錄物件時會先送出登錄申請，平台核對文件通過後，才會成為物件。';
/** 兩個分頁上方各一句說明。 */
export const PROPERTIES_TAB_INTRO = '已成立的物件。登錄申請通過平台核對後，會出現在這裡。';
export const REGISTRATIONS_TAB_INTRO = '還在申請階段的登錄。平台核對文件通過後，申請才會成為物件。';
