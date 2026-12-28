import type { ActionId } from '../access';
import { bindAccessContext, checkAccess, Forbidden } from '../authorize';
import { withTx } from '../pg/database';
import type { OrgTx } from '../pg/with-tx';
import { toDbContext, type RequestContext } from '../request-context';
import { withCaseMemberTx, type CaseMemberTx } from './member-tx';

// 兩條路徑的寫入骨架（MIL-246，寫法照 MIL-245 的終止 route，整理成明確的回傳型別）。
// 同一個動作，主辦組織的人員與案件成員（屋主）都能做，資料函式只有一個，差別只在交易：
// - 主辦組織：在自己的組織交易內寫。
// - 案件成員：是別的組織的成員（或沒有組織脈絡），寫的是案件所在組織的資料，走 `withCaseMemberTx`。
//
// 判斷順序：
// 1. 組織脈絡先在自己的組織交易內做一次 checkAccess。通過而且是主辦組織的路徑就地寫入。
//    通過但不是主辦組織的路徑（案件關係），改走 `withCaseMemberTx`。
// 2. 沒有組織脈絡（party）直接走 `withCaseMemberTx`。
// 3. 成員路徑的授權在 `withCaseMemberTx` 內再做一次，關係與案件狀態都以那一次為準。
//
// 回傳 `denied` 的人，呼叫端必須回「案件不存在」的 404，與別的組織的案件、不存在的案件逐位元相同（P0-02 AC1）。
// 只差案件狀態的人（`state_not_allowed`、`case_closed_read_only`）已經通過身分與角色的檢查：decideAccess 的檢查順序是
// 成員、動作授予、viewer 寫入、組織角色，之後才是委託有沒有效與案件狀態（access/README.md），所以狀態拒絕一定是動作表放行的主辦組織角色，或動作表放行的案件關係。
// 這些人看到案件的狀態不洩漏任何東西，呼叫端用 `stateBlocked` 回 409。

/** 只因案件狀態被拒絕的原因碼。 */
const STATE_DENIALS: readonly string[] = ['state_not_allowed', 'case_closed_read_only'];

export interface WritePlan<R> {
  action: ActionId;
  caseId: string;
  /**
   * 授權之前先上的鎖（#1784）。授權會鎖住案件的經手紀錄，有的鎖必須排在它前面（lockMandatesOf）。
   * 兩條路徑都在切到案件所在組織的交易內執行。只能上鎖，不得寫入：這時候還不知道呼叫者有沒有權限。
   */
  lockFirst?: (tx: OrgTx, caseId: string) => Promise<void>;
  /** 主辦組織的路徑。 */
  host: (tx: OrgTx) => Promise<R>;
  /** 案件成員的路徑。`tx.caseId` 是這次操作的案件，repository 方法只用它過濾。 */
  member: (tx: CaseMemberTx) => Promise<R>;
  /**
   * 身分與角色都通過、只差案件狀態時，算出要回什麼。主辦組織路徑傳入呼叫者的組織交易，可以讀案件算出原因。
   * 成員路徑沒有交易（授權在 `withCaseMemberTx` 內被拒，交易已回滾），傳 `null`。
   */
  stateBlocked: (tx: OrgTx | null) => Promise<R>;
}

export type WriteOutcome<R> =
  /** handler 的結果，或狀態被擋時 `stateBlocked` 的結果。 */
  | { kind: 'done'; value: R }
  /** 沒有權限，或案件不存在、看不到。呼叫端回案件不存在。 */
  | { kind: 'denied' };

type HostAttempt<R> = WriteOutcome<R> | { kind: 'member' };

export async function writeAsHostOrMember<R>(
  rc: Extract<RequestContext, { kind: 'org' | 'party' }>,
  plan: WritePlan<R>,
): Promise<WriteOutcome<R>> {
  const object = { type: 'case', id: plan.caseId } as const;

  if (rc.kind === 'org') {
    const first = await withTx(toDbContext(rc), async (tx): Promise<HostAttempt<R>> => {
      bindAccessContext(tx, rc);
      await plan.lockFirst?.(tx, plan.caseId);
      const check = await checkAccess(tx, plan.action, object, { forWrite: true });
      if (!check.allowed) {
        if (STATE_DENIALS.includes(check.forbidden.reason)) return { kind: 'done', value: await plan.stateBlocked(tx) };
        return { kind: 'denied' };
      }
      if (check.grant.via !== 'host_org') return { kind: 'member' };
      return { kind: 'done', value: await plan.host(tx) };
    });
    if (first.kind !== 'member') return first;
  }

  try {
    return { kind: 'done', value: await withCaseMemberTx(rc, { caseId: plan.caseId, action: plan.action, lockFirst: plan.lockFirst }, plan.member) };
  } catch (error) {
    if (error instanceof Forbidden) {
      return STATE_DENIALS.includes(error.reason) ? { kind: 'done', value: await plan.stateBlocked(null) } : { kind: 'denied' };
    }
    throw error;
  }
}
