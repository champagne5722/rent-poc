import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { checkedWorkerOverride } from './scripts/ci/vitest-workers.mjs';

// worker 數固定為 2（MIL-163）。開發機只有 16 GB，每個 worker 跑 PGlite 測試時各佔 1 到 2 GB。
// 預設值（全部核心）會讓完整測試吃到 9.7 GB。
// 覆寫方式：環境變數 VITEST_MAX_WORKERS（Vitest 4 內建支援，優先於這裡的值），或 CLI 的 --maxWorkers。
// 環境變數先檢查：不是正整數，或不在 CI 而超過本機上限時直接丟錯（scripts/ci/vitest-workers.mjs，PE-RENT-012）。
checkedWorkerOverride(process.env);

export default defineConfig({
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  // 逾時放寬到 15 秒：每個 PGlite 測試庫要跑完全部 migration，0031 載入 17,878 列段碼（MIL-143）後，
  // 並行跑整套且連真實 PostgreSQL 時，在測試本體內建庫的檔案會超過預設的 5 秒。
  test: { include: ['src/**/*.test.ts', 'eslint-rules/**/*.test.ts'], testTimeout: 15_000, hookTimeout: 60_000, maxWorkers: 2, setupFiles: ['./vitest.setup.ts'] },
});
