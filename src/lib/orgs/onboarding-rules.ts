// 第一次登入建組織的表單規則與登入落地規則（MIL-106，ADR-0022 決議 4、6）。純函式，沒有 I/O。

import type { IdentityOption } from '../auth/account-service';
import { TENANT_ROOT_HREF } from '../nav';
import { checkLicenseEligibility, ENTITY_TYPES, LICENSE_KINDS, type EntityType, type LicenseKind } from '../registry-rules';

export const ORG_NAME_MAX = 80;

export type FormField = 'name' | 'taxId' | 'entityType' | 'kinds';

export type FormResult<T> =
  | { ok: true; value: T }
  | { ok: false; field: FormField; message: string; code?: 'company_required' };

const fail = (field: FormField, message: string, code?: 'company_required'): FormResult<never> => ({ ok: false, field, message, code });

function cleanName(raw: unknown): FormResult<string> {
  if (typeof raw !== 'string' || raw.trim() === '') return fail('name', '請輸入名稱');
  const name = raw.trim();
  if (name.length > ORG_NAME_MAX) return fail('name', `名稱不得超過 ${ORG_NAME_MAX} 字`);
  return { ok: true, value: name };
}

export function validateOwnerForm(input: { name?: unknown }): FormResult<{ name: string }> {
  const name = cleanName(input.name);
  return name.ok ? { ok: true, value: { name: name.value } } : name;
}

export interface PracticeForm {
  name: string;
  taxId: string;
  entityType: EntityType;
  kinds: LicenseKind[];
}

/**
 * 經理人第一次登入時填的表單。統編只檢查 8 碼數字，不算檢查碼（商工登記的核對由平台營運者人工做，ADR-0017 決議 2）。
 * 業別資格只檢查組織型態：營業項目要等平台營運者登錄才有（ADR-0017 Consequences），所以不看 missing_business_item。
 */
export function validatePracticeForm(input: {
  name?: unknown;
  taxId?: unknown;
  entityType?: unknown;
  kinds?: unknown;
}): FormResult<PracticeForm> {
  const name = cleanName(input.name);
  if (!name.ok) return name;

  const taxId = typeof input.taxId === 'string' ? input.taxId.trim() : '';
  if (!/^[0-9]{8}$/.test(taxId)) return fail('taxId', '統一編號是 8 碼數字');

  const entityType = (ENTITY_TYPES as readonly unknown[]).includes(input.entityType) ? (input.entityType as EntityType) : null;
  if (!entityType) return fail('entityType', '請選擇公司或商號');

  if (!Array.isArray(input.kinds) || input.kinds.length === 0) return fail('kinds', '請至少選一種業別');
  if (!input.kinds.every((k) => (LICENSE_KINDS as readonly unknown[]).includes(k))) return fail('kinds', '業別不在可選範圍');
  const kinds = LICENSE_KINDS.filter((k) => (input.kinds as unknown[]).includes(k));

  for (const kind of kinds) {
    const eligibility = checkLicenseEligibility({ kind, entityType, businessItemCodes: [] });
    if (!eligibility.ok) {
      const company = eligibility.reasons.find((r) => r.code === 'company_required');
      if (company) return fail('kinds', company.message, 'company_required');
    }
  }
  return { ok: true, value: { name: name.value, taxId, entityType, kinds } };
}

/** 案件列表：組織身分（屋主組織、業者）的落點。兩種組織都有 case.list 權限（src/lib/access/actions/case.ts，所有角色可讀）。 */
export const CASE_LIST_PATH = '/cases';
/** 簡單落點頁：案件列表不支援的身分（平台營運者、沒有任何身分）的落點，不靠舊框架（ADR-0121）。 */
export const SIMPLE_HOME_PATH = '/home';

/**
 * 以某個身分為目前身分時的落地頁（#1520）：組織身分（屋主、業者）到案件列表，承租人到 /tenant，其餘到簡單落點頁。
 * 登入後（landingPath）與切換身分後共用這一個判斷。
 */
export function landingPathFor(option: IdentityOption): string {
  if (option.kind === 'owner' || option.kind === 'practice') return CASE_LIST_PATH;
  if (option.kind === 'party') return TENANT_ROOT_HREF;
  return SIMPLE_HOME_PATH;
}

/** 登入後的落地頁：目前身分是選項的第一個（login-flow.ts 的 identity = options[0]）。沒有任何身分時到簡單落點頁。 */
export function landingPath(options: readonly IdentityOption[]): string {
  const current = options[0];
  return current ? landingPathFor(current) : SIMPLE_HOME_PATH;
}

export type { IdentityOption };
