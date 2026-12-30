import { AsyncLocalStorage } from 'node:async_hooks';
import type { SqlExecutor, TxDriver } from './executor';
import { isUlid } from './ulid';
import { recordOperatorAccess } from '../audit/operator-access';
import { Unauthenticated } from '../request-context';

// withTx：取得資料庫的唯一入口（ADR-0012 決議 10，MIL-80）。
//
// 規則（介面的一部分，呼叫端必須知道）：
// 1. 每次呼叫是一個交易。組織脈絡只用交易範圍的 set_config(..., true)，結束即消失，
//    不用 session 層級的 SET，連線池重用時前一個請求的組織不會外洩。
// 2. callback 內不得有外部 API 呼叫、fs 非同步操作與計時器。交易佔著連線，
//    這類呼叫一慢，連線池就被耗盡；停在交易內太久會被 idle_in_transaction_session_timeout 終止。
//    外部呼叫改寫 outbox，提交後再派送（ADR-0020）。ESLint 只擋直接寫在 callback 裡的 fetch、fs、計時器
//    （eslint.config.mjs）。經由別的函式間接呼叫抓不到，靠 review。
// 3. callback 拋出任何例外，整個交易回滾，原本的例外原樣丟出。
// 4. 不得巢狀呼叫。巢狀會再借一條連線（PGlite 則直接死結），而且兩個交易的脈絡互相看不見。
// 5. tx 只在 callback 執行期間有效，callback 結束後再用會丟錯。
// 6. 人員身分的交易（org 脈絡帶 partyId 與 role）一開始就在同一個交易確認「這個人現在是這個組織的成員，角色和請求當下相同」，並握住到交易結束。
//    不是就丟 Unauthenticated（membership_lost 或 role_changed），callback 不會執行。請求身分是在另一個交易查的，查過之後可能已經被移除或改了角色，
//    所以不能靠它。移除成員與改角色要等握著資格的交易結束：移除先成立就拒絕，動作先開始就算數（control.hold_org_membership，migration 0610）。
//    這裡是唯一的入口，route 與流程不必也不得自己補。沒有人接住 Unauthenticated 時，Next 會回 401 或導向登入（request-context.ts）。
// 7. 不確認成員資格的組織交易只有下面「明確的入口」那幾個函式開得出來（系統工作、沒有人員身分的工作、加入、登入紀錄、已成立的工作）。
//    正式程式的 withTx（database.ts）型別上只收這些與人員脈絡，自己寫的常值編不過；執行期也再檢查一次。
//    用到明確入口的檔案在 org-membership.guard.test.ts 逐檔登記理由。守門是輔助，擋的主體是型別。

// ---------------------------------------------------------------------------
// 脈絡

export type ContextKind = 'org' | 'party' | 'control' | 'operator';

/** 一筆案件資料：案件、合約、簽署標的（合約、文件、證明書、共有人同意要求）、簽署任務或共有人同意書。 */
export interface CaseRecordRef {
  kind: 'case' | 'contract' | 'subject' | 'sign_task' | 'co_owner_consent';
  id: string;
}

/** 組織角色。請求脈絡（request-context.ts）用同一個型別。 */
export type OrgRole = 'admin' | 'staff' | 'viewer';
const ORG_ROLES: readonly string[] = ['admin', 'staff', 'viewer'];

/**
 * 這個交易為什麼不照一般的方式確認成員資格。
 * - managing：移除成員或改角色。仍然確認（成員資格與角色），只是改成先鎖住全部管理員再確認，兩位管理員同時互相移除才不會互等。
 * - joining：成員資格就在這個交易裡建立（建組織、接受邀請、代辦確認），開始時還不是成員。
 * - session：登入、登出、拒絕失效身分的紀錄。寫的是這個帳號自己的 session 與稽核，不讀寫組織的資料。
 * - settling：動作已經成立（發起的交易確認過並提交），這裡只是把結果記回來或收尾。這時拒絕會留下對不起來的紀錄。
 */
export type MembershipException = 'managing' | 'joining' | 'session' | 'settling';

/** 只有下面「明確的入口」的函式開得出來的標記。只在型別上存在。 */
declare const explicitEntry: unique symbol;
type Explicit<T> = T & { readonly [explicitEntry]: true };

/** 組織範圍的交易：一律設定 app.org_id 與 app.home_org_id（這個交易是哪個組織自己開的，見 settingsOf）。 */
interface OrgScope {
  kind: 'org';
  orgId: string;
}

/**
 * 人員身分：組織成員在操作。設定 app.org_id 與 app.party_id，交易開頭確認成員資格與角色。
 * `role` 是請求當下查到的角色，權限判斷用的也是它；資料庫裡已經不同時交易被拒絕，由使用者重新整理再做。
 */
export type MemberContext = OrgScope & { partyId: string; role: OrgRole; membership?: 'managing'; system?: undefined; record?: undefined; unattended?: undefined };

/**
 * 系統工作：排程、派送與簽署回報，沒有人在操作。設定 app.system_task。
 * 案件換手之後，資料仍放在原來的組織，原來的組織讀寫不到（ADR-0122 決議 4，#1593），但到期提醒與簽署結果仍要處理。
 * `record`：這個交易處理的是哪一筆案件資料。稽核、站內通知與信記在那件案件現在的經手方（org.act_for_current_handler）。
 * 開交易時還不知道的，查到之後呼叫 case-store/acting-handler.ts 的 actForCurrentHandler。
 */
export type SystemContext = Explicit<OrgScope & { system: true; record?: CaseRecordRef; partyId?: undefined; membership?: undefined; unattended?: undefined }>;

/** 沒有人員身分、也不是系統工作：只設定組織（app.org_id 與 app.home_org_id）。沒有登入的人從前台寫入（由資料庫函式限定範圍）、平台的檢查指令。讀不到已換手的案件。 */
export type UnattendedContext = Explicit<OrgScope & { unattended: true; partyId?: undefined; membership?: undefined; system?: undefined; record?: undefined }>;

/** 帶當事人、但不確認成員資格：加入、登入紀錄、已成立的工作。稽核記的是這位當事人。 */
export type UnverifiedMemberContext = Explicit<OrgScope & { partyId: string; membership: 'joining' | 'session' | 'settling'; role?: undefined; system?: undefined; record?: undefined; unattended?: undefined }>;

/** 正式程式開組織交易能用的脈絡。 */
export type OrgContext = MemberContext | SystemContext | UnattendedContext | UnverifiedMemberContext;

/**
 * 測試直接準備資料時寫的組織脈絡：欄位都能省。沒帶當事人的不確認成員資格，沒帶角色的只確認成員資格。
 * 只有 createWithTx 直接開出來的 withTx 與 test-tx.ts 收；正式程式的 withTx 不收。
 */
export type LooseOrgContext = OrgScope & { partyId?: string; role?: OrgRole; membership?: MembershipException; system?: true; record?: CaseRecordRef; unattended?: true };

/** 沒有組織的案件成員讀取（承租人）。只設定 app.party_id。 */
export interface PartyContext {
  kind: 'party';
  partyId: string;
}

/** 登入、webhook 查路由、取任務。不設定任何脈絡，組織表一律回傳 0 筆。 */
export interface ControlContext {
  kind: 'control';
}

/**
 * 平台營運者存取某個組織的資料。必須帶工單號。
 * 設定 app.org_id 與 app.home_org_id（目標組織）、app.operator_id、app.ticket_id。
 * 開完交易後、執行 callback 之前，withTx 在同一個交易寫存取紀錄（audit.record_operator_access()，
 * 讀的就是這幾個設定，MIL-82）。紀錄寫不進去時交易失敗，callback 不會執行。
 *
 * `record`：平台為了哪一筆案件資料進入。那件案件換過手時，存取紀錄寫在現在的經手方的鏈並帶案件編號，
 * 不寫在目標組織的鏈，否則前一手推得出之後有動作（#1593）。不是為了特定案件而進入時不帶。
 * 沒有帶的交易一開始就鎖住目標組織的稽核鏈，所以之後不得鎖或寫案件的資料，否則會和換手互等（ADR-0122，#1594）。
 */
export interface OperatorContext {
  kind: 'operator';
  operatorId: string;
  orgId: string;
  ticketId: string;
  record?: CaseRecordRef;
}

export type DbContext = OrgContext | PartyContext | ControlContext | OperatorContext;
/** 測試用：見 LooseOrgContext。 */
export type LooseDbContext = DbContext | LooseOrgContext;
/** 執行期看到的樣子：組織脈絡一律當成欄位都能省的那一種來檢查。 */
type RuntimeContext = LooseOrgContext | PartyContext | ControlContext | OperatorContext;

// ---------------------------------------------------------------------------
// 明確的入口：不確認成員資格的組織交易，脈絡只能由這幾個函式開出來

/** 系統工作：排程、派送、服務商回報，沒有人在操作。有人在操作的動作不得用。 */
export const systemWork = (orgId: string, record?: CaseRecordRef): SystemContext =>
  ({ kind: 'org', orgId, system: true, ...(record ? { record } : {}) }) as SystemContext;

/** 沒有人員身分的組織範圍工作：沒有登入的人從前台寫入、平台的檢查指令。 */
export const unattendedOrg = (orgId: string): UnattendedContext => ({ kind: 'org', orgId, unattended: true }) as UnattendedContext;

/** 加入：成員資格就在這個交易裡建立（建組織、接受邀請、代辦確認）。 */
export const joiningOrg = (orgId: string, partyId: string): UnverifiedMemberContext => ({ kind: 'org', orgId, partyId, membership: 'joining' }) as UnverifiedMemberContext;

/** 登入、登出與拒絕失效身分的紀錄：只寫這個帳號自己的 session 與稽核。 */
export const ownSession = (orgId: string, partyId: string): UnverifiedMemberContext => ({ kind: 'org', orgId, partyId, membership: 'session' }) as UnverifiedMemberContext;

/**
 * 已成立的工作：發起的交易已經確認過成員資格並提交（第一次提交就是成立點），之後的服務商回報、結果寫回與收尾。
 * 這時發起的人被移出組織也要做完，否則平台和外部對不起來、或少一筆紀錄。發起人的下一個新動作照常被拒絕。
 */
export const settledWork = (who: { orgId: string; partyId: string }): UnverifiedMemberContext =>
  ({ kind: 'org', orgId: who.orgId, partyId: who.partyId, membership: 'settling' }) as UnverifiedMemberContext;

// ---------------------------------------------------------------------------
// tx 的型別標記

/**
 * 交易代理。K 標記它是哪一種脈絡開出來的，repository 方法用參數型別限定範圍：
 *   function listObjects(tx: OrgTx)       // org 與 operator 都可以傳
 *   function claimTask(tx: ControlTx)     // 傳 org 的 tx 會讓 tsc 報錯
 */
export interface Tx<K extends ContextKind = ContextKind> {
  readonly kind: K;
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
}

/** 組織範圍：org 脈絡，或平台營運者進入某個組織。 */
export type OrgTx = Tx<'org' | 'operator'>;
export type PartyTx = Tx<'party'>;
export type ControlTx = Tx<'control'>;

// ---------------------------------------------------------------------------
// 開交易的語句

export interface TxOptions {
  /**
   * 正式的入口設 true（database.ts）：組織脈絡必須是人員身分（帶當事人與角色）或明確的入口，否則直接丟錯。
   * 沒設的只有測試：直接準備資料時常只寫組織，或只寫組織與當事人。
   */
  requireActor?: boolean;
  /** 單一語句上限，毫秒。 */
  statementTimeoutMs?: number;
  /** 交易開著卻沒有語句的上限，毫秒。 */
  idleInTransactionTimeoutMs?: number;
  /**
   * 開完交易（BEGIN 與脈絡設定都已送出）後、執行 callback 之前的 hook，與 callback 同一個交易。
   * 拋出例外時整個交易回滾，callback 不會執行。
   * operator 脈絡的存取紀錄（MIL-82）一定先寫，這個 hook 在它之後執行，不能取代或跳過它。
   */
  afterBegin?: (ctx: LooseDbContext, conn: SqlExecutor) => Promise<void>;
}

export const DEFAULT_STATEMENT_TIMEOUT_MS = 15_000;
export const DEFAULT_IDLE_IN_TRANSACTION_TIMEOUT_MS = 10_000;

// 工單號由平台營運者的審核台產生。格式沒有定案，這裡只收字母數字開頭、64 字內的安全字元
const TICKET_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:#-]{0,63}$/;

function requireUlid(value: unknown, field: string): string {
  if (!isUlid(value)) throw new Error(`withTx 脈絡的 ${field} 不是合法的 ULID`);
  return value;
}

function requireTicket(value: unknown): string {
  if (typeof value !== 'string' || value.trim() === '') throw new Error('operator 脈絡必須帶工單號，不得為空');
  if (!TICKET_PATTERN.test(value)) throw new Error('operator 脈絡的工單號格式不符（字母數字開頭，64 字內）');
  return value;
}

/** 脈絡對應的 set_config 設定。每個值都先通過格式檢查，才會被組進 SQL。 */
function settingsOf(ctx: RuntimeContext): Array<[name: string, value: string]> {
  switch (ctx.kind) {
    case 'org': {
      const orgId = requireUlid(ctx.orgId, 'orgId');
      // app.home_org_id：這個交易是哪個組織自己開的。只在這裡設定；中途把 app.org_id 切到別的組織的交易
      //（withCaseMemberTx、withCaseHandlerTx、資料庫的定義者函式）不會跟著換，所以讀不到那個組織只給自己看的資料
      //（主辦組織替案件成員填的姓名，migration 0611）
      const s: Array<[string, string]> = [['app.org_id', orgId], ['app.home_org_id', orgId]];
      if (ctx.partyId !== undefined) s.push(['app.party_id', requireUlid(ctx.partyId, 'partyId')]);
      if (ctx.system !== undefined) {
        if (ctx.system !== true || ctx.partyId !== undefined) throw new Error('withTx 的 system 只給沒有使用者的系統工作');
        s.push(['app.system_task', '1']);
      }
      if (ctx.record !== undefined && ctx.system !== true) throw new Error('withTx 的 record 只給系統工作');
      if (ctx.unattended !== undefined && (ctx.unattended !== true || ctx.partyId !== undefined || ctx.system !== undefined)) throw new Error('withTx 的 unattended 只給沒有人員身分、也不是系統工作的交易');
      return s;
    }
    case 'party':
      return [['app.party_id', requireUlid(ctx.partyId, 'partyId')]];
    case 'control':
      return [];
    case 'operator':
      return [
        ['app.org_id', requireUlid(ctx.orgId, 'orgId')],
        // 平台營運者帶工單進入組織時，讀得到的範圍和那個組織自己相同（見上面 org 脈絡的說明）
        ['app.home_org_id', requireUlid(ctx.orgId, 'orgId')],
        ['app.operator_id', requireUlid(ctx.operatorId, 'operatorId')],
        ['app.ticket_id', requireTicket(ctx.ticketId)],
      ];
    default:
      throw new Error(`withTx 不認得的脈絡種類：${String((ctx as { kind?: unknown }).kind)}`);
  }
}

const MEMBERSHIP_EXCEPTIONS: readonly MembershipException[] = ['managing', 'joining', 'session', 'settling'];

/** 正式的入口：組織脈絡必須說得出是誰在做。人員身分帶當事人與角色；其餘是明確入口開出來的那幾種。 */
function requireActor(ctx: RuntimeContext): void {
  if (ctx.kind !== 'org' || ctx.system === true || ctx.unattended === true) return;
  if (ctx.partyId === undefined) throw new Error('withTx：組織交易必須帶當事人（人員身分），或由明確的入口開出脈絡');
  if (ctx.membership !== undefined && ctx.membership !== 'managing') return;
  if (ctx.role === undefined) throw new Error('withTx：人員身分的交易必須帶請求當下的角色');
}

/** 人員身分的交易：確認成員資格與角色並握住的語句。沒有人在操作的交易與明確入口的例外回 null。值已通過格式檢查。 */
function holdMembershipSql(ctx: RuntimeContext): string | null {
  if (ctx.kind !== 'org') return null;
  if (ctx.membership !== undefined && (ctx.partyId === undefined || !MEMBERSHIP_EXCEPTIONS.includes(ctx.membership))) {
    throw new Error('withTx 的 membership 只給有當事人的組織交易，而且只有登記的幾種');
  }
  if (ctx.role !== undefined && (ctx.partyId === undefined || !ORG_ROLES.includes(ctx.role))) throw new Error('withTx 的角色只給有當事人的組織交易，而且必須是組織角色');
  if (ctx.partyId === undefined || (ctx.membership !== undefined && ctx.membership !== 'managing')) return null;
  const role = ctx.role === undefined ? 'NULL' : `'${ctx.role}'`;
  return `SELECT control.hold_org_membership('${ctx.orgId}', '${ctx.partyId}', ${role}, ${ctx.membership === 'managing'})`;
}

/** control.hold_org_membership 的 SQLSTATE（migration 0610）：查不到成員資格、角色和請求當下不同。 */
const REJECTIONS: Record<string, 'membership_lost' | 'role_changed'> = { OM001: 'membership_lost', OM002: 'role_changed' };
const rejectionOf = (error: unknown): 'membership_lost' | 'role_changed' | undefined =>
  typeof error === 'object' && error !== null ? REJECTIONS[String((error as { code?: unknown }).code)] : undefined;

function timeoutMs(value: number | undefined, fallback: number): number {
  const ms = value ?? fallback;
  if (!Number.isInteger(ms) || ms < 0) throw new Error('逾時設定必須是非負整數毫秒');
  return ms;
}

/**
 * BEGIN、逾時設定、set_config 與成員資格的確認併成一段，由 exec 一次送出，只有一次往返。
 * 值已通過格式檢查（ULID 或工單號），不含引號與反斜線，所以可以直接當字面值組進語句。
 * 組語句的位置只有這裡。
 */
export function buildBeginSql(ctx: RuntimeContext, options: TxOptions = {}): string {
  if (options.requireActor) requireActor(ctx);
  const settings = settingsOf(ctx);
  const statements = [
    'BEGIN',
    `SET LOCAL statement_timeout = ${timeoutMs(options.statementTimeoutMs, DEFAULT_STATEMENT_TIMEOUT_MS)}`,
    `SET LOCAL idle_in_transaction_session_timeout = ${timeoutMs(options.idleInTransactionTimeoutMs, DEFAULT_IDLE_IN_TRANSACTION_TIMEOUT_MS)}`,
  ];
  if (settings.length > 0) {
    statements.push(`SELECT ${settings.map(([name, value]) => `set_config('${name}', '${value}', true)`).join(', ')}`);
  }
  const hold = holdMembershipSql(ctx);
  if (hold !== null) statements.push(hold);
  return statements.join(';\n');
}

// ---------------------------------------------------------------------------
// 執行

/**
 * 平台營運者存取組織資料時，同交易留下紀錄（P0-23 AC5）。系統工作寫明處理哪一筆案件資料時，設定現在的經手方（#1593）。
 * 兩者不可關閉，之後才執行呼叫端的 afterBegin。
 */
async function beginHook(ctx: RuntimeContext, conn: SqlExecutor, extra: TxOptions['afterBegin']): Promise<void> {
  if (ctx.kind === 'operator') await recordOperatorAccess(conn, ctx.record);
  if (ctx.kind === 'org' && ctx.record) await conn.query('SELECT org.act_for_current_handler($1, $2)', [ctx.record.kind, ctx.record.id]);
  await extra?.(ctx, conn);
}

const insideTx = new AsyncLocalStorage<true>();

type AfterBegin = (ctx: RuntimeContext, conn: SqlExecutor) => Promise<void>;

/** 正式程式拿到的 withTx（database.ts）：只收正式的脈絡。正式程式要把 withTx 當參數傳時用這個型別。 */
export type AppWithTx = <C extends DbContext, R>(ctx: C, fn: (tx: Tx<C['kind']>) => Promise<R>) => Promise<R>;
/** createWithTx 直接開出來的 withTx：另外收測試寫的寬鬆脈絡。 */
export type WithTx = <C extends LooseDbContext, R>(ctx: C, fn: (tx: Tx<C['kind']>) => Promise<R>) => Promise<R>;

/**
 * 綁定一個驅動的 withTx。應用程式用 database.ts 匯出的預設版本（requireActor，型別只收正式的脈絡）；
 * 測試用這個注入 PGlite，準備資料時得只寫組織。正式程式不得直接呼叫（org-membership.guard.test.ts）。
 */
export function createWithTx(driver: TxDriver, options: TxOptions = {}): WithTx {
  return async (ctx, fn) => {
    if (insideTx.getStore()) throw new Error('withTx 不得巢狀呼叫：交易內要用外層給的 tx');
    // 先驗證再借連線：格式錯誤的請求不佔連線池
    const beginSql = buildBeginSql(ctx, options);
    const afterBegin: AfterBegin = (c, conn) => beginHook(c, conn, options.afterBegin);

    const lease = await driver.acquire();
    let broken = false;
    try {
      return await insideTx.run(true, () => runInTransaction(lease.conn, ctx, beginSql, afterBegin, fn));
    } catch (error) {
      try {
        await lease.conn.exec('ROLLBACK');
      } catch {
        broken = true; // 連線狀態不明，不得放回連線池
      }
      const rejected = rejectionOf(error);
      if (rejected) throw new Unauthenticated(undefined, rejected);
      throw error;
    } finally {
      lease.release(broken);
    }
  };
}

const managingTxs = new WeakSet<object>();

/** 這個交易是不是以 membership: 'managing' 開的。移除成員與改角色必須用這種交易，否則兩位管理員同時互相移除會互等。 */
export const isManagingTx = (tx: Tx): boolean => managingTxs.has(tx);

async function runInTransaction<C extends LooseDbContext, R>(
  conn: SqlExecutor,
  ctx: C,
  beginSql: string,
  afterBegin: AfterBegin,
  fn: (tx: Tx<C['kind']>) => Promise<R>,
): Promise<R> {
  await conn.exec(beginSql);
  await afterBegin(ctx, conn);
  let open = true;
  const tx: Tx<C['kind']> = {
    kind: ctx.kind,
    query: (sql, params) => {
      if (!open) return Promise.reject(new Error('tx 已結束：callback 回傳後不得再使用'));
      return conn.query(sql, params);
    },
  };
  if (ctx.kind === 'org' && (ctx as LooseOrgContext).membership === 'managing') managingTxs.add(tx);
  let result: R;
  try {
    result = await fn(tx);
  } finally {
    open = false;
  }
  await conn.exec('COMMIT');
  return result;
}
