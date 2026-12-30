import { AsyncLocalStorage } from 'node:async_hooks';
import type { SqlExecutor, TxDriver } from './executor';
import { keptReason } from './tx-refusal';
import { BODY_SAVEPOINT, txKeptTables } from './with-tx';

// 自動檢查：被拒絕的請求不得留下寫入（#1720）。只給測試用，正式程式不 import。
//
// withTx 的骨架已經讓「callback 回傳 400 以上的回應」回滾。它管不到兩種情況：
//   - callback 回傳的不是 Response（{ ok: false } 這類結果），呼叫端在交易外才轉成 4xx；
//   - 一個請求開好幾個交易：前面的交易已經提交，後面的步驟才失敗。
// 這兩種只能在「整個請求」的層次看：route 最後回了 400 以上，過程中卻有交易提交了寫入。
//
// 做法：
//   1. vitest 載入 src/app/api/**/route.ts 時，把匯出的 GET、POST… 包一層 auditedRoute（scripts/ci/route-audit-plugin.mjs）。
//      所以每一個呼叫 route 的測試都自動受檢，不必改測試。
//   2. 測試的資料庫驅動包一層 observedDriver（route-test-kit.ts 的 setupRouteDb）：每個交易提交前，
//      讀 pg_stat_xact_all_tables 算出這個交易寫了哪些表、幾列。
//   3. route 回 400 以上、沒有 keepWrites 標記，而且這個請求裡有交易提交了寫入：丟錯，測試失敗，訊息列出寫了哪些表。
//      交易內用 keepTxWrites（with-tx.ts）聲明過的表不算，沒聲明的表照算。
//
//   4. route 丟例外（正式環境是 500）而且先前有交易提交了寫入：同樣丟錯。
//   5. route 已經回了 400 以上，之後才有交易提交寫入（沒有等完成的背景寫入）：記下來，測試換資料庫或收尾時丟錯。
//
// 看不到的：沒有經過 setupRouteDb 的測試（各自建驅動的 *.pg.test.ts 等）、檔案與外部服務的寫入、
// 不經過 withTx 的連線、TRUNCATE 與序號（pg_stat_xact_all_tables 不計）、用 2xx 表達的拒絕。

/** 一個交易提交時留下的寫入：表名對列數。 */
export type TableWrites = Record<string, number>;

interface RequestScope {
  label: string;
  commits: TableWrites[];
  /** route 已經回應（或丟例外）。之後才提交的交易另外記。refused：那個回應算被拒絕。 */
  closed?: { refused: boolean; status: string };
}

/** 回應之後才提交的寫入。由 takeLateHalfWrites 取走並清空。 */
let lateHalfWrites: string[] = [];

/** 取走「回應 400 以上之後才提交的寫入」的紀錄。route-test-kit 在換資料庫與收尾時呼叫，有內容就讓測試失敗。 */
export function takeLateHalfWrites(): string[] {
  const taken = lateHalfWrites;
  lateHalfWrites = [];
  return taken;
}

const requestScope = new AsyncLocalStorage<RequestScope>();

export class HalfWriteError extends Error {
  override readonly name = 'HalfWriteError';
}

type RouteHandler<A extends unknown[]> = (...args: A) => Promise<Response> | Response;

/** 包住一個 route handler：回應 400 以上卻有交易提交了寫入時丟 HalfWriteError。 */
export function auditedRoute<A extends unknown[]>(handler: RouteHandler<A>, label: string): (...args: A) => Promise<Response> {
  const audited = async (...args: A) => {
    // 測試在一個 route 裡再呼叫另一個 route 時，各算各的
    const scope: RequestScope = { label, commits: [] };
    let response: Response;
    try {
      response = await requestScope.run(scope, async () => handler(...args));
    } catch (error) {
      scope.closed = { refused: true, status: '丟出例外' };
      // 丟例外在正式環境是 500：先前提交的寫入一樣是留下一半
      const written = writtenOf(scope);
      if (written.length === 0) throw error;
      throw new HalfWriteError(`${label} 丟出例外（正式環境回 500），但這個請求有 ${written.length} 個交易提交了寫入（#1720）：\n${detailOf(written)}\n原本的例外：${error instanceof Error ? error.message : String(error)}`, {
        cause: error,
      });
    }
    const refused = response instanceof Response && response.status >= 400 && keptReason(response) === undefined;
    scope.closed = { refused, status: `回應 ${response instanceof Response ? response.status : '不是 Response'}` };
    assertNoHalfWrite(response, scope);
    return response;
  };
  return Object.assign(audited, { [AUDITED]: label });
}

const AUDITED = Symbol.for('rent-poc.half-write-audited');

/** 這個 handler 有沒有被 auditedRoute 包過。回標籤，沒包過回 null。守門測試用它確認外掛真的生效。 */
export function auditedLabelOf(handler: unknown): string | null {
  const label = typeof handler === 'function' ? (handler as unknown as Record<symbol, unknown>)[AUDITED] : undefined;
  return typeof label === 'string' ? label : null;
}

/**
 * 測試在一個請求進行到一半時，模擬「另一個人」做的事（例如在 mock 的掛鉤裡直接改資料庫）時用它包起來：
 * 裡面的交易不算在外面那個請求頭上。PGlite 只有一條連線，真的並行排不出來，測試只能這樣插進去。
 * 只給測試用。正式程式沒有這種需要：另一個人的請求本來就是另一個請求。
 */
export function asAnotherRequest<T>(fn: () => Promise<T>): Promise<T> {
  return requestScope.exit(fn);
}

const writtenOf = (scope: RequestScope): TableWrites[] => scope.commits.filter((tables) => Object.keys(tables).length > 0);
const tablesText = (tables: TableWrites): string => Object.entries(tables).map(([table, rows]) => `${table} ${rows} 列`).join('、');
const detailOf = (written: TableWrites[]): string => written.map((tables, i) => `  交易 ${i + 1}：${tablesText(tables)}`).join('\n');

function assertNoHalfWrite(response: unknown, scope: RequestScope): void {
  if (!(response instanceof Response) || response.status < 400 || keptReason(response) !== undefined) return;
  const written = writtenOf(scope);
  if (written.length === 0) return;
  const detail = detailOf(written);
  throw new HalfWriteError(
    `${scope.label} 回應 ${response.status}，但這個請求有 ${written.length} 個交易提交了寫入（#1720：被拒絕的請求不得留下寫入）：\n${detail}\n` +
      '修法：讓拒絕發生在寫入之前；結果不是 Response 的交易改用 withTxCommitIf；跨交易的流程把寫入移到會失敗的步驟之後。\n' +
      '確實必須留下時，用 keepWrites(response, 理由) 或 keepTxWrites(理由, 表) 標記，並在 kept-writes.guard.test.ts 登記。',
  );
}

const STATS_SQL = `SELECT schemaname || '.' || relname AS t, (n_tup_ins + n_tup_upd + n_tup_del)::int AS n
                     FROM pg_stat_xact_all_tables
                    WHERE n_tup_ins + n_tup_upd + n_tup_del > 0 AND schemaname NOT IN ('pg_catalog', 'pg_toast', 'information_schema')`;

async function readStats(conn: SqlExecutor): Promise<TableWrites> {
  const { rows } = await conn.query<{ t: string; n: number }>(STATS_SQL);
  return Object.fromEntries(rows.map((r) => [r.t, Number(r.n)]));
}

/** a 減 b，只留大於 0 的表。 */
function minus(a: TableWrites, b: TableWrites): TableWrites {
  const out: TableWrites = {};
  for (const [table, rows] of Object.entries(a)) {
    const left = rows - (b[table] ?? 0);
    if (left > 0) out[table] = left;
  }
  return out;
}

function plus(a: TableWrites, b: TableWrites): TableWrites {
  const out: TableWrites = { ...a };
  for (const [table, rows] of Object.entries(b)) out[table] = (out[table] ?? 0) + rows;
  return out;
}

const SAVEPOINT = /^\s*SAVEPOINT\s+("?)([A-Za-z_][A-Za-z0-9_]*)\1\s*;?\s*$/i;
const ROLLBACK_TO = /^\s*ROLLBACK\s+TO\s+(?:SAVEPOINT\s+)?("?)([A-Za-z_][A-Za-z0-9_]*)\1/i;
const RELEASE = /^\s*RELEASE\s+(?:SAVEPOINT\s+)?("?)([A-Za-z_][A-Za-z0-9_]*)\1/i;
const ENDS_WITH_COMMIT = /(?:^|;)\s*COMMIT\s*;?\s*$/i;

/** 建立 savepoint 那一刻的統計，與那一刻已經算作「收回」的量。兩者相減就是當時留下的淨寫入。 */
interface SavepointMark {
  name: string;
  stats: TableWrites;
  undone: TableWrites;
}

/**
 * 包住測試的資料庫驅動。在受檢的請求裡（auditedRoute），每個交易提交前算出它寫了哪些表。
 * pg_stat_xact_all_tables 的數字含同一條連線先前還沒結算的交易，也含收回到 savepoint 的寫入，
 * 所以在 BEGIN 之後取基準，收回到 savepoint 時把那一段扣掉。不在受檢的請求裡時完全不多查。
 */
export function observedDriver(driver: TxDriver): TxDriver {
  return {
    close: () => driver.close(),
    async acquire() {
      const lease = await driver.acquire();
      const inner = lease.conn;
      let baseline: TableWrites | null = null;
      let undone: TableWrites = {};
      // savepoint 是堆疊：收回或釋放一個，比它晚建的都跟著消失；同一個名稱可以重複建，認最後建的那一個
      let marks: SavepointMark[] = [];
      const lastIndexOf = (name: string): number => marks.map((m) => m.name).lastIndexOf(name);

      // 收回到 savepoint 之後才讀：收回之前交易可能在失敗的狀態（savepoint 裡的語句出錯），那時任何查詢都會被拒絕。
      // 收回不會讓統計的數字變小，所以之後讀到的和之前相同。
      // 收回之後，留下的淨寫入回到建立那一刻的量：「收回」的量 = 之後多出來的統計，加上建立當時已經收回的。
      // 這樣算，巢狀收回與同一個 savepoint 重複收回都不會把同一段寫入扣兩次（盲審必改 3，PR #1740）
      const afterRollbackTo = async (name: string): Promise<void> => {
        const index = lastIndexOf(name);
        if (index < 0) return;
        const mark = marks[index];
        undone = plus(minus(await readStats(inner), mark.stats), mark.undone);
        marks = marks.slice(0, index + 1);
      };
      const track = async (sql: string, run: () => Promise<unknown>): Promise<unknown> => {
        const scope = requestScope.getStore();
        if (!scope) return run();
        if (/^\s*BEGIN\b/i.test(sql)) {
          const result = await run();
          baseline = await readStats(inner);
          undone = {};
          marks = [];
          return result;
        }
        if (baseline === null) return run();
        const savepoint = SAVEPOINT.exec(sql);
        if (savepoint) {
          const result = await run();
          const now = await readStats(inner);
          marks.push({ name: savepoint[2].toLowerCase(), stats: now, undone });
          // operator 脈絡的存取紀錄寫在這個 savepoint 之前，不算 callback 的寫入
          if (savepoint[2] === BODY_SAVEPOINT) baseline = now;
          return result;
        }
        const rollbackTo = ROLLBACK_TO.exec(sql);
        if (rollbackTo && !ENDS_WITH_COMMIT.test(sql)) {
          const result = await run();
          await afterRollbackTo(rollbackTo[2].toLowerCase());
          return result;
        }
        const release = RELEASE.exec(sql);
        if (release) {
          // 釋放：它和比它晚建的都併進外層，寫入照算，只是不能再收回到它們
          const index = lastIndexOf(release[2].toLowerCase());
          if (index >= 0) marks = marks.slice(0, index);
          return run();
        }
        if (ENDS_WITH_COMMIT.test(sql)) {
          // operator 脈絡被拒絕時「收回到 callback 之前再提交」：基準就取在那個 savepoint，所以 callback 寫的全部不算
          if (rollbackTo) {
            scope.commits.push({});
            baseline = null;
            return run();
          }
          // keepTxWrites 聲明過的表不算：它寫的不是被拒絕的那個操作。沒聲明的表照算
          const written = minus(minus(await readStats(inner), baseline), undone);
          for (const table of txKeptTables()) delete written[table];
          scope.commits.push(written);
          // route 已經回了 400 以上（或丟了例外），這個交易才提交：當時的檢查看不到，另外記下來
          if (scope.closed?.refused && Object.keys(written).length > 0) lateHalfWrites.push(`${scope.label} ${scope.closed.status}之後，才有交易提交了寫入：${tablesText(written)}`);
          baseline = null;
        }
        return run();
      };

      const conn: SqlExecutor = {
        exec: (sql) => track(sql, () => inner.exec(sql)),
        query: <T = Record<string, unknown>>(sql: string, params?: unknown[]) => track(sql, () => inner.query<T>(sql, params)) as Promise<{ rows: T[] }>,
      };
      return { conn, release: (broken) => lease.release(broken) };
    },
  };
}
