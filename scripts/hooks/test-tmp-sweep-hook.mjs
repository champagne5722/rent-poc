// SessionStart 掛鉤：啟動測試暫存的自動清理（#1019 E），然後立刻返回。
// 清理在獨立的行程裡執行（上限 90 秒、同一時間只有一個、距離上次完成不到 15 分鐘不跑），這支掛鉤不等它。
// 永遠結束碼 0、不輸出：任何錯誤都不影響開對話。CI=true 與 TEST_TMP_SWEEP=0 不啟動。
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

import { launchSweep } from '../ci/test-tmp-sweep.mjs';

/** 執行掛鉤，回傳結束碼（永遠 0）。launch 可替換（測試用）。 */
export function runHook(launch = launchSweep) {
  try {
    launch();
  } catch {
    // 不擋開對話
  }
  return 0;
}

if (process.argv[1] && fs.existsSync(process.argv[1]) && fs.realpathSync.native(process.argv[1]) === fs.realpathSync.native(fileURLToPath(import.meta.url))) {
  process.exitCode = runHook();
}
