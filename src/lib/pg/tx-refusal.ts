// 交易的結果算不算「被拒絕」（#1720）。
//
// withTx 原本只有 callback 丟例外才回滾。route 的 callback 回傳 4xx 的回應時照樣提交，
// 在拒絕之前寫的東西就留了下來（稽核 dev 05cd30b：失敗卻留下一半）。現在的規則：
//
// 1. callback 回傳狀態碼 400 以上的 Response：整個交易回滾，回應原樣回傳。
//    回應包在物件或陣列裡一層（例如 { kind: 'done', value: response }）也算，見 isRefusedResult。
// 2. callback 回傳的不是 Response（{ ok: false }、{ status: 'blocked' } 這類結果，由呼叫端在交易外轉成回應）：
//    骨架看不出它是不是拒絕。呼叫端用 database.ts 的 withTxCommitIf 說明哪些結果才提交。
// 3. 被拒絕仍然必須留下寫入的少數地方，用 keepWrites(response, 理由) 明確標記。標記的位置由
//    kept-writes.guard.test.ts 列管：新增一處必須在那裡登記並說明，審查時逐一看。
//
// 這個檔案沒有 I/O，也不 import 資料庫。

const KEPT = new WeakMap<object, string>();

/**
 * 這個回應雖然是 400 以上，交易仍然提交。reason 寫明為什麼這裡的寫入必須留下，不得空白。
 * 只給「拒絕本身就是要記下來的事」用，例如驗證碼錯誤次數。不得用來繞過回滾。
 */
export function keepWrites<T extends Response>(response: T, reason: string): T {
  if (reason.trim() === '') throw new Error('keepWrites 必須說明保留寫入的理由');
  KEPT.set(response, reason);
  return response;
}

/** keepWrites 標記的理由。沒有標記時是 undefined。 */
export function keptReason(value: unknown): string | undefined {
  return typeof value === 'object' && value !== null ? KEPT.get(value) : undefined;
}

/** 交易的結果是不是被拒絕的回應：狀態碼 400 以上，而且沒有 keepWrites 標記。 */
export function isRefusedResponse(value: unknown): value is Response {
  return value instanceof Response && value.status >= 400 && !KEPT.has(value);
}

/**
 * 交易的結果是不是被拒絕：本身是被拒絕的回應，或是把被拒絕的回應包在物件、陣列裡一層。
 * 共用的寫入骨架會把 handler 的回應包成 { kind: 'done', value } 才回傳（case-store/write-paths.ts），
 * 只看最外層的話，裡面的 409 照樣提交（盲審必改 4，PR #1740）。只找一層：包得更深的寫法必須自己用
 * withTxCommitIf 或 rollbackOnReturn 說明，不靠這裡猜。
 */
export function isRefusedResult(value: unknown): boolean {
  if (isRefusedResponse(value)) return true;
  if (typeof value !== 'object' || value === null || value instanceof Response) return false;
  const inner = Array.isArray(value) ? value : Object.values(value);
  return inner.some((item) => isRefusedResponse(item));
}

