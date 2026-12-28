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
// 6. 組織成員的動作（org 脈絡帶 partyId）一開始就在同一個交易確認「這個人現在是這個組織的成員」，並握住到交易結束。
//    不是就丟 Unauthenticated（membership_lost），callback 不會執行。請求身分是在另一個交易查的，查過之後可能已經被移除，
//    所以不能靠它。移除成員要等握著資格的交易結束：移除先成立就拒絕，動作先開始就算數（control.hold_org_membership，migration 0610）。
//    這裡是唯一的入口，route 與流程不必也不得自己補。不確認的例外要寫 membership，並在 org-membership.guard.test.ts 登記理由。

// ---------------------------------------------------------------------------
// 脈絡

export type ContextKind = 'org' | 'party' | 'control' | 'operator';

/** 一筆案件資料：案件、合約、簽署標的（合約、文件、證明書、共有人同意要求）、簽署任務或共有人同意書。 */
export interface CaseRecordRef {
  kind: 'case' | 'contract' | 'subject' | 'sign_task' | 'co_owner_consent';
  id: string;
}

/**
 * 這個交易為什麼不照一般的方式確認成員資格。只有下面幾種，每個用到的檔案都要在 org-membership.guard.test.ts 登記。
 * - managing：移除成員或改角色。仍然確認，只是改成先鎖住全部管理員再確認自己還在，兩位管理員同時互相移除才不會互等。
 * - joining：成員資格就在這個交易裡建立（建組織、接受邀請、代辦確認），開始時還不是成員。
 * - session：登入、登出、拒絕失效身分的紀錄。寫的是這個帳號自己的 session 與稽核，不讀寫組織的資料。
 * - settling：動作已經成立、外部服務也已經呼叫，這裡只是把結果記回來或收尾（簽署的派送與撤回）。這時拒絕會留下對不起來的紀錄。
 */
export type MembershipException = 'managing' | 'joining' | 'session' | 'settling';

/**
 * 一般請求、逐組織的 job。設定 app.org_id，有 partyId 時再設 app.party_id。
 *
 * `system`：排程、派送與簽署回報這類沒有人在操作的工作才寫 `system: true`。
 * 案件換手之後，資料仍放在原來的組織，原來的組織讀寫不到（ADR-0122 決議 4，#1593），但到期提醒與簽署結果仍要處理。
 * 使用者操作的交易（有 partyId）不得設，型別也擋下。忘了寫的結果是讀不到已換手的案件，不是洩漏。
 *
 * `record`：這個交易處理的是哪一筆案件資料。稽核、站內通知與信記在那件案件現在的經手方（org.act_for_current_handler）。
 * 開交易時還不知道的，查到之後呼叫 case-store/acting-handler.ts 的 actForCurrentHandler。
 */
export type OrgContext = {
  kind: 'org';
  orgId: string;
} & (
  | { partyId?: string; membership?: undefined; system?: undefined; record?: undefined }
  | { partyId: string; membership?: MembershipException; system?: undefined; record?: undefined }
  | { partyId?: undefined; membership?: undefined; system: true; record?: CaseRecordRef }
);

/** 組織成員在操作的脈絡。 */
export type MemberContext = Extract<OrgContext, { partyId: string }>;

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
 * 設定 app.org_id（目標組織）、app.operator_id、app.ticket_id。
 * 開完交易後、執行 callback 之前，withTx 在同一個交易寫存取紀錄（audit.record_operator_access()，
 * 讀的就是這三個設定，MIL-82）。紀錄寫不進去時交易失敗，callback 不會執行。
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
  /** 單一語句上限，毫秒。 */
  statementTimeoutMs?: number;
  /** 交易開著卻沒有語句的上限，毫秒。 */
  idleInTransactionTimeoutMs?: number;
  /**
   * 開完交易（BEGIN 與脈絡設定都已送出）後、執行 callback 之前的 hook，與 callback 同一個交易。
   * 拋出例外時整個交易回滾，callback 不會執行。
   * operator 脈絡的存取紀錄（MIL-82）一定先寫，這個 hook 在它之後執行，不能取代或跳過它。
   */
  afterBegin?: (ctx: DbContext, conn: SqlExecutor) => Promise<void>;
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
function settingsOf(ctx: DbContext): Array<[name: string, value: string]> {
  switch (ctx.kind) {
    case 'org': {
      const s: Array<[string, string]> = [['app.org_id', requireUlid(ctx.orgId, 'orgId')]];
      if (ctx.partyId !== undefined) s.push(['app.party_id', requireUlid(ctx.partyId, 'partyId')]);
      if (ctx.system !== undefined) {
        if (ctx.system !== true || ctx.partyId !== undefined) throw new Error('withTx 的 system 只給沒有使用者的系統工作');
        s.push(['app.system_task', '1']);
      }
      if (ctx.record !== undefined && ctx.system !== true) throw new Error('withTx 的 record 只給系統工作');
      return s;
    }
    case 'party':
      return [['app.party_id', requireUlid(ctx.partyId, 'partyId')]];
    case 'control':
      return [];
    case 'operator':
      return [
        ['app.org_id', requireUlid(ctx.orgId, 'orgId')],
        ['app.operator_id', requireUlid(ctx.operatorId, 'operatorId')],
        ['app.ticket_id', requireTicket(ctx.ticketId)],
      ];
    default:
      throw new Error(`withTx 不認得的脈絡種類：${String((ctx as { kind?: unknown }).kind)}`);
  }
}

const MEMBERSHIP_EXCEPTIONS: readonly MembershipException[] = ['managing', 'joining', 'session', 'settling'];

/** 組織成員的動作：確認成員資格並握住的語句。沒有人在操作的交易與登記的例外回 null。值已通過 settingsOf 的格式檢查。 */
function holdMembershipSql(ctx: DbContext): string | null {
  if (ctx.kind !== 'org') return null;
  if (ctx.membership !== undefined && (ctx.partyId === undefined || !MEMBERSHIP_EXCEPTIONS.includes(ctx.membership))) {
    throw new Error('withTx 的 membership 只給有當事人的組織交易，而且只有登記的幾種');
  }
  if (ctx.partyId === undefined || (ctx.membership !== undefined && ctx.membership !== 'managing')) return null;
  return `SELECT control.hold_org_membership('${ctx.orgId}', '${ctx.partyId}', ${ctx.membership === 'managing'})`;
}

/** control.hold_org_membership 查不到成員資格時的 SQLSTATE（migration 0610）。 */
const NOT_A_MEMBER = 'OM001';
const isNotAMember = (error: unknown): boolean => typeof error === 'object' && error !== null && (error as { code?: unknown }).code === NOT_A_MEMBER;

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
export function buildBeginSql(ctx: DbContext, options: TxOptions = {}): string {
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
async function beginHook(ctx: DbContext, conn: SqlExecutor, extra: TxOptions['afterBegin']): Promise<void> {
  if (ctx.kind === 'operator') await recordOperatorAccess(conn, ctx.record);
  if (ctx.kind === 'org' && ctx.record) await conn.query('SELECT org.act_for_current_handler($1, $2)', [ctx.record.kind, ctx.record.id]);
  await extra?.(ctx, conn);
}

const insideTx = new AsyncLocalStorage<true>();

type AfterBegin = (ctx: DbContext, conn: SqlExecutor) => Promise<void>;

export type WithTx = <C extends DbContext, R>(ctx: C, fn: (tx: Tx<C['kind']>) => Promise<R>) => Promise<R>;

/** 綁定一個驅動的 withTx。應用程式用 database.ts 匯出的預設版本，測試用這個注入 PGlite。 */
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
      if (isNotAMember(error)) throw new Unauthenticated(undefined, 'membership_lost');
      throw error;
    } finally {
      lease.release(broken);
    }
  };
}

const managingTxs = new WeakSet<object>();

/** 這個交易是不是以 membership: 'managing' 開的。移除成員與改角色必須用這種交易，否則兩位管理員同時互相移除會互等。 */
export const isManagingTx = (tx: Tx): boolean => managingTxs.has(tx);

async function runInTransaction<C extends DbContext, R>(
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
  if (ctx.kind === 'org' && ctx.membership === 'managing') managingTxs.add(tx);
  let result: R;
  try {
    result = await fn(tx);
  } finally {
    open = false;
  }
  await conn.exec('COMMIT');
  return result;
}
