import type { Account } from '../../../auth/account-service';
import { PLATFORM_ORG_ID } from '../../../auth/config';
import { logout } from '../../../auth/login-flow';
import { openSession } from '../../../auth/session-service';
import type { ActionId } from '../../../access';
import { authorize, bindAccessContext, Forbidden } from '../../../authorize';
import { getFileStore, type FileStore, type ObjectKey } from '../../../file-store';
import type { Mailer } from '../../../mailer';
import type { OperatorRuns } from '../../../ownership/desk';
import { assertClock } from '../../../pg/clock';
import { withTx } from '../../../pg/database';
import { setSeedClock } from '../../../pg/seed-clock';
import type { OrgTx } from '../../../pg/with-tx';
// 種子在 Next 之外用 node 執行，不得 import practice-entities 的 index：它帶進 next/headers，node 解析不到。
import type { FlowDeps } from '../../../practice-entities/flows';
import type { OrgCode } from '../codes';
import { FlowBlocked } from './contract-flow';
import { orgOf, type MockSeedDeps, type SeedCtx } from './ctx';

// 種子用的小工具：以帳號身分建組織、營運者的交易、核對流程的依賴。

/** 為還沒有任何身分的帳號開 session、建組織、登出。session 不留在資料庫。 */
export async function createOrgFor(account: Account, now: Date, create: (token: string) => Promise<{ status: string }>): Promise<void> {
  const { token } = await withTx({ kind: 'control' }, (tx) => openSession(tx, { userId: account.userId, partyId: account.partyId, identity: null, now }));
  try {
    const result = await create(token);
    if (result.status !== 'ok') throw new Error(`建組織失敗：${JSON.stringify(result)}`);
  } finally {
    await logout(token);
  }
}

/** 營運者身分的兩種交易，與 route 用的相同（ownership/operator.ts），只是這裡沒有請求脈絡。 */
export function operatorRunsOf(operatorUserId: string): OperatorRuns {
  return {
    platform: (ticketId, fn) => withTx({ kind: 'operator', operatorId: operatorUserId, orgId: PLATFORM_ORG_ID, ticketId }, (tx) => fn(tx as OrgTx)),
    inOrg: (orgId, ticketId, fn, record) => withTx({ kind: 'operator', operatorId: operatorUserId, orgId, ticketId, record }, (tx) => fn(tx as OrgTx)),
  };
}

/** 同 operatorRunsOf，但每個交易都把資料庫的「現在」撥到 at：申請有效期這類讀取當下判定的規則，營運者的判定也要用當時的狀態。 */
export function operatorRunsAt(operatorUserId: string, at: Date): OperatorRuns {
  return {
    platform: (ticketId, fn) =>
      withTx({ kind: 'operator', operatorId: operatorUserId, orgId: PLATFORM_ORG_ID, ticketId }, async (tx) => {
        await setSeedClock(tx, at);
        return fn(tx as OrgTx);
      }),
    inOrg: (orgId, ticketId, fn, record) =>
      withTx({ kind: 'operator', operatorId: operatorUserId, orgId, ticketId, record }, async (tx) => {
        await setSeedClock(tx, at);
        return fn(tx as OrgTx);
      }),
  };
}

/** 種子的核對都是相符，流程不會寄信。寄信代表有判定不是相符，種子必須停下來。 */
export const noMailMailer: Mailer = {
  send: async () => {
    throw new Error('種子不寄信：核對沒有判定相符');
  },
  listSent: async () => [],
};

export function flowDepsOf(deps: MockSeedDeps): FlowDeps {
  return { store: deps.store ?? getFileStore('general'), mailer: deps.mailer ?? noMailMailer, now: () => deps.now };
}

/**
 * 最佳努力刪除沒登記成功的檔案。刪不掉時留下孤兒檔，沒有紀錄指到它，不蓋掉原本的原因：
 * 示範站上補資料的身分對 general 檔案區沒有刪除權限（#1252）。
 * 留一行紀錄。Actions 的紀錄是公開的，所以只寫錯誤碼，不寫檔案位置、ID 或例外訊息。
 * 寫到 stderr 而不是 console：補資料的入口關掉 console（scripts/demo-backfill.mjs）。
 */
export async function discardFile(store: FileStore, key: ObjectKey): Promise<void> {
  await store.delete(key).catch((error: unknown) => {
    const code = String((error as { code?: unknown } | null)?.code ?? '');
    // 只收像錯誤碼的值（403、ENOENT）。長度上限比 ULID 短，ID 不會被當成錯誤碼印出來
    process.stderr.write(`沒登記成功的檔案刪不掉，留在檔案區（錯誤碼 ${/^[A-Z0-9_]{1,20}$/.test(code) ? code : '未知'}）\n`);
  });
}

/** 正式的寫入路徑擋下這一步。呼叫端記成做不到，不中斷整批。合約流程的迴圈只認 FlowBlocked，所以繼承它。 */
export class StepBlocked extends FlowBlocked {}

/**
 * 業者端每一步用的交易：撥時鐘、記稽核、綁請求脈絡，再呼叫 route 用的權限檢查。
 * 權限檢查的結果傳給 fn（例如代操作的 onBehalf）。kind 是稽核鏈記的寫入種類（ADR-0115 決議 3），呼叫端寫全名，例如 move_out.create、move_in.create、receipt.confirm。
 */
export async function asOrg<T, C = unknown>(ctx: SeedCtx, orgCode: OrgCode, when: Date, kind: string, check: (tx: OrgTx, rc: HostRc) => Promise<C>, fn: (tx: OrgTx, checked: C) => Promise<T>): Promise<T> {
  return asOrgNow(
    ctx,
    orgCode,
    async (tx, rc) => {
      await setSeedClock(tx, when);
      await assertClock(tx, kind, when);
      return check(tx, rc);
    },
    fn,
  );
}

/** 同 asOrg，但不撥時鐘也不記回溯：只檢查權限，或寫入的時間由資料庫取當下的步驟。 */
export async function asOrgNow<T, C = unknown>(ctx: SeedCtx, orgCode: OrgCode, check: (tx: OrgTx, rc: HostRc) => Promise<C>, fn: (tx: OrgTx, checked: C) => Promise<T>): Promise<T> {
  const org = orgOf(ctx, orgCode);
  const rc: HostRc = { kind: 'org', orgId: org.orgId, hasPracticeEntity: true, userId: org.admin.userId, partyId: org.admin.partyId, role: 'admin', requestId: 'seed' };
  return withTx({ kind: 'org', orgId: org.orgId, partyId: org.admin.partyId }, async (tx) => {
    bindAccessContext(tx, rc);
    return fn(tx, await check(tx, rc));
  });
}

export type HostRc = Extract<Parameters<typeof bindAccessContext>[1], { kind: 'org' }>;

/** route 的權限檢查。被拒絕時丟 StepBlocked。 */
export const allowed = (action: ActionId, object: { type: 'case' | 'contract'; id: string } | { type: 'org' }) => async (tx: OrgTx) => {
  try {
    return await authorize(tx, action, object);
  } catch (error) {
    if (error instanceof Forbidden) throw new StepBlocked(`${action} 被權限檢查擋下（${error.reason}）`);
    throw error;
  }
};

/** route 的 inHostOrgTx 同一段：權限通過，而且是主辦組織的路徑。 */
export const hostAuthorize = (action: ActionId, caseId: string) => async (tx: OrgTx): Promise<{ onBehalf: boolean }> => {
  const grant = await allowed(action, { type: 'case', id: caseId })(tx);
  if (grant.via !== 'host_org') throw new StepBlocked(`${action} 不是主辦組織的路徑（${grant.via}）`);
  return { onBehalf: grant.onBehalf };
};
