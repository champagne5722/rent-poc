import type { ActionId } from '../access';
import { authorize, bindAccessContext, Forbidden, type AccessGrant } from '../authorize';
import { withTx } from '../pg/database';
import type { OrgTx } from '../pg/with-tx';
import type { RequestContext } from '../request-context';

// withCaseHandlerTx：今天經手案件的組織寫入案件的入口（ADR-0122，#1592）。案件的資料可能放在別的組織。
// 和 withCaseMemberTx（案件成員）是同一種做法，差別是資格看經手紀錄，不看成員關係。
//
// 依序執行，同一個交易：
// 1. 查呼叫者的組織今天是不是經手方，並鎖住那一筆經手紀錄到交易結束（org.lock_handled_case）。不是就丟 Forbidden（object_not_found），和案件不存在相同。
//    換手更新同一筆，所以換手等這個交易；換手先開始時，這裡等它提交後才回答。
// 2. 切到案件所在的組織。authorize() 要讀那裡的案件，所以在授權之前切；授權沒過就整個交易回滾，什麼都不回傳。
// 3. authorize()：角色、動作與案件狀態。拒絕丟 Forbidden。
// 4. 呼叫 fn。fn 只呼叫固定的 repository 方法，用 tx.caseId 過濾，不接受別的案件。
//
// 稽核寫在呼叫者組織的鏈，不寫在案件所在組織的鏈，並由資料庫自動記下案件編號（app.actor_org_id、app.actor_case_id，0530）。
// 原因：一個組織讀得到自己整條鏈，寫在案件所在的組織時，前一手會看到接手之後的動作。
//
// 規則同 withTx：fn 內不得有外部 API 呼叫、fs 非同步操作與計時器，不得巢狀呼叫。fn 裡不得直接寫 SQL，靠 review 把關。

export interface CaseHandlerAccess {
  /** 這次操作的案件。 */
  readonly caseId: string;
  /** 案件所在的組織，已設為這個交易的 app.org_id。 */
  readonly orgId: string;
  /** 經手的組織，就是呼叫者的組織。 */
  readonly handlerOrgId: string;
  /** authorize() 的結果。代操作時 onBehalf 為真，呼叫端必須寫進自己的稽核事件。 */
  readonly grant: AccessGrant;
}

export type CaseHandlerTx = OrgTx & CaseHandlerAccess;

export async function withCaseHandlerTx<R>(
  rc: Extract<RequestContext, { kind: 'org' }>,
  target: { caseId: string; action: ActionId },
  fn: (tx: CaseHandlerTx) => Promise<R>,
): Promise<R> {
  const object = { type: 'case', id: target.caseId } as const;
  return withTx({ kind: 'org', orgId: rc.orgId, partyId: rc.partyId }, async (orgTx) => {
    const { rows } = await orgTx.query<{ org_id: string | null }>('SELECT org.lock_handled_case($1, $2) AS org_id', [rc.orgId, target.caseId]);
    const orgId = rows[0].org_id;
    if (orgId === null) throw new Forbidden('object_not_found', target.action, object);

    await orgTx.query(
      `SELECT set_config('app.actor_org_id', $1, true), set_config('app.actor_case_id', $2, true), set_config('app.org_id', $3, true)`,
      [rc.orgId, target.caseId, orgId],
    );
    bindAccessContext(orgTx, rc);
    const grant = await authorize(orgTx, target.action, object);

    return fn({
      kind: 'org',
      query: (sql, params) => orgTx.query(sql, params),
      caseId: target.caseId,
      orgId,
      handlerOrgId: rc.orgId,
      grant,
    });
  });
}
