import {
  PLATFORM_ORG_ID,
  PLATFORM_OPERATOR_EMAILS_ENV,
  SEED_OWNER_EMAIL_ENV,
} from './config';
import { normalizeEmail } from './email';
import type { OrgRole } from '../request-context';

// 環境變數指定的第一批帳號（ADR-0022 決議 4、Consequences）。
// - SEED_OWNER_EMAIL：帳號第一次建立時建一個自己的組織並當 admin。migration 不再有固定 ID 的預設組織（#855 丙段）。
// - PLATFORM_OPERATOR_EMAILS：平台營運者，沒有自助註冊，由環境變數建立。
// SEED_OWNER_EMAIL 的帳號由 npm run db:seed-owner 明確建立（#424）。登入第一次建帳號時仍會補上這些成員資格，登入行為不變。

/** orgId 是 null 時，表示替這個帳號建一個新的組織再加入（SEED_OWNER_EMAIL）。 */
export interface BootstrapGrant {
  orgId: string | null;
  role: OrgRole;
}

function emailList(raw: string | undefined): string[] {
  return (raw ?? '')
    .split(',')
    .map((item) => normalizeEmail(item))
    .filter((item): item is string => item !== null);
}

/** SEED_OWNER_EMAIL 的 email 清單（已正規化）。 */
export function seedOwnerEmails(env: Readonly<Record<string, string | undefined>>): string[] {
  return emailList(env[SEED_OWNER_EMAIL_ENV]);
}

/** SEED_OWNER_EMAIL 的帳號：建一個自己的組織並當 admin。 */
export function seedOwnerGrants(): BootstrapGrant[] {
  return [{ orgId: null, role: 'admin' }];
}

export function bootstrapGrants(email: string, env: Readonly<Record<string, string | undefined>>): BootstrapGrant[] {
  const grants: BootstrapGrant[] = [];
  if (seedOwnerEmails(env).includes(email)) grants.push(...seedOwnerGrants());
  if (emailList(env[PLATFORM_OPERATOR_EMAILS_ENV]).includes(email)) grants.push({ orgId: PLATFORM_ORG_ID, role: 'admin' });
  return grants;
}
