import type { Account } from '../../../auth/account-service';
import { PLATFORM_ORG_ID } from '../../../auth/config';
import { logout } from '../../../auth/login-flow';
import { openSession } from '../../../auth/session-service';
import { getFileStore } from '../../../file-store';
import type { Mailer } from '../../../mailer';
import type { OperatorRuns } from '../../../ownership/desk';
import { withTx } from '../../../pg/database';
import { setSeedClock } from '../../../pg/seed-clock';
import type { OrgTx } from '../../../pg/with-tx';
// 種子在 Next 之外用 node 執行，不得 import practice-entities 的 index：它帶進 next/headers，node 解析不到。
import type { FlowDeps } from '../../../practice-entities/flows';
import type { MockSeedDeps } from './ctx';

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
    inOrg: (orgId, ticketId, fn) => withTx({ kind: 'operator', operatorId: operatorUserId, orgId, ticketId }, (tx) => fn(tx as OrgTx)),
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
    inOrg: (orgId, ticketId, fn) =>
      withTx({ kind: 'operator', operatorId: operatorUserId, orgId, ticketId }, async (tx) => {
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
