import type { Tx } from '../pg/with-tx';
import type { RequestContext } from '../request-context';

// 把請求脈絡綁在交易上。authorize(t, action, object) 從 t 查回脈絡，呼叫端不必每次傳。
//
// 為什麼綁在 tx，不用全域或 AsyncLocalStorage：
// - 脈絡與交易一起產生、一起結束。org-route 用同一個 rc 開交易並綁定，兩者不會對不上。
// - authorize 不得自己呼叫 requestContext()：它會另開連線查 session，而 withTx 不得巢狀。
// - 沒綁定的交易丟程式錯誤（不是 Forbidden），不會被當成拒絕或放行。

const bound = new WeakMap<object, RequestContext>();

/** 交易現在切到哪一件案件：資料放在別的組織、由呼叫者的組織經手。沒有值時，交易在呼叫者自己的組織。 */
export interface EnteredCase {
  caseId: string;
  /** 案件資料所在的組織。 */
  orgId: string;
}

const entered = new WeakMap<object, EnteredCase>();

/** 由開交易的人呼叫：org-route 的 inOrgTx、inOrgTxAs，MIL-115 的 withCaseMemberTx，以及 #1592 的 withCaseHandlerTx。 */
export function bindAccessContext(tx: Tx, rc: RequestContext): void {
  bound.set(tx, rc);
}

export function accessContextOf(tx: Tx): RequestContext {
  const rc = bound.get(tx);
  if (!rc) {
    throw new Error('這個交易沒有綁定請求脈絡：authorize() 只能在 inOrgTx、inOrgTxAs、withCaseMemberTx 或 withCaseHandlerTx 開的交易內呼叫');
  }
  return rc;
}

export function enteredCaseOf(tx: Tx): EnteredCase | null {
  return entered.get(tx) ?? null;
}

/**
 * 把交易切到這個案件或合約的資料所在的組織；呼叫者的組織不是經手方、或資料就在自己的組織時，還原到自己的組織（ADR-0122、ADR-0124）。
 * `target` 是 `null` 時只還原。條件由資料庫的 `org.enter_handled_record` 判斷，這裡不判斷。
 * `lock`：接下來要寫入，鎖住經手紀錄到交易結束。
 */
export async function enterHandledRecord(tx: Tx, orgId: string, target: { kind: 'case' | 'contract'; id: string } | null, lock: boolean): Promise<void> {
  // 本來就在自己的組織，不必再還原一次
  if (target === null && !entered.has(tx)) return;
  const { rows } = await tx.query<{ case_id: string; data_org_id: string }>('SELECT case_id, data_org_id FROM org.enter_handled_record($1, $2, $3, $4)', [
    orgId,
    target?.kind ?? 'case',
    target?.id ?? null,
    lock,
  ]);
  if (rows[0]) entered.set(tx, { caseId: rows[0].case_id, orgId: rows[0].data_org_id });
  else entered.delete(tx);
}

/**
 * 同一個請求的後續交易：前一個交易已經授權過，這個交易不再授權，只切到同一筆資料所在的組織並鎖住經手紀錄。
 * 切換只在交易內有效，所以每開一個新的交易都要再呼叫一次。中間換過手時不切換，之後讀不到那筆資料。
 */
export async function continueOnRecord(tx: Tx, target: { kind: 'case' | 'contract'; id: string }): Promise<void> {
  const rc = accessContextOf(tx);
  if (rc.kind === 'org') await enterHandledRecord(tx, rc.orgId, target, true);
}

/**
 * 目前這個交易的資料放在哪個組織：授權過的案件由呼叫者的組織經手、資料在別的組織時，是那個組織；其他情況是呼叫者自己的組織。
 * 用在檔案的鍵、帶 org_id 的查詢與交給背景工作的參數。必須在 `authorize()` 之後呼叫。
 * 不得拿它當「呼叫者是誰」：寫信的署名、收款帳戶的登錄者與通知的對象，看呼叫者自己的組織。
 */
export function dataOrgId(tx: Tx): string {
  const rc = accessContextOf(tx);
  if (rc.kind !== 'org') throw new Error('dataOrgId() 只能在組織身分的交易內呼叫');
  return entered.get(tx)?.orgId ?? rc.orgId;
}
