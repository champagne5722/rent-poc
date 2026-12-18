import type { Account } from '../../../auth/account-service';
import type { FileStore } from '../../../file-store';
import type { Mailer } from '../../../mailer';
import type { OperatorRuns } from '../../../ownership/desk';
import type { AccountEmail, CaseCode, InquiryCode, ListingCode, MovableCode, OrgCode, PartyCode, PropertyCode, RequestCode, UnitCode } from '../codes';
import type { MockData } from '../index';

// 示範資料寫入的共用脈絡。只放狀態與查表，不放流程。

export interface SeedStepResult {
  step: string;
  /** created：這次建立。exists：已存在，沒有改動。blocked：正式的寫入路徑現在做不到，原因在 reason，回報給主控。 */
  result: 'created' | 'exists' | 'blocked';
  reason?: string;
}

export interface MockSeedDeps {
  /** 執行時刻。全部日期以它的臺北日期平移（規格第 0 節第 3 點）。 */
  now: Date;
  /** 謄本、證書與照片的 FileStore。預設是正式設定的 general 用途 FileStore。 */
  store?: FileStore;
  /** 讀 PLATFORM_OPERATOR_EMAILS。平台營運者的成員資格由帳號第一次建立時的環境變數決定。 */
  env?: Readonly<Record<string, string | undefined>>;
  mailer?: Mailer;
}

export interface OrgHandle {
  orgId: string;
  /** 這個組織的第一位管理員，寫入都以他的身分做。 */
  admin: Account;
}

export interface PropertyHandle {
  propertyId: string;
  /** 租賃單位編號，依單位代碼。 */
  units: Map<UnitCode, { unitId: string; propertyId: string }>;
}

export interface SeedCtx {
  deps: MockSeedDeps;
  now: Date;
  /** 已平移到執行日的資料。 */
  data: MockData;
  /** 規格基準日到執行日的位移天數。 */
  offsetDays: number;
  steps: SeedStepResult[];
  emails: ReadonlySet<string>;
  accounts: Map<AccountEmail, Account>;
  orgs: Map<OrgCode, OrgHandle>;
  operator: { account: Account; runs: OperatorRuns } | null;
  /** 所有權人代碼到「各組織認領的所有權人編號」。 */
  titleholders: Map<`${OrgCode}:${PartyCode}`, string>;
  properties: Map<PropertyCode, PropertyHandle>;
  movables: Map<MovableCode, string>;
  requests: Map<RequestCode, string>;
  cases: Map<CaseCode, string>;
  listings: Map<ListingCode, string>;
  inquiries: Map<InquiryCode, string>;
  /** 設定時，寫入的交易把資料庫的「現在」撥到這個時間（管理方的動產在案件進行時登記）。 */
  clockAt?: Date | null;
}

export function record(ctx: SeedCtx, step: string, created: boolean): void {
  ctx.steps.push({ step, result: created ? 'created' : 'exists' });
}

/** 正式的寫入路徑現在做不到的項目。不繞過，記下原因，由主控決定怎麼補。 */
export function blocked(ctx: SeedCtx, step: string, reason: string): void {
  ctx.steps.push({ step, result: 'blocked', reason });
}

export function orgOf(ctx: SeedCtx, code: OrgCode): OrgHandle {
  const org = ctx.orgs.get(code);
  if (!org) throw new Error(`組織還沒建立：${code}`);
  return org;
}

export function accountOf(ctx: SeedCtx, email: AccountEmail): Account {
  const account = ctx.accounts.get(email);
  if (!account) throw new Error(`帳號還沒建立：${email}`);
  return account;
}

/** 組織管理員身分的資料庫脈絡。 */
export function orgContextOf(ctx: SeedCtx, code: OrgCode, account?: Account): { kind: 'org'; orgId: string; partyId: string } {
  const org = orgOf(ctx, code);
  return { kind: 'org', orgId: org.orgId, partyId: (account ?? org.admin).partyId };
}
