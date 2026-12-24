// 委託管理的電子通知同意，委託人的部分由委託人本人選（#1321）。純檔：沒有資料庫，伺服器、畫面與送簽前檢查共用。
//
// 法律依據（一手來源，票 #1321 列出）：
// - 委託管理公告第十三點第二項：通知「得經委任雙方約定」以電子郵件等方式為之。約定要雙方各自表示。
// - 電子簽章法第 5 條第 4 項：採用電子形式要相對人同意；第 5 項：相對人得隨時停止。
// - 民法第 106 條：業者是契約的對方，替委託人同意落在自己代理的限制裡。
// 法律沒有明文寫「業者不得代選」，主控選最不會違法的做法：一律由委託人本人選。
//
// 規則：
// 1. 有選擇紀錄（選的人、時間、當時看到的文字版本）才算選過。舊草稿裡業者代勾的只有兩個布林，視為還沒選。
// 2. 還沒選時不當作同意，也不當作不同意：送簽前檢查列「等委託人選擇」。
// 3. 委託人是代辦帳號（保留網域的 email）時不問這一題：沒有人能登入，也收不到平台的信。契約寫以郵寄通知。
// 4. 選的人與時間由資料庫的觸發器寫，請求帶的值丟掉。業者的交易寫不進去（migration 0462）。

import { isReservedEmail } from './auth/reserved-email';
import { usesManagementNotice } from './management-notice';
import type { ElectronicNoticeConsent, ManagementContractFields, MandatorNoticeChoice } from './types';

/** 委託人看到的說明文字（MANDATOR_NOTICE_TEXT）的版本。文字改了就加一，舊版本的請求回 notice_stale。 */
export const MANDATOR_NOTICE_TEXT_VERSION = 1;

/** 「送簽前缺少欄位」清單裡這一項的名稱。 */
export const MANDATOR_NOTICE_CHOICE_LABEL = '委託人的電子通知同意';

/** 還沒選時，送簽前檢查的說明：寫明在等委託人。 */
export const MANDATOR_NOTICE_PENDING_MESSAGE = '委託人還沒選是否同意以電子方式收受通知，正在等委託人選擇';

/** 委託人在自己的案件頁看到的說明。改字時 MANDATOR_NOTICE_TEXT_VERSION 加一。 */
export const MANDATOR_NOTICE_TEXT = {
  title: '是否同意以電子方式收受通知',
  intro:
    '依委託管理契約第十三條，受託人給你的通知原本以郵寄到契約記載的地址為準。你可以另外同意用下面的方式收通知。兩項各自選擇，不同意的方式不會用來通知你。同意之後，你得隨時以書面通知受託人停止。',
  email: '以契約記載的電子郵件信箱收受通知',
  platform: '以平台的站內通知收受通知',
  agree: '同意',
  disagree: '不同意',
  required: '請選擇同意或不同意',
  chosenAt: '選擇時間',
} as const;

export type MandatorNoticeState = 'not_applicable' | 'proxy' | 'chosen' | 'pending';

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** 委託人本人選過的紀錄。業者代勾的舊資料（沒有選的人、時間與文字版本）回 null。 */
export function recordedMandatorChoice(f: Pick<ManagementContractFields, 'managementTerms'>): MandatorNoticeChoice | null {
  const raw: unknown = f.managementTerms?.electronicNotice?.mandator;
  if (!isRecord(raw)) return null;
  const { email, platform, textVersion, partyId, chosenAt } = raw;
  if (typeof email !== 'boolean' || typeof platform !== 'boolean') return null;
  if (typeof textVersion !== 'number' || !Number.isInteger(textVersion) || textVersion < 1) return null;
  if (typeof partyId !== 'string' || partyId === '' || typeof chosenAt !== 'string' || chosenAt === '') return null;
  return { email, platform, textVersion, partyId, chosenAt };
}

/** 委託人是不是代辦帳號：email 是保留網域。 */
export const isProxyMandator = (f: Pick<ManagementContractFields, 'mandatorEmail'>): boolean => isReservedEmail(f.mandatorEmail);

/** 這份合約的委託人選擇狀態。範本 v2 以下沒有電子通知的條文。 */
export function mandatorNoticeState(f: ManagementContractFields): MandatorNoticeState {
  if (!usesManagementNotice(f)) return 'not_applicable';
  if (isProxyMandator(f)) return 'proxy';
  return recordedMandatorChoice(f) ? 'chosen' : 'pending';
}

/**
 * 拿掉業者代勾的舊勾選（沒有選擇紀錄的 mandator）。委託人本人選的保留。沒有要拿的回傳同一個物件。
 * 業者存檔與送簽前都套用，舊草稿的代勾不會印進契約。
 */
export function withoutUnrecordedMandatorTicks<F extends Pick<ManagementContractFields, 'managementTerms'>>(f: F): F {
  const notice = f.managementTerms?.electronicNotice;
  if (!notice || notice.mandator === undefined || recordedMandatorChoice(f)) return f;
  const { mandator: _legacy, ...rest } = notice;
  void _legacy;
  return { ...f, managementTerms: { ...f.managementTerms, electronicNotice: rest } };
}

export type MandatorNoticeInput = { email: boolean; platform: boolean; textVersion: number };
export type MandatorNoticeParse = { ok: true; value: MandatorNoticeInput } | { ok: false; code: 'notice_choice_required' | 'notice_stale'; message: string };

export const MANDATOR_NOTICE_MESSAGES = {
  required: '電子郵件與站內通知都必須選同意或不同意',
  stale: '說明文字已更新，請重新整理頁面後再選',
} as const;

/** 檢查委託人送來的選擇。兩項都必須是布林；文字版本必須是現行版。多的鍵一律丟掉。 */
export function parseMandatorNoticeInput(raw: unknown): MandatorNoticeParse {
  if (!isRecord(raw)) return { ok: false, code: 'notice_choice_required', message: MANDATOR_NOTICE_MESSAGES.required };
  if (raw.textVersion !== MANDATOR_NOTICE_TEXT_VERSION) return { ok: false, code: 'notice_stale', message: MANDATOR_NOTICE_MESSAGES.stale };
  if (typeof raw.email !== 'boolean' || typeof raw.platform !== 'boolean') {
    return { ok: false, code: 'notice_choice_required', message: MANDATOR_NOTICE_MESSAGES.required };
  }
  return { ok: true, value: { email: raw.email, platform: raw.platform, textVersion: MANDATOR_NOTICE_TEXT_VERSION } };
}

/** 條文印的委託人同意：只認委託人本人選的紀錄。 */
export function mandatorConsentForClause(f: Pick<ManagementContractFields, 'managementTerms'>): ElectronicNoticeConsent | undefined {
  const choice = recordedMandatorChoice(f);
  return choice ? { email: choice.email, platform: choice.platform } : undefined;
}
