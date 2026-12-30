import { isValidElement, type ReactNode } from 'react';
import { getAccessFallbackHTTPStatus, isHTTPAccessFallbackError } from 'next/dist/client/components/http-access-fallback/http-access-fallback';
import { getURLFromRedirectError } from 'next/dist/client/components/redirect';
import { isRedirectError } from 'next/dist/client/components/redirect-error';
import type { PGliteInterface } from '@electric-sql/pglite';
import { hashSessionToken, newSessionToken } from '../auth/crypto';
import { requestContext } from '../current-request-context';
import { runMockSeed } from '../demo-seed/mock-data/seed/run';
import { pgliteDriver } from '../pg/drivers';
import type { TxDriver } from '../pg/executor';
import { setupRouteDb } from '../pg/route-test-kit';
import { useTxDriver as installTxDriver } from '../pg/test-tx';
import { newUlid } from '../pg/ulid';

// stale-membership-suite.ts 的工具：灌好示範種子的資料庫、真的登入紀錄，以及「第 k 個交易開始之前資格消失」的注入（議題 #1789）。
// 請求身分走正式的 requestContext()，登錄走正式的查詢，沒有替身；只有連線的取得被包一層，用來數交易與動手腳。

/** 資格怎麼消失：被移出組織，或角色被改成唯讀。 */
export type Loss = 'removed' | 'demoted';
export type Row = Record<string, string> & { org_id: string };
/** 用資料庫擁有者的身分讀種子的資料，給候選資料與請求內容用。 */
export type Read = <T = Row>(sql: string, params?: unknown[]) => Promise<T[]>;

interface Member {
  orgId: string;
  userId: string;
  token: string;
  /** 原本的成員列，補回來時用。 */
  row: unknown;
}

/** 一次呼叫的結果。`threw` 是框架不認得的例外，正式環境會變成伺服器錯誤。 */
export interface Outcome {
  /** 回應的狀態碼；頁面正常畫完是 200，轉到登入頁是 401。 */
  status: number;
  threw?: string;
  /** 這次開了幾個交易。 */
  txs: number;
  detail: string;
}

/** 框架認得的例外轉成它會給的狀態碼，認不得的回 undefined。判斷用框架自己的函式，升級後改了格式這裡會失敗。 */
function statusOfThrown(error: unknown): { status: number; detail: string } | undefined {
  if (isRedirectError(error)) {
    const url = getURLFromRedirectError(error);
    return { status: /^\/login(\?|$)/.test(url) ? 401 : 307, detail: url };
  }
  return isHTTPAccessFallbackError(error) ? { status: getAccessFallbackHTTPStatus(error), detail: 'signal' } : undefined;
}

/** 把頁面元素裡的 server component 也執行完。用到 hook 的是 client component，不在這裡執行。 */
export async function renderServer(node: ReactNode | Promise<ReactNode>): Promise<void> {
  const value = await node;
  if (Array.isArray(value)) {
    await Promise.all(value.map(renderServer));
  } else if (isValidElement<{ children?: ReactNode }>(value)) {
    if (typeof value.type === 'function' && value.type.constructor.name === 'AsyncFunction') await renderServer((value.type as (props: unknown) => Promise<ReactNode>)(value.props));
    await renderServer(value.props.children);
  }
}

export type Call = (orgId: string, loseAt: number, how: Loss, readOnly: boolean, fn: (token: string) => Promise<Response | void>) => Promise<Outcome>;

/** `prepare` 用正式的入口補種子沒有的資料，寫進之後每一次呼叫的起點。 */
export async function setupStaleMembership(setToken: (token: string) => void, prepare: (call: Call, read: Read) => Promise<void>) {
  const kit = await setupRouteDb();
  await kit.reset();
  await kit.asSeed(() => runMockSeed({ now: new Date(), env: { ...process.env } }, { skipAcceptance: true }));
  const base = await kit.asOwner(async (db) => (await db.clone()) as PGliteInterface);
  await kit.close();
  await base.exec('SET ROLE postgres');
  /** 一律用資料庫擁有者讀（準備期間 base 的身分是 app_rw）。 */
  const read: Read = async <T>(sql: string, params: unknown[] = []) => {
    const [{ role }] = (await base.query<{ role: string }>('SELECT current_user AS role')).rows;
    await base.exec('SET ROLE postgres');
    try {
      return (await base.query<T>(sql, params)).rows;
    } finally {
      await base.exec(`SET ROLE ${role}`);
    }
  };

  let db: PGliteInterface = base;
  let inner: TxDriver = pgliteDriver(base);
  const run = { seq: 0, loseAt: 0, how: 'removed' as Loss, member: null as Member | null, wrote: false, lost: false, readOnly: true };

  /** 用超級使用者改資料，不觸發守門。呼叫的人必須已經拿到連線，才不會插進別的交易中間。 */
  async function directly(sql: string, params: unknown[]): Promise<void> {
    await db.exec('SET ROLE postgres; SET session_replication_role = replica');
    try {
      await db.query(sql, params);
    } finally {
      await db.exec('SET session_replication_role = origin; SET ROLE app_rw');
    }
  }
  const addSession = (m: Member): [string, unknown[]] => [
    `INSERT INTO control.sessions (id, token_hash, user_id, identity_kind, identity_org_id, expires_at) VALUES ($1, $2, $3, 'org', $4, now() + interval '1 day') ON CONFLICT DO NOTHING`,
    [newUlid(), hashSessionToken(m.token), m.userId, m.orgId],
  ];

  const changedRows = async () => (await db.query<{ n: number }>('SELECT sum(n_tup_ins + n_tup_upd + n_tup_del)::int AS n FROM pg_stat_xact_all_tables')).rows[0].n;

  const driver: TxDriver = {
    close: async () => {},
    async acquire() {
      const lease = await inner.acquire();
      run.seq += 1;
      let signedOut = false;
      if (run.seq === run.loseAt && run.member) {
        run.lost = true;
        const who = [run.member.orgId, run.member.userId];
        if (run.how === 'removed') await directly('DELETE FROM control.org_memberships WHERE org_id = $1 AND user_id = $2', who);
        else await directly(`UPDATE control.org_memberships SET role = 'viewer' WHERE org_id = $1 AND user_id = $2`, who);
      }
      // 有沒有真的寫進資料：寫了才需要換一份新的資料庫。登出失效身分的那筆不算，rejoin() 會補回來
      const before = run.readOnly ? 0 : await changedRows();
      return {
        release: lease.release,
        conn: {
          exec: async (sql) => {
            // 交易已經中止時查不了，也就沒有寫入
            if (sql === 'COMMIT' && !run.readOnly && !signedOut && (await changedRows().catch(() => before)) !== before) run.wrote = true;
            return lease.conn.exec(sql);
          },
          query: (sql, params) => {
            if (sql.includes('DELETE FROM control.sessions')) signedOut = true;
            return lease.conn.query(sql, params);
          },
        },
      };
    },
  };

  // 每個組織一位管理員，有真的登入紀錄。代辦帳號不能登入，排除
  const members = new Map<string, Member>();
  for (const m of await read<{ orgId: string; userId: string; row: unknown }>(
    `SELECT DISTINCT ON (m.org_id) m.org_id "orgId", m.user_id "userId", to_jsonb(m) "row" FROM control.org_memberships m
     WHERE m.role = 'admin' AND NOT EXISTS (SELECT 1 FROM registry.proxy_owners x WHERE x.user_id = m.user_id) ORDER BY m.org_id, m.id`,
  )) {
    const member = { ...m, token: newSessionToken() };
    await base.query(...addSession(member));
    members.set(m.orgId, member);
  }

  async function freshDb(): Promise<void> {
    const old = db;
    db = (await base.clone()) as PGliteInterface;
    await db.exec('SET ROLE app_rw');
    inner = pgliteDriver(db);
    if (old !== base) await old.close();
    Object.assign(run, { wrote: false, lost: false });
  }
  /** 只補回成員資格與登入紀錄：上一次沒有寫入別的東西時，比換一份資料庫快。 */
  async function rejoin(member: Member): Promise<void> {
    const lease = await inner.acquire();
    try {
      await directly('INSERT INTO control.org_memberships SELECT * FROM jsonb_populate_record(NULL::control.org_memberships, $1) ON CONFLICT (id) DO UPDATE SET role = excluded.role', [member.row]);
      await directly(...addSession(member));
    } finally {
      lease.release(false);
    }
    Object.assign(run, { wrote: false, lost: false });
  }

  /** 用這個組織的管理員呼叫一次；`loseAt` 是第幾個交易開始之前資格消失，0 是全程都在。 */
  const call: Call = async (orgId, loseAt, how, readOnly, fn) => {
    if (db !== base && run.wrote && !readOnly) await freshDb();
    else if (run.member) await rejoin(run.member);
    const member = members.get(orgId)!;
    setToken(member.token);
    Object.assign(run, { seq: 0, loseAt, how, member, readOnly });
    try {
      const response = await fn(member.token);
      const detail = response && response.status >= 400 ? (await response.text()).slice(0, 120) : '';
      return { status: response?.status ?? 200, detail, txs: run.seq };
    } catch (error) {
      const known = statusOfThrown(error);
      return known ? { ...known, txs: run.seq } : { status: 500, threw: error instanceof Error ? `${error.name}: ${error.message}` : String(error), detail: '', txs: run.seq };
    }
  };

  await base.exec('SET ROLE app_rw');
  installTxDriver(driver);
  // 平台營運者的組織等，登入後不是組織身分的，不拿來呼叫
  for (const orgId of [...members.keys()]) {
    let kind = '';
    await call(orgId, 0, 'removed', true, async () => void (kind = (await requestContext()).kind));
    if (kind !== 'org') members.delete(orgId);
  }
  await prepare(call, read);
  await base.exec('SET ROLE postgres');
  await freshDb();
  return {
    read,
    call,
    /** 種子裡登入後真的是組織身分的管理員所屬的組織。 */
    orgs: members as ReadonlyMap<string, unknown>,
    async close() {
      installTxDriver(undefined);
      await db.close();
      if (db !== base) await base.close();
    },
  };
}
