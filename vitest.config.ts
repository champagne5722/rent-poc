import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { routeAuditPlugin } from './scripts/ci/route-audit-plugin.mjs';

// worker 數固定為 2（MIL-163）。開發機只有 16 GB，每個 worker 跑 PGlite 測試時各佔 1 到 2 GB。
// 預設值（全部核心）會讓完整測試吃到 9.7 GB。
// 覆寫方式：環境變數 VITEST_MAX_WORKERS（Vitest 4 內建支援，優先於這裡的值），或 CLI 的 --maxWorkers。
// 不在 CI 時只能覆寫成 1 到下面的上限（PE-RENT-012）；CI 的每一片有自己的機器，不限制。
// Vitest issue #11844：無效的值會讓測試一個都不跑卻以碼 0 結束，所以這裡先檢查環境變數。
// 上限 2 的依據（排程量到的行程群組用量）：開 3 跑 verify 用 6202 MB、超過 6144 MB（#1710 的第 3 關檔，提交 e1ef0bd）；
// 開 4 跑指定路徑用 5340 MB、超過 5120 MB（changes/error-history.json 的 PE-RENT-012）；2 個的實測尖峰 3.0 GB（scripts/heavy.sh 檔頭）。
// 排程的記憶體上限改變、Vitest 升大版或測試檔明顯變大時，重量後再改這個數字。
const LOCAL_MAX_WORKERS = 2;
const REMEDY = `本機只能 1 到 ${LOCAL_MAX_WORKERS}。改法：拿掉環境變數 VITEST_MAX_WORKERS 或命令列的 --maxWorkers，或把值設成 1 到 ${LOCAL_MAX_WORKERS}；完整測試交給 CI。`;

const override = process.env.VITEST_MAX_WORKERS;
if (override && !/^[1-9]\d*$/.test(override)) {
  throw new Error(`VITEST_MAX_WORKERS 必須是正整數（不接受百分比），收到 "${override}"。${REMEDY}`);
}

export default defineConfig({
  plugins: [
    // 被拒絕的請求不得留下寫入（#1720）：測試載入 route handler 時包一層檢查，回應 400 以上卻有交易提交了寫入就失敗
    routeAuditPlugin(),
    {
      name: 'local-worker-limit',
      // 檢查 Vitest 解析後的值，環境變數與命令列都算在內，而且在任何測試開始前。
      // 0 或非數字的 --maxWorkers 會讓 Vitest 改開「核心數減 1」個，所以只放行 1 到上限的整數。
      configureVitest({ project }) {
        const workers = project.config.maxWorkers;
        if (process.env.CI === 'true' || (Number.isInteger(workers) && workers >= 1 && workers <= LOCAL_MAX_WORKERS)) return;
        throw new Error(
          `vitest 同時執行數（worker）是 ${workers}，不在允許範圍：開太多會用完記憶體上限，整組測試被收掉而沒有結果（PE-RENT-012）。${REMEDY}`,
        );
      },
    },
  ],
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  // 逾時放寬到 15 秒：每個 PGlite 測試庫要跑完全部 migration，0031 載入 17,878 列段碼（MIL-143）後，
  // 並行跑整套且連真實 PostgreSQL 時，在測試本體內建庫的檔案會超過預設的 5 秒。
  test: { include: ['src/**/*.test.ts', 'eslint-rules/**/*.test.ts'], testTimeout: 15_000, hookTimeout: 60_000, maxWorkers: LOCAL_MAX_WORKERS, setupFiles: ['./vitest.setup.ts'] },
});
