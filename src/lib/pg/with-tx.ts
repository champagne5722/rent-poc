import { AsyncLocalStorage } from 'node:async_hooks';
import type { SqlExecutor, TxDriver } from './executor';
import { isUlid } from './ulid';
import { recordOperatorAccess } from '../audit/operator-access';
import { isRefusedResult } from './tx-refusal';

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
//    callback 回傳狀態碼 400 以上的 Response（直接回傳，或包在物件、陣列裡一層），或呼叫了 rollbackOnReturn()，也整個回滾，回傳值原樣回傳（#1720）。
//    被拒絕的請求不得留下寫入。必須留下的少數地方用 tx-refusal.ts 的 keepWrites 標記並說明理由。
//    例外：operator 脈絡的存取紀錄在回傳 4xx 時仍然留下（呼叫端拿到了回應，算存取過），只收回 callback 寫的。
// 4. 不得巢狀呼叫。巢狀會再借一條連線（PGlite 則直接死結），而且兩個交易的脈絡互相看不見。
// 5. tx 只在 callback 執行期間有效，callback 結束後再用會丟錯。

// ---------------------------------------------------------------------------
// 脈絡

export type ContextKind = 'org' | 'party' | 'control' | 'operator';

/** 一筆案件資料：案件、合約、簽署標的（合約、文件、證明書、共有人同意要求）、簽署任務或共有人同意書。 */
export interface CaseRecordRef {
  kind: 'case' | 'contract' | 'subject' | 'sign_task' | 'co_owner_consent';
  id: string;
}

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
} & ({ partyId?: string; system?: undefined; record?: undefined } | { partyId?: undefined; system: true; record?: CaseRecordRef });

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

function timeoutMs(value: number | undefined, fallback: number): number {
  const ms = value ?? fallback;
  if (!Number.isInteger(ms) || ms < 0) throw new Error('逾時設定必須是非負整數毫秒');
  return ms;
}

/**
 * BEGIN、逾時設定與 set_config 併成一段，由 exec 一次送出，只有一次往返。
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

/** 目前這個交易的狀態。rollback 為真時，callback 正常回傳也回滾。 */
interface TxState {
  rollback: boolean;
  /** keepTxWrites 聲明要留下的表（schema.table）對理由。 */
  kept: Map<string, string>;
}

const insideTx = new AsyncLocalStorage<TxState>();

/**
 * 要求目前的交易在 callback 回傳後回滾，回傳值照常交給呼叫端（#1720）。
 * 給「結果不是 Response」的流程用：{ ok: false } 這類結果由呼叫端在交易外轉成 4xx，骨架看不出它是拒絕。
 * 一般不直接呼叫，用 database.ts 的 withTxCommitIf。不在交易內呼叫時丟錯。
 */
export function rollbackOnReturn(): void {
  const state = insideTx.getStore();
  if (!state) throw new Error('rollbackOnReturn 必須在 withTx 的 callback 內呼叫');
  state.rollback = true;
}

/**
 * 聲明目前這個交易對這幾張表的寫入要留下，就算整個請求最後被拒絕（#1720）。reason 寫明為什麼，不得空白。
 * 給「結果不是 Response」的交易與一個請求開好幾個交易的流程用：寫的不是使用者被拒絕的那個操作
 * （例如送簽前重新帶入平台的資料），或拒絕本身就要留紀錄（例如專任阻擋的稽核事件）。
 * tables 必須列出表名（schema.table）：沒列到的表仍然受檢，聲明不會蓋掉同一個交易裡別的遺留寫入。
 * 交易本身照常提交或回滾，這個聲明只讓「回應 400 以上卻留下寫入」的檢查不把這幾張表算進去（half-write-test-kit.ts）。
 * 位置由 kept-writes.guard.test.ts 列管。callback 回傳 Response 的交易用 tx-refusal.ts 的 keepWrites。
 */
export function keepTxWrites(reason: string, tables: readonly string[]): void {
  if (reason.trim() === '') throw new Error('keepTxWrites 必須說明保留寫入的理由');
  if (tables.length === 0 || tables.some((t) => !/^[a-z_]+\.[a-z_]+$/.test(t))) throw new Error('keepTxWrites 必須列出要留下的表（schema.table）');
  // 不在 withTx 的交易內（測試直接拿連線呼叫 repository）時沒有東西可聲明：它不影響資料，所以不丟錯
  const state = insideTx.getStore();
  if (state) for (const table of tables) state.kept.set(table, reason);
}

/** 目前的交易用 keepTxWrites 聲明要留下的表。不在交易內回空清單。只給檢查用。 */
export function txKeptTables(): string[] {
  return [...(insideTx.getStore()?.kept.keys() ?? [])];
}

/** 稽核事件寫入時動到的表。聲明「留稽核事件」時用它，不必各自列。 */
export const AUDIT_EVENT_TABLES = ['audit.events', 'audit.chain_heads'] as const;

/** operator 脈絡在存取紀錄之後、callback 之前設的 savepoint。被拒絕時只收回 callback 寫的。 */
export const BODY_SAVEPOINT = 'with_tx_body';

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
      const state: TxState = { rollback: false, kept: new Map() };
      return await insideTx.run(state, () => runInTransaction(lease.conn, ctx, beginSql, afterBegin, fn, state));
    } catch (error) {
      try {
        await lease.conn.exec('ROLLBACK');
      } catch {
        broken = true; // 連線狀態不明，不得放回連線池
      }
      throw error;
    } finally {
      lease.release(broken);
    }
  };
}

async function runInTransaction<C extends DbContext, R>(
  conn: SqlExecutor,
  ctx: C,
  beginSql: string,
  afterBegin: AfterBegin,
  fn: (tx: Tx<C['kind']>) => Promise<R>,
  state: TxState,
): Promise<R> {
  await conn.exec(beginSql);
  await afterBegin(ctx, conn);
  const keepsAccessRecord = ctx.kind === 'operator';
  if (keepsAccessRecord) await conn.exec(`SAVEPOINT ${BODY_SAVEPOINT}`);
  let open = true;
  const tx: Tx<C['kind']> = {
    kind: ctx.kind,
    query: (sql, params) => {
      if (!open) return Promise.reject(new Error('tx 已結束：callback 回傳後不得再使用'));
      return conn.query(sql, params);
    },
  };
  let result: R;
  try {
    result = await fn(tx);
  } finally {
    open = false;
  }
  // 被拒絕的結果不留下寫入（#1720）。operator 脈絡留下存取紀錄，只收回 callback 寫的
  if (state.rollback || isRefusedResult(result)) {
    await conn.exec(keepsAccessRecord ? `ROLLBACK TO SAVEPOINT ${BODY_SAVEPOINT};\nCOMMIT` : 'ROLLBACK');
    return result;
  }
  await conn.exec('COMMIT');
  return result;
}
