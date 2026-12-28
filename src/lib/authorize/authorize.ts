import { ACTIONS, decideAccess, type ActionId } from '../access';
import type { Tx } from '../pg/with-tx';
import { accessContextOf, enterHandledRecord, enteredCaseOf } from './context';
import { Forbidden } from './forbidden';
import { loadAccessFacts } from './load-facts';
import type { AccessGrant, AuthObject } from './types';

// authorize()：所有寫入與讀取的權限檢查入口（MIL-108，ADR-0023 決議 6）。
// 載入事實，交給純函式 decideAccess 判斷。之後改用 OpenFGA 或 SpiceDB，只換這個檔案（架構 4.5）。
//
// 介面的規則：
// - 在 inOrgTx、inOrgTxAs 或 withCaseMemberTx 開的交易內呼叫。其他交易丟程式錯誤。
// - 先 authorize，再讀寫資料。拒絕時丟 Forbidden，交易回滾。
// - 不寫稽核事件。拒絕的交易會整個回滾，事件也跟著消失，而且寫入會鎖住鏈頭。
//   成員被移出組織的拒絕已由 auth.membership_rejected 記錄（P0-02 AC6）。
// - 允許的結果帶 onBehalf。代操作時，呼叫端必須把它放進自己的稽核事件。

export type AccessCheck = { allowed: true; grant: AccessGrant } | { allowed: false; forbidden: Forbidden };

/**
 * 同 authorize，但拒絕時回傳而不丟錯。成員管理這類要自己決定怎麼回應的呼叫端用。
 *
 * 讀取的請求也用它算「畫面要不要顯示寫入的按鈕」，所以預設不鎖案件的經手紀錄。
 * 由呼叫者的組織經手、資料放在別的組織的案件，授權的同時把交易切到資料所在的組織（ADR-0124）。
 * 一個交易同時只在一件案件裡：再授權另一件案件或合約時跟著切過去，授權組織層的物件時不動。
 *
 * 通過之後要在同一個交易寫入案件時，必須傳 `forWrite: true`，否則換手可能發生在檢查與寫入之間（ADR-0122 決議 4）。
 */
export async function checkAccess(t: Tx, action: ActionId, object: AuthObject, options: { forWrite?: boolean } = {}): Promise<AccessCheck> {
  const rc = accessContextOf(t);
  const before = enteredCaseOf(t);
  const loaded = await loadAccessFacts(t, rc, action, object, options.forWrite === true);
  const decision = loaded.ok ? decideAccess(loaded.facts, loaded.action) : loaded;
  if (!('allowed' in decision) || !decision.allowed) {
    // 被拒絕之後不得留在別的組織的資料裡，回到呼叫前的位置。狀態不符例外：身分與角色都已經通過，
    // 呼叫端接著讀案件，回自己的 409（authorizeIgnoringState、write-paths）
    if (rc.kind === 'org' && t.kind === 'org' && !KEEPS_ENTERED.has(decision.reason)) {
      await enterHandledRecord(t, rc.orgId, before && { kind: 'case', id: before.caseId }, false);
    }
    return { allowed: false, forbidden: new Forbidden(decision.reason, action, object) };
  }
  return { allowed: true, grant: { via: decision.via, onBehalf: decision.onBehalf } };
}

/** 被拒絕但身分與角色都已經通過的原因。 */
const KEEPS_ENTERED: ReadonlySet<string> = new Set(['state_not_allowed', 'case_closed_read_only']);

/** 寫入類的動作（動作表的 effect）鎖住案件的經手紀錄到交易結束，讀取類的不鎖。 */
const isWrite = (action: ActionId): boolean => Object.hasOwn(ACTIONS, action) && ACTIONS[action].effect === 'write';

/**
 * 授權，不通過就丟 Forbidden。讀取類的動作通過之後要在同一個交易寫稽核時（例如記錄每次下載），必須傳 `forWrite: true`：
 * 稽核也是寫入，不鎖就可能在換手之後才記進前一手的鏈。
 */
export async function authorize(t: Tx, action: ActionId, object: AuthObject, options: { forWrite?: true } = {}): Promise<AccessGrant> {
  const result = await checkAccess(t, action, object, { forWrite: options.forWrite ?? isWrite(action) });
  if (!result.allowed) throw result.forbidden;
  return result.grant;
}

/**
 * 同 authorize，但案件狀態不符（`state_not_allowed`）不算拒絕，回 `null`。
 *
 * 給合約生命週期的 route 用（送簽、編輯、刪除、撤回、重寄、簽署連結、補抓文件、模擬簽署）。
 * 這些 route 對「合約現在的狀態不能做這件事」有自己的 409 與訊息（例如「僅草稿可送簽」），
 * 既有行為與測試依賴它。案件狀態與合約狀態通常同步，兩者擋同一件事。不同步的例子：
 * - 同一件案件有兩份合約（#1664）：送出的不是案件目前的那一份時，合約在簽署中，案件停在草稿。
 * - 另一份必要文件已完成，合約被拒簽或撤回：案件留在簽署中（ADR-0112 決議 4）。
 * 狀態不符時，身分、角色與委託有沒有效都已經通過（decideAccess 的檢查順序，#1676），呼叫端是合法成員，看到狀態訊息不洩漏任何東西。
 * 代操作的其他條件（委託範圍、業者資格）排在案件狀態之後，回 `null` 時還沒有檢查。
 *
 * 回 `null` 時呼叫端必須繼續檢查合約自己的狀態，狀態不符就拒絕。沒有通過那個檢查，不得寫入。
 * 其他拒絕原因（角色、關係、`viewer` 寫入、終態唯讀、委託無效、物件不存在）照舊丟 Forbidden。
 */
export async function authorizeIgnoringState(
  t: Tx,
  action: ActionId,
  object: AuthObject,
): Promise<AccessGrant | null> {
  const result = await checkAccess(t, action, object, { forWrite: isWrite(action) });
  if (result.allowed) return result.grant;
  if (result.forbidden.reason === 'state_not_allowed') return null;
  throw result.forbidden;
}
