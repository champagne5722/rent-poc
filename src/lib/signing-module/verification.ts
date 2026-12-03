// 簽署人驗證設定（ADR-0098，#533）：簽署模組的部署設定，同意書與四種合約的線上簽署共用。
//
// 設定的值是驗證方式的清單，元素是 `email` 或 `sms`。空清單代表不驗證，是預設值。
// 預設值由 #540 切成 `["sms"]`，在那之前合約送簽對話框沒有手機欄位，預設 `sms` 會讓所有合約送簽失敗。
// 驗證方式只有一個來源：這份設定。規則表的席位只能覆寫，第一版沒有任何席位覆寫。
//
// 手機號碼只在記憶體傳遞。它不得寫入簽署人表、outbox、簽署事件、稽核事件與日誌，錯誤訊息也不得帶它。

import type { SignerRole } from '../types';

export const SIGNER_VERIFY_METHODS = ['email', 'sms'] as const;
export type SignerVerifyMethod = (typeof SIGNER_VERIFY_METHODS)[number];

/** 設定的環境變數名稱。值是逗號分隔的驗證方式，例如 `sms`、`email,sms`。沒設或空字串代表空清單。 */
export const SIGNER_VERIFICATION_ENV = 'SIGNER_VERIFICATION';

/**
 * 讀簽署人驗證設定。不認得的值與重複的值一律丟例外：設定寫錯時，伺服器必須啟動失敗，不得退回不驗證（失敗封閉）。
 */
export function parseSignerVerification(raw: string | undefined): SignerVerifyMethod[] {
  const text = (raw ?? '').trim();
  if (text === '') return [];
  const methods: SignerVerifyMethod[] = [];
  for (const part of text.split(',')) {
    const value = part.trim();
    if (!(SIGNER_VERIFY_METHODS as readonly string[]).includes(value)) {
      throw new Error(`${SIGNER_VERIFICATION_ENV} 含不支援的驗證方式「${value}」。支援：${SIGNER_VERIFY_METHODS.join('、')}`);
    }
    if (methods.includes(value as SignerVerifyMethod)) {
      throw new Error(`${SIGNER_VERIFICATION_ENV} 的驗證方式「${value}」重複`);
    }
    methods.push(value as SignerVerifyMethod);
  }
  return methods;
}

export function signerVerificationFromEnv(env: Record<string, string | undefined> = process.env): SignerVerifyMethod[] {
  return parseSignerVerification(env[SIGNER_VERIFICATION_ENV]);
}

/** 建立任務的驗證時機：`read` 是讀取前驗證，文件在驗證通過前不顯示。`sign` 是簽署前驗證。 */
export type VerifyOccasion = 'read' | 'sign';

/**
 * 建立簽署任務的選項，由呼叫者帶入。沒給的欄位不送，維持簽署服務商的現行預設。
 * 同意書用 `{ informable: false, reminders: false, allowForward: false, verifyOccasion: 'read' }`，合約不帶。
 */
export interface CreateTaskOptions {
  /** 簽署服務商是否寄邀請信與更新通知給簽署人。`false` 時由平台自己寄邀請（ADR-0096）。 */
  informable?: boolean;
  /** 簽署服務商是否寄簽署提醒與到期提醒。 */
  reminders?: boolean;
  /** 簽署人是否能把任務轉交給別人。 */
  allowForward?: boolean;
  /** 驗證時機。沒給時用服務商預設，即簽署前驗證。 */
  verifyOccasion?: VerifyOccasion;
}

/** 簽署人驗證的輸入：只有這兩個欄位與驗證有關。 */
export interface VerifiableSigner {
  role: SignerRole;
  verifyMethods?: readonly SignerVerifyMethod[];
  /** 手機號碼，只在記憶體。 */
  phone?: string;
}

/** 對簽署人的描述：寫簽署角色與序號，不寫姓名、email 與號碼。序號從 1 起算，依簽署順序。 */
export function describeSignerSeat(index: number, role: SignerRole): string {
  return `第 ${index + 1} 位簽署人（角色 ${role}）`;
}

/**
 * 手機號碼轉成簽署服務商的 `verify_source`（區碼加號碼）。
 * 接受國際格式（`+886912345678`）與台灣本地格式（`0912345678`），空白與連字號忽略。其他格式回 null。
 * 輸出一律是「+區碼號碼」。服務商實際接受的寫法待前置驗證確認（#533），確認後只改這裡。
 */
export function toVerifySource(phone: string): string | null {
  const compact = phone.replace(/[\s\-().]/g, '');
  if (/^\+[1-9]\d{6,14}$/.test(compact)) return compact;
  if (/^09\d{8}$/.test(compact)) return `+886${compact.slice(1)}`;
  return null;
}

/** 送簽前的檢查結果：缺手機號碼或格式不符的簽署人。 */
export interface PhoneProblem {
  index: number;
  role: SignerRole;
  kind: 'missing' | 'invalid';
}

/** 驗證方式含 `sms` 的簽署人，必須有格式正確的手機號碼。回傳有問題的簽署人，沒有問題時回空陣列。 */
export function findPhoneProblems(signers: readonly VerifiableSigner[]): PhoneProblem[] {
  const problems: PhoneProblem[] = [];
  signers.forEach((signer, index) => {
    if (!signer.verifyMethods?.includes('sms')) return;
    if (!signer.phone || signer.phone.trim() === '') problems.push({ index, role: signer.role, kind: 'missing' });
    else if (toVerifySource(signer.phone) === null) problems.push({ index, role: signer.role, kind: 'invalid' });
  });
  return problems;
}

/** 缺手機號碼時的拒絕訊息。指出缺哪一位，不寫姓名、email 與號碼。 */
export function phoneProblemMessage(problems: readonly PhoneProblem[]): string {
  const parts = problems.map((p) => `${describeSignerSeat(p.index, p.role)}${p.kind === 'missing' ? '沒有手機號碼' : '的手機號碼格式不正確'}`);
  return `簽署人驗證設定含簡訊驗證，但${parts.join('，')}。系統不會自動改成不驗證，請補上後再送簽。`;
}

/** 去掉手機號碼的簽署人。手機號碼只在記憶體，寫入與交給訂閱者之前一律先去掉。 */
export function withoutPhone<T extends { phone?: string }>(signer: T): Omit<T, 'phone'> {
  const copy = { ...signer };
  delete copy.phone;
  return copy;
}

/** 設定與席位覆寫合成這位簽署人的驗證方式。席位有覆寫時用覆寫，沒有時用設定。 */
export function effectiveVerifyMethods(
  signer: Pick<VerifiableSigner, 'verifyMethods'>,
  configured: readonly SignerVerifyMethod[],
): SignerVerifyMethod[] {
  return [...(signer.verifyMethods?.length ? signer.verifyMethods : configured)];
}

/** 驗證相關的服務商錯誤碼：`400428` 是方案或群組沒開驗證，`403068` 是驗證額度用完。 */
export type VerifyFailureCode = '400428' | '403068';

/** 送簽時簽署服務商拒絕驗證設定。送簽失敗，不降級成不驗證（ADR-0098 決議 6）。 */
export class SignerVerificationError extends Error {
  override readonly name = 'SignerVerificationError';
  constructor(
    readonly code: VerifyFailureCode,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
  }
}

/** 從訊息移除簽署人的手機號碼（原值與轉換後的值）。服務商的錯誤回應可能原樣帶回請求內容。 */
export function redactPhones(message: string, signers: readonly Pick<VerifiableSigner, 'phone'>[]): string {
  let result = message;
  for (const { phone } of signers) {
    if (!phone) continue;
    const compact = phone.replace(/[\s\-().]/g, '');
    const source = toVerifySource(phone) ?? '';
    for (const secret of new Set([phone, compact, source, source.replace(/^\+/, '')])) {
      if (secret) result = result.split(secret).join('[手機號碼已隱藏]');
    }
  }
  return result;
}
