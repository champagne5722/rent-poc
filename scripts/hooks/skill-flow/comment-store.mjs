// 一次執行共用的票留言快取（#1346）。
// 同一次執行裡，同一張票的留言只查一次；需要多張票時先 prefetch，用一次批次查詢取回，之後 get 直接取用。
// 查失敗的結果不留在快取（和 origin/dev 一樣：失敗不記住，後面的檢查會重查並照常判斷）：只移除自己放進去的那個 Promise，
// 不移掉之後重查的新結果。進行中的查詢照舊共用，成功的結果只查一次。重查受 gh-lib 的時間總額限制，用完立即放行。
// fetchComments(number, opts)：單張查詢。fetchMany(numbers, opts)：回傳 Map(票號 → 留言陣列)，可省略。
// 不依賴 Claude Code。測試注入假的查詢並計數。
import { REPO } from './gh-lib.mjs';

export function createCommentStore({ fetchComments, fetchMany } = {}) {
  const memo = new Map();
  // 沒寫 repo 與寫了預設的 repo（關票指令的 -R）是同一個 repo，同一張票共用同一筆
  const key = (n, opts) => `${opts?.repo || REPO}#${n}`;
  // 只在記憶裡還是這個 Promise 時才移除，避免移掉之後重查放進去的新結果
  const forget = (k, p) => {
    if (memo.get(k) === p) memo.delete(k);
  };
  const single = (n, opts) => {
    const k = key(n, opts);
    if (!memo.has(k)) {
      const p = Promise.resolve().then(() => fetchComments(n, opts));
      p.catch(() => forget(k, p));
      memo.set(k, p);
    }
    return memo.get(k);
  };
  return {
    /** 一張票的留言。已查過（或正在查）的直接回傳。 */
    get: (n, opts) => single(n, opts),
    /** 先把這些票的留言查回來。有 fetchMany 時用一次批次查詢，沒有時逐張查。已查過的略過。 */
    async prefetch(numbers, opts) {
      const missing = [...new Set(numbers)].filter((n) => !memo.has(key(n, opts)));
      if (missing.length === 0) return;
      if (typeof fetchMany !== 'function') {
        for (const n of missing) single(n, opts).catch(() => {});
        return;
      }
      const batch = Promise.resolve().then(() => fetchMany(missing, opts));
      batch.catch(() => {});
      const mine = [];
      for (const n of missing) {
        // 批次沒回這張票時，退回單張查（結果與原本的單張查詢相同）
        const k = key(n, opts);
        const p = batch.then((m) => (m.has(n) ? m.get(n) : fetchComments(n, opts)));
        p.catch(() => forget(k, p));
        memo.set(k, p);
        mine.push([k, p]);
      }
      try {
        await batch;
      } catch {
        // 整批失敗：整批的每一筆都移除，之後各張票由 get 重查
        for (const [k, p] of mine) forget(k, p);
      }
    },
  };
}
