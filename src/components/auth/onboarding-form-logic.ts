import type { LicenseKind } from '@/lib/labels';
import { ORG_NAME_MAX } from '@/lib/orgs/onboarding-rules';

// 第一次登入表單的欄位檢查（#1520）：給畫面在送出時先擋下明顯的錯，訊息與伺服器端（onboarding-rules.ts）相同。
// 伺服器仍會再檢查一次，回來的錯誤顯示在對應的欄位。

export interface OnboardingFormValues {
  name: string;
  taxId: string;
  entityType: 'company' | 'firm';
  kinds: LicenseKind[];
}

export type OnboardingField = 'name' | 'taxId' | 'entityType' | 'kinds';
export type OnboardingErrors = Partial<Record<OnboardingField, string>>;

/** 畫面由上而下的順序，焦點移到第一個有錯的欄位。 */
const ORDER: OnboardingField[] = ['name', 'taxId', 'entityType', 'kinds'];

export function practiceFormErrors(values: OnboardingFormValues, mode: 'owner' | 'practice'): OnboardingErrors {
  const errors: OnboardingErrors = {};
  if (values.name.trim() === '') errors.name = '請輸入名稱';
  else if (values.name.trim().length > ORG_NAME_MAX) errors.name = `名稱不得超過 ${ORG_NAME_MAX} 字`;
  if (mode === 'owner') return errors;
  if (values.taxId.trim() === '') errors.taxId = '請輸入統一編號';
  else if (!/^\d{8}$/.test(values.taxId.trim())) errors.taxId = '統一編號是 8 碼數字';
  if (values.kinds.length === 0) errors.kinds = '請至少選一種業別';
  return errors;
}

export function firstInvalid(errors: OnboardingErrors): OnboardingField | null {
  return ORDER.find((field) => errors[field]) ?? null;
}

export function toggleKind(kinds: readonly LicenseKind[], kind: LicenseKind, checked: boolean): LicenseKind[] {
  const rest = kinds.filter((k) => k !== kind);
  return checked ? [...rest, kind] : rest;
}
