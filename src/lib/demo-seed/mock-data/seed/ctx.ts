import type { Account } from '../../../auth/account-service';
import type { FileStore } from '../../../file-store';
import type { Mailer } from '../../../mailer';
import type { OperatorRuns } from '../../../ownership/desk';
import { withTx } from '../../../pg/database';
import type { MemberContext, OrgRole } from '../../../pg/with-tx';
import type { SigningProvider } from '../../../signing-module/provider';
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
  /**
   * 點點簽的簽署服務商（#973）。給了就是 live 模式：還在簽署中的文件向它建真的任務，已完成的歷史仍用模擬服務商。
   * 沒給時看 env 有沒有點點簽金鑰（DOTTEDSIGN_CLIENT_ID 與 DOTTEDSIGN_CLIENT_SECRET），都沒有就是 mock 模式，行為不變。
   * 測試用假的服務商，不連真的沙盒。
   */
  signingProvider?: SigningProvider;
  /** 驗收專用委託案件的數量（#1188）。沒給時用完整數量（seed/acceptance-mandate.ts）。只有測試縮小它，節省建資料的時間。 */
  acceptanceMandates?: { terminations: number; repairs: number };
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
  /** 送簽的 PDF 另存一份到檔案儲存區（補示範資料用，#1214）：行程中斷後，下一次執行才簽得完、存得到已簽 PDF（signing.ts）。 */
  keepSentPdf?: boolean;
  /** 不建驗收專用的組織（測試用，見 MockSeedOptions.skipAcceptance）。 */
  skipAcceptance?: boolean;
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

/** 組織第一位管理員身分的資料庫脈絡。建組織的人就是管理員，角色固定是 admin。 */
export function adminContextOf(org: OrgHandle): MemberContext {
  return { kind: 'org', orgId: org.orgId, partyId: org.admin.partyId, role: 'admin' };
}

/** 組織管理員身分的資料庫脈絡，組織用代碼找。 */
export function orgContextOf(ctx: SeedCtx, code: OrgCode): MemberContext {
  return adminContextOf(orgOf(ctx, code));
}

const ORG_ROLES: readonly string[] = ['admin', 'staff', 'viewer'] satisfies OrgRole[];

/**
 * 不一定是管理員的成員（承辦人、指定的經紀人員、執業人員本人）的資料庫脈絡。
 * 角色不用猜的：withTx 開交易時比對資料庫裡的角色，不同就拒絕，所以先讀現在的角色。
 * 自己開一個 control 交易，不得在別的交易裡呼叫（交易不得巢狀）。
 */
export async function memberContextOf(orgId: string, partyId: string): Promise<MemberContext> {
  const role = await withTx({ kind: 'control' }, async (tx) =>
    (await tx.query<{ role: string }>('SELECT m.role FROM control.org_memberships m JOIN control.users u ON u.id = m.user_id WHERE m.org_id = $1 AND u.party_id = $2', [orgId, partyId])).rows[0]?.role,
  );
  if (role === undefined) throw new Error(`示範資料：當事人 ${partyId} 不是組織 ${orgId} 的成員，開不出人員身分的交易`);
  if (!ORG_ROLES.includes(role)) throw new Error(`示範資料：當事人 ${partyId} 在組織 ${orgId} 的角色不是組織角色：${role}`);
  return { kind: 'org', orgId, partyId, role: role as OrgRole };
}
