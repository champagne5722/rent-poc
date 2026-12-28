import { checkOnBehalf } from '../access/decide-access';
import { loadOnBehalfFacts } from '../authorize/on-behalf-facts';
import { masterLeaseReleasable } from '../case-store/master-lease-release';
import { caseRuleVariantOf } from '../cases/rule-variant';
import type { OrgTx } from '../pg/with-tx';

// 這件案件的應收期別現在由誰取消（#1784，主控 2026-12-28 定的規則；代辦帳號是主控 2026-12-29 定的）。
//
// 結算與「結束此案件」遇到終止日之後還沒取消的期別，一律先擋下（pending-cancellation.ts）。
// 所以被擋的每一種人，都必須有人能取消，否則案件結不了。這個檔是「誰能取消」唯一的判斷，
// 取消的 route、擋下時的訊息、畫面的旗標都用它，三邊不會各說各話。
//
// 規則（案件在結算中）：
// - 租賃自管、轉租：主辦組織。
// - 包租：主辦組織。屋主有「結束此案件」的出口時（租期屆滿、沒有進行中的轉租、案件有來源申請，masterLeaseReleasable），屋主也能。
// - 代管租賃：業者能代收租金時（委託有效、範圍含收租、業者資格符合，和動作表 ledger.cancel_periods 的代操作條件相同）由業者取消；
//   否則由屋主取消。兩邊恰好一個成立：業者的委託範圍不含收租，或委託已失效而屋主還沒接手時，屋主本人能取消。
// 規則（案件在退租中）：只有屋主，而且屋主有「結束此案件」的出口（委託已失效的代管租賃、能結束的包租）。
//   那條出口直接從退租中結案，不先取消就沒有機會取消。主辦組織照正常流程走到結算中再取消。
//   屋主在退租中取消之後，退租不能再取消（cancelMoveOut 擋下）：取消應收期別不能復原。
// 其他狀態沒有人能取消。
//
// 屋主能不能自己登入操作，只有一個判斷：資料庫函式 registry.case_lessor_sign_in（lessorSignIn，migration 0630），回三種。
// - `proxy_only`：現在的出租人全部使用代辦帳號，沒有人能登入，「屋主」那一格沒有人能按。
//   - 代管租賃：改由業者的管理員代屋主取消（host_admin_for_owner），稽核寫明代屋主。條件和屋主自己取消時完全相同，
//     所以只在結算或「結束此案件」會被擋下的時候才有這一格，不是給業者多一項平常能用的權限。
//   - 包租：結算中本來就由主辦組織取消，不需要代替。退租中只有屋主有出口，主辦組織照正常流程走到結算中，不會卡住。
// - `ready`：至少一位出租人有自己的帳號、有效的案件關係，而且帳號已經加入組織（屋主頁進得去）。由屋主取消。
// - `not_ready`：有不是代辦帳號的出租人，但沒有一位能自己登入操作（沒有帳號，或還沒建立組織）。仍然由屋主取消，
//   不擴大業者的權限：出租人的 Email 是業者能填的，「沒有帳號」不能當成代為取消的依據。
//   擋下的訊息照實寫屋主還沒有能登入操作的帳號，以及屋主要先做什麼（pending-cancellation.ts）。
//
// 呼叫端必須在已切到案件所在組織的交易內呼叫（組織交易，或 withCaseMemberTx 的 fn 內）：委託與包租的判定都看 app.org_id。

/**
 * 能取消的一方：
 * - `host_org`：主辦組織（今天經手案件的組織），以自己的授權取消。
 * - `lessor`：屋主（代管租賃與包租案件的 lessor）。
 * - `host_admin_for_owner`：業者的管理員，代不能登入的屋主取消。
 */
export type PeriodCanceller = 'host_org' | 'lessor' | 'host_admin_for_owner';
/** 呼叫者走哪一條路。 */
export type CancelCaller = PeriodCanceller;

/** 取消應收期別允許的案件狀態：結算中都可以，退租中只有屋主（含代屋主）。 */
export function cancelStateAllowed(state: string, caller: CancelCaller): boolean {
  return state === 'settling' || (state === 'move_out' && caller !== 'host_org');
}

/** 這件案件現在的出租人有沒有人能自己登入操作（檔頭的三種）。 */
export type LessorSignIn = 'ready' | 'proxy_only' | 'not_ready';

/** 出租人能不能自己登入操作，唯一的判斷。取消由誰做、擋下的訊息、業者案件頁的說明都用它。 */
export async function lessorSignIn(tx: OrgTx, caseId: string): Promise<LessorSignIn> {
  const { rows } = await tx.query<{ state: LessorSignIn }>('SELECT registry.case_lessor_sign_in($1) AS state', [caseId]);
  return rows[0].state;
}

/**
 * 這件案件的應收期別現在誰能取消。沒有人能取消（狀態不對、不是租賃類案件、案件不存在）時回空陣列。
 * `caller` 只決定怎麼讀業者的任職清單（屋主讀不到業者組織的表，改走資料庫函式），不影響結果。
 */
export async function periodCancellers(tx: OrgTx, caseId: string, caller: CancelCaller, now: Date = new Date()): Promise<PeriodCanceller[]> {
  const { rows } = await tx.query<{ case_kind: string; business_type: string | null; state: string }>(
    `SELECT case_kind, business_type, state FROM org.cases WHERE id = $1 AND org_id = current_setting('app.org_id', true)`,
    [caseId],
  );
  const row = rows[0];
  if (!row || (row.state !== 'settling' && row.state !== 'move_out')) return [];
  const settling = row.state === 'settling';
  const variant = caseRuleVariantOf({ caseKind: row.case_kind, businessType: row.business_type } as Parameters<typeof caseRuleVariantOf>[0]);

  switch (variant) {
    case 'lease_self_managed':
    case 'sublease':
      return settling ? ['host_org'] : [];
    case 'master_lease': {
      const lessor = (await masterLeaseReleasable(tx, caseId, now)) === 'ok' && (await lessorSignIn(tx, caseId)) !== 'proxy_only';
      if (settling) return lessor ? ['host_org', 'lessor'] : ['host_org'];
      return lessor ? ['lessor'] : [];
    }
    case 'lease_managed': {
      const facts = await loadOnBehalfFacts(tx, caseId, now, caller === 'lessor' ? 'case_member' : 'member');
      if (settling && checkOnBehalf(facts, 'rent_collection') === null) return ['host_org'];
      // 退租中：委託已失效（registry.on_behalf_mandate 回零列，和「結束此案件」同一個判定）屋主才有出口
      if (!settling && facts !== null) return [];
      return (await lessorSignIn(tx, caseId)) === 'proxy_only' ? ['host_admin_for_owner'] : ['lessor'];
    }
    default:
      // 委託管理、委託租賃案件沒有應收期別
      return [];
  }
}
