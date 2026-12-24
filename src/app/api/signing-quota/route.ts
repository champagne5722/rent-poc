import { jsonError, jsonOk } from '@/lib/http';
import { authorizeOnly } from '@/lib/org-route';
import { signing } from '@/lib/signing-module';
import { AUTOMATION_TASK_THRESHOLD } from '@/lib/signing-module/task-quota';

// 簽署服務商的任務額度（#1445）：點點簽沙盒往回 24 小時已建立幾個任務、上限幾個、最早什麼時候釋出下一份。
// 部署後驗收沒有點點簽的金鑰，用驗收帳號登入後讀這裡，達到自動流程的門檻（automation_threshold）就不送簽。
// 要以組織身分登入才讀得到。回應只有數字與時間，不含任務內容、檔名、簽署人資料或金鑰。模擬簽署與正式環境回 applicable: false。
export async function GET() {
  // 這支 route 不在交易內讀資料，權限在交易外先過（authorizeOnly，見 src/lib/authorize/README.md）。
  // 動作與物件和合約列表（GET /api/contracts）相同。沒登入回 401，不是組織身分回 403，權限沒過不查額度。
  const denied = await authorizeOnly('contract.read', { type: 'org' });
  if (denied) return denied;
  try {
    const quota = await signing.taskQuota();
    if (!quota.applicable) return jsonOk({ data: { applicable: false } });
    return jsonOk({
      data: {
        applicable: true,
        used: quota.used,
        limit: quota.limit,
        automation_threshold: AUTOMATION_TASK_THRESHOLD,
        next_release_at: quota.nextReleaseAt,
        release_times: quota.releaseTimes,
      },
    });
  } catch (error) {
    // 原始回應可能帶任務內容，只記類別
    console.error(`[signing-quota] 查任務額度失敗：${error instanceof Error ? error.name : typeof error}`);
    return jsonError(502, '查不到電子簽署服務的任務額度，請稍後再試');
  }
}
