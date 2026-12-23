// 一次執行共用的票留言快取（#1346）。
// 同一次執行裡，同一張票的留言只查一次；需要多張票時先 prefetch，用一次批次查詢取回，之後 get 直接取用。
// 查失敗的結果也快取：同一張票第二次問時立即得到同一個錯，不再開 gh。
// fetchComments(number, opts)：單張查詢。fetchMany(numbers, opts)：回傳 Map(票號 → 留言陣列)，可省略。
// 不依賴 Claude Code。測試注入假的查詢並計數。
import { REPO } from './gh-lib.mjs';

export function createCommentStore({ fetchComments, fetchMany } = {}) {
  const memo = new Map();
  // 沒寫 repo 與寫了預設的 repo（關票指令的 -R）是同一個 repo，同一張票共用同一筆
  const key = (n, opts) => `${opts?.repo || REPO}#${n}`;
  const single = (n, opts) => {
    const k = key(n, opts);
    if (!memo.has(k)) {
      const p = Promise.resolve().then(() => fetchComments(n, opts));
      p.catch(() => {});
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
      for (const n of missing) {
        // 批次沒回這張票時，退回單張查（結果與原本的單張查詢相同）
        const p = batch.then((m) => (m.has(n) ? m.get(n) : fetchComments(n, opts)));
        p.catch(() => {});
        memo.set(key(n, opts), p);
      }
      try {
        await batch;
      } catch {
        // 錯誤留在各張票的快取裡，由 get 的呼叫端處理
      }
    },
  };
}
