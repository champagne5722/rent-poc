// vitest 的 worker 數量檢查（vitest.config.ts 用）。
//
// 設定檔把 worker 固定為 2。每個 worker 跑 PGlite 測試各佔 1 到 2 GB，本機與雲端容器的重命令排程（scripts/heavy.sh）
// 給測試的記憶體有上限：開到 3 個以上，整組會在跑到一半時被收掉，沒有結果（PE-RENT-012，#1710 與 #1783 各發生一次）。
// CI 的每一片有自己的機器，所以 CI=true 時不限制。

export const LOCAL_MAX_WORKERS = 2;

/**
 * 檢查環境變數 VITEST_MAX_WORKERS。沒設定回 null（用設定檔的值）。
 * 不是正整數，或不在 CI 而超過本機上限時丟錯：Vitest issue #11844，無效的值會讓測試一個都不跑卻以碼 0 結束。
 */
export function checkedWorkerOverride(env) {
  const raw = env.VITEST_MAX_WORKERS;
  if (!raw) return null;
  if (!/^[1-9]\d*$/.test(raw)) throw new Error(`VITEST_MAX_WORKERS 必須是正整數，收到 "${raw}"`);
  const workers = Number(raw);
  if (env.CI !== 'true' && workers > LOCAL_MAX_WORKERS) {
    throw new Error(
      `VITEST_MAX_WORKERS=${workers} 超過本機上限 ${LOCAL_MAX_WORKERS}：記憶體會超過重命令排程的上限，整組測試會被收掉而沒有結果。` +
        `拿掉這個環境變數；完整測試交給 CI（docs/agents/implementing.md）。`,
    );
  }
  return workers;
}
