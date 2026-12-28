import { listAllocations } from '../ledger/receipt-reads';
import type { OrgTx } from '../pg/with-tx';
import { allocatedAmount, cancelPeriodsAfter } from '../receivables';
import { lessorSignIn, periodCancellers, type CancelCaller, type PeriodCanceller } from './cancel-authority';
import { listPeriods } from './reads';
import { hasCancelForOwnerAccess, leaseTermBounds, readTermination, withinTerm } from './terminate';

// 提前終止之後、該取消而還沒取消的應收期別（#1784，#1721 拆出）。
//
// 案件結案後不能再取消應收期別。這些期別沒有先取消就結案的話：
// - 上面已經配了租金的，租金會永遠留在租金收入，該退的金額看不到；
// - 上面沒有配置的，會留成已結案案件裡「生效、未入帳」的期別。
// 兩種都讓「先取消再結案」與「直接結案」同一組事實得到不同的結果。
// 所以會讓案件結案的兩個入口（系統外結算 recordSettlement、結束此案件 releaseCase）遇到它時一律先擋下，不看是誰按的，
// 並說明哪幾期、收了多少、誰可以取消、去哪裡按（periodsCloseBlocker）。不代為取消：取消不能復原，必須由人按。
// 誰可以取消由 cancel-authority.ts 決定，被擋的每一種人都有人能取消。

export type PendingCancellation =
  /** 沒有要取消的期別：案件沒有終止日，或終止日之後沒有還生效的期別。 */
  | { kind: 'none' }
  | {
      kind: 'pending';
      /** 案件的終止日（readTermination）。 */
      terminationDate: string;
      /** 該取消而還沒取消的期別鍵，由舊到新。 */
      periodKeys: string[];
      /** 這些期別上的有效配置合計：取消後會轉成預收租金的金額。沒有配置時是 0。 */
      allocated: number;
    }
  /**
   * 既有異常：案件記的終止日用不了，系統無法判斷哪些期別要取消，取消應收期別也會拒絕。
   * - `missing`：結束原因是提前終止，卻沒有合法的終止日（缺漏，或不是存在的日期）。不論有沒有生效的期別都算：
   *   結案會把終止日寫進租賃單位的履歷，日期用不了就不能結案。
   * - `unconfirmed`：上線寫入序號之前的舊事件，發起與取消退租的先後確定不了，不知道哪一筆有效。不猜，待人確認。
   * - `out_of_term`：終止日不在租期內，而它之後還有生效的期別（實際上只有早於租期開始這一種）。
   * 正常的入口填不出來（發起退租會檢查日期與租期），直接寫資料或舊資料才會有。目前沒有更正終止日的入口（#1602）。
   */
  | { kind: 'unusable'; problem: UnusableTermination; terminationDate: string | null; termStart: string | null; termEnd: string | null };

export type UnusableTermination = 'missing' | 'unconfirmed' | 'out_of_term';

/** 只讀。呼叫端要據此擋下寫入時，必須先鎖住案件。 */
export async function pendingCancellation(tx: OrgTx, caseId: string): Promise<PendingCancellation> {
  const termination = await readTermination(tx, caseId);
  if (termination.kind === 'none') return { kind: 'none' };
  const bounds = await leaseTermBounds(tx, caseId);
  if (termination.kind !== 'date') return { kind: 'unusable', problem: termination.kind === 'invalid' ? 'missing' : 'unconfirmed', terminationDate: null, ...bounds };
  const periods = await listPeriods(tx, caseId);
  const after = cancelPeriodsAfter(periods, termination.date);
  const pending = periods.filter((p, i) => p.state === 'active' && after[i].state === 'cancelled');
  // 終止日晚於租期結束時，它之後沒有任何期別，走不到下一行：沒有東西要取消，不算異常
  if (pending.length === 0) return { kind: 'none' };
  if (!withinTerm(termination.date, bounds)) return { kind: 'unusable', problem: 'out_of_term', terminationDate: termination.date, ...bounds };
  const allocations = await listAllocations(tx, caseId);
  return {
    kind: 'pending',
    terminationDate: termination.date,
    periodKeys: pending.map((p) => p.periodKey),
    allocated: pending.reduce((sum, p) => sum + allocatedAmount(p, allocations), 0),
  };
}

/** 結案被擋下的原因（系統外結算與結束此案件共用）。 */
export type PeriodsCloseBlocker =
  | {
      reason: 'periods_pending_cancellation';
      terminationDate: string;
      periodKeys: string[];
      allocated: number;
      /** 現在誰能取消這些期別。 */
      cancelBy: PeriodCanceller[];
      /** 被擋的這個人自己能不能取消。 */
      callerCanCancel: boolean;
      /** 由屋主取消，但目前沒有一位屋主能自己登入操作（沒有帳號，或還沒建立組織）。只有這種情況才有這個欄位。 */
      lessorNotReady?: true;
    }
  | { reason: 'termination_date_unusable'; problem: UnusableTermination; terminationDate: string | null; termStart: string | null; termEnd: string | null };

/**
 * 這件案件現在能不能結案：有待取消的期別，或終止日用不了時回原因，否則回 null。
 * `caller` 是按的人走哪一條路（主辦組織或屋主），只用來算 `callerCanCancel`：擋不擋和誰按的無關。
 * 呼叫端必須先鎖住案件（取消應收期別也鎖同一列），這裡讀到的才是提交時的樣子。
 */
export async function periodsCloseBlocker(tx: OrgTx, caseId: string, caller: CancelCaller, now: Date = new Date()): Promise<PeriodsCloseBlocker | null> {
  const pending = await pendingCancellation(tx, caseId);
  if (pending.kind === 'none') return null;
  if (pending.kind === 'unusable') {
    return { reason: 'termination_date_unusable', problem: pending.problem, terminationDate: pending.terminationDate, termStart: pending.termStart, termEnd: pending.termEnd };
  }
  const cancelBy = await periodCancellers(tx, caseId, caller, now);
  // 代屋主取消只限管理員，按的人是業務人員時照實說他不能取消
  const forOwner = caller === 'host_org' && cancelBy.includes('host_admin_for_owner') && (await hasCancelForOwnerAccess(tx, caseId));
  const lessorNotReady = cancelBy.includes('lessor') && (await lessorSignIn(tx, caseId)) === 'not_ready';
  return {
    reason: 'periods_pending_cancellation',
    terminationDate: pending.terminationDate,
    periodKeys: pending.periodKeys,
    allocated: pending.allocated,
    cancelBy,
    callerCanCancel: cancelBy.includes(caller) || forOwner,
    ...(lessorNotReady ? { lessorNotReady } : {}),
  };
}

/** 取消應收期別的入口在畫面上的名稱（src/components/case-detail/settlement/cancel-periods.ts 的標題與按鈕）。 */
const CANCEL_SECTION = '「取消終止日之後的應收期別」';
const CANCEL_BUTTON = '「取消應收期別」';

/**
 * 擋下時給使用者看的訊息：哪幾期、收了多少、誰可以取消、去哪裡按。`then` 是取消之後要回來做的事。
 * 純函式，結算與結束此案件的 route 共用，兩邊的說法不會不同。
 */
export function periodsCloseBlockerText(blocker: PeriodsCloseBlocker, then: '記錄結算' | '結束此案件'): string {
  if (blocker.reason === 'termination_date_unusable') {
    if (blocker.problem === 'unconfirmed') {
      return `這個案件在系統記錄寫入順序之前，發起與取消退租不只一次，而且每次記的結束原因或終止日不同，先後確定不了。系統不猜是哪一次有效，待人確認之前不取消應收期別，也不能${then}，帳沒有變動。請洽平台確認`;
    }
    const what =
      blocker.problem === 'missing'
        ? '案件的結束原因是提前終止，卻沒有記下合法的終止日（缺漏，或不是存在的日期）'
        : `案件記下的終止日（${blocker.terminationDate}）不在租期內（${blocker.termStart ?? '未填'} 至 ${blocker.termEnd ?? '未填'}）`;
    return `${what}，系統無法判斷哪些應收期別要取消，所以不能${then}。目前沒有更正終止日的入口，請洽平台處理`;
  }
  // 沒有收錢也要寫：不寫的話，看的人分不出是沒有收款，還是系統漏列
  const received = blocker.allocated > 0 ? `，上面已經收了 ${blocker.allocated.toLocaleString('zh-TW')} 元租金` : '，這幾期尚未收款';
  const what = `終止日（${blocker.terminationDate}）之後還有 ${blocker.periodKeys.length} 期應收期別沒有取消（${blocker.periodKeys.join('、')}）${received}。`;
  if (blocker.cancelBy.includes('host_admin_for_owner')) {
    const who = `${what}屋主使用代辦帳號，不能登入，由業者的管理員代屋主取消`;
    return blocker.callerCanCancel
      ? `${who}。你可以取消：請先在這個案件的${CANCEL_SECTION}按${CANCEL_BUTTON}，再${then}`
      : `${who}：請管理員在這個案件的${CANCEL_SECTION}按${CANCEL_BUTTON}。取消之後，再${then}`;
  }
  if (blocker.callerCanCancel) return `${what}你可以取消：請先在這個案件的${CANCEL_SECTION}按${CANCEL_BUTTON}，再${then}`;
  if (blocker.lessorNotReady) {
    // 不寫「請屋主登入」就結束：屋主現在登入也走不到按鈕。照實寫還缺什麼
    return `${what}這些期別由屋主取消，但目前沒有一位屋主有可以登入操作的帳號。請屋主用自己的 Email 登入、建立屋主組織後開啟這個案件，在${CANCEL_SECTION}按${CANCEL_BUTTON}。屋主取消之後，再${then}`;
  }
  if (blocker.cancelBy.includes('lessor')) {
    return `${what}這些期別由屋主取消：請屋主登入後開啟這個案件，在${CANCEL_SECTION}按${CANCEL_BUTTON}。屋主取消之後，再${then}`;
  }
  if (blocker.cancelBy.includes('host_org')) {
    return `${what}這些期別由業者取消：請業者在這個案件的「結算」頁籤，在${CANCEL_SECTION}按${CANCEL_BUTTON}。業者取消之後，再${then}`;
  }
  // 規則上不會發生（cancel-authority.ts：被擋的人一定有人能取消）。真的發生時照實說，不假裝有路
  return `${what}目前沒有人能取消這些期別，請洽平台處理，之後再${then}`;
}
